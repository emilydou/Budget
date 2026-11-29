export class ApiError extends Error {
  status: number;
  code: string;
  payload: Record<string, unknown>;

  constructor(status: number, payload: Record<string, unknown>) {
    super(typeof payload.error === 'string' ? payload.error : `API 请求失败 (${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.code = typeof payload.code === 'string' ? payload.code : 'API_ERROR';
    this.payload = payload;
  }
}

async function request(path: string, init?: RequestInit) {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const payload = await response.json();
  if (!response.ok) throw new ApiError(response.status, payload);
  return payload;
}

export function getBootstrap() {
  return request('/bootstrap');
}

export function importLegacyState(state: unknown) {
  return request('/legacy-import', { method: 'POST', body: JSON.stringify({ state }) });
}

export function updateAllocation(input: {
  user_id: string;
  project_id: string;
  week_start_date: string;
  planned_hours: number;
}) {
  return request('/allocations', { method: 'PUT', body: JSON.stringify(input) });
}

export function createProject(input: {
  name: string;
  code?: string;
  target_user_id?: string;
}) {
  return request('/projects', { method: 'POST', body: JSON.stringify(input) });
}

export function createAssignment(input: { user_id: string; project_id: string }) {
  return request('/assignments', { method: 'POST', body: JSON.stringify(input) });
}

export function createUser(input: {
  name: string;
  email?: string;
  job_title: string;
  role: string;
}) {
  return request('/users', { method: 'POST', body: JSON.stringify(input) });
}

export function updateHoliday(date: string, input: {
  name: string;
  standard_hours: number;
  enabled: boolean;
}) {
  return request(`/holidays/${date}`, { method: 'PUT', body: JSON.stringify(input) });
}

export function createHoliday(input: {
  date: string;
  name: string;
  standard_hours: number;
}) {
  return request('/holidays', { method: 'POST', body: JSON.stringify(input) });
}

export function deleteHoliday(date: string) {
  return request(`/holidays/${date}`, { method: 'DELETE' });
}
