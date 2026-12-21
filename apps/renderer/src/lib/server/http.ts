import { NextResponse } from "next/server";
import { getServerEnv } from "@studybuddy/core";
import { createLogger } from "@studybuddy/logger";

const log = createLogger("web");

export function jsonError(message: string, status = 400, code?: string) {
  return NextResponse.json({ error: message, code }, { status });
}

export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (!origin) return;
  const env = getServerEnv();
  if (origin === env.APP_URL) return;
  if (env.NODE_ENV !== "production") {
    const actual = new URL(origin);
    const configured = new URL(env.APP_URL);
    const localHosts = new Set(["localhost", "127.0.0.1"]);
    if (
      actual.protocol === configured.protocol &&
      actual.port === configured.port &&
      localHosts.has(actual.hostname) &&
      localHosts.has(configured.hostname)
    ) {
      return;
    }
  }
  throw new Error("请求来源不受信任");
}

export function errorResponse(error: unknown, fallback = "请求处理失败") {
  const message = error instanceof Error ? error.message : fallback;
  if (message.startsWith("文件已被外部修改") || message.startsWith("笔记已更新，请复制草稿")) {
    return jsonError(message, 409, "NOTE_CONFLICT");
  }
  if (error instanceof Error && error.message === "UNAUTHORIZED") {
    return jsonError("无法访问本地工作区", 401, "UNAUTHORIZED");
  }
  if (message.includes("过于频繁")) {
    log.warn("api.request.rate_limited", { message });
    return jsonError(message, 429, "RATE_LIMITED");
  }
  log.error("api.request.failed", { error, fallback });
  return jsonError(message, 500, "INTERNAL_ERROR");
}
