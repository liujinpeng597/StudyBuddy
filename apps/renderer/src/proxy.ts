import { NextResponse, type NextRequest } from "next/server";

export function proxy(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (
    origin &&
    request.nextUrl.pathname.startsWith("/api/") &&
    !["GET", "HEAD"].includes(request.method) &&
    process.env.NODE_ENV === "production" &&
    origin !== process.env.APP_URL
  ) {
    return new NextResponse(null, { status: 403 });
  }
  const token = process.env.KVALI_SESSION;
  if (
    !token ||
    request.headers.get("x-kvali-session") !== token ||
    request.headers.get("host") !== new URL(process.env.APP_URL!).host
  ) {
    return new NextResponse(null, { status: 403 });
  }
  const headers = new Headers(request.headers);
  headers.delete("x-kvali-session");
  return NextResponse.next({ request: { headers } });
}
