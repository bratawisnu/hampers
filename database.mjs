import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const remoteUrl = process.env.TURSO_DATABASE_URL;
const localPath = process.env.DB_PATH || 'data/hampers.sqlite';

export const hosted = process.env.VERCEL === '1';
if ((hosted || remoteUrl) && (!remoteUrl || !process.env.TURSO_AUTH_TOKEN)) {
  throw new Error('TURSO_DATABASE_URL dan TURSO_AUTH_TOKEN diperlukan untuk penyimpanan cloud.');
}

function localQueries(connection) {
  return {
    exec: sql => connection.exec(sql),
    all: (sql, ...args) => connection.prepare(sql).all(...args),
    get: (sql, ...args) => connection.prepare(sql).get(...args),
    run: (sql, ...args) => connection.prepare(sql).run(...args)
  };
}

async function openDatabase() {
  if (remoteUrl) {
    const { openTurso } = await import('./turso.mjs');
    return openTurso(remoteUrl, process.env.TURSO_AUTH_TOKEN);
  }

  const { DatabaseSync } = await import('node:sqlite');
  mkdirSync(dirname(localPath), { recursive: true });
  const connection = new DatabaseSync(localPath);
  connection.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  let tail = Promise.resolve();
  const queries = localQueries(connection);
  return {
    ...queries,
    transaction(action) {
      const pending = tail.then(async () => {
        const tx = new DatabaseSync(localPath);
        try {
          tx.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;');
          const result = await action(localQueries(tx));
          tx.exec('COMMIT');
          return result;
        } finally {
          tx.close();
        }
      });
      tail = pending.catch(() => {});
      return pending;
    }
  };
}

export const db = await openDatabase();
