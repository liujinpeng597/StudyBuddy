import { NextResponse } from "next/server";
import { clearSessionCookie } from "@/lib/server/auth";
import { assertSameOrigin } from "@/lib/server/http";

export async function POST(request: Request) {
  assertSameOrigin(request);
  await clearSessionCookie();
  return NextResponse.json({ ok: true });
}
