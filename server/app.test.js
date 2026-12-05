import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from './app.js';
import { hashPassword } from './auth.js';
import { openDatabase } from './database.js';

const cookieJar = new Map();
const adminEmail = 'admin@example.test';
const adminPassword = 'StrongAdminPassword123!';

async function loginAs(baseUrl, email, password) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  cookieJar.set(`${baseUrl}:${email}`, cookie);
  return cookie;
}

async function createHarness(t) {
  const directory = mkdtempSync(join(tmpdir(), 'resource-planner-'));
  const databasePath = join(directory, 'planner.sqlite');
  const db = openDatabase(databasePath);
  db.prepare('UPDATE users SET email = ?, password_hash = ? WHERE id = ?')
    .run('u1@example.test', hashPassword('StrongUserPassword123!'), 'u1');
  db.prepare('UPDATE users SET email = ?, password_hash = ? WHERE id = ?')
    .run('u2@example.test', hashPassword('StrongUserPassword123!'), 'u2');
  const server = createApp(db, { adminEmail, adminPassword }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();

  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${address.port}`;
  await loginAs(baseUrl, adminEmail, adminPassword);
  await loginAs(baseUrl, 'u1@example.test', 'StrongUserPassword123!');
  await loginAs(baseUrl, 'u2@example.test', 'StrongUserPassword123!');
  return { baseUrl, databasePath };
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers: {
      Cookie: cookieJar.get(`${baseUrl}:${adminEmail}`) ?? '',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  return { status: response.status, body: await response.json() };
}

async function requestAs(baseUrl, email, route, options = {}) {
  return request(baseUrl, route, {
    ...options,
    headers: {
      Cookie: cookieJar.get(`${baseUrl}:${email}`) ?? '',
      ...options.headers,
    },
  });
}

test('requires login and calculates seasonal ISO-week capacity', async (t) => {
  const { baseUrl } = await createHarness(t);
  const unauthorized = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(unauthorized.status, 401);
  const bootstrap = await request(baseUrl, '/api/bootstrap');
  assert.equal(bootstrap.status, 200);
  assert.equal(bootstrap.body.users.length, 5);
  assert.equal(bootstrap.body.allocations.length, 7);

  const schedule = await request(
    baseUrl,
    '/api/schedule?start_date=2026-12-21&weeks=2&user_id=u1'
  );
  assert.equal(schedule.body.weeks[0].max_hours, 48);
  assert.equal(schedule.body.weeks[1].max_hours, 48);
  assert.equal(schedule.body.rows.length, 3);

  const summerSchedule = await request(
    baseUrl,
    '/api/schedule?start_date=2026-05-04&weeks=1&user_id=u1'
  );
  assert.equal(summerSchedule.body.weeks[0].max_hours, 40);

  const seasonalBoundarySchedule = await request(
    baseUrl,
    '/api/schedule?start_date=2026-04-27&weeks=1&user_id=u1'
  );
  assert.equal(seasonalBoundarySchedule.body.weeks[0].max_hours, 56);
});

test('serializes competing writes and rejects the one that exceeds weekly capacity', async (t) => {
  const { baseUrl } = await createHarness(t);
  const updates = await Promise.all([
    requestAs(baseUrl, 'u1@example.test', '/api/allocations', {
      method: 'PUT',
      body: JSON.stringify({
        user_id: 'u1',
        project_id: 'p1',
        week_start_date: '2026-12-07',
        planned_hours: 48,
      }),
    }),
    requestAs(baseUrl, 'u1@example.test', '/api/allocations', {
      method: 'PUT',
      body: JSON.stringify({
        user_id: 'u1',
        project_id: 'p3',
        week_start_date: '2026-12-07',
        planned_hours: 4,
      }),
    }),
  ]);

  assert.deepEqual(updates.map((result) => result.status).sort(), [200, 409]);
  assert.equal(
    updates.find((result) => result.status === 409).body.code,
    'EXCEED_WEEKLY_CAPACITY'
  );

  const bootstrap = await request(baseUrl, '/api/bootstrap');
  const total = bootstrap.body.allocations
    .filter((allocation) => allocation.userId === 'u1')
    .reduce((sum, allocation) => sum + (allocation.hours['2026-12-07'] ?? 0), 0);
  assert.equal(total, 60);
});

test('prevents a logged-in member from editing another member allocation', async (t) => {
  const { baseUrl } = await createHarness(t);
  const result = await requestAs(baseUrl, 'u1@example.test', '/api/allocations', {
    method: 'PUT',
    body: JSON.stringify({
      user_id: 'u2',
      project_id: 'p2',
      week_start_date: '2026-12-07',
      planned_hours: 1,
    }),
  });
  assert.equal(result.status, 403);
  assert.equal(result.body.code, 'ALLOCATION_OWNER_REQUIRED');

  const adminEdit = await request(baseUrl, '/api/allocations', {
    method: 'PUT',
    body: JSON.stringify({
      user_id: 'u1',
      project_id: 'p1',
      week_start_date: '2026-12-07',
      planned_hours: 1,
    }),
  });
  assert.equal(adminEdit.status, 403);

  const otherUserProject = await requestAs(baseUrl, 'u1@example.test', '/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'Unauthorized project', target_user_id: 'u2' }),
  });
  assert.equal(otherUserProject.status, 403);

  const forbiddenAdminAction = await requestAs(baseUrl, 'u1@example.test', '/api/holidays', {
    method: 'POST',
    body: JSON.stringify({ date: '2032-01-01', name: 'Test holiday', standard_hours: 0 }),
  });
  assert.equal(forbiddenAdminAction.status, 403);
});

test('rejects invalid hour increments and non-Monday week starts', async (t) => {
  const { baseUrl } = await createHarness(t);
  const invalidIncrement = await requestAs(baseUrl, 'u1@example.test', '/api/allocations', {
    method: 'PUT',
    body: JSON.stringify({
      user_id: 'u1',
      project_id: 'p3',
      week_start_date: '2026-12-07',
      planned_hours: 1.25,
    }),
  });
  const invalidWeek = await requestAs(baseUrl, 'u1@example.test', '/api/allocations', {
    method: 'PUT',
    body: JSON.stringify({
      user_id: 'u1',
      project_id: 'p3',
      week_start_date: '2026-12-08',
      planned_hours: 1,
    }),
  });

  assert.equal(invalidIncrement.status, 400);
  assert.equal(invalidWeek.status, 400);
});

test('persists new projects, assignments, and holiday capacity changes', async (t) => {
  const { baseUrl, databasePath } = await createHarness(t);
  const user = await requestAs(baseUrl, 'u1@example.test', '/api/users', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Local Tester',
      email: 'tester@example.com',
      password: 'StrongMemberPassword123!',
      job_title: 'QA Engineer',
      role: 'admin',
    }),
  });
  assert.equal(user.status, 201);
  assert.equal(Object.hasOwn(user.body.data, 'passwordHash'), false);
  assert.equal(user.body.data.role, 'member');

  const project = await requestAs(baseUrl, 'u1@example.test', '/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'Local project', code: 'LOCAL-1', target_user_id: 'u1' }),
  });
  assert.equal(project.status, 201);

  const projectSchedule = await request(
    baseUrl,
    `/api/schedule?start_date=2031-01-06&weeks=1&user_id=u1`
  );
  const newProjectRow = projectSchedule.body.rows.find(
    (row) => row.project_id === project.body.data.id
  );
  assert.deepEqual(newProjectRow.allocations, {});

  const assignment = await requestAs(baseUrl, 'u1@example.test', '/api/assignments', {
    method: 'POST',
    body: JSON.stringify({ user_id: 'u2', project_id: 'p1' }),
  });
  assert.equal(assignment.status, 201);
  const linkedSchedule = await request(
    baseUrl,
    '/api/schedule?start_date=2031-01-06&weeks=1&user_id=u2'
  );
  assert.ok(linkedSchedule.body.rows.some((row) => row.project_id === 'p1'));

  await loginAs(baseUrl, 'tester@example.com', 'StrongMemberPassword123!');
  const unassignedAllocation = await requestAs(baseUrl, 'tester@example.com', '/api/allocations', {
    method: 'PUT',
    body: JSON.stringify({
      user_id: user.body.data.id,
      project_id: 'p1',
      week_start_date: '2031-01-06',
      planned_hours: 1,
    }),
  });
  assert.equal(unassignedAllocation.status, 409);
  assert.equal(unassignedAllocation.body.code, 'USER_NOT_ASSIGNED');

  const holiday = await request(baseUrl, '/api/holidays', {
    method: 'POST',
    body: JSON.stringify({
      date: '2026-12-23',
      name: '公司假期',
      standard_hours: 4,
    }),
  });
  assert.equal(holiday.status, 201);

  const capacity = await request(
    baseUrl,
    '/api/schedule?start_date=2026-12-21&weeks=1&user_id=u1'
  );
  assert.equal(capacity.body.weeks[0].max_hours, 40);

  const deletedHoliday = await request(baseUrl, '/api/holidays/2026-12-23', {
    method: 'DELETE',
  });
  assert.equal(deletedHoliday.status, 200);
  const restoredCapacity = await request(
    baseUrl,
    '/api/schedule?start_date=2026-12-21&weeks=1&user_id=u1'
  );
  assert.equal(restoredCapacity.body.weeks[0].max_hours, 48);

  const reopened = openDatabase(databasePath);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM projects').get().count, 5);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM holidays_hk').get().count, 8);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM users').get().count, 6);
  reopened.close();
});
