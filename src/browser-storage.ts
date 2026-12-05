import { seedAllocations, seedHolidays, seedProjects, seedUsers } from '../shared/seed-data.js';
import { ApiError } from './api-error';

const STORAGE_KEY = 'hk-resource-planner-browser-v1';

type BrowserState = {
  version: 1;
  users: Array<Record<string, any>>;
  projects: Array<Record<string, any>>;
  holidays: Array<Record<string, any>>;
  allocations: Array<{
    id: string;
    userId: string;
    projectId: string;
    hours: Record<string, number>;
  }>;
  legacy_import_pending: boolean;
};

function createInitialState(): BrowserState {
  return {
    version: 1,
    users: seedUsers.map((user) => ({
      id: user.id,
      name: user.name,
      email: null,
      role: user.jobTitle,
      accessRole: user.role,
      avatar: user.avatar,
      color: user.color,
    })),
    projects: seedProjects.map((project) => ({ ...project, status: 'active' })),
    holidays: seedHolidays.map((holiday) => ({
      ...holiday,
      standard_hours: holiday.standardHours,
      source: 'demo',
    })),
    allocations: seedAllocations.map((allocation) => ({
      ...allocation,
      hours: { ...allocation.hours },
    })),
    legacy_import_pending: true,
  };
}

function readState(): BrowserState {
  const stored = window.localStorage.getItem(STORAGE_KEY);
  if (!stored) {
    const initialState = createInitialState();
    writeState(initialState);
    return initialState;
  }

  let state: BrowserState;
  try {
    state = JSON.parse(stored);
  } catch {
    throw new Error('浏览器本地演示数据无法读取，请清除此网站的本地存储后重试。');
  }
  if (
    state?.version !== 1 ||
    !Array.isArray(state.users) ||
    !Array.isArray(state.projects) ||
    !Array.isArray(state.holidays) ||
    !Array.isArray(state.allocations)
  ) {
    throw new Error('浏览器本地演示数据版本无效，请清除此网站的本地存储后重试。');
  }
  return state;
}

function writeState(state: BrowserState) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function snapshot(state: BrowserState) {
  const { version: _version, ...data } = state;
  return { ...data, storageMode: 'browser' };
}

function fail(status: number, code: string, error: string): never {
  throw new ApiError(status, { code, error });
}

function getBody(init?: RequestInit) {
  if (!init?.body || typeof init.body !== 'string') return {};
  try {
    return JSON.parse(init.body);
  } catch {
    fail(400, 'INVALID_JSON', '请求数据格式无效');
  }
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isMonday(value: unknown): value is string {
  return isValidDate(value) && new Date(`${value}T00:00:00.000Z`).getUTCDay() === 1;
}

function getWeekCapacity(state: BrowserState, weekStartDate: string) {
  let maxHours = 0;
  const monday = new Date(`${weekStartDate}T00:00:00.000Z`);
  for (let day = 0; day < 5; day += 1) {
    const date = new Date(monday);
    date.setUTCDate(date.getUTCDate() + day);
    const month = date.getUTCMonth() + 1;
    maxHours += month >= 11 || month <= 4 ? 12 : 8;
  }
  state.holidays.forEach((holiday) => {
    if (!holiday.enabled || holiday.date < weekStartDate) return;
    const holidayDate = new Date(`${holiday.date}T00:00:00.000Z`);
    const monday = new Date(`${weekStartDate}T00:00:00.000Z`);
    const daysFromMonday = Math.round((holidayDate.getTime() - monday.getTime()) / 86400000);
    if (daysFromMonday >= 0 && daysFromMonday < 5) {
      const month = holidayDate.getUTCMonth() + 1;
      const standardDayHours = month >= 11 || month <= 4 ? 12 : 8;
      maxHours += Number(holiday.standard_hours) - standardDayHours;
    }
  });
  return maxHours;
}

function ensureAssignment(state: BrowserState, userId: string, projectId: string) {
  let allocation = state.allocations.find(
    (item) => item.userId === userId && item.projectId === projectId
  );
  if (!allocation) {
    allocation = {
      id: `${userId}:${projectId}`,
      userId,
      projectId,
      hours: {},
    };
    state.allocations.push(allocation);
  }
  return allocation;
}

function importLegacyState(state: BrowserState, imported: any) {
  if (
    imported !== null &&
    (imported?.version !== 1 ||
      !Array.isArray(imported.projects) ||
      !Array.isArray(imported.holidays) ||
      !Array.isArray(imported.allocations))
  ) {
    fail(400, 'INVALID_LEGACY_STATE', '旧版本地数据格式无效');
  }

  if (imported) {
    imported.projects.forEach((project: any) => {
      if (!project?.id || !project?.code || !project?.name) {
        fail(400, 'INVALID_LEGACY_PROJECT', '旧版项目数据不完整');
      }
      const existing = state.projects.find((item) => item.id === String(project.id));
      const updated = {
        id: String(project.id),
        code: String(project.code).slice(0, 50),
        name: String(project.name).slice(0, 200),
        tag: String(project.tag ?? '新增项目').slice(0, 100),
        status: 'active',
      };
      if (existing) Object.assign(existing, updated);
      else state.projects.push(updated);
    });

    imported.holidays.forEach((holiday: any) => {
      if (
        !isValidDate(holiday?.date) ||
        typeof holiday.name !== 'string' ||
        !holiday.name.trim() ||
        typeof holiday.standard_hours !== 'number' ||
        holiday.standard_hours < 0 ||
        holiday.standard_hours > 8
      ) {
        fail(400, 'INVALID_LEGACY_HOLIDAY', '旧版假期数据无效');
      }
      const existing = state.holidays.find((item) => item.date === holiday.date);
      const updated = {
        date: holiday.date,
        name: holiday.name.trim(),
        standard_hours: holiday.standard_hours,
        icon: String(holiday.icon ?? '📌').slice(0, 12),
        isOptional: Boolean(holiday.isOptional),
        enabled: Boolean(holiday.enabled),
        source: String(holiday.source ?? (holiday.isOptional ? 'manual' : 'demo')),
      };
      if (existing) Object.assign(existing, updated);
      else state.holidays.push(updated);
    });

    imported.allocations.forEach((allocation: any) => {
      if (
        typeof allocation?.userId !== 'string' ||
        typeof allocation?.projectId !== 'string' ||
        !allocation.hours ||
        typeof allocation.hours !== 'object'
      ) {
        fail(400, 'INVALID_LEGACY_ALLOCATION', '旧版排期数据无效');
      }
      if (
        !state.users.some((user) => user.id === allocation.userId) ||
        !state.projects.some((project) => project.id === allocation.projectId)
      ) {
        fail(400, 'INVALID_LEGACY_ALLOCATION', '旧版排期关联的员工或项目不存在');
      }
      const target = ensureAssignment(state, allocation.userId, allocation.projectId);
      Object.entries(allocation.hours).forEach(([weekStartDate, hours]) => {
        if (
          !isMonday(weekStartDate) ||
          typeof hours !== 'number' ||
          hours < 0 ||
          Math.abs(hours * 2 - Math.round(hours * 2)) > 0.000001
        ) {
          fail(400, 'INVALID_LEGACY_ALLOCATION', '旧版工时数据无效');
        }
        target.hours[weekStartDate] = hours;
      });
    });
  }
  state.legacy_import_pending = false;
}

export function handleBrowserRequest(path: string, init?: RequestInit) {
  const state = readState();
  const method = init?.method ?? 'GET';
  const body = getBody(init);

  if (path === '/bootstrap' && method === 'GET') return snapshot(state);

  if (path === '/legacy-import' && method === 'POST') {
    if (!state.legacy_import_pending) return { success: true, imported: false };
    importLegacyState(state, body.state ?? null);
    writeState(state);
    return { success: true, imported: true };
  }

  if (path === '/allocations' && method === 'PUT') {
    const { user_id: userId, project_id: projectId, week_start_date: weekStartDate, planned_hours: hours } = body;
    if (
      typeof userId !== 'string' ||
      typeof projectId !== 'string' ||
      !isMonday(weekStartDate) ||
      typeof hours !== 'number' ||
      !Number.isFinite(hours) ||
      hours < 0 ||
      Math.abs(hours * 2 - Math.round(hours * 2)) > 0.000001
    ) {
      fail(400, 'INVALID_ALLOCATION', '员工、项目、周一日期或工时格式无效；工时必须为 0.5 的倍数');
    }
    if (!state.users.some((user) => user.id === userId)) {
      fail(404, 'USER_NOT_FOUND', '员工不存在或已停用');
    }
    if (!state.projects.some((project) => project.id === projectId && project.status === 'active')) {
      fail(404, 'PROJECT_NOT_FOUND', '项目不存在或已归档');
    }
    const target = state.allocations.find(
      (item) => item.userId === userId && item.projectId === projectId
    );
    if (!target) fail(409, 'USER_NOT_ASSIGNED', '员工尚未关联到此项目');

    const otherTotal = state.allocations
      .filter((item) => item.userId === userId && item.projectId !== projectId)
      .reduce((sum, item) => sum + (item.hours[weekStartDate] ?? 0), 0);
    const maxHours = getWeekCapacity(state, weekStartDate);
    if (otherTotal + hours > maxHours) {
      fail(
        409,
        'EXCEED_WEEKLY_CAPACITY',
        `超出本周标准上限（上限 ${maxHours}h，当前剩余可用 ${Math.max(0, maxHours - otherTotal)}h）`
      );
    }

    target.hours[weekStartDate] = hours;
    writeState(state);
    return {
      success: true,
      data: {
        id: target.id,
        user_id: userId,
        project_id: projectId,
        week_start_date: weekStartDate,
        planned_hours: hours,
      },
    };
  }

  if (path === '/projects' && method === 'POST') {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const requestedCode = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    const targetUserId = typeof body.target_user_id === 'string' ? body.target_user_id : null;
    if (!name || name.length > 200) fail(400, 'INVALID_PROJECT_NAME', '项目名称必填且不能超过 200 个字符');
    if (targetUserId && !state.users.some((user) => user.id === targetUserId)) {
      fail(404, 'USER_NOT_FOUND', '指定员工不存在或已停用');
    }

    let code = requestedCode;
    if (!code) {
      let sequence = state.projects.length + 1;
      do {
        code = `PRJ-${String(sequence).padStart(3, '0')}`;
        sequence += 1;
      } while (state.projects.some((project) => project.code === code));
    }
    if (code.length > 50) fail(400, 'INVALID_PROJECT_CODE', '项目编号不能超过 50 个字符');
    if (state.projects.some((project) => project.code === code)) {
      fail(409, 'PROJECT_CODE_EXISTS', '项目编号已存在');
    }

    const project = {
      id: window.crypto.randomUUID(),
      code,
      name,
      tag: '新增项目',
      status: 'active',
    };
    state.projects.push(project);
    if (targetUserId) ensureAssignment(state, targetUserId, project.id);
    writeState(state);
    return { success: true, data: project };
  }

  if (path === '/assignments' && method === 'POST') {
    const { user_id: userId, project_id: projectId } = body;
    if (typeof userId !== 'string' || typeof projectId !== 'string') {
      fail(400, 'INVALID_ASSIGNMENT', '员工和项目必填');
    }
    if (!state.users.some((user) => user.id === userId)) {
      fail(404, 'USER_NOT_FOUND', '员工不存在或已停用');
    }
    if (!state.projects.some((project) => project.id === projectId && project.status === 'active')) {
      fail(404, 'PROJECT_NOT_FOUND', '项目不存在或已归档');
    }
    if (state.allocations.some((item) => item.userId === userId && item.projectId === projectId)) {
      fail(409, 'ASSIGNMENT_EXISTS', '该员工已关联此项目');
    }
    ensureAssignment(state, userId, projectId);
    writeState(state);
    return { success: true, data: { user_id: userId, project_id: projectId } };
  }

  if (path === '/users' && method === 'POST') {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const jobTitle = typeof body.job_title === 'string' ? body.job_title.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const role = body.role ?? 'member';
    if (!name || name.length > 100 || !jobTitle || jobTitle.length > 100) {
      fail(400, 'INVALID_USER', '员工姓名和职位必填且不能超过 100 个字符');
    }
    if (!['admin', 'manager', 'member'].includes(role)) fail(400, 'INVALID_ROLE', '员工角色无效');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fail(400, 'INVALID_EMAIL', '邮箱格式无效');
    }
    if (email && state.users.some((user) => user.email === email)) {
      fail(409, 'EMAIL_EXISTS', '该邮箱已存在');
    }
    const initials = name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()
      || Array.from(name).slice(0, 2).join('');
    const palette = ['bg-indigo-600', 'bg-emerald-600', 'bg-amber-600', 'bg-rose-600', 'bg-sky-600'];
    const user = {
      id: window.crypto.randomUUID(),
      name,
      email: email || null,
      role: jobTitle,
      accessRole: role,
      avatar: initials,
      color: palette[state.users.length % palette.length],
    };
    state.users.push(user);
    writeState(state);
    return { success: true, data: user };
  }

  if (path === '/holidays' && method === 'POST') {
    const { date, name, standard_hours: standardHours, icon = '📌' } = body;
    if (
      !isValidDate(date) ||
      typeof name !== 'string' ||
      !name.trim() ||
      typeof standardHours !== 'number' ||
      standardHours < 0 ||
      standardHours > 8 ||
      Math.abs(standardHours * 2 - Math.round(standardHours * 2)) > 0.000001
    ) {
      fail(400, 'INVALID_HOLIDAY', '假期日期、名称或标准工时无效');
    }
    if (state.holidays.some((holiday) => holiday.date === date)) {
      fail(409, 'DUPLICATE_RECORD', '记录已存在');
    }
    state.holidays.push({
      date,
      name: name.trim(),
      standard_hours: standardHours,
      icon: String(icon).slice(0, 12),
      isOptional: true,
      enabled: true,
      source: 'manual',
    });
    writeState(state);
    return { success: true };
  }

  const holidayMatch = path.match(/^\/holidays\/(\d{4}-\d{2}-\d{2})$/);
  if (holidayMatch && method === 'PUT') {
    const date = holidayMatch[1];
    const { name, standard_hours: standardHours, enabled } = body;
    if (
      !isValidDate(date) ||
      typeof name !== 'string' ||
      !name.trim() ||
      typeof standardHours !== 'number' ||
      standardHours < 0 ||
      standardHours > 8 ||
      Math.abs(standardHours * 2 - Math.round(standardHours * 2)) > 0.000001 ||
      typeof enabled !== 'boolean'
    ) {
      fail(400, 'INVALID_HOLIDAY', '假期日期、名称、标准工时或启用状态无效');
    }
    const holiday = state.holidays.find((item) => item.date === date);
    if (!holiday) fail(404, 'HOLIDAY_NOT_FOUND', '假期不存在');
    holiday.name = name.trim();
    holiday.standard_hours = standardHours;
    holiday.enabled = enabled;
    writeState(state);
    return { success: true };
  }

  if (holidayMatch && method === 'DELETE') {
    const holiday = state.holidays.find((item) => item.date === holidayMatch[1]);
    if (!holiday) fail(404, 'HOLIDAY_NOT_FOUND', '假期不存在');
    if (holiday.source !== 'manual') {
      fail(409, 'HOLIDAY_NOT_MANUAL', '示例或官方假期不能删除');
    }
    state.holidays = state.holidays.filter((item) => item !== holiday);
    writeState(state);
    return { success: true };
  }

  fail(404, 'NOT_FOUND', 'API 不存在');
}
