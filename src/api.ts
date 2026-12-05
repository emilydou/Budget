import { ApiError } from './api-error';
import { handleBrowserRequest } from './browser-storage';

export { ApiError } from './api-error';

let storageMode: 'server' | 'browser' | null = null;

async function getStorageMode(): Promise<'server' | 'browser'> {
  if (storageMode) return storageMode;
  if (['localhost', '127.0.0.1', '::1'].includes(window.location.hostname)) {
    storageMode = 'server';
    return storageMode;
  }

  const response = await fetch('/api/health', { cache: 'no-store' });
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    storageMode = 'browser';
    return storageMode;
  }
  const payload = await response.json();
  if (!response.ok) throw new ApiError(response.status, payload);
  if (payload.status !== 'ok' || payload.database !== 'sqlite') {
    throw new Error('服务端 API 响应无效');
  }
  storageMode = 'server';
  return storageMode;
}

async function request(path: string, init?: RequestInit) {
  if (await getStorageMode() === 'browser') return handleBrowserRequest(path, init);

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

export function login(input: { email: string; password: string }) {
  return request('/auth/login', { method: 'POST', body: JSON.stringify(input) });
}

export function logout() {
  return request('/auth/logout', { method: 'POST' });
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
  email: string;
  password: string;
  job_title: string;
  role: string;
}) {
  return request('/users', { method: 'POST', body: JSON.stringify(input) });
}

export function updateUserCredentials(userId: string, input: { email: string; password: string }) {
  return request(`/users/${encodeURIComponent(userId)}/credentials`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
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
