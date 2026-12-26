import { cardTemplateSchema, defaultCardTemplate } from "@studybuddy/core";
import { getCardTemplate, query } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

export async function GET() {
  try {
    const { id } = await requireApiUser();
    const saved = await getCardTemplate(id);
    return Response.json({ template: saved ?? defaultCardTemplate, defaultTemplate: defaultCardTemplate });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    assertSameOrigin(request);
    const { id } = await requireApiUser();
    const body = await request.json().catch(() => null);
    const template = cardTemplateSchema.safeParse(body?.template);
    if (!template.success) return jsonError(template.error.issues[0]?.message ?? "模板格式无效");
    await query(
      `INSERT INTO user_preferences(user_id, card_template) VALUES($1, $2)
       ON CONFLICT(user_id) DO UPDATE SET card_template=excluded.card_template, updated_at=now()`,
      [id, template.data === defaultCardTemplate ? null : template.data]
    );
    return Response.json({ template: template.data });
  } catch (error) {
    return errorResponse(error);
  }
}
