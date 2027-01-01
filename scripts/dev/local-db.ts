import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { databaseServer } from "./database-server";

export async function openLocalDb(dataDir: string) {
  const db = new PGlite(dataDir, {
    extensions: { pgcrypto, pg_trgm },
  });
  await db.waitReady;
  await db.exec(`
  CREATE EXTENSION IF NOT EXISTS pgcrypto;
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
`);

  const server = databaseServer(db);
  return { db, server };
}
