import { resolve } from 'node:path';
import { createApp } from './app.js';
import { openDatabase } from './database.js';

const databasePath = resolve(process.env.DATABASE_PATH ?? 'data/planner.sqlite');
const db = openDatabase(databasePath);
const app = createApp(db, { serveClient: true });
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const server = app.listen(port, host, () => {
  console.log(`HK Resource Planner API ready at http://${host}:${port}`);
  console.log(`SQLite database: ${databasePath}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
