import { connection } from "next/server";
import { query } from "@studybuddy/db";

export type SessionUser = { id: string };

// The desktop proxy authenticates the app. Keep the original owner ID for all
// existing notes, study history and encrypted model settings.
export async function requireUser(): Promise<SessionUser> {
  await connection();
  const owners = await query<SessionUser>("SELECT id FROM users LIMIT 2");
  if (owners.rows.length > 1) throw new Error("检测到多个本地工作区，无法自动选择");
  if (owners.rows[0]) return owners.rows[0];

  // Legacy schema requires both fields. Concurrent first requests share one row.
  const created = await query<SessionUser>(
    "INSERT INTO users (email, password_hash) VALUES ('local@kvali.invalid', '!') " +
    "ON CONFLICT (email) DO UPDATE SET email = excluded.email RETURNING id"
  );
  return created.rows[0]!;
}

export const requireApiUser = requireUser;
