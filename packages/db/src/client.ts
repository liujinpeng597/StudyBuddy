import pg from "pg";
import { getServerEnv } from "@studybuddy/core";

const { Pool } = pg;

type GlobalWithPool = typeof globalThis & {
  __studybuddyPool?: pg.Pool;
};

export function getPool(): pg.Pool {
  const globalPool = globalThis as GlobalWithPool;
  if (!globalPool.__studybuddyPool) {
    globalPool.__studybuddyPool = new Pool({
      connectionString: getServerEnv().DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 30_000
    });
    // pg evicts failed idle clients before emitting this event.
    globalPool.__studybuddyPool.on("error", (error) => {
      console.error("Idle database connection closed", error.name);
    });
  }
  return globalPool.__studybuddyPool;
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  values: unknown[] = []
): Promise<pg.QueryResult<T>> {
  return getPool().query<T>(sql, values);
}

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Never reuse a connection with unknown transaction state or mask the original error.
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function withUserTransaction<T>(
  userId: string,
  fn: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    return fn(client);
  });
}

export async function closePool(): Promise<void> {
  const globalPool = globalThis as GlobalWithPool;
  if (globalPool.__studybuddyPool) {
    await globalPool.__studybuddyPool.end();
    delete globalPool.__studybuddyPool;
  }
}
