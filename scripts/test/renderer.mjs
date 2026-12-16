import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openLocalDb } from "../dev/local-db.ts";
import { migrate } from "../../packages/db/src/migrate.ts";

// Run UI tests on the internal renderer with disposable storage, never the installed app.
const { db, server } = await openLocalDb("memory://");
server.listen(0, "127.0.0.1");
await once(server, "listening");
const uploads = mkdtempSync(path.join(tmpdir(), "kvali-e2e-"));
const env = {
  ...process.env,
  NODE_ENV: "test",
  APP_URL: "http://127.0.0.1:37625",
  PORT: "37625",
  DATABASE_URL: "postgresql://postgres@127.0.0.1:" + server.address().port + "/postgres",
  WORKER_HEALTH_URL: "http://127.0.0.1:0/health",
  LOCAL_STORAGE_PATH: uploads,
  STORAGE_DRIVER: "local",
  STUDYBUDDY_TEST_MODE: "true",
  LOG_LEVEL: "silent",
  KVALI_SESSION: randomBytes(32).toString("hex"),
  KVALI_FOLDER_KEY: randomBytes(32).toString("hex"),
  SECRET_BOX_ACTIVE_KEY_ID: "test",
  SECRET_BOX_KEYS_JSON: JSON.stringify({ test: randomBytes(32).toString("base64") }),
  NEXT_TELEMETRY_DISABLED: "1",
};
const services = [];
try {
  await migrate(env.DATABASE_URL);
  services.push(fork("apps/worker/src/index.ts", { env }));
  const renderer = fork("scripts/dev/renderer.mjs", { env: { ...env, NODE_ENV: "development" } });
  services.push(renderer);
  await once(renderer, "message", { signal: AbortSignal.timeout(90000) });
  const tests = fork("node_modules/@playwright/test/cli.js", ["test", ...process.argv.slice(2)], {
    env,
    execArgv: [],
  });
  process.exitCode = (await once(tests, "exit"))[0] ?? 1;
} finally {
  await Promise.all(
    services.map(async (service) => {
      if (service.exitCode !== null || service.signalCode !== null) return;
      const exit = once(service, "exit");
      service.kill();
      await exit;
    }),
  );
  server.close();
  await db.close();
  rmSync(uploads, { recursive: true, force: true, maxRetries: 3 });
}
