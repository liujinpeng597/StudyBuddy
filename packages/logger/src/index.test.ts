import { describe, expect, test } from "vitest";
import { createLogger } from "./index";

describe("logger", () => {
  test("filters by level and writes structured JSON", () => {
    const lines: string[] = [];
    const log = createLogger("web", {
      level: "info",
      format: "json",
      sink: (_record, line) => lines.push(line)
    });

    log.debug("ignored", { detail: true });
    log.info("request.completed", { status: 200 });
    log.error("request.failed", { status: 500 });

    expect(lines).toHaveLength(2);
    const info = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(info).toMatchObject({
      level: "info",
      service: "web",
      message: "request.completed",
      status: 200
    });
    expect(typeof info.time).toBe("string");
  });

  test("redacts secrets and serializes nested errors", () => {
    const lines: string[] = [];
    const log = createLogger("ai", {
      level: "debug",
      format: "json",
      sink: (_record, line) => lines.push(line)
    });
    log.error("provider.failed", {
      apiKey: "secret",
      authorization: "Bearer secret",
      nested: { password: "secret", safe: "ok" },
      error: new Error("provider failed")
    });

    const record = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(record.apiKey).toBe("[REDACTED]");
    expect(record.authorization).toBe("[REDACTED]");
    expect(record.nested).toEqual({ password: "[REDACTED]", safe: "ok" });
    expect(record.error).toMatchObject({
      name: "Error",
      message: "provider failed"
    });
  });

  test("inherits context in child loggers", () => {
    const records: Array<Record<string, unknown>> = [];
    const log = createLogger("worker", {
      level: "info",
      format: "json",
      sink: (record) => records.push(record)
    });
    log.child({ jobId: "job-1" }).info("job.completed", { notes: 2 });

    expect(records[0]).toMatchObject({
      service: "worker",
      jobId: "job-1",
      message: "job.completed",
      notes: 2
    });
  });
});
