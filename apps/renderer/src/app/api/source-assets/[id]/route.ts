import { NextResponse } from "next/server";
import { query } from "@studybuddy/db";
import { getSource } from "@studybuddy/storage";
import { requireApiUser } from "@/lib/server/auth";
import { errorResponse, jsonError } from "@/lib/server/http";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireApiUser();
    const { id } = await context.params;
    const result = await query<{ storage_path: string; mime_type: string; file_name: string }>(
      "SELECT storage_path, mime_type, file_name FROM source_assets WHERE id = $1 AND user_id = $2",
      [id, user.id]
    );
    const asset = result.rows[0];
    if (!asset) return jsonError("来源不存在", 404);
    const body = await getSource(asset.storage_path);
    // Only validated raster formats are served as images; every other asset
    // (including Markdown) is plain text. The stored type may predate the
    // upload-time normalization, so do not trust it for non-image files.
    const isImage = ["image/png", "image/jpeg", "image/webp"].includes(asset.mime_type);
    const safeName = asset.file_name.replace(/["\\\r\n]/g, "_");
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": isImage ? asset.mime_type : "text/plain; charset=utf-8",
        "Content-Disposition": `inline; filename="${encodeURIComponent(safeName)}"`,
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=60"
      }
    });
  } catch (error) {
    return errorResponse(error);
  }
}
