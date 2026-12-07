import { Readable } from 'node:stream';
import { DurableObject } from 'cloudflare:workers';
import { createApp, initializeDatabase } from './app.mjs';

export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    const db = {
      exec: statement => sql.exec(statement).toArray(),
      all: (statement, ...args) => sql.exec(statement, ...args).toArray(),
      get: (statement, ...args) => sql.exec(statement, ...args).toArray()[0],
      run(statement, ...args) {
        const result = sql.exec(statement, ...args);
        result.toArray();
        return {
          changes: result.rowsWritten,
          lastInsertRowid: statement.startsWith('INSERT INTO packages')
            ? sql.exec('SELECT last_insert_rowid() AS id').one().id
            : undefined
        };
      },
      transaction: action => ctx.storage.transaction(() => action(db))
    };
    this.app = createApp({
      db,
      username: env.OWNER_USERNAME || 'hampers',
      password: env.OWNER_PASSWORD,
      hosted: true,
      clientAddressHeader: 'cf-connecting-ip'
    });
    this.ready = ctx.blockConcurrencyWhile(() => initializeDatabase(db));
  }

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    const req = Object.assign(request.body ? Readable.fromWeb(request.body) : Readable.from([]), {
      url: url.pathname + url.search,
      method: request.method,
      headers: Object.fromEntries(request.headers)
    });
    const headers = new Headers();
    let status = 200;
    let response;
    const res = {
      setHeader: (key, value) => headers.set(key, value),
      writeHead(code, values) {
        status = code;
        for (const [key, value] of Object.entries(values)) headers.set(key, value);
      },
      end(body) { response = new Response(body ?? null, { status, headers }); }
    };
    await this.app(req, res);
    return response;
  }
}

export default {
  fetch(request, env) {
    if (!env.OWNER_PASSWORD) {
      return new Response('Konfigurasi produksi belum lengkap.', { status: 503 });
    }
    return env.STORE.getByName('pesan-hampers').fetch(request);
  }
};
