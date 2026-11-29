import { resolve } from 'node:path';
import { createApp } from './app.js';
import { openDatabase } from './database.js';

const databasePath = resolve(process.env.DATABASE_PATH ?? 'data/planner.sqlite');
const db = openDatabase(databasePath);
const app = createApp(db, { serveClient: true });
const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, '127.0.0.1', () => {
  console.log(`HK Resource Planner API ready at http://127.0.0.1:${port}`);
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
