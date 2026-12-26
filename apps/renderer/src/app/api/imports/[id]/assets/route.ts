import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/server/auth";
import { readUploadForm, uploadImportAsset } from "@/lib/server/imports";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const { id } = await context.params;
    const form = await readUploadForm(request);
    const file = form.get("file");
    if (!(file instanceof File)) throw new Error("缺少上传文件");
    const relativePath = typeof form.get("path") === "string" ? String(form.get("path")) : null;
    const asset = await uploadImportAsset(user.id, id, file, relativePath);
    return NextResponse.json({ asset }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && error.message === "上传内容过大")
      return jsonError(error.message, 413);
    return errorResponse(error);
  }
}
