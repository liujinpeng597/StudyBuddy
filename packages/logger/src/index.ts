import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
export type LogFormat = "json" | "pretty";
export type LogContext = Record<string, unknown>;

export type LogRecord = {
  time: string;
  level: Exclude<LogLevel, "silent">;
  service: string;
  message: string;
  [key: string]: unknown;
};

export type LogSink = (record: LogRecord, line: string) => void;

export type LoggerOptions = {
  context?: LogContext;
  level?: LogLevel;
  format?: LogFormat;
  file?: string;
  sink?: LogSink;
};

export type Logger = {
  debug: (message: string, context?: LogContext) => void;
  info: (message: string, context?: LogContext) => void;
  warn: (message: string, context?: LogContext) => void;
  error: (message: string, context?: LogContext) => void;
  child: (context: LogContext) => Logger;
};

const LEVEL_WEIGHT: Record<Exclude<LogLevel, "silent">, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3
};
const REDACTED = "[REDACTED]";
const SENSITIVE_KEY = /(authorization|api[-_]?key|password|passwd|secret|token|cookie|session)/i;

export function createLogger(service: string, options: LoggerOptions = {}): Logger {
  const baseContext = options.context ?? {};
  const configuredLevel = resolveLevel(options.level);
  const format = resolveFormat(options.format);
  const file = resolveLogFile(options.file);

  function write(level: Exclude<LogLevel, "silent">, message: string, context?: LogContext) {
    if (!shouldLog(level, configuredLevel)) return;
    const record: LogRecord = {
      time: new Date().toISOString(),
      level,
      service,
      message,
      ...sanitizeContext({ ...baseContext, ...context })
    };
    const line = format === "json" ? JSON.stringify(record) : formatPretty(record);

    if (options.sink) {
      options.sink(record, line);
      return;
    }

    const stream = level === "warn" || level === "error" ? process.stderr : process.stdout;
    stream.write(`${line}\n`);
    if (file) appendToFile(file, `${line}\n`);
  }

  return {
    debug: (message, context) => write("debug", message, context),
    info: (message, context) => write("info", message, context),
    warn: (message, context) => write("warn", message, context),
    error: (message, context) => write("error", message, context),
    child: (context) =>
      createLogger(service, {
        ...options,
        context: { ...baseContext, ...context }
      })
  };
}

function resolveLevel(override?: LogLevel): LogLevel {
  if (override) return override;
  const raw = (process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"))
    .trim()
    .toLocaleLowerCase();
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error" || raw === "silent") {
    return raw;
  }
  return "info";
}

function resolveFormat(override?: LogFormat): LogFormat {
  if (override) return override;
  const raw = process.env.LOG_FORMAT?.trim().toLocaleLowerCase();
  if (raw === "json" || raw === "pretty") return raw;
  return process.env.NODE_ENV === "production" ? "json" : "pretty";
}

function resolveLogFile(override?: string): string | undefined {
  if (override !== undefined) return override || undefined;
  if (process.env.LOG_FILE !== undefined) return process.env.LOG_FILE || undefined;
  if (process.env.NODE_ENV === "development") return ".runtime/logs/kvali.log";
  return undefined;
}

function shouldLog(level: Exclude<LogLevel, "silent">, configured: LogLevel): boolean {
  if (configured === "silent") return false;
  return LEVEL_WEIGHT[level] >= LEVEL_WEIGHT[configured];
}

function sanitizeContext(context: LogContext): LogContext {
  const seen = new WeakSet<object>();
  const output: LogContext = {};
  for (const [key, value] of Object.entries(context)) {
    output[key] = SENSITIVE_KEY.test(key) ? REDACTED : sanitizeValue(value, seen, 0);
  }
  return output;
}

function sanitizeValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      stack: value.stack,
      ...(value.cause !== undefined
        ? { cause: sanitizeValue(value.cause, seen, depth + 1) }
        : {})
    };
  }
  if (value === null || typeof value !== "object") {
    return typeof value === "string" && value.length > 4000
      ? `${value.slice(0, 4000)}…`
      : value;
  }
  if (depth >= 6) return "[MaxDepth]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, seen, depth + 1));
  }
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    output[key] = SENSITIVE_KEY.test(key) ? REDACTED : sanitizeValue(item, seen, depth + 1);
  }
  return output;
}

function formatPretty(record: LogRecord): string {
  const { time, level, service, message, ...rest } = record;
  const details = Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : "";
  return `${time} ${level.toUpperCase().padEnd(5)} [${service}] ${message}${details}`;
}

function appendToFile(file: string, line: string) {
  try {
    const target = path.resolve(file);
    mkdirSync(path.dirname(target), { recursive: true });
    appendFileSync(target, line, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`[logger] failed to write ${file}: ${message}\n`);
  }
}
