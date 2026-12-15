import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/server/auth";
import { errorResponse, jsonError } from "@/lib/server/http";
import { getTodayOverview } from "@/lib/server/today";

export async function GET(request: Request) {
  try {
    const user = await requireApiUser();
    const zone = new URL(request.url).searchParams.get("timeZone") || "Asia/Shanghai";
    let timeZone: string;
    try {
      timeZone = new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
    } catch {
      return jsonError("时区无效");
    }
    return NextResponse.json(await getTodayOverview(user.id, timeZone), {
      headers: { "Cache-Control": "private, no-store" }
    });
  } catch (error) {
    return errorResponse(error);
  }
}
