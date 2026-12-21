import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/server/auth";
import { getLatestJob } from "@/lib/server/imports";
import { errorResponse } from "@/lib/server/http";

export async function GET() {
  try {
    const user = await requireApiUser();
    return NextResponse.json(await getLatestJob(user.id));
  } catch (error) {
    return errorResponse(error);
  }
}
