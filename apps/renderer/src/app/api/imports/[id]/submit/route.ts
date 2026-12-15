import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/server/auth";
import { submitImportJob } from "@/lib/server/imports";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const { id } = await context.params;
    const result = await submitImportJob(user.id, id);
    if (process.env.KVALI_DESKTOP && process.connected) process.send?.("import-queued");
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
