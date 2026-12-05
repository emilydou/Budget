import express from 'express';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  clearedSessionCookie,
  createSessionToken,
  getCookie,
  hashPassword,
  hashSessionToken,
  isValidPassword,
  sessionCookie,
  verifyPassword,
} from './auth.js';
import {
  addDays,
  getBootstrap,
  getWeekCapacity,
  isMonday,
  isValidISODate,
} from './database.js';

class HttpError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function isoWeekNumber(dateString) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

function getWeekLabel(dateString) {
  const sunday = addDays(dateString, 6);
  const [, startMonth, startDay] = dateString.split('-');
  const [, endMonth, endDay] = sunday.split('-');
  return `W${isoWeekNumber(dateString)} (${startMonth}/${startDay} - ${endMonth}/${endDay})`;
}

export function createApp(db, {
  serveClient = false,
  adminEmail = process.env.ADMIN_EMAIL,
  adminPassword = process.env.ADMIN_PASSWORD,
} = {}) {
  if (!adminEmail || !isValidPassword(adminPassword)) {
    throw new Error('必须通过 ADMIN_EMAIL 和至少 12 位的 ADMIN_PASSWORD 配置初始管理员账号');
  }
  const normalizedAdminEmail = String(adminEmail).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedAdminEmail)) {
    throw new Error('ADMIN_EMAIL 格式无效');
  }
  const existingAdmin = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedAdminEmail);
  const adminId = existingAdmin?.id ?? randomUUID();
  db.prepare(`
    INSERT INTO users (id, name, email, job_title, role, avatar, color, password_hash)
    VALUES (?, 'Administrator', ?, 'Administrator', 'admin', 'AD', 'bg-indigo-600', ?)
    ON CONFLICT(id) DO UPDATE SET
      email = excluded.email,
      job_title = excluded.job_title,
      role = 'admin',
      password_hash = excluded.password_hash,
      is_active = 1
  `).run(adminId, normalizedAdminEmail, hashPassword(adminPassword));

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  const api = express.Router();

  api.get('/health', (_req, res) => {
    res.json({ status: 'ok', database: 'sqlite' });
  });

  const sessionMaxAge = 60 * 60 * 24 * 7;
  const secureCookie = process.env.NODE_ENV === 'production';
  api.post('/auth/login', (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!isValidPassword(password)) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', '邮箱或密码错误');
    }
    const user = db.prepare(`
      SELECT id, password_hash FROM users WHERE email = ? AND is_active = 1
    `).get(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', '邮箱或密码错误');
    }

    const token = createSessionToken();
    const expiresAt = new Date(Date.now() + sessionMaxAge * 1000).toISOString();
    db.prepare(`
      INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)
    `).run(hashSessionToken(token), user.id, expiresAt);
    res.setHeader('Set-Cookie', sessionCookie(token, sessionMaxAge, secureCookie));
    res.json({ success: true });
  });

  api.post('/auth/logout', (req, res) => {
    const token = getCookie(req.headers.cookie, 'planner_session');
    if (token) {
      db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(hashSessionToken(token));
    }
    res.setHeader('Set-Cookie', clearedSessionCookie(secureCookie));
    res.json({ success: true });
  });

  api.use((req, _res, next) => {
    const token = getCookie(req.headers.cookie, 'planner_session');
    if (!token) throw new HttpError(401, 'AUTHENTICATION_REQUIRED', '请先登录');
    const session = db.prepare(`
      SELECT u.id, u.name, u.email, u.job_title AS role, u.role AS accessRole, u.avatar, u.color
      FROM auth_sessions s
      JOIN users u ON u.id = s.user_id AND u.is_active = 1
      WHERE s.token_hash = ? AND s.expires_at > ?
    `).get(hashSessionToken(token), new Date().toISOString());
    if (!session) throw new HttpError(401, 'AUTHENTICATION_REQUIRED', '登录已过期，请重新登录');
    req.user = session;
    next();
  });

  const requireAdmin = (req) => {
    if (req.user.accessRole !== 'admin') {
      throw new HttpError(403, 'ADMIN_REQUIRED', '只有管理员可以执行此操作');
    }
  };

  api.get('/bootstrap', (_req, res) => {
    const migrated = db.prepare(`
      SELECT 1 FROM app_meta WHERE key = 'legacy_import_completed'
    `).get();
    res.json({
      ...getBootstrap(db),
      currentUser: _req.user,
      legacy_import_pending: !migrated,
    });
  });

  api.post('/legacy-import', (req, res) => {
    requireAdmin(req);
    const state = req.body?.state ?? null;
    if (
      state !== null &&
      (state?.version !== 1 ||
        !Array.isArray(state.projects) ||
        !Array.isArray(state.holidays) ||
        !Array.isArray(state.allocations))
    ) {
      throw new HttpError(400, 'INVALID_LEGACY_STATE', '旧版本地数据格式无效');
    }

    const imported = db.transaction(() => {
      if (db.prepare("SELECT 1 FROM app_meta WHERE key = 'legacy_import_completed'").get()) {
        return false;
      }

      if (state) {
        const upsertProject = db.prepare(`
          INSERT INTO projects (id, code, name, tag, status)
          VALUES (@id, @code, @name, @tag, 'active')
          ON CONFLICT(id) DO UPDATE SET
            code = excluded.code,
            name = excluded.name,
            tag = excluded.tag
        `);
        state.projects.forEach((project) => {
          if (!project?.id || !project?.code || !project?.name) {
            throw new HttpError(400, 'INVALID_LEGACY_PROJECT', '旧版项目数据不完整');
          }
          upsertProject.run({
            id: String(project.id),
            code: String(project.code).slice(0, 50),
            name: String(project.name).slice(0, 200),
            tag: String(project.tag ?? '新增项目').slice(0, 100),
          });
        });

        const upsertHoliday = db.prepare(`
          INSERT INTO holidays_hk
            (holiday_date, name, standard_hours, icon, is_optional, enabled, source)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(holiday_date) DO UPDATE SET
            name = excluded.name,
            standard_hours = excluded.standard_hours,
            enabled = excluded.enabled
        `);
        state.holidays.forEach((holiday) => {
          if (
            !isValidISODate(holiday?.date) ||
            typeof holiday.name !== 'string' ||
            !holiday.name.trim() ||
            typeof holiday.standard_hours !== 'number' ||
            holiday.standard_hours < 0 ||
            holiday.standard_hours > 8
          ) {
            throw new HttpError(400, 'INVALID_LEGACY_HOLIDAY', '旧版假期数据无效');
          }
          upsertHoliday.run(
            holiday.date,
            holiday.name.trim(),
            holiday.standard_hours,
            String(holiday.icon ?? '📌').slice(0, 12),
            Number(Boolean(holiday.isOptional)),
            Number(Boolean(holiday.enabled)),
            String(holiday.source ?? (holiday.isOptional ? 'manual' : 'demo'))
          );
        });

        const upsertAllocation = db.prepare(`
          INSERT INTO allocations (id, user_id, project_id, week_start_date, planned_hours)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id, project_id, week_start_date) DO UPDATE SET
            planned_hours = excluded.planned_hours,
            updated_at = CURRENT_TIMESTAMP
        `);
        const insertAssignment = db.prepare(`
          INSERT OR IGNORE INTO project_assignments (user_id, project_id) VALUES (?, ?)
        `);
        state.allocations.forEach((allocation) => {
          if (
            typeof allocation?.userId !== 'string' ||
            typeof allocation?.projectId !== 'string' ||
            !allocation.hours ||
            typeof allocation.hours !== 'object'
          ) {
            throw new HttpError(400, 'INVALID_LEGACY_ALLOCATION', '旧版排期数据无效');
          }
          insertAssignment.run(allocation.userId, allocation.projectId);
          Object.entries(allocation.hours).forEach(([weekStartDate, hours]) => {
            if (
              !isMonday(weekStartDate) ||
              typeof hours !== 'number' ||
              hours < 0 ||
              Math.abs(hours * 2 - Math.round(hours * 2)) > 0.000001
            ) {
              throw new HttpError(400, 'INVALID_LEGACY_ALLOCATION', '旧版工时数据无效');
            }
            upsertAllocation.run(
              randomUUID(),
              allocation.userId,
              allocation.projectId,
              weekStartDate,
              hours
            );
          });
        });
      }

      db.prepare(`
        INSERT INTO app_meta (key, value) VALUES ('legacy_import_completed', '1')
      `).run();
      return true;
    }).immediate();

    res.json({ success: true, imported });
  });

  api.get('/metadata', (_req, res) => {
    const { users, projects } = getBootstrap(db);
    res.json({ users, projects });
  });

  api.post('/users', (req, res) => {
    requireAdmin(req);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const jobTitle = typeof req.body?.job_title === 'string' ? req.body.job_title.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;
    const role = req.body?.role ?? 'member';
    if (!name || name.length > 100 || !jobTitle || jobTitle.length > 100) {
      throw new HttpError(400, 'INVALID_USER', '员工姓名和职位必填且不能超过 100 个字符');
    }
    if (!['admin', 'manager', 'member'].includes(role)) {
      throw new HttpError(400, 'INVALID_ROLE', '员工角色无效');
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpError(400, 'INVALID_EMAIL', '邮箱格式无效');
    }
    if (!email || !isValidPassword(password)) {
      throw new HttpError(400, 'INVALID_CREDENTIALS', '邮箱必填，初始密码须为 12 到 128 个字符');
    }

    const user = db.transaction(() => {
      if (email && db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
        throw new HttpError(409, 'EMAIL_EXISTS', '该邮箱已存在');
      }
      const initials = name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()
        || Array.from(name).slice(0, 2).join('');
      const palette = ['bg-indigo-600', 'bg-emerald-600', 'bg-amber-600', 'bg-rose-600', 'bg-sky-600'];
      const colorIndex = db.prepare('SELECT COUNT(*) AS count FROM users').get().count % palette.length;
      const newUser = {
        id: randomUUID(),
        name,
        email: email || null,
        passwordHash: hashPassword(password),
        jobTitle,
        role,
        avatar: initials,
        color: palette[colorIndex],
      };
      db.prepare(`
        INSERT INTO users (id, name, email, job_title, role, avatar, color, password_hash)
        VALUES (@id, @name, @email, @jobTitle, @role, @avatar, @color, @passwordHash)
      `).run(newUser);
      const { passwordHash: _passwordHash, ...safeUser } = newUser;
      return safeUser;
    }).immediate();

    res.status(201).json({ success: true, data: user });
  });

  api.put('/users/:id/credentials', (req, res) => {
    requireAdmin(req);
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !isValidPassword(password)) {
      throw new HttpError(400, 'INVALID_CREDENTIALS', '邮箱格式无效，密码须为 12 到 128 个字符');
    }
    const user = db.prepare('SELECT id FROM users WHERE id = ? AND is_active = 1').get(req.params.id);
    if (!user) throw new HttpError(404, 'USER_NOT_FOUND', '员工不存在或已停用');
    const duplicate = db.prepare('SELECT id FROM users WHERE email = ? AND id <> ?').get(email, user.id);
    if (duplicate) throw new HttpError(409, 'EMAIL_EXISTS', '该邮箱已被其他账号使用');
    db.transaction(() => {
      db.prepare('UPDATE users SET email = ?, password_hash = ? WHERE id = ?')
        .run(email, hashPassword(password), user.id);
      db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(user.id);
    }).immediate();
    res.json({ success: true });
  });

  api.get('/holidays', (req, res) => {
    const year = req.query.year;
    if (year !== undefined && !/^\d{4}$/.test(String(year))) {
      throw new HttpError(400, 'INVALID_YEAR', '年份格式无效');
    }

    const holidays = getBootstrap(db).holidays.filter(
      (holiday) => year === undefined || holiday.date.startsWith(String(year))
    );
    res.json({ holidays });
  });

  api.get('/schedule', (req, res) => {
    const startDate = String(req.query.start_date ?? '');
    const weeks = Number(req.query.weeks ?? 12);
    const userId = req.query.user_id ? String(req.query.user_id) : null;
    if (!isMonday(startDate)) {
      throw new HttpError(400, 'INVALID_WEEK_START', 'start_date 必须是有效的周一日期');
    }
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 24) {
      throw new HttpError(400, 'INVALID_WEEK_COUNT', 'weeks 必须为 1 到 24 之间的整数');
    }

    const weekList = Array.from({ length: weeks }, (_, index) => {
      const weekStartDate = addDays(startDate, index * 7);
      const weekEndDate = addDays(weekStartDate, 6);
      const capacity = getWeekCapacity(db, weekStartDate);
      const holidays = db.prepare(`
        SELECT holiday_date AS date, name, standard_hours AS hours, icon
        FROM holidays_hk
        WHERE enabled = 1 AND holiday_date BETWEEN ? AND ?
        ORDER BY holiday_date
      `).all(weekStartDate, weekEndDate);
      return {
        week_start_date: weekStartDate,
        week_label: getWeekLabel(weekStartDate),
        max_hours: capacity.maxHours,
        holidays,
      };
    });

    const startDateEnd = addDays(startDate, weeks * 7 - 1);
    const rows = db.prepare(`
      SELECT pa.project_id, p.name AS project_name, pa.user_id, u.name AS user_name
      FROM project_assignments pa
      JOIN projects p ON p.id = pa.project_id AND p.status = 'active'
      JOIN users u ON u.id = pa.user_id AND u.is_active = 1
      WHERE (? IS NULL OR pa.user_id = ?)
      ORDER BY p.name, u.name
    `).all(userId, userId).map((assignment) => ({
      ...assignment,
      allocations: {},
    }));
    const rowByKey = new Map(rows.map((row) => [`${row.project_id}:${row.user_id}`, row]));
    const allocationRows = db.prepare(`
      SELECT project_id, user_id, week_start_date, planned_hours
      FROM allocations
      WHERE week_start_date BETWEEN ? AND ?
    `).all(startDate, startDateEnd);
    allocationRows.forEach((allocation) => {
      const row = rowByKey.get(`${allocation.project_id}:${allocation.user_id}`);
      if (row) row.allocations[allocation.week_start_date] = Number(allocation.planned_hours);
    });

    res.json({ weeks: weekList, rows: [...rows.values()] });
  });

  api.put('/allocations', (req, res) => {
    const { user_id: userId, project_id: projectId, week_start_date: weekStartDate, planned_hours: hours } = req.body ?? {};
    if (userId !== req.user.id) {
      throw new HttpError(403, 'ALLOCATION_OWNER_REQUIRED', '只能修改本人名下的项目工时');
    }
    if (
      typeof userId !== 'string' ||
      typeof projectId !== 'string' ||
      !isMonday(weekStartDate) ||
      typeof hours !== 'number' ||
      !Number.isFinite(hours) ||
      hours < 0 ||
      Math.abs(hours * 2 - Math.round(hours * 2)) > 0.000001
    ) {
      throw new HttpError(400, 'INVALID_ALLOCATION', '员工、项目、周一日期或工时格式无效；工时必须为 0.5 的倍数');
    }

    const result = db.transaction(() => {
      const user = db.prepare('SELECT id FROM users WHERE id = ? AND is_active = 1').get(userId);
      if (!user) throw new HttpError(404, 'USER_NOT_FOUND', '员工不存在或已停用');

      const project = db.prepare('SELECT id, status FROM projects WHERE id = ?').get(projectId);
      if (!project) throw new HttpError(404, 'PROJECT_NOT_FOUND', '项目不存在');
      if (project.status !== 'active') {
        throw new HttpError(409, 'PROJECT_ARCHIVED', '已归档项目不能修改排期');
      }
      if (!db.prepare(`
        SELECT 1 FROM project_assignments WHERE user_id = ? AND project_id = ?
      `).get(userId, projectId)) {
        throw new HttpError(409, 'USER_NOT_ASSIGNED', '员工尚未关联到此项目');
      }

      const { maxHours } = getWeekCapacity(db, weekStartDate);
      const otherTotal = Number(db.prepare(`
        SELECT COALESCE(SUM(a.planned_hours), 0) AS total
        FROM allocations a
        JOIN projects p ON p.id = a.project_id
        WHERE a.user_id = ?
          AND a.week_start_date = ?
          AND a.project_id <> ?
          AND p.status = 'active'
      `).get(userId, weekStartDate, projectId).total);

      if (otherTotal + hours > maxHours) {
        const remaining = Math.max(0, maxHours - otherTotal);
        throw new HttpError(
          409,
          'EXCEED_WEEKLY_CAPACITY',
          `超出本周标准上限（上限 ${maxHours}h，当前剩余可用 ${remaining}h）`,
          { max_hours: maxHours, remaining_hours: remaining }
        );
      }

      const current = db.prepare(`
        SELECT id, planned_hours
        FROM allocations
        WHERE user_id = ? AND project_id = ? AND week_start_date = ?
      `).get(userId, projectId, weekStartDate);
      const allocationId = current?.id ?? randomUUID();
      if (current) {
        db.prepare(`
          UPDATE allocations
          SET planned_hours = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(hours, allocationId);
      } else {
        db.prepare(`
          INSERT INTO allocations (id, user_id, project_id, week_start_date, planned_hours)
          VALUES (?, ?, ?, ?, ?)
        `).run(allocationId, userId, projectId, weekStartDate, hours);
      }

      db.prepare(`
        INSERT INTO allocation_audit
          (allocation_id, user_id, project_id, week_start_date, previous_hours, new_hours)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(allocationId, userId, projectId, weekStartDate, current?.planned_hours ?? null, hours);

      return {
        id: allocationId,
        user_id: userId,
        project_id: projectId,
        week_start_date: weekStartDate,
        planned_hours: hours,
      };
    }).immediate();

    res.json({ success: true, data: result });
  });

  api.post('/projects', (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const requestedCode = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    const requestedTargetUserId = typeof req.body?.target_user_id === 'string' ? req.body.target_user_id : req.user.id;
    if (!name || name.length > 200) {
      throw new HttpError(400, 'INVALID_PROJECT_NAME', '项目名称必填且不能超过 200 个字符');
    }
    if (requestedTargetUserId !== req.user.id) {
      throw new HttpError(403, 'ALLOCATION_OWNER_REQUIRED', '只能为本人创建项目排期');
    }
    const targetUserId = req.user.id;

    const project = db.transaction(() => {
      if (targetUserId && !db.prepare('SELECT id FROM users WHERE id = ? AND is_active = 1').get(targetUserId)) {
        throw new HttpError(404, 'USER_NOT_FOUND', '指定员工不存在或已停用');
      }

      let code = requestedCode;
      if (!code) {
        const count = db.prepare('SELECT COUNT(*) AS count FROM projects').get().count;
        let sequence = count + 1;
        do {
          code = `PRJ-${String(sequence).padStart(3, '0')}`;
          sequence += 1;
        } while (db.prepare('SELECT 1 FROM projects WHERE code = ?').get(code));
      }
      if (code.length > 50) throw new HttpError(400, 'INVALID_PROJECT_CODE', '项目编号不能超过 50 个字符');
      if (db.prepare('SELECT 1 FROM projects WHERE code = ?').get(code)) {
        throw new HttpError(409, 'PROJECT_CODE_EXISTS', '项目编号已存在');
      }

      const projectId = randomUUID();
      db.prepare(`
        INSERT INTO projects (id, code, name, tag)
        VALUES (?, ?, ?, '新增项目')
      `).run(projectId, code, name);

      if (targetUserId) {
        db.prepare(`
          INSERT INTO project_assignments (user_id, project_id)
          VALUES (?, ?)
        `).run(targetUserId, projectId);
      }

      return { id: projectId, code, name, tag: '新增项目', status: 'active' };
    }).immediate();

    res.status(201).json({ success: true, data: project });
  });

  api.post('/assignments', (req, res) => {
    const { user_id: userId, project_id: projectId } = req.body ?? {};
    if (userId !== req.user.id && req.user.accessRole !== 'admin') {
      throw new HttpError(403, 'ALLOCATION_OWNER_REQUIRED', '只能为本人关联项目');
    }
    if (typeof userId !== 'string' || typeof projectId !== 'string') {
      throw new HttpError(400, 'INVALID_ASSIGNMENT', '员工和项目必填');
    }

    const result = db.transaction(() => {
      if (!db.prepare('SELECT id FROM users WHERE id = ? AND is_active = 1').get(userId)) {
        throw new HttpError(404, 'USER_NOT_FOUND', '员工不存在或已停用');
      }
      if (!db.prepare("SELECT id FROM projects WHERE id = ? AND status = 'active'").get(projectId)) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', '项目不存在或已归档');
      }
      if (db.prepare('SELECT 1 FROM project_assignments WHERE user_id = ? AND project_id = ?').get(userId, projectId)) {
        throw new HttpError(409, 'ASSIGNMENT_EXISTS', '该员工已关联此项目');
      }
      db.prepare(`
        INSERT INTO project_assignments (user_id, project_id)
        VALUES (?, ?)
      `).run(userId, projectId);
      return { user_id: userId, project_id: projectId };
    }).immediate();

    res.status(201).json({ success: true, data: result });
  });

  api.put('/holidays/:date', (req, res) => {
    requireAdmin(req);
    const date = req.params.date;
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const standardHours = req.body?.standard_hours;
    const enabled = req.body?.enabled;
    if (
      !isValidISODate(date) ||
      !name ||
      typeof standardHours !== 'number' ||
      standardHours < 0 ||
      standardHours > 8 ||
      Math.abs(standardHours * 2 - Math.round(standardHours * 2)) > 0.000001 ||
      typeof enabled !== 'boolean'
    ) {
      throw new HttpError(400, 'INVALID_HOLIDAY', '假期日期、名称、标准工时或启用状态无效');
    }

    const existing = db.prepare('SELECT source, icon, is_optional FROM holidays_hk WHERE holiday_date = ?').get(date);
    db.prepare(`
      INSERT INTO holidays_hk
        (holiday_date, name, standard_hours, icon, is_optional, enabled, source)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(holiday_date) DO UPDATE SET
        name = excluded.name,
        standard_hours = excluded.standard_hours,
        enabled = excluded.enabled
    `).run(
      date,
      name,
      standardHours,
      existing?.icon ?? '📌',
      existing?.is_optional ?? 1,
      Number(enabled),
      existing?.source ?? 'manual'
    );

    res.json({ success: true });
  });

  api.post('/holidays', (req, res) => {
    requireAdmin(req);
    const { date, name, standard_hours: standardHours, icon = '📌' } = req.body ?? {};
    if (
      !isValidISODate(date) ||
      typeof name !== 'string' ||
      !name.trim() ||
      typeof standardHours !== 'number' ||
      standardHours < 0 ||
      standardHours > 8 ||
      Math.abs(standardHours * 2 - Math.round(standardHours * 2)) > 0.000001
    ) {
      throw new HttpError(400, 'INVALID_HOLIDAY', '假期日期、名称或标准工时无效');
    }
    db.prepare(`
      INSERT INTO holidays_hk
        (holiday_date, name, standard_hours, icon, is_optional, enabled, source)
      VALUES (?, ?, ?, ?, 1, 1, 'manual')
    `).run(date, name.trim(), standardHours, String(icon).slice(0, 12));
    res.status(201).json({ success: true });
  });

  api.delete('/holidays/:date', (req, res) => {
    requireAdmin(req);
    const date = req.params.date;
    if (!isValidISODate(date)) {
      throw new HttpError(400, 'INVALID_HOLIDAY_DATE', '假期日期格式无效');
    }
    const holiday = db.prepare(`
      SELECT source FROM holidays_hk WHERE holiday_date = ?
    `).get(date);
    if (!holiday) throw new HttpError(404, 'HOLIDAY_NOT_FOUND', '假期不存在');
    if (holiday.source !== 'manual') {
      throw new HttpError(409, 'HOLIDAY_NOT_MANUAL', '示例或官方假期不能删除');
    }
    db.prepare('DELETE FROM holidays_hk WHERE holiday_date = ?').run(date);
    res.json({ success: true });
  });

  app.use('/api', api);
  app.use('/api', (_req, res) => {
    res.status(404).json({ code: 'NOT_FOUND', error: 'API 不存在' });
  });

  if (serveClient) {
    const clientPath = resolve('dist');
    app.use(express.static(clientPath));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api/')) {
        return res.sendFile(resolve(clientPath, 'index.html'));
      }
      return next();
    });
  }

  app.use((error, _req, res, _next) => {
    if (error instanceof HttpError) {
      return res.status(error.status).json({
        code: error.code,
        error: error.message,
        ...error.details,
      });
    }
    if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ code: 'DUPLICATE_RECORD', error: '记录已存在' });
    }
    console.error('API 请求失败：', error);
    return res.status(500).json({ code: 'INTERNAL_ERROR', error: '服务器内部错误' });
  });

  return app;
}
