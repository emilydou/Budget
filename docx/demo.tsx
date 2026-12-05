import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Users,
  Calendar,
  Plus,
  Search,
  AlertTriangle,
  CheckCircle2,
  Info,
  Sparkles,
  ChevronRight,
  ChevronDown,
  ChevronLeft,
  X,
  Briefcase,
  Clock,
  ShieldAlert,
  UserPlus,
  Filter,
  Trash2,
  Download,
  LogOut
} from 'lucide-react';
import {
  ApiError,
  createAssignment,
  createHoliday,
  createProject,
  createUser,
  deleteHoliday,
  getBootstrap,
  importLegacyState,
  login,
  logout,
  updateAllocation,
  updateHoliday,
  updateUserCredentials,
} from '../src/api';

// ==========================================
// 1. 基础模拟数据与香港公众假期配置 (2026年底 - 2027年初)
// ==========================================

const INITIAL_USERS = [
  { id: 'u1', name: 'Alex Chan', role: 'Senior Full-Stack Eng', avatar: 'AC', color: 'bg-indigo-600' },
  { id: 'u2', name: 'Sarah Wong', role: 'Product Designer', avatar: 'SW', color: 'bg-emerald-600' },
  { id: 'u3', name: 'David Lee', role: 'Backend Architect', avatar: 'DL', color: 'bg-amber-600' },
  { id: 'u4', name: 'Emily Cheung', role: 'QA & Release Lead', avatar: 'EC', color: 'bg-rose-600' },
];

const INITIAL_PROJECTS = [
  { id: 'p1', code: 'FIN-204', name: '跨境支付清结算核心升级', tag: '核心战略' },
  { id: 'p2', code: 'APP-108', name: '零售银行 Mobile App 3.0', tag: '客户体验' },
  { id: 'p3', code: 'DATA-09', name: '实时风控反欺诈数据中台', tag: '数据合规' },
  { id: 'p4', code: 'OPS-012', name: '自动化运维与云原生迁移', tag: '基础设施' },
];

// 香港公众假期配置 (2026-11-30 至 2027-02-21 区间)
// standard_hours: 0 代表全天公众假期, 4 代表半天特殊工作日 (如冬至/平安夜提前下班)
const INITIAL_HK_HOLIDAYS = [
  { date: '2026-12-22', name: '冬至 (提前下班半天)', standard_hours: 4, icon: '🥟', isOptional: true, enabled: false },
  { date: '2026-12-24', name: '平安夜 (下午半天假)', standard_hours: 4, icon: '🔔', isOptional: true, enabled: false },
  { date: '2026-12-25', name: '圣诞节 (Christmas Day)', standard_hours: 0, icon: '🎄', isOptional: false, enabled: true },
  { date: '2026-12-26', name: '圣诞节后第一个周日 (周六)', standard_hours: 0, icon: '🎁', isOptional: false, enabled: true },
  { date: '2027-01-01', name: '元旦 (New Year Day)', standard_hours: 0, icon: '🎆', isOptional: false, enabled: true },
  { date: '2027-02-06', name: '农历年初一 (周六)', standard_hours: 0, icon: '🧧', isOptional: false, enabled: true },
  { date: '2027-02-08', name: '农历年初三', standard_hours: 0, icon: '🧧', isOptional: false, enabled: true },
  { date: '2027-02-09', name: '农历年初四 (年初一补假)', standard_hours: 0, icon: '🏮', isOptional: false, enabled: true },
];

// 生成从 2026-11-30 (W49 周一) 开始的连续 12 周数据
const START_MONDAY = '2026-11-30';
const WEEK_COUNT = 12;
const STORAGE_KEY = 'hk-resource-planner-v1';

function readPersistedState() {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (!stored) return null;
    const parsed = JSON.parse(stored);
    if (
      parsed?.version !== 1 ||
      !Array.isArray(parsed.projects) ||
      !Array.isArray(parsed.holidays) ||
      !Array.isArray(parsed.allocations)
    ) {
      return null;
    }
    return parsed;
  } catch (error) {
    console.error('无法读取本地排期数据。', error);
    return null;
  }
}

function getCurrentMonday() {
  const date = new Date();
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function formatShortDate(dateStr) {
  const [, m, d] = dateStr.split('-');
  return `${m}/${d}`;
}

function getISOWeekNumber(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil((((date.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
}

// 初始排期分配关系与周工时数据
// 结构: { id, userId, projectId, hours: { [weekStartDate]: number } }
const INITIAL_ALLOCATIONS = [
  {
    id: 'a1',
    userId: 'u1', // Alex Chan
    projectId: 'p1', // 跨境支付清结算核心升级
    hours: {
      '2026-11-30': 24,
      '2026-12-07': 24,
      '2026-12-14': 20,
      '2026-12-21': 16, // 圣诞周上限 32h
      '2026-12-28': 16, // 元旦周上限 32h
      '2027-01-04': 24,
      '2027-01-11': 24,
      '2027-01-18': 20,
      '2027-01-25': 16,
      '2027-02-01': 16,
      '2027-02-08': 12, // 农历新年周上限 24h
      '2027-02-15': 20,
    },
  },
  {
    id: 'a2',
    userId: 'u1', // Alex Chan
    projectId: 'p2', // 零售银行 Mobile App 3.0
    hours: {
      '2026-11-30': 16, // 24 + 16 = 40h (满载)
      '2026-12-07': 12, // 24 + 12 = 36h (剩 4h)
      '2026-12-14': 16, // 20 + 16 = 36h
      '2026-12-21': 16, // 16 + 16 = 32h (圣诞周满载!)
      '2026-12-28': 8,  // 16 + 8 = 24h (剩 8h)
      '2027-01-04': 16, // 24 + 16 = 40h
      '2027-01-11': 8,
      '2027-01-18': 12,
      '2027-01-25': 16,
      '2027-02-01': 16,
      '2027-02-08': 12, // 12 + 12 = 24h (农历新年周满载!)
      '2027-02-15': 12,
    },
  },
  {
    id: 'a3',
    userId: 'u1', // Alex Chan
    projectId: 'p3', // 实时风控反欺诈数据中台
    hours: {
      '2026-11-30': 0,
      '2026-12-07': 0,
      '2026-12-14': 4, // 20 + 16 + 4 = 40h
      '2026-12-21': 0,
      '2026-12-28': 4, // 16 + 8 + 4 = 28h (剩 4h)
      '2027-01-04': 0,
      '2027-01-11': 8,
      '2027-01-18': 8,
      '2027-01-25': 8,
      '2027-02-01': 8,
      '2027-02-08': 0,
      '2027-02-15': 8,
    },
  },
  {
    id: 'a4',
    userId: 'u2', // Sarah Wong
    projectId: 'p2',
    hours: {
      '2026-11-30': 32,
      '2026-12-07': 32,
      '2026-12-14': 24,
      '2026-12-21': 24,
      '2026-12-28': 24,
      '2027-01-04': 32,
      '2027-01-11': 28,
      '2027-01-18': 24,
      '2027-01-25': 24,
      '2027-02-01': 24,
      '2027-02-08': 16,
      '2027-02-15': 24,
    },
  },
  {
    id: 'a5',
    userId: 'u3', // David Lee
    projectId: 'p1',
    hours: {
      '2026-11-30': 20,
      '2026-12-07': 20,
      '2026-12-14': 24,
      '2026-12-21': 16,
      '2026-12-28': 16,
      '2027-01-04': 20,
      '2027-01-11': 20,
      '2027-01-18': 20,
      '2027-01-25': 20,
      '2027-02-01': 20,
      '2027-02-08': 12,
      '2027-02-15': 20,
    },
  },
  {
    id: 'a6',
    userId: 'u3', // David Lee
    projectId: 'p4',
    hours: {
      '2026-11-30': 16,
      '2026-12-07': 20,
      '2026-12-14': 16,
      '2026-12-21': 16,
      '2026-12-28': 12,
      '2027-01-04': 16,
      '2027-01-11': 16,
      '2027-01-18': 12,
      '2027-01-25': 16,
      '2027-02-01': 16,
      '2027-02-08': 12,
      '2027-02-15': 16,
    },
  },
  {
    id: 'a7',
    userId: 'u4', // Emily Cheung
    projectId: 'p3',
    hours: {
      '2026-11-30': 24,
      '2026-12-07': 24,
      '2026-12-14': 24,
      '2026-12-21': 20,
      '2026-12-28': 20,
      '2027-01-04': 24,
      '2027-01-11': 24,
      '2027-01-18': 24,
      '2027-01-25': 24,
      '2027-02-01': 24,
      '2027-02-08': 16,
      '2027-02-15': 24,
    },
  },
];

// ==========================================
// 2. 可编辑单元格组件 (类 Excel 交互)
// ==========================================
function EditableHourCell({
  value,
  maxAllowedForThisCell,
  weekMaxHours,
  isOverloadedWeek,
  onSave,
  highlightPulse,
  canEdit = true,
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(String(value ?? 0));
  const [shake, setShake] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const commitInProgress = useRef(false);
  const inputRef = useRef(null);

  useEffect(() => {
    setDraft(String(value ?? 0));
  }, [value]);

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  const commitChange = async () => {
    if (commitInProgress.current) return;
    commitInProgress.current = true;
    setIsEditing(false);
    const parsed = parseFloat(draft);
    if (isNaN(parsed) || parsed < 0) {
      setDraft(String(value ?? 0));
      commitInProgress.current = false;
      return;
    }
    // 规整到 0.5 粒度
    const rounded = Math.round(parsed * 2) / 2;
    if (rounded === (value ?? 0)) {
      setDraft(String(rounded));
      commitInProgress.current = false;
      return;
    }

    setIsSaving(true);
    try {
      const ok = await onSave(rounded);
      if (!ok) {
        setDraft(String(value ?? 0));
        setShake(true);
        setTimeout(() => setShake(false), 500);
      } else {
        setDraft(String(rounded));
      }
    } finally {
      setIsSaving(false);
      commitInProgress.current = false;
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitChange();
    } else if (e.key === 'Escape') {
      setDraft(String(value ?? 0));
      setIsEditing(false);
    }
  };

  const numVal = value ?? 0;

  return (
    <div
      onClick={() => canEdit && !isEditing && !isSaving && setIsEditing(true)}
      title={canEdit ? `点击编辑工时（本周此单元格最大可填: ${maxAllowedForThisCell}h）` : '只读：仅可编辑本人排期'}
      className={`relative h-11 flex items-center justify-center border-r border-slate-200/80 ${canEdit ? 'cursor-pointer' : 'cursor-default'} transition-all select-none group
        ${shake ? 'animate-bounce bg-rose-100 ring-2 ring-rose-500 z-10' : ''}
        ${highlightPulse ? 'bg-indigo-100/90 ring-2 ring-indigo-400 transition-colors duration-700' : ''}
        ${isEditing ? 'bg-white ring-2 ring-indigo-600 z-20 shadow-sm' : canEdit ? 'hover:bg-indigo-50/60' : ''}
      `}
    >
      {isEditing ? (
        <input
          ref={inputRef}
          type="number"
          step="0.5"
          min="0"
          max={weekMaxHours}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commitChange()}
          onKeyDown={handleKeyDown}
          className="w-full h-full text-center text-sm font-semibold text-indigo-700 bg-white outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
        />
      ) : (
        <div className="flex items-center justify-center w-full h-full">
          {numVal > 0 ? (
            <span
              className={`px-2 py-0.5 rounded text-xs font-semibold tabular-nums transition-colors ${
                isOverloadedWeek
                  ? 'bg-rose-100 text-rose-700 border border-rose-300'
                  : 'bg-indigo-50 text-indigo-700 group-hover:bg-indigo-100'
              }`}
            >
              {numVal}h
            </span>
          ) : (
            <span className="text-xs text-slate-300 group-hover:text-slate-400 tabular-nums">
              0
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function LoginScreen({ onLogin }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setIsSubmitting(true);
    setError('');
    const message = await onLogin(email, password);
    setIsSubmitting(false);
    if (message) setError(message);
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-7 shadow-lg">
        <Calendar className="mx-auto mb-3 h-9 w-9 text-indigo-600" />
        <h1 className="text-center text-lg font-bold text-slate-900">HK Resource Planner</h1>
        <p className="mt-1 text-center text-sm text-slate-500">请登录以查看和编辑个人排期</p>
        <label className="mt-6 block text-xs font-semibold text-slate-700">邮箱</label>
        <input
          required
          type="email"
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        <label className="mt-4 block text-xs font-semibold text-slate-700">密码</label>
        <input
          required
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        {error && <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p>}
        <button
          type="submit"
          disabled={isSubmitting}
          className="mt-5 w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
        >
          {isSubmitting ? '登录中…' : '登录'}
        </button>
      </form>
    </div>
  );
}

// ==========================================
// 3. 主应用组件
// ==========================================
export default function App() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [authRequired, setAuthRequired] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const reloadData = async () => {
    try {
      const currentData = await getBootstrap();
      setData(currentData);
      setLoadError('');
      setAuthRequired(false);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setData(null);
        setAuthRequired(true);
        setLoadError('');
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      setLoadError(message);
      return false;
    }
  };

  useEffect(() => {
    let active = true;
    const loadInitialData = async () => {
      try {
        let currentData = await getBootstrap();
        if (currentData.legacy_import_pending) {
          await importLegacyState(readPersistedState());
          try {
            window.localStorage.removeItem(STORAGE_KEY);
          } catch (error) {
            console.error('无法清理已迁移的旧版本地数据。', error);
          }
          currentData = await getBootstrap();
        }
        if (active) {
          setData(currentData);
          setLoadError('');
        }
      } catch (error) {
        if (active) {
          if (error instanceof ApiError && error.status === 401) {
            setAuthRequired(true);
            setLoadError('');
          } else {
            setLoadError(error instanceof Error ? error.message : String(error));
          }
        }
      }
    };
    void loadInitialData();
    return () => {
      active = false;
    };
  }, [retryCount]);

  useEffect(() => {
    if (!data) return undefined;
    const timer = window.setInterval(async () => {
      if (
        document.activeElement instanceof HTMLInputElement &&
        document.activeElement.type === 'number'
      ) {
        return;
      }
      try {
        const currentData = await getBootstrap();
        setData(currentData);
        setLoadError('');
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          setData(null);
          setAuthRequired(true);
          setLoadError('');
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        console.error('刷新本地排期失败。', error);
        setLoadError(message);
      }
    }, 15000);
    return () => window.clearInterval(timer);
  }, [data]);

  const handleLogin = async (email, password) => {
    try {
      await login({ email, password });
      setRetryCount((count) => count + 1);
      setAuthRequired(false);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return '';
  };

  const handleLogout = async () => {
    try {
      await logout();
    } catch (error) {
      console.error('退出登录失败。', error);
    }
    setData(null);
    setAuthRequired(true);
  };

  if (authRequired) return <LoginScreen onLogin={handleLogin} />;

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <Calendar className="mx-auto mb-3 h-8 w-8 text-indigo-600" />
          <h1 className="text-lg font-bold text-slate-900">HK Resource Planner</h1>
          <p className="mt-2 text-sm text-slate-600">
            {loadError || '正在连接本地数据库…'}
          </p>
          {loadError && (
            <button
              onClick={() => setRetryCount((count) => count + 1)}
              className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              重试连接
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      {loadError && (
        <div role="alert" className="fixed bottom-4 left-4 z-[60] rounded-lg bg-rose-950 px-4 py-3 text-sm text-white shadow-xl">
          数据库刷新失败：{loadError}
        </div>
      )}
      <ScheduleApp initialData={data} onReload={reloadData} onLogout={handleLogout} />
    </>
  );
}

function ScheduleApp({ initialData, onReload, onLogout }) {
  const isBrowserDemo = initialData.storageMode === 'browser';
  const currentUser = initialData.currentUser ?? null;
  const isAdmin = currentUser?.accessRole === 'admin';
  // 核心状态
  const [users, setUsers] = useState(initialData.users);
  const [projects, setProjects] = useState(initialData.projects);
  const [holidays, setHolidays] = useState(initialData.holidays);
  const [allocations, setAllocations] = useState(initialData.allocations);
  const [startMonday, setStartMonday] = useState(START_MONDAY);

  useEffect(() => {
    setUsers(initialData.users);
    setProjects(initialData.projects);
    setHolidays(initialData.holidays);
    setAllocations(initialData.allocations);
  }, [initialData]);

  // 默认选中 Alex Chan，方便一打开就看到“筛选某个员工时展示其所有项目及每周预算”的效果
  const [selectedUserId, setSelectedUserId] = useState(
    currentUser ? (isAdmin ? null : currentUser.id) : 'u1'
  );
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [isUserDropdownOpen, setIsUserDropdownOpen] = useState(false);

  // 弹窗与抽屉状态
  const [isAddProjectOpen, setIsAddProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectCode, setNewProjectCode] = useState('');
  const [newProjectTargetUserId, setNewProjectTargetUserId] = useState('u1');

  const [isAddUserOpen, setIsAddUserOpen] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserJobTitle, setNewUserJobTitle] = useState('');
  const [newUserAccessRole, setNewUserAccessRole] = useState('member');

  const [isAssignMemberOpen, setIsAssignMemberOpen] = useState(false);
  const [assignProjectId, setAssignProjectId] = useState('p1');
  const [assignUserId, setAssignUserId] = useState('u1');

  const [isHolidayDrawerOpen, setIsHolidayDrawerOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [exportType, setExportType] = useState('project');
  const [exportProjectId, setExportProjectId] = useState(initialData.projects[0]?.id ?? '');
  const [exportUserId, setExportUserId] = useState(currentUser?.id ?? initialData.users[0]?.id ?? '');
  const [isAccountManagerOpen, setIsAccountManagerOpen] = useState(false);
  const [accountDrafts, setAccountDrafts] = useState({});
  const [newHolidayDate, setNewHolidayDate] = useState('');
  const [newHolidayName, setNewHolidayName] = useState('');
  const [newHolidayHours, setNewHolidayHours] = useState('0');
  const [collapsedProjects, setCollapsedProjects] = useState({});

  // Toast 通知系统（包含错误拦截警告 & 多人协同通知）
  const [toasts, setToasts] = useState([]);
  // 记录刚刚被“其他经理”更新的单元格，用于高亮脉冲动画
  const [pulsingCell, setPulsingCell] = useState(null);

  const dropdownRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setIsUserDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const pushToast = (type, title, message) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, type, title, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5200);
  };

  // ==========================================
  // 动态计算 12 周的时间轴及每周香港假期上限
  // ==========================================
  const weeks = useMemo(() => {
    const enabledHolidaysMap = {};
    holidays.forEach((h) => {
      if (h.enabled) {
        enabledHolidaysMap[h.date] = h;
      }
    });

    const list = [];
    for (let w = 0; w < WEEK_COUNT; w++) {
      const monday = addDays(startMonday, w * 7);
      const sunday = addDays(monday, 6);
      const weekNum = getISOWeekNumber(monday);

      let maxHours = 0;
      let standardMaxHours = 0;
      const weekHolidays = [];

      // 检查周一至周五 (0..4)
      for (let d = 0; d < 5; d++) {
        const dayStr = addDays(monday, d);
        const h = enabledHolidaysMap[dayStr];
        const month = Number(dayStr.slice(5, 7));
        const standardDayHours = month >= 11 || month <= 4 ? 12 : 8;
        standardMaxHours += standardDayHours;
        if (h) {
          maxHours += h.standard_hours;
          weekHolidays.push(h);
        } else {
          maxHours += standardDayHours;
        }
      }

      // 额外检查周六是否也有标注的香港公众假期（仅作信息提示，周六本身标准工时为0）
      const satStr = addDays(monday, 5);
      if (enabledHolidaysMap[satStr]) {
        weekHolidays.push({ ...enabledHolidaysMap[satStr], isWeekend: true });
      }

      list.push({
        weekStart: monday,
        weekEnd: sunday,
        weekNum,
        label: `W${weekNum}`,
        rangeLabel: `${formatShortDate(monday)} - ${formatShortDate(sunday)}`,
        maxHours,
        standardMaxHours,
        holidays: weekHolidays,
      });
    }
    return list;
  }, [holidays, startMonday]);

  // 计算某个员工在某一周的所有项目总工时
  const getUserWeekTotal = (userId, weekStart, excludeAllocId = null) => {
    return allocations
      .filter((a) => a.userId === userId && a.id !== excludeAllocId)
      .reduce((sum, a) => sum + (a.hours[weekStart] || 0), 0);
  };

  // ==========================================
  // 核心业务逻辑：更新单元格工时（含硬性上限拦截）
  // ==========================================
  const handleUpdateCellHours = async (allocId, weekStart, newHours) => {
    const targetAlloc = allocations.find((a) => a.id === allocId);
    if (!targetAlloc) return false;

    const weekObj = weeks.find((w) => w.weekStart === weekStart);
    const maxWeekHours = weekObj ? weekObj.maxHours : 40;

    // 计算该员工本周其他项目的已占工时
    const otherProjectsTotal = getUserWeekTotal(targetAlloc.userId, weekStart, allocId);
    const remainingAvailable = Math.max(0, maxWeekHours - otherProjectsTotal);

    // 强校验拦截：不得超过本周标准上限
    if (otherProjectsTotal + newHours > maxWeekHours) {
      const userObj = users.find((u) => u.id === targetAlloc.userId);
      pushToast(
        'error',
        '超出本周标准工时上限（已拦截）',
        `${userObj?.name} 在 ${weekObj?.label} (${weekObj?.rangeLabel}) 的标准上限为 ${maxWeekHours}h，其他项目已占用 ${otherProjectsTotal}h，当前剩余可用仅 ${remainingAvailable}h。`
      );
      return false;
    }

    try {
      await updateAllocation({
        user_id: targetAlloc.userId,
        project_id: targetAlloc.projectId,
        week_start_date: weekStart,
        planned_hours: newHours,
      });
      await onReload();
      return true;
    } catch (error) {
      await onReload();
      if (error instanceof ApiError && error.status === 409) {
        const userName = users.find((user) => user.id === targetAlloc.userId)?.name;
        pushToast(
          'error',
          '超出本周标准工时上限（已拦截）',
          `${error.message}${weekObj ? `；${userName}，${weekObj.label} (${weekObj.rangeLabel})` : ''}`
        );
      } else {
        console.error('保存工时失败。', error);
        pushToast('error', '工时保存失败', error instanceof Error ? error.message : String(error));
      }
      return false;
    }
  };

  // ==========================================
  // 业务操作：添加新项目
  // ==========================================
  const handleCreateProject = async (e) => {
    e.preventDefault();
    if (!newProjectName.trim()) return;

    const targetUser = currentUser?.id ?? selectedUserId ?? newProjectTargetUserId;
    try {
      await createProject({
        name: newProjectName.trim(),
        code: newProjectCode.trim() || undefined,
        target_user_id: targetUser || undefined,
      });
      await onReload();
      const userName = users.find((user) => user.id === targetUser)?.name;
      pushToast(
        'success',
        '新项目已添加',
        `已创建项目「${newProjectName.trim()}」并关联至 ${userName ?? '员工'}，可直接录入每周预算工时。`
      );
      setNewProjectName('');
      setNewProjectCode('');
      setIsAddProjectOpen(false);
    } catch (error) {
      console.error('创建项目失败。', error);
      pushToast('error', '创建项目失败', error instanceof Error ? error.message : String(error));
    }
  };

  // ==========================================
  // 业务操作：为已有项目分配员工
  // ==========================================
  const handleAssignMemberToProject = async (e) => {
    e.preventDefault();
    try {
      await createAssignment({ user_id: assignUserId, project_id: assignProjectId });
      await onReload();
      const projName = projects.find((project) => project.id === assignProjectId)?.name;
      const userName = users.find((user) => user.id === assignUserId)?.name;
      pushToast('success', '成员已加入项目排期', `已将 ${userName} 加入「${projName}」。`);
      setIsAssignMemberOpen(false);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        pushToast('warning', '该成员已在项目中', '无需重复添加，可直接在对应行调整每周工时。');
      } else {
        console.error('关联员工和项目失败。', error);
        pushToast('error', '关联失败', error instanceof Error ? error.message : String(error));
      }
    }
  };

  const handleCreateUser = async (event) => {
    event.preventDefault();
    try {
      await createUser({
        name: newUserName.trim(),
        email: newUserEmail.trim(),
        password: newUserPassword,
        job_title: newUserJobTitle.trim(),
        role: newUserAccessRole,
      });
      await onReload();
      pushToast('success', '员工已添加', `${newUserName.trim()} 已加入员工列表，可继续关联到项目。`);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setNewUserJobTitle('');
      setNewUserAccessRole('member');
      setIsAddUserOpen(false);
    } catch (error) {
      console.error('新增员工失败。', error);
      pushToast('error', '新增员工失败', error instanceof Error ? error.message : String(error));
    }
  };

  const handleSaveCredentials = async (user) => {
    const draft = accountDrafts[user.id] ?? {};
    try {
      await updateUserCredentials(user.id, { email: draft.email ?? user.email ?? '', password: draft.password ?? '' });
      await onReload();
      setAccountDrafts((existing) => ({
        ...existing,
        [user.id]: { ...existing[user.id], password: '' },
      }));
      pushToast('success', '账号已更新', `${user.name} 的登录信息已保存。`);
    } catch (error) {
      pushToast('error', '账号更新失败', error instanceof Error ? error.message : String(error));
    }
  };

  const exportCsv = () => {
    const selectedProject = projects.find((project) => project.id === exportProjectId);
    const selectedPerson = users.find((user) => user.id === exportUserId);
    const rows = exportType === 'project'
      ? allocations
        .filter((allocation) => allocation.projectId === exportProjectId)
        .map((allocation) => {
          const user = users.find((item) => item.id === allocation.userId);
          const project = projects.find((item) => item.id === allocation.projectId);
          return [project?.code, project?.name, user?.name, ...weeks.map((week) => allocation.hours[week.weekStart] ?? 0),
            weeks.reduce((sum, week) => sum + (allocation.hours[week.weekStart] ?? 0), 0)];
        })
      : allocations
        .filter((allocation) => allocation.userId === exportUserId)
        .map((allocation) => {
          const project = projects.find((item) => item.id === allocation.projectId);
          const user = users.find((item) => item.id === allocation.userId);
          return [user?.name, project?.code, project?.name, ...weeks.map((week) => allocation.hours[week.weekStart] ?? 0),
            weeks.reduce((sum, week) => sum + (allocation.hours[week.weekStart] ?? 0), 0)];
        });
    const headers = exportType === 'project'
      ? ['项目编号', '项目名称', '人员', ...weeks.map((week) => week.weekStart), '合计工时']
      : ['人员', '项目编号', '项目名称', ...weeks.map((week) => week.weekStart), '合计工时'];
    const escapeCsv = (value) => {
      const text = String(value ?? '');
      const safeText = /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text;
      return `"${safeText.replace(/"/g, '""')}"`;
    };
    const csv = `\uFEFF${[headers, ...rows].map((row) => row.map(escapeCsv).join(',')).join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = exportType === 'project'
      ? `${selectedProject?.code ?? 'project'}-人员工时.csv`
      : `${selectedPerson?.name ?? 'employee'}-工时分配.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setIsExportOpen(false);
  };

  const handleHolidayToggle = async (holiday) => {
    try {
      await updateHoliday(holiday.date, {
        name: holiday.name,
        standard_hours: Number(holiday.standard_hours),
        enabled: !holiday.enabled,
      });
      await onReload();
    } catch (error) {
      console.error('更新假期设置失败。', error);
      pushToast('error', '假期设置失败', error instanceof Error ? error.message : String(error));
    }
  };

  const handleCreateHoliday = async (event) => {
    event.preventDefault();
    try {
      await createHoliday({
        date: newHolidayDate,
        name: newHolidayName.trim(),
        standard_hours: Number(newHolidayHours),
      });
      await onReload();
      setNewHolidayDate('');
      setNewHolidayName('');
      setNewHolidayHours('0');
      pushToast('success', '特殊假期已添加', `${newHolidayDate} ${newHolidayName.trim()}`);
    } catch (error) {
      console.error('新增特殊假期失败。', error);
      pushToast('error', '新增假期失败', error instanceof Error ? error.message : String(error));
    }
  };

  const handleDeleteHoliday = async (holiday) => {
    if (!window.confirm(`确定删除「${holiday.name}」(${holiday.date})？`)) return;
    try {
      await deleteHoliday(holiday.date);
      await onReload();
      pushToast('success', '特殊假期已删除', `${holiday.date} ${holiday.name}`);
    } catch (error) {
      console.error('删除特殊假期失败。', error);
      pushToast('error', '删除假期失败', error instanceof Error ? error.message : String(error));
    }
  };

  // ==========================================
  // 派生视图数据
  // ==========================================
  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) || null,
    [users, selectedUserId]
  );

  // 个人聚合视角下的行数据（展示该员工参与的所有项目，每项目一行）
  const singleUserProjectRows = useMemo(() => {
    if (!selectedUserId) return [];
    return allocations
      .filter((a) => a.userId === selectedUserId)
      .map((alloc) => {
        const project = projects.find((p) => p.id === alloc.projectId);
        const total12Weeks = weeks.reduce((sum, w) => sum + (alloc.hours[w.weekStart] || 0), 0);
        return {
          alloc,
          project,
          total12Weeks,
        };
      })
      .filter((item) => Boolean(item.project));
  }, [selectedUserId, allocations, projects, weeks]);

  // 全局项目视角下的分组数据
  const projectGroupedRows = useMemo(() => {
    return projects.map((project) => {
      const members = allocations
        .filter((a) => a.projectId === project.id)
        .map((alloc) => ({
          alloc,
          user: users.find((u) => u.id === alloc.userId),
        }))
        .filter((m) => Boolean(m.user));
      return {
        project,
        members,
      };
    });
  }, [projects, allocations, users]);

  const filteredDropdownUsers = users.filter(
    (u) =>
      u.name.toLowerCase().includes(userSearchQuery.toLowerCase()) ||
      u.role.toLowerCase().includes(userSearchQuery.toLowerCase())
  );

  // 计算整体 12 周统计指标（用于顶部 KPI 胶囊）
  const activeSummaryMetrics = useMemo(() => {
    if (selectedUserId) {
      let totalPlanned = 0;
      let totalCapacity = 0;
      let overloadedWeeks = 0;
      weeks.forEach((w) => {
        const used = getUserWeekTotal(selectedUserId, w.weekStart);
        totalPlanned += used;
        totalCapacity += w.maxHours;
        if (used > w.maxHours) overloadedWeeks++;
      });
      return {
        projectCount: singleUserProjectRows.length,
        totalPlanned,
        totalCapacity,
        utilization: totalCapacity > 0 ? Math.round((totalPlanned / totalCapacity) * 100) : 0,
        overloadedWeeks,
      };
    } else {
      let totalPlanned = 0;
      let totalCapacity = 0;
      users.forEach((u) => {
        weeks.forEach((w) => {
          totalPlanned += getUserWeekTotal(u.id, w.weekStart);
          totalCapacity += w.maxHours;
        });
      });
      return {
        projectCount: projects.length,
        totalPlanned,
        totalCapacity,
        utilization: totalCapacity > 0 ? Math.round((totalPlanned / totalCapacity) * 100) : 0,
        overloadedWeeks: 0,
      };
    }
  }, [selectedUserId, singleUserProjectRows, weeks, allocations, users, projects]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 flex flex-col font-sans">
      {/* ==========================================
          顶部全局导航与控制栏
      ========================================== */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-40 shadow-xs">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          {/* 左侧：品牌标题 + 核心员工筛选器 */}
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-sm">
                <Calendar className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-base font-bold text-slate-900 tracking-tight">
                    HK Resource Planner
                  </h1>
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                    {isBrowserDemo ? '浏览器本地演示' : '🇭🇰 香港假期演示数据'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 hidden sm:block">
                  {isBrowserDemo
                    ? 'Vercel 静态演示版 · 数据仅保存在当前浏览器'
                    : '多项目周度工时预算与防超载排期 · 11月至4月标准 12h/工作日，其余月份 8h/工作日'}
                </p>
              </div>
            </div>

            <div className="h-7 w-px bg-slate-200 hidden md:block" />

            {/* 核心功能：员工筛选器下拉框 */}
            <div className="relative" ref={dropdownRef}>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-slate-500 hidden lg:inline">
                  查看视角：
                </span>
                <button
                  onClick={() => setIsUserDropdownOpen((o) => !o)}
                  className={`flex items-center gap-2.5 px-3 py-1.5 rounded-lg border text-sm font-medium transition-all shadow-2xs ${
                    selectedUser
                      ? 'bg-indigo-50/80 border-indigo-300 text-indigo-900 hover:bg-indigo-100/70'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {selectedUser ? (
                    <>
                      <span
                        className={`w-5 h-5 rounded-full ${selectedUser.color} text-white text-[10px] font-bold flex items-center justify-center`}
                      >
                        {selectedUser.avatar}
                      </span>
                      <span>{selectedUser.name}</span>
                      <span className="text-[11px] px-1.5 py-0.2 bg-indigo-600 text-white rounded font-normal">
                        个人聚合视图
                      </span>
                    </>
                  ) : (
                    <>
                      <Users className="w-4 h-4 text-slate-500" />
                      <span>全部员工（按项目浏览）</span>
                    </>
                  )}
                  <ChevronDown className="w-4 h-4 text-slate-400 ml-1" />
                </button>
              </div>

              {isUserDropdownOpen && (
                <div className="absolute left-0 mt-2 w-72 bg-white rounded-xl shadow-xl border border-slate-200 py-2 z-50">
                  <div className="px-3 pb-2 border-b border-slate-100">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                      <input
                        type="text"
                        placeholder="搜索员工姓名或职位..."
                        value={userSearchQuery}
                        onChange={(e) => setUserSearchQuery(e.target.value)}
                        className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>

                  <div className="max-h-64 overflow-y-auto py-1">
                    {/* 选项：全部员工 */}
                    <button
                      onClick={() => {
                        setSelectedUserId(null);
                        setIsUserDropdownOpen(false);
                      }}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between hover:bg-slate-50 transition-colors ${
                        selectedUserId === null ? 'bg-indigo-50/60 text-indigo-700 font-semibold' : 'text-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <div className="w-6 h-6 rounded-full bg-slate-200 text-slate-600 flex items-center justify-center">
                          <Users className="w-3.5 h-3.5" />
                        </div>
                        <div>
                          <div className="text-xs font-medium">全部员工（全局项目视图）</div>
                          <div className="text-[10px] text-slate-400">按项目查看所有成员分配情况</div>
                        </div>
                      </div>
                      {selectedUserId === null && <CheckCircle2 className="w-4 h-4 text-indigo-600" />}
                    </button>

                    <div className="my-1 border-t border-slate-100" />
                    <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      按员工筛选（展示名下所有项目）
                    </div>

                    {filteredDropdownUsers.map((u) => {
                      const active = selectedUserId === u.id;
                      const projCount = allocations.filter((a) => a.userId === u.id).length;
                      return (
                        <button
                          key={u.id}
                          onClick={() => {
                            setSelectedUserId(u.id);
                            setIsUserDropdownOpen(false);
                          }}
                          className={`w-full px-3 py-2 text-left flex items-center justify-between hover:bg-slate-50 transition-colors ${
                            active ? 'bg-indigo-50/70' : ''
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <span
                              className={`w-6 h-6 rounded-full ${u.color} text-white text-[10px] font-bold flex items-center justify-center`}
                            >
                              {u.avatar}
                            </span>
                            <div>
                              <div className={`text-xs ${active ? 'font-bold text-indigo-700' : 'font-medium text-slate-800'}`}>
                                {u.name}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                {u.role} · {projCount} 个项目
                              </div>
                            </div>
                          </div>
                          {active && <CheckCircle2 className="w-4 h-4 text-indigo-600" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 右侧：功能操作按钮组 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5">
              <button
                onClick={() => setStartMonday((date) => addDays(date, -28))}
                title="向前移动 4 周"
                aria-label="向前移动 4 周"
                className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                onClick={() => setStartMonday(getCurrentMonday())}
                className="px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 rounded-md whitespace-nowrap"
              >
                回到本周
              </button>
              <button
                onClick={() => setStartMonday((date) => addDays(date, 28))}
                title="向后移动 4 周"
                aria-label="向后移动 4 周"
                className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* 香港公众假期配置抽屉按钮 */}
            {isAdmin && (
              <button
                onClick={() => setIsHolidayDrawerOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-200 bg-amber-50/80 hover:bg-amber-100/80 text-amber-800 text-xs font-medium"
              >
                <span>🇭🇰</span>
                <span>香港假期日历 ({holidays.filter((h) => h.enabled).length}天)</span>
              </button>
            )}

            <button
              onClick={() => setIsExportOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors shadow-2xs"
            >
              <Download className="w-3.5 h-3.5 text-indigo-600" />
              <span>导出</span>
            </button>

            {isAdmin && (
              <>
                <button
                  onClick={() => {
                    setAccountDrafts(Object.fromEntries(users.map((user) => [
                      user.id,
                      { email: user.email ?? '', password: '' },
                    ])));
                    setIsAccountManagerOpen(true);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium shadow-2xs"
                >
                  <Users className="w-3.5 h-3.5 text-indigo-600" />
                  <span className="hidden md:inline">账号管理</span>
                </button>
                <button
                  onClick={() => setIsAddUserOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium shadow-2xs"
                >
                  <Users className="w-3.5 h-3.5 text-indigo-600" />
                  <span className="hidden md:inline">添加员工</span>
                </button>
                <button
                  onClick={() => {
                    setAssignUserId(currentUser.id);
                    setIsAssignMemberOpen(true);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium shadow-2xs"
                >
                  <UserPlus className="w-3.5 h-3.5 text-slate-600" />
                  <span className="hidden md:inline">关联已有项目</span>
                </button>
              </>
            )}

            <button
              onClick={() => {
                setNewProjectTargetUserId(currentUser?.id ?? selectedUserId ?? users[0]?.id);
                setIsAddProjectOpen(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors shadow-sm"
            >
              <Plus className="w-4 h-4" />
              <span>添加项目</span>
            </button>
            {currentUser && (
              <button
                onClick={onLogout}
                title="退出登录"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{currentUser.name}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* ==========================================
          员工上下文横幅 & 统计摘要栏
      ========================================== */}
      <div className="max-w-[1600px] w-full mx-auto px-4 sm:px-6 pt-4 pb-2">
        {selectedUser ? (
          <div className="bg-white rounded-xl border border-indigo-100 p-3.5 sm:px-5 shadow-2xs flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div
                className={`w-11 h-11 rounded-xl ${selectedUser.color} text-white font-bold text-sm flex items-center justify-center shadow-sm`}
              >
                {selectedUser.avatar}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900">{selectedUser.name}</h2>
                  <span className="text-xs text-slate-500">· {selectedUser.role}</span>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-medium">
                    共参与 {activeSummaryMetrics.projectCount} 个项目
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  下方矩阵已自动聚合该员工未来 12 周的所有项目排期。单周总工时受香港公众假期标准上限严格限制。
                </p>
              </div>
            </div>

            {/* 指标卡片组 */}
            <div className="flex items-center gap-4 sm:gap-6">
              <div>
                <div className="text-[11px] text-slate-400">12周累计排期 / 可用上限</div>
                <div className="text-sm font-bold text-slate-800 tabular-nums">
                  {activeSummaryMetrics.totalPlanned}h{' '}
                  <span className="text-slate-400 font-normal">
                    / {activeSummaryMetrics.totalCapacity}h
                  </span>
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">平均资源饱和度</div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-indigo-600 tabular-nums">
                    {activeSummaryMetrics.utilization}%
                  </span>
                  <div className="w-16 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-600 rounded-full transition-all"
                      style={{ width: `${Math.min(100, activeSummaryMetrics.utilization)}%` }}
                    />
                  </div>
                </div>
              </div>
              {activeSummaryMetrics.overloadedWeeks > 0 && (
                <div className="px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 flex items-center gap-1.5 text-rose-700 text-xs font-medium">
                  <AlertTriangle className="w-4 h-4" />
                  <span>{activeSummaryMetrics.overloadedWeeks} 周因假期变更超载</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-slate-200/80 px-4 py-3 shadow-2xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Briefcase className="w-4 h-4 text-indigo-600" />
              <span className="text-sm font-semibold text-slate-800">
                全局项目排期视图（共 {projects.length} 个进行中项目，{users.length} 名成员）
              </span>
              <span className="text-xs text-slate-400 hidden md:inline">
                — 提示：在左上角选择任意员工，可切换至该员工的跨项目工时汇总视角
              </span>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="text-slate-500">快速筛选员工：</span>
              {users.map((u) => (
                <button
                  key={u.id}
                  onClick={() => setSelectedUserId(u.id)}
                  className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-700 font-medium transition-colors"
                >
                  {u.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ==========================================
          核心工作区：二维矩阵排期表 (Matrix Grid)
      ========================================== */}
      <main className="max-w-[1600px] w-full mx-auto px-4 sm:px-6 py-2 flex-1 flex flex-col">
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden flex flex-col">
          {/* 横向滚动容器 */}
          <div className="overflow-x-auto relative">
            <div className="min-w-[1260px]">
              {/* 1. 粘性表头 (Sticky Header) */}
              <div className="grid grid-cols-[290px_repeat(12,minmax(84px,1fr))] bg-slate-100/90 border-b border-slate-200 sticky top-0 z-20">
                {/* 左上角固定列头 */}
                <div className="sticky left-0 z-30 bg-slate-100 px-4 py-2.5 border-r border-slate-200 flex flex-col justify-between">
                  <div className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    {selectedUser ? '参与项目明细 (每项目一行)' : '项目 / 分配成员'}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    点击右侧单元格直接输入工时 (0.5h 步进)
                  </div>
                </div>

                {/* 12 周智能表头 */}
                {weeks.map((w) => {
                  const hasHoliday = w.holidays.length > 0;
                  const isReducedCapacity = w.maxHours < w.standardMaxHours;
                  return (
                    <div
                      key={w.weekStart}
                      className={`px-1.5 py-2 border-r border-slate-200/80 flex flex-col justify-between text-center transition-colors ${
                        isReducedCapacity ? 'bg-amber-50/70' : ''
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-center gap-1">
                          <span className="text-xs font-bold text-slate-800">{w.label}</span>
                        </div>
                        <div className="text-[10px] text-slate-500 tabular-nums mt-0.5">
                          {w.rangeLabel}
                        </div>
                      </div>

                      {/* 香港公众假期徽标 */}
                      <div className="my-1 min-h-[18px] flex flex-wrap items-center justify-center gap-0.5">
                        {hasHoliday ? (
                          w.holidays.map((h) => (
                            <span
                              key={h.date}
                              title={`${h.date} ${h.name} (${h.isWeekend ? '周六公众假期' : `标准工时 ${h.standard_hours}h`})`}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[10px] font-medium bg-amber-100 text-amber-800 border border-amber-200/80 max-w-full truncate"
                            >
                              <span>{h.icon}</span>
                              <span className="truncate">{h.name.split(' ')[0]}</span>
                            </span>
                          ))
                        ) : (
                          <span className="text-[10px] text-slate-300">标准工作周</span>
                        )}
                      </div>

                      {/* 本周标准工时上限标签 */}
                      <div
                        className={`text-[11px] font-semibold px-1.5 py-0.5 rounded tabular-nums ${
                          isReducedCapacity
                            ? 'bg-amber-200/70 text-amber-900'
                            : 'bg-slate-200/70 text-slate-700'
                        }`}
                      >
                        上限: {w.maxHours}h
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* ==========================================
                  视图模式 A：筛选特定员工 -> 【个人聚合视角】
              ========================================== */}
              {selectedUser ? (
                <>
                  {/* 置顶冻结的【员工周度工时汇总行】 */}
                  <div className="grid grid-cols-[290px_repeat(12,minmax(84px,1fr))] bg-slate-900 text-white border-b-2 border-indigo-500 sticky top-[86px] z-20 shadow-sm">
                    <div className="sticky left-0 z-30 bg-slate-900 px-4 py-2.5 border-r border-slate-700 flex items-center justify-between">
                      <div>
                        <div className="text-xs font-bold text-white flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-indigo-400" />
                          <span>{selectedUser.name} 周工时汇总</span>
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          已排总工时 / 香港日历标准上限
                        </div>
                      </div>
                    </div>

                    {weeks.map((w) => {
                      const totalUsed = getUserWeekTotal(selectedUser.id, w.weekStart);
                      const remain = w.maxHours - totalUsed;
                      const isOver = totalUsed > w.maxHours;
                      const isFull = totalUsed === w.maxHours && totalUsed > 0;
                      const isEmpty = totalUsed === 0;

                      let badgeStyle = 'bg-slate-800 text-slate-400 border-slate-700';
                      let statusText = `空余 ${remain}h`;

                      if (isOver) {
                        badgeStyle = 'bg-rose-600 text-white border-rose-400 animate-pulse';
                        statusText = `超载 +${totalUsed - w.maxHours}h!`;
                      } else if (isFull) {
                        badgeStyle = 'bg-emerald-600/90 text-white border-emerald-400';
                        statusText = '100% 满载';
                      } else if (!isEmpty) {
                        badgeStyle = 'bg-indigo-600/80 text-white border-indigo-400';
                        statusText = `余 ${remain}h`;
                      }

                      return (
                        <div
                          key={w.weekStart}
                          className="px-1.5 py-2 border-r border-slate-800 flex flex-col items-center justify-center"
                        >
                          <div
                            className={`w-full py-0.5 px-1 rounded border text-center text-xs font-bold tabular-nums ${badgeStyle}`}
                          >
                            {totalUsed} / {w.maxHours}h
                          </div>
                          <div
                            className={`text-[10px] mt-0.5 tabular-nums ${
                              isOver
                                ? 'text-rose-300 font-bold'
                                : isFull
                                ? 'text-emerald-300'
                                : 'text-slate-400'
                            }`}
                          >
                            {statusText}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* 该员工名下的所有项目行（每项目独立一行） */}
                  {singleUserProjectRows.length === 0 ? (
                    <div className="py-12 text-center text-slate-400 text-sm">
                      该员工暂未分配任何项目，点击右上角「+ 添加项目」即可开始排期。
                    </div>
                  ) : (
                    singleUserProjectRows.map(({ alloc, project, total12Weeks }) => (
                      <div
                        key={alloc.id}
                        className="grid grid-cols-[290px_repeat(12,minmax(84px,1fr))] border-b border-slate-200/80 hover:bg-slate-50/80 transition-colors"
                      >
                        {/* 左侧项目信息固定列 */}
                        <div className="sticky left-0 z-10 bg-white px-4 py-2 border-r border-slate-200 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] font-mono font-semibold px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 border border-slate-200">
                                {project.code}
                              </span>
                              <span className="text-xs font-semibold text-slate-800 truncate" title={project.name}>
                                {project.name}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              12周累计预算: <strong className="text-slate-600">{total12Weeks}h</strong>
                            </div>
                          </div>
                        </div>

                        {/* 12 周工时可编辑单元格 */}
                        {weeks.map((w) => {
                          const cellVal = alloc.hours[w.weekStart] || 0;
                          const otherTotal = getUserWeekTotal(selectedUser.id, w.weekStart, alloc.id);
                          const maxAllowed = Math.max(0, w.maxHours - otherTotal);
                          const isOverloadedWeek = otherTotal + cellVal > w.maxHours;

                          return (
                            <EditableHourCell
                              key={w.weekStart}
                              value={cellVal}
                              maxAllowedForThisCell={maxAllowed}
                              weekMaxHours={w.maxHours}
                              isOverloadedWeek={isOverloadedWeek}
                              highlightPulse={pulsingCell === `${alloc.id}_${w.weekStart}`}
                              onSave={(newVal) => handleUpdateCellHours(alloc.id, w.weekStart, newVal)}
                              canEdit={!currentUser || currentUser.id === selectedUser.id}
                            />
                          );
                        })}
                      </div>
                    ))
                  )}

                  {/* 底部快捷添加项目行按钮 */}
                  <div className="grid grid-cols-[290px_1fr] bg-slate-50/60 border-b border-slate-200">
                    <div className="sticky left-0 z-10 bg-slate-50 px-4 py-2.5 border-r border-slate-200">
                      {(!currentUser || currentUser.id === selectedUser.id) && <button
                        onClick={() => {
                          setNewProjectTargetUserId(selectedUser.id);
                          setIsAddProjectOpen(true);
                        }}
                        className="flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-800 transition-colors"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>为 {selectedUser.name} 新增项目排期行</span>
                      </button>}
                    </div>
                    <div className="px-4 py-2.5 text-xs text-slate-400 flex items-center">
                      支持不断追加新项目行，系统自动汇总并限制每周总工时不超过当周标准上限
                    </div>
                  </div>
                </>
              ) : (
                /* ==========================================
                    视图模式 B：全部员工 -> 【全局项目分组视角】
                ========================================== */
                projectGroupedRows.map(({ project, members }) => {
                  const isCollapsed = collapsedProjects[project.id];
                  return (
                    <React.Fragment key={project.id}>
                      {/* 项目分组头行 */}
                      <div className="grid grid-cols-[290px_repeat(12,minmax(84px,1fr))] bg-slate-100/70 border-b border-slate-200">
                        <div
                          onClick={() =>
                            setCollapsedProjects((p) => ({ ...p, [project.id]: !p[project.id] }))
                          }
                          className="sticky left-0 z-10 bg-slate-100 px-3 py-2 border-r border-slate-200 flex items-center justify-between cursor-pointer hover:bg-slate-200/60 transition-colors"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {isCollapsed ? (
                              <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                            )}
                            <span className="text-[10px] font-mono font-bold px-1.5 py-0.2 rounded bg-white text-slate-700 border border-slate-200 shrink-0">
                              {project.code}
                            </span>
                            <span className="text-xs font-bold text-slate-800 truncate">
                              {project.name}
                            </span>
                          </div>
                          <span className="text-[10px] text-slate-500 shrink-0 ml-1">
                            {members.length}人
                          </span>
                        </div>

                        {/* 项目周度总工时汇总 */}
                        {weeks.map((w) => {
                          const projWeekSum = members.reduce(
                            (s, m) => s + (m.alloc.hours[w.weekStart] || 0),
                            0
                          );
                          return (
                            <div
                              key={w.weekStart}
                              className="px-1 py-2 border-r border-slate-200/70 text-center text-[11px] font-semibold text-slate-600 tabular-nums"
                            >
                              {projWeekSum > 0 ? `${projWeekSum}h` : '-'}
                            </div>
                          );
                        })}
                      </div>

                      {/* 项目下的员工明细行 */}
                      {!isCollapsed &&
                        members.map(({ alloc, user }) => (
                          <div
                            key={alloc.id}
                            className="grid grid-cols-[290px_repeat(12,minmax(84px,1fr))] border-b border-slate-100 hover:bg-slate-50/70 transition-colors"
                          >
                            <div className="sticky left-0 z-10 bg-white pl-9 pr-3 py-2 border-r border-slate-200 flex items-center justify-between">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`w-5 h-5 rounded-full ${user.color} text-white text-[9px] font-bold flex items-center justify-center shrink-0`}
                                >
                                  {user.avatar}
                                </span>
                                <span className="text-xs font-medium text-slate-700 truncate">
                                  {user.name}
                                </span>
                              </div>
                              <button
                                onClick={() => setSelectedUserId(user.id)}
                                title={`筛选查看 ${user.name} 的全部项目`}
                                className="text-[10px] text-indigo-600 hover:underline shrink-0"
                              >
                                仅看TA
                              </button>
                            </div>

                            {weeks.map((w) => {
                              const cellVal = alloc.hours[w.weekStart] || 0;
                              const otherTotal = getUserWeekTotal(user.id, w.weekStart, alloc.id);
                              const maxAllowed = Math.max(0, w.maxHours - otherTotal);
                              const isOverloadedWeek = otherTotal + cellVal > w.maxHours;

                              return (
                                <EditableHourCell
                                  key={w.weekStart}
                                  value={cellVal}
                                  maxAllowedForThisCell={maxAllowed}
                                  weekMaxHours={w.maxHours}
                                  isOverloadedWeek={isOverloadedWeek}
                                  highlightPulse={pulsingCell === `${alloc.id}_${w.weekStart}`}
                                  onSave={(newVal) =>
                                    handleUpdateCellHours(alloc.id, w.weekStart, newVal)
                                  }
                                  canEdit={!currentUser || currentUser.id === user.id}
                                />
                              );
                            })}
                          </div>
                        ))}
                    </React.Fragment>
                  );
                })
              )}
            </div>
          </div>

          {/* 底部图例与操作说明 */}
          <div className="bg-slate-50 px-4 py-2.5 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
            <div className="flex flex-wrap items-center gap-4">
              <span className="font-medium text-slate-700">状态图例：</span>
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-emerald-600 inline-block" />
                <span>100% 满载 (已排 = 标准上限)</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-indigo-600 inline-block" />
                <span>正常分配 (仍有可用工时)</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-amber-200 border border-amber-400 inline-block" />
                <span>含香港公众假期/半天假 (周上限自动扣减)</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-rose-600 inline-block" />
                <span>超载拦截 / 假期调整预警</span>
              </span>
            </div>
            <div className="text-[11px] text-slate-400">
              快捷键：<kbd className="px-1.5 py-0.5 bg-white border rounded text-slate-600">Enter</kbd> 保存 ·{' '}
              <kbd className="px-1.5 py-0.5 bg-white border rounded text-slate-600">Esc</kbd> 取消
            </div>
          </div>
        </div>
      </main>

      {/* ==========================================
          弹窗 1：新增项目 (+ 添加项目)
      ========================================== */}
      {isExportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <h3 className="flex items-center gap-2 text-base font-bold text-slate-900">
                <Download className="h-4 w-4 text-indigo-600" /> 导出工时安排
              </h3>
              <button onClick={() => setIsExportOpen(false)} aria-label="关闭导出窗口">
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>
            <div className="space-y-4 p-5">
              <label className="block text-xs font-semibold text-slate-700">导出内容</label>
              <select
                value={exportType}
                onChange={(event) => setExportType(event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="project">项目人员安排（按项目导出成员及周工时）</option>
                <option value="person">个人工时分配（按员工导出项目及周工时）</option>
              </select>
              {exportType === 'project' ? (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">选择项目</label>
                  <select
                    value={exportProjectId}
                    onChange={(event) => setExportProjectId(event.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.code} · {project.name}</option>)}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">选择员工</label>
                  <select
                    value={exportUserId}
                    onChange={(event) => setExportUserId(event.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                  </select>
                </div>
              )}
              <p className="text-[11px] text-slate-500">CSV 文件包含当前显示的 12 周工时，可用 Excel 打开。</p>
              <div className="flex justify-end gap-2">
                <button onClick={() => setIsExportOpen(false)} className="rounded-lg px-4 py-2 text-xs text-slate-600 hover:bg-slate-100">取消</button>
                <button
                  onClick={exportCsv}
                  disabled={exportType === 'project' ? !exportProjectId : !exportUserId}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  下载 CSV
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {isAccountManagerOpen && isAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">员工登录账号</h3>
                <p className="mt-1 text-xs text-slate-500">为已有员工设置邮箱与初始/重置密码（至少 12 个字符）</p>
              </div>
              <button onClick={() => setIsAccountManagerOpen(false)} aria-label="关闭账号管理">
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>
            <div className="max-h-[65vh] space-y-3 overflow-y-auto p-5">
              {users.filter((user) => user.id !== currentUser.id).map((user) => {
                const draft = accountDrafts[user.id] ?? { email: user.email ?? '', password: '' };
                return (
                  <div key={user.id} className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-[1fr_1.2fr_1.2fr_auto] sm:items-end">
                    <div className="text-xs font-semibold text-slate-800">{user.name}<div className="mt-1 font-normal text-slate-500">{user.role}</div></div>
                    <label className="text-[11px] text-slate-600">邮箱<input type="email" value={draft.email} onChange={(event) => setAccountDrafts((existing) => ({ ...existing, [user.id]: { ...draft, email: event.target.value } }))} className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-xs" /></label>
                    <label className="text-[11px] text-slate-600">新密码<input type="password" minLength={12} maxLength={128} value={draft.password} onChange={(event) => setAccountDrafts((existing) => ({ ...existing, [user.id]: { ...draft, password: event.target.value } }))} className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-xs" placeholder="至少 12 位" /></label>
                    <button onClick={() => void handleSaveCredentials(user)} disabled={!draft.email || draft.password.length < 12} className="rounded-md bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">保存</button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {isAddProjectOpen && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-2xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Plus className="w-4 h-4 text-indigo-600" />
                <span>新增排期项目</span>
              </h3>
              <button
                onClick={() => setIsAddProjectOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateProject} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  项目名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="例如：香港FPS快速支付接口对接"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  项目编号 (可选)
                </label>
                <input
                  type="text"
                  placeholder="例如：FPS-2027"
                  value={newProjectCode}
                  onChange={(e) => setNewProjectCode(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  初始分配负责人
                </label>
                <select
                  value={currentUser?.id ?? selectedUserId ?? newProjectTargetUserId}
                  disabled={Boolean(currentUser || selectedUserId)}
                  onChange={(e) => setNewProjectTargetUserId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-slate-50 disabled:opacity-80"
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.role})
                    </option>
                  ))}
                </select>
                {(selectedUserId || currentUser) && (
                  <p className="text-[11px] text-indigo-600 mt-1">
                    {currentUser ? `项目将关联到当前登录用户 ${currentUser.name}，不能为他人修改或创建工时。` : `当前正在查看 ${selectedUser?.name} 的个人视角，新项目将直接挂载到其列表下方。`}
                  </p>
                )}
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddProjectOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-xs"
                >
                  确认创建并加入排期表
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isAddUserOpen && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-2xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Users className="w-4 h-4 text-indigo-600" />
                <span>添加员工</span>
              </h3>
              <button onClick={() => setIsAddUserOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateUser} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">姓名</label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={newUserName}
                  onChange={(event) => setNewUserName(event.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="员工姓名"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">职位</label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={newUserJobTitle}
                  onChange={(event) => setNewUserJobTitle(event.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="例如：Product Manager"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">登录邮箱</label>
                <input
                  type="email"
                  required
                  value={newUserEmail}
                  onChange={(event) => setNewUserEmail(event.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="name@example.com"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">初始密码（至少 12 个字符）</label>
                <input
                  type="password"
                  required
                  minLength={12}
                  maxLength={128}
                  autoComplete="new-password"
                  value={newUserPassword}
                  onChange={(event) => setNewUserPassword(event.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="至少 12 个字符"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">记录角色</label>
                <select
                  value={newUserAccessRole}
                  onChange={(event) => setNewUserAccessRole(event.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="member">普通员工</option>
                  <option value="manager">项目经理</option>
                  <option value="admin">管理员</option>
                </select>
                <p className="mt-1 text-[11px] text-slate-500">初始密码请通过安全渠道单独交给员工。</p>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIsAddUserOpen(false)}
                  className="rounded-lg px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  保存员工
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==========================================
          弹窗 2：将员工关联到已有项目
      ========================================== */}
      {isAssignMemberOpen && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-2xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-indigo-600" />
                <span>关联已有项目到排期表</span>
              </h3>
              <button
                onClick={() => setIsAssignMemberOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAssignMemberToProject} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">选择员工</label>
                <select
                  value={assignUserId}
                  onChange={(e) => setAssignUserId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} — {u.role}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">选择项目</label>
                <select
                  value={assignProjectId}
                  onChange={(e) => setAssignProjectId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{p.code}] {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAssignMemberOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg"
                >
                  确认关联
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==========================================
          抽屉：香港公众假期与特殊半天假配置 (Admin 视图演示)
      ========================================== */}
      {isHolidayDrawerOpen && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-2xs z-50 flex justify-end">
          <div className="bg-white w-full max-w-md h-full shadow-2xl border-l border-slate-200 flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-amber-50/50">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <span>🇭🇰 香港公众假期与工时标准配置</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  系统按季节标准工时自动计算周上限（11月至4月 12h/工作日，其余月份 8h/工作日）
                </p>
              </div>
              <button
                onClick={() => setIsHolidayDrawerOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 flex-1 overflow-y-auto space-y-3">
              <div className="p-3 rounded-lg bg-indigo-50/70 border border-indigo-100 text-xs text-indigo-800 leading-relaxed">
                <strong>日历说明：</strong>启用或新增假期后，工作日容量会立即重新计算；若现有工时因此超限，矩阵会显示预警。
              </div>

              <form onSubmit={handleCreateHoliday} className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="text-xs font-bold text-slate-700">新增公司特殊假期</div>
                <input
                  type="date"
                  required
                  value={newHolidayDate}
                  onChange={(event) => setNewHolidayDate(event.target.value)}
                  className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                />
                <input
                  type="text"
                  required
                  maxLength={100}
                  placeholder="假期名称"
                  value={newHolidayName}
                  onChange={(event) => setNewHolidayName(event.target.value)}
                  className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                />
                <div className="flex items-center gap-2">
                  <select
                    value={newHolidayHours}
                    onChange={(event) => setNewHolidayHours(event.target.value)}
                    className="flex-1 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                  >
                    <option value="0">全天假 (0h)</option>
                    <option value="4">半天假 (4h)</option>
                  </select>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加
                  </button>
                </div>
              </form>

              {holidays.map((h) => (
                <div
                  key={h.date}
                  className={`p-3 rounded-xl border flex items-center justify-between transition-colors ${
                    h.enabled
                      ? 'bg-amber-50/60 border-amber-200'
                      : 'bg-slate-50 border-slate-200 opacity-75'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <span className="text-xl mt-0.5">{h.icon}</span>
                    <div>
                      <div className="text-xs font-bold text-slate-800">{h.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono mt-0.5">{h.date}</div>
                      <div className="mt-1">
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                            h.standard_hours === 0
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-amber-200/80 text-amber-900'
                          }`}
                        >
                          当日标准工时: {h.standard_hours}h (扣减 {((Number(h.date.slice(5, 7)) >= 11 || Number(h.date.slice(5, 7)) <= 4) ? 12 : 8) - h.standard_hours}h)
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {h.isOptional ? (
                      <label className="inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          checked={h.enabled}
                          onChange={() => void handleHolidayToggle(h)}
                          className="sr-only peer"
                        />
                        <div className="w-9 h-5 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all relative peer-checked:bg-indigo-600"></div>
                      </label>
                    ) : (
                      <span className="text-[10px] font-semibold px-2 py-1 rounded bg-slate-200/70 text-slate-600">
                        法定假期
                      </span>
                    )}
                    {h.source === 'manual' && (
                      <button
                        onClick={() => void handleDeleteHoliday(h)}
                        title="删除公司特殊假期"
                        aria-label={`删除${h.name}`}
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="p-4 border-t border-slate-200 bg-slate-50 flex justify-end">
              <button
                onClick={() => setIsHolidayDrawerOpen(false)}
                className="px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg hover:bg-slate-800"
              >
                完成查看
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==========================================
          全局 Toast 通知浮层 (防超载警告 & 多人协同通知)
      ========================================== */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-md w-full pointer-events-none px-4 sm:px-0">
        {toasts.map((t) => {
          const styles = {
            error: 'bg-rose-950 text-white border-rose-500 shadow-rose-950/30',
            warning: 'bg-amber-950 text-white border-amber-500',
            info: 'bg-indigo-950 text-white border-indigo-400',
            success: 'bg-emerald-950 text-white border-emerald-500',
          }[t.type] || 'bg-slate-900 text-white border-slate-700';

          const IconComp = {
            error: ShieldAlert,
            warning: AlertTriangle,
            info: Sparkles,
            success: CheckCircle2,
          }[t.type] || Info;

          return (
            <div
              key={t.id}
              className={`pointer-events-auto rounded-xl border-l-4 p-3.5 shadow-xl flex items-start gap-3 transition-all ${styles}`}
            >
              <IconComp className="w-5 h-5 shrink-0 mt-0.5 text-current opacity-90" />
              <div className="flex-1 min-w-0">
                <div className="text-xs font-bold tracking-wide">{t.title}</div>
                <div className="text-[11px] opacity-90 mt-0.5 leading-relaxed">{t.message}</div>
              </div>
              <button
                onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
                className="text-white/60 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}