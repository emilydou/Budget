# MVP（最小可行性版本）技术方案

本方案旨在用**最小开发成本、最短交付周期**实现核心业务闭环：香港公众假期日历计算、周工时上限强制拦截、按员工筛选聚合视图，以及多人并发操作防超载。

---

## 一、 整体技术选型与架构

为兼顾开发速度与后续扩展性，推荐采用**前后端分离 + 关系型数据库行级锁**架构（或基于 Next.js 的全栈单体架构）：

| 层级 | 技术选型 | 选型理由 |
| :--- | :--- | :--- |
| **前端框架** | React 18 + TypeScript + Tailwind CSS | 组件生态成熟，强类型保障工时计算与日期结构不出错 |
| **日期与周计算** | `dayjs` (启用 `isoWeek` + `utc` 插件) | 统一全球时区与 ISO 周（周一至周日），避免跨时区日期偏移 |
| **后端服务** | Node.js (Express / NestJS) + Prisma ORM | 轻量高效，Prisma 原生支持事务与行级悲观锁 |
| **数据库** | PostgreSQL | 强事务一致性，支持 `SELECT ... FOR UPDATE` 解决多人并发超额问题 |
| **MVP 实时同步** | 轻量轮询（15s 静默拉取）或 Supabase Realtime | MVP 阶段无需自建复杂 WebSocket 网关，节省 30% 开发量 |

```text
[浏览器客户端 (React + Day.js)]
       │  HTTPS / REST API (JSON)
       ▼
[Node.js API 服务 (Express + Prisma)]
       │  数据库事务 + 行级悲观锁 (FOR UPDATE)
       ▼
[PostgreSQL 数据库 (users / projects / holidays_hk / allocations)]
```

---

## 二、 数据库 Schema 设计（PostgreSQL DDL）

直接可执行的核心建表语句，已包含约束与索引：

```sql
-- 1. 员工表
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(100) NOT NULL,
    email VARCHAR(150) UNIQUE NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'manager', -- 'admin' | 'manager' | 'member'
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. 项目表
CREATE TABLE projects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(200) NOT NULL,
    code VARCHAR(50),
    status VARCHAR(20) NOT NULL DEFAULT 'active', -- 'active' | 'archived'
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. 香港公众假期及特殊工时表
CREATE TABLE holidays_hk (
    holiday_date DATE PRIMARY KEY,           -- 格式: YYYY-MM-DD
    name VARCHAR(100) NOT NULL,              -- 如: 圣诞节 / Christmas Day
    standard_hours NUMERIC(3,1) NOT NULL DEFAULT 0.0, -- 0.0 代表全天放假，4.0 代表半天假
    source VARCHAR(20) NOT NULL DEFAULT 'gov_hk'
);

-- 4. 周度工时分配表（核心事实表）
CREATE TABLE allocations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    week_start_date DATE NOT NULL,           -- 严格存储该周周一的日期 (YYYY-MM-DD)
    planned_hours NUMERIC(4,1) NOT NULL CHECK (planned_hours >= 0),
    updated_by UUID REFERENCES users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    
    -- 唯一联合索引：确保同一员工在同一个项目同一周只有一条记录
    CONSTRAINT uq_user_project_week UNIQUE (user_id, project_id, week_start_date)
);

-- 高频查询索引：支撑“筛选某员工展示其所有项目与周预算”
CREATE INDEX idx_allocations_user_week ON allocations (user_id, week_start_date);
```

---

## 三、 核心算法与后端并发控制

### 3.1 香港公众假期同步脚本（MVP 阶段）
MVP 阶段无需复杂后台界面，编写一个定时/手动触发的 Node.js 脚本拉取香港政府 1823 官方 iCal 数据源（`https://www.1823.gov.hk/common/ical/tc.ics`），解析 `DTSTART` 与 `SUMMARY` 后执行 `UPSERT` 写入 `holidays_hk` 表。

### 3.2 每周标准工时上限计算逻辑
后端在返回排期矩阵前，动态计算目标区间内每一周的标准工时上限：

```typescript
import dayjs from 'dayjs';
import isoWeek from 'dayjs/plugin/isoWeek';
dayjs.extend(isoWeek);

interface HolidayMap {
  [dateStr: string]: { name: string; standard_hours: number };
}

export function calculateWeekCapacity(weekStartStr: string, holidays: HolidayMap) {
  const monday = dayjs(weekStartStr).startOf('isoWeek');
  let maxHours = 0;
  const weekHolidays: Array<{ date: string; name: string; hours: number }> = [];

  // 遍历周一 (0) 到周五 (4)
  for (let i = 0; i < 5; i++) {
    const currentDay = monday.add(i, 'day');
    const dateKey = currentDay.format('YYYY-MM-DD');

    if (holidays[dateKey]) {
      const h = holidays[dateKey];
      maxHours += Number(h.standard_hours); // 全天假加 0，半天假加 4
      weekHolidays.push({ date: dateKey, name: h.name, hours: Number(h.standard_hours) });
    } else {
      maxHours += 8; // 普通工作日默认 8 hrs
    }
  }

  return {
    week_start_date: monday.format('YYYY-MM-DD'),
    week_label: `W${monday.isoWeek()} (${monday.format('MM/DD')} - ${monday.add(6, 'day').format('MM/DD')})`,
    max_hours: maxHours,
    holidays: weekHolidays,
  };
}
```

### 3.3 多人并发防超载事务（核心代码）
当多位经理同时修改同一个员工在同一周的工时时，通过 PostgreSQL 事务保证绝对不会突破本周上限：

```typescript
// PUT /api/allocations
export async function updateAllocation(req, res) {
  const { user_id, project_id, week_start_date, planned_hours, operator_id } = req.body;

  // 1. 基础参数校验（必须是 0.5 的倍数，且 week_start_date 必须是周一）
  if (planned_hours < 0 || (planned_hours * 10) % 5 !== 0) {
    return res.status(400).json({ error: '工时必须为大于等于 0 的 0.5 整数倍' });
  }
  const normalizedMonday = dayjs(week_start_date).startOf('isoWeek').format('YYYY-MM-DD');

  try {
    const result = await prisma.$transaction(async (tx) => {
      // 2. 锁定该员工在该周的所有工时行（防止并发写入突破上限）
      // 注：如果该员工本周尚无任何记录，可先锁定 users 表对应行保证串行化
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${user_id}::uuid FOR UPDATE`;

      // 3. 计算本周香港日历标准上限
      const weekEnd = dayjs(normalizedMonday).add(4, 'day').format('YYYY-MM-DD');
      const holidays = await tx.holidays_hk.findMany({
        where: { holiday_date: { gte: new Date(normalizedMonday), lte: new Date(weekEnd) } },
      });
      const holidayMap = Object.fromEntries(
        holidays.map((h) => [dayjs(h.holiday_date).format('YYYY-MM-DD'), h])
      );
      const { max_hours } = calculateWeekCapacity(normalizedMonday, holidayMap);

      // 4. 查询该员工本周除当前编辑项目外的其他“进行中”项目工时总和
      const otherAllocations = await tx.allocations.findMany({
        where: {
          user_id,
          week_start_date: new Date(normalizedMonday),
          project_id: { not: project_id },
          project: { status: 'active' },
        },
      });
      const otherTotal = otherAllocations.reduce((sum, item) => sum + Number(item.planned_hours), 0);

      // 5. 强制上限校验
      if (otherTotal + planned_hours > max_hours) {
        const remaining = Math.max(0, max_hours - otherTotal);
        throw new Error(`EXCEED_LIMIT:${max_hours}:${remaining}`);
      }

      // 6. 执行 Upsert 保存工时
      return await tx.allocations.upsert({
        where: {
          user_id_project_id_week_start_date: {
            user_id,
            project_id,
            week_start_date: new Date(normalizedMonday),
          },
        },
        update: { planned_hours, updated_by: operator_id, updated_at: new Date() },
        create: {
          user_id,
          project_id,
          week_start_date: new Date(normalizedMonday),
          planned_hours,
          updated_by: operator_id,
        },
      });
    });

    return res.json({ success: true, data: result });
  } catch (err: any) {
    if (err.message?.startsWith('EXCEED_LIMIT:')) {
      const [, maxHours, remaining] = err.message.split(':');
      return res.status(409).json({
        code: 'EXCEED_WEEKLY_CAPACITY',
        message: `超出本周标准上限（上限 ${maxHours}h，当前剩余可用 ${remaining}h）`,
        max_hours: Number(maxHours),
        remaining_hours: Number(remaining),
      });
    }
    return res.status(500).json({ error: '服务器内部错误' });
  }
}
```

---

## 四、 API 接口规范（MVP 最小集合）

MVP 仅需 **4 个核心接口** 即可支撑全部前端交互：

### 1. 获取排期矩阵数据
* **请求**：`GET /api/schedule?user_id={可选}&start_date=2026-11-30&weeks=12`
* **响应结构**：
```json
{
  "weeks": [
    {
      "week_start_date": "2026-11-30",
      "week_label": "W49 (11/30 - 12/06)",
      "max_hours": 40,
      "holidays": []
    },
    {
      "week_start_date": "2026-12-21",
      "week_label": "W52 (12/21 - 12/27)",
      "max_hours": 32,
      "holidays": [{ "date": "2026-12-25", "name": "圣诞节", "hours": 0 }]
    }
  ],
  "rows": [
    {
      "project_id": "uuid-p1",
      "project_name": "电商平台重构项目",
      "user_id": "uuid-u1",
      "user_name": "Alex Chan",
      "allocations": {
        "2026-11-30": 24,
        "2026-12-21": 16
      }
    }
  ]
}
```

### 2. 更新单个单元格工时
* **请求**：`PUT /api/allocations`
* **Body**：`{ "user_id": "...", "project_id": "...", "week_start_date": "2026-12-21", "planned_hours": 16 }`
* **成功响应**：`200 OK`
* **超限响应**：`409 Conflict`（前端捕获后回滚输入框数值，并弹出 Toast 警告提示剩余可用工时）。

### 3. 新增项目
* **请求**：`POST /api/projects`
* **Body**：`{ "name": "移动端 App V2.0", "code": "APP-02" }`
* **逻辑**：创建项目后，前端自动在当前矩阵末尾追加一行；若当前正处于“筛选某员工”状态，默认将该员工与新项目绑定并展示一行 `0h` 的空白排期行，方便经理直接填数。

### 4. 获取基础字典（员工与项目列表）
* **请求**：`GET /api/metadata`
* **逻辑**：一次性返回所有 `is_active = true` 的员工列表和 `status = 'active'` 的项目列表，供顶部下拉筛选器使用。

---

## 五、 前端核心状态与组件设计

### 5.1 前端状态管理（Zustand / React Context）
* `selectedUserId: string | null`：
  * 当为 `null` 时：展示全局视图（可按项目分组）。
  * 当选中特定员工（如 `Alex Chan`）时：前端过滤并展示该员工参与的所有项目行，顶部固定渲染 `<EmployeeSummaryBanner/>`。
* `startDate: string` & `weekCount: number`（默认 `12` 周）：控制横向滚动时间窗口。

### 5.2 核心组件树
```text
SchedulePage
 ├── TopFilterBar
 │    ├── EmployeeSelect (搜索 + 单选员工，支持清空回全局)
 │    ├── WeekNavigator (上一月 / 回到本周 / 下一月)
 │    └── AddProjectButton (弹窗新建项目并追加行)
 └── MatrixGrid (CSS Grid / TanStack Table 粘性表头与首列)
      ├── MatrixHeader (渲染 W49..W60，高亮香港公众假期徽标与本周上限)
      ├── SummaryRow (筛选特定员工时置顶冻结，实时计算每列 sum(hours) / max_hours)
      └── ProjectAllocationRow (每项目一行，单元格支持点击输入、Enter/Blur 触发保存)
```

### 5.3 前端防抖与乐观回滚交互
1. 用户在单元格输入数字并按 `Enter` 或失去焦点时，**仅当数值发生变化**才发送 `PUT /api/allocations`。
2. 请求期间单元格显示微弱 Loading 边框，防止重复提交。
3. 若后端返回 `409 Conflict`（例如另一位经理刚刚占用了该员工本周的剩余工时），前端立即将该单元格恢复为修改前的旧值，触发一次全量静默刷新（更新其他项目占比），并弹出红色提示条告知最新剩余工时。

---

## 六、 MVP 部署与开发排期参考（约 5~7 个工作日）

* **Day 1**：初始化仓库（Next.js 或 React + Express）、配置 PostgreSQL 数据库及 Prisma Schema 迁移、编写香港 1823 公众假期导入脚本。
* **Day 2**：完成后端 4 个核心 API 开发及 `FOR UPDATE` 并发防超载单元测试。
* **Day 3 - Day 4**：完成前端 `MatrixGrid` 矩阵表格、粘性首列/表头、香港假期表头渲染、单元格内联编辑与 `409` 错误回滚交互。
* **Day 5**：实现“筛选特定员工 -> 聚合展示名下所有项目及汇总行”视图、新增项目交互及基础账号登录鉴权。
* **Day 6**：多人并发压测（模拟两位经理同时给同一人填满工时）与部署上线（推荐使用 Vercel + Supabase 或 Docker Compose 单机部署）。