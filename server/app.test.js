import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from './app.js';
import { openDatabase } from './database.js';

async function createHarness(t) {
  const directory = mkdtempSync(join(tmpdir(), 'resource-planner-'));
  const databasePath = join(directory, 'planner.sqlite');
  const db = openDatabase(databasePath);
  const server = createApp(db).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();

  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  return { baseUrl: `http://127.0.0.1:${address.port}`, databasePath };
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  return { status: response.status, body: await response.json() };
}

test('serves seeded schedule and calculates ISO-week holiday capacity', async (t) => {
  const { baseUrl } = await createHarness(t);
  const bootstrap = await request(baseUrl, '/api/bootstrap');
  assert.equal(bootstrap.status, 200);
  assert.equal(bootstrap.body.users.length, 4);
  assert.equal(bootstrap.body.allocations.length, 7);

  const schedule = await request(
    baseUrl,
    '/api/schedule?start_date=2026-12-21&weeks=2&user_id=u1'
  );
  assert.equal(schedule.body.weeks[0].max_hours, 32);
  assert.equal(schedule.body.weeks[1].max_hours, 32);
  assert.equal(schedule.body.rows.length, 3);
});

test('serializes competing writes and rejects the one that exceeds weekly capacity', async (t) => {
  const { baseUrl } = await createHarness(t);
  const updates = await Promise.all([
    request(baseUrl, '/api/allocations', {
      method: 'PUT',
      body: JSON.stringify({
        user_id: 'u1',
        project_id: 'p1',
        week_start_date: '2026-12-07',
        planned_hours: 28,
      }),
    }),
    request(baseUrl, '/api/allocations', {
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
  assert.equal(total, 40);
});

test('rejects invalid hour increments and non-Monday week starts', async (t) => {
  const { baseUrl } = await createHarness(t);
  const invalidIncrement = await request(baseUrl, '/api/allocations', {
    method: 'PUT',
    body: JSON.stringify({
      user_id: 'u1',
      project_id: 'p3',
      week_start_date: '2026-12-07',
      planned_hours: 1.25,
    }),
  });
  const invalidWeek = await request(baseUrl, '/api/allocations', {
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
  const user = await request(baseUrl, '/api/users', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Local Tester',
      email: 'tester@example.com',
      job_title: 'QA Engineer',
      role: 'member',
    }),
  });
  assert.equal(user.status, 201);

  const project = await request(baseUrl, '/api/projects', {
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

  const assignment = await request(baseUrl, '/api/assignments', {
    method: 'POST',
    body: JSON.stringify({ user_id: 'u2', project_id: 'p1' }),
  });
  assert.equal(assignment.status, 201);
  const linkedSchedule = await request(
    baseUrl,
    '/api/schedule?start_date=2031-01-06&weeks=1&user_id=u2'
  );
  assert.ok(linkedSchedule.body.rows.some((row) => row.project_id === 'p1'));

  const unassignedAllocation = await request(baseUrl, '/api/allocations', {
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
  assert.equal(capacity.body.weeks[0].max_hours, 28);

  const deletedHoliday = await request(baseUrl, '/api/holidays/2026-12-23', {
    method: 'DELETE',
  });
  assert.equal(deletedHoliday.status, 200);
  const restoredCapacity = await request(
    baseUrl,
    '/api/schedule?start_date=2026-12-21&weeks=1&user_id=u1'
  );
  assert.equal(restoredCapacity.body.weeks[0].max_hours, 32);

  const reopened = openDatabase(databasePath);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM projects').get().count, 5);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM holidays_hk').get().count, 8);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM users').get().count, 5);
  reopened.close();
});
