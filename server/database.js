import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { seedAllocations, seedHolidays, seedProjects, seedUsers } from '../shared/seed-data.js';

const schema = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT,
    job_title TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'member')),
    avatar TEXT NOT NULL,
    color TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    password_hash TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    tag TEXT NOT NULL DEFAULT '新增项目',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS project_assignments (
    user_id TEXT NOT NULL REFERENCES users(id),
    project_id TEXT NOT NULL REFERENCES projects(id),
    assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, project_id)
  );

  CREATE TABLE IF NOT EXISTS holidays_hk (
    holiday_date TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    standard_hours REAL NOT NULL DEFAULT 0
      CHECK (standard_hours >= 0 AND standard_hours <= 8)
      CHECK (ABS(standard_hours * 2 - ROUND(standard_hours * 2)) < 0.000001),
    icon TEXT NOT NULL DEFAULT '📌',
    is_optional INTEGER NOT NULL DEFAULT 0 CHECK (is_optional IN (0, 1)),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    source TEXT NOT NULL DEFAULT 'manual'
  );

  CREATE TABLE IF NOT EXISTS allocations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    project_id TEXT NOT NULL REFERENCES projects(id),
    week_start_date TEXT NOT NULL CHECK (strftime('%w', week_start_date) = '1'),
    planned_hours REAL NOT NULL DEFAULT 0
      CHECK (planned_hours >= 0)
      CHECK (ABS(planned_hours * 2 - ROUND(planned_hours * 2)) < 0.000001),
    updated_by TEXT REFERENCES users(id),
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, project_id, week_start_date)
  );

  CREATE INDEX IF NOT EXISTS idx_allocations_user_week
    ON allocations (user_id, week_start_date);

  CREATE TABLE IF NOT EXISTS allocation_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    allocation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    week_start_date TEXT NOT NULL,
    previous_hours REAL,
    new_hours REAL NOT NULL,
    changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
`;

export function isValidISODate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isMonday(value) {
  return isValidISODate(value) && new Date(`${value}T00:00:00.000Z`).getUTCDay() === 1;
}

export function addDays(value, days) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function openDatabase(databasePath = process.env.DATABASE_PATH ?? resolve('data/planner.sqlite')) {
  const absolutePath = resolve(databasePath);
  mkdirSync(dirname(absolutePath), { recursive: true });

  const db = new Database(absolutePath);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(schema);
  const userColumns = db.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some((column) => column.name === 'email')) {
    db.exec('ALTER TABLE users ADD COLUMN email TEXT');
  }
  if (!userColumns.some((column) => column.name === 'password_hash')) {
    db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email
    ON users(email)
    WHERE email IS NOT NULL
  `);
  db.exec(`
    INSERT OR IGNORE INTO project_assignments (user_id, project_id)
    SELECT DISTINCT user_id, project_id FROM allocations
  `);
  const markSeedHoliday = db.prepare(`
    UPDATE holidays_hk SET source = 'demo'
    WHERE holiday_date = ? AND name = ? AND source = 'manual'
  `);
  seedHolidays.forEach((holiday) => markSeedHoliday.run(holiday.date, holiday.name));
  seedDatabase(db);
  return db;
}

function seedDatabase(db) {
  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (userCount > 0) return;

  db.transaction(() => {
    const insertUser = db.prepare(`
      INSERT INTO users (id, name, job_title, role, avatar, color)
      VALUES (@id, @name, @jobTitle, @role, @avatar, @color)
    `);
    const insertProject = db.prepare(`
      INSERT INTO projects (id, code, name, tag)
      VALUES (@id, @code, @name, @tag)
    `);
    const insertHoliday = db.prepare(`
      INSERT INTO holidays_hk
        (holiday_date, name, standard_hours, icon, is_optional, enabled, source)
      VALUES
        (@date, @name, @standardHours, @icon, @isOptional, @enabled, 'demo')
    `);
    const insertAssignment = db.prepare(`
      INSERT INTO project_assignments (user_id, project_id)
      VALUES (?, ?)
    `);
    const insertAllocation = db.prepare(`
      INSERT INTO allocations (id, user_id, project_id, week_start_date, planned_hours)
      VALUES (@id, @userId, @projectId, @weekStartDate, @plannedHours)
    `);

    seedUsers.forEach((user) => insertUser.run(user));
    seedProjects.forEach((project) => insertProject.run(project));
    seedHolidays.forEach((holiday) =>
      insertHoliday.run({
        ...holiday,
        isOptional: Number(holiday.isOptional),
        enabled: Number(holiday.enabled),
      })
    );
    seedAllocations.forEach((allocation) => {
      insertAssignment.run(allocation.userId, allocation.projectId);
      Object.entries(allocation.hours).forEach(([weekStartDate, plannedHours]) => {
        if (plannedHours === 0) return;
        insertAllocation.run({
          id: `${allocation.id}-${weekStartDate}`,
          userId: allocation.userId,
          projectId: allocation.projectId,
          weekStartDate,
          plannedHours,
        });
      });
    });

    db.prepare(`
      INSERT INTO app_meta (key, value) VALUES ('schema_version', '1')
    `).run();
  }).immediate();
}

export function getBootstrap(db) {
  const users = db.prepare(`
    SELECT id, name, email, job_title AS role, role AS accessRole, avatar, color
    FROM users
    WHERE is_active = 1
    ORDER BY name
  `).all();
  const projects = db.prepare(`
    SELECT id, code, name, tag, status
    FROM projects
    WHERE status = 'active'
    ORDER BY created_at, name
  `).all();
  const holidays = db.prepare(`
    SELECT holiday_date AS date, name, standard_hours, icon,
      is_optional AS isOptional, enabled, source
    FROM holidays_hk
    ORDER BY holiday_date
  `).all().map((holiday) => ({
    ...holiday,
    isOptional: Boolean(holiday.isOptional),
    enabled: Boolean(holiday.enabled),
  }));
  const assignmentRows = db.prepare(`
    SELECT pa.user_id AS userId, pa.project_id AS projectId
    FROM project_assignments pa
    JOIN users u ON u.id = pa.user_id AND u.is_active = 1
    JOIN projects p ON p.id = pa.project_id AND p.status = 'active'
    ORDER BY pa.user_id, pa.project_id
  `).all();
  const allocationMap = new Map(assignmentRows.map((assignment) => {
    const key = `${assignment.userId}:${assignment.projectId}`;
    return [key, { id: key, userId: assignment.userId, projectId: assignment.projectId, hours: {} }];
  }));
  const allocationRows = db.prepare(`
    SELECT id, user_id AS userId, project_id AS projectId, week_start_date, planned_hours
    FROM allocations
    ORDER BY user_id, project_id, week_start_date
  `).all();
  allocationRows.forEach((record) => {
    const key = `${record.userId}:${record.projectId}`;
    let allocation = allocationMap.get(key);
    if (!allocation) {
      allocation = { id: key, userId: record.userId, projectId: record.projectId, hours: {} };
      allocationMap.set(key, allocation);
    }
    allocation.hours[record.week_start_date] = Number(record.planned_hours);
  });
  const allocations = [...allocationMap.values()];

  return { users, projects, holidays, allocations };
}

export function getWeekCapacity(db, weekStartDate) {
  const holidayRows = db.prepare(`
    SELECT holiday_date, name, standard_hours, icon
    FROM holidays_hk
    WHERE enabled = 1 AND holiday_date BETWEEN ? AND ?
  `).all(weekStartDate, addDays(weekStartDate, 4));
  const holidaysByDate = new Map(holidayRows.map((holiday) => [holiday.holiday_date, holiday]));
  const weekHolidays = [];
  let maxHours = 0;

  for (let day = 0; day < 5; day += 1) {
    const date = addDays(weekStartDate, day);
    const holiday = holidaysByDate.get(date);
    if (holiday) {
      maxHours += Number(holiday.standard_hours);
      weekHolidays.push({
        date,
        name: holiday.name,
        hours: Number(holiday.standard_hours),
        icon: holiday.icon,
      });
    } else {
      const month = Number(date.slice(5, 7));
      maxHours += month >= 11 || month <= 4 ? 12 : 8;
    }
  }

  return { maxHours, holidays: weekHolidays };
}
