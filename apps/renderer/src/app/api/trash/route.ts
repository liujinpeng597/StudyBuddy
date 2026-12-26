import { z } from "zod";
import { changeTrash, listTrash, syncVaults, withUserTransaction } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

export async function GET() {
  try {
    const { id } = await requireApiUser();
    const { entries, offline } = await withUserTransaction(id, (client) => listTrash(client, id));
    return Response.json({
      offline,
      entries: entries.map(({ key, relative, folder, deleted, legacy }) => ({
        key,
        relative,
        folder,
        deleted,
        legacy,
      })),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

const schema = z.object({
  action: z.enum(["restore", "purge"]),
  keys: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1),
});

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const { id } = await requireApiUser();
    const parsed = schema.safeParse(await request.json());
    if (!parsed.success) return jsonError("回收站参数无效");
    const { action, keys } = parsed.data;
    const restore = action === "restore";
    if (restore && keys.length !== 1) return jsonError("请选择一项还原");
    const result = await withUserTransaction(id, async (client) => {
      const { entries } = await listTrash(client, id);
      const selected = new Set(keys);
      const items = entries.filter((e) => selected.has(e.key));
      if (items.length !== keys.length) return { stale: true };
      for (const item of items) await changeTrash(client, id, item, restore);
      return { disk: !!items[0]?.disk };
    });
    if (result.stale) return jsonError("条目已变化，请刷新回收站", 409);
    if (restore && result.disk) await syncVaults(id);
    return Response.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
