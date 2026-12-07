import { createClient } from '@libsql/client/web';

function remoteQueries(connection) {
  const execute = (sql, args) => connection.execute({ sql, args });
  return {
    exec: sql => connection.executeMultiple(sql),
    all: async (sql, ...args) => (await execute(sql, args)).rows,
    get: async (sql, ...args) => (await execute(sql, args)).rows[0],
    run: async (sql, ...args) => {
      const result = await execute(sql, args);
      return { changes: result.rowsAffected, lastInsertRowid: result.lastInsertRowid };
    }
  };
}

export function openTurso(url, authToken) {
  const client = createClient({ url, authToken });
  return {
    ...remoteQueries(client),
    close: () => client.close(),
    async transaction(action) {
      const tx = await client.transaction('write');
      try {
        const result = await action(remoteQueries(tx));
        await tx.commit();
        return result;
      } catch (error) {
        if (!tx.closed) await tx.rollback();
        throw error;
      } finally {
        tx.close();
      }
    }
  };
}
