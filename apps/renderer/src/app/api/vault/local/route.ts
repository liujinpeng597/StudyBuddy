import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { syncVaults, vaultIdentity, withUserTransaction, type LocalVault } from "@studybuddy/db";
import { watch, type FSWatcher } from "node:fs";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

// The renderer only needs an invalidation signal. Paths stay on the desktop service.
export async function GET(request: Request) {
  try {
    const user = await requireApiUser();
    if (!process.env.KVALI_FOLDER_KEY) return jsonError("请使用桌面端", 403);
    const roots = await withUserTransaction(
      user.id,
      async (client) =>
        (await client.query<LocalVault>("SELECT * FROM local_vaults WHERE user_id=$1", [user.id]))
          .rows,
    );
    const watchers: FSWatcher[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      request.signal.removeEventListener("abort", stop);
    };
    const stream = new ReadableStream({
      async start(controller) {
        request.signal.addEventListener("abort", stop, { once: true });
        const change = () => {
          if (stopped) return;
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (!stopped) controller.enqueue(new TextEncoder().encode("data: changed\n\n"));
          }, 600);
        };
        for (const root of roots) {
          try {
            if ((await vaultIdentity(root.root)) !== root.vault_id) continue;
            if (stopped || request.signal.aborted) return;
            const watcher = watch(root.root, { recursive: true }, (_, file) => {
              if (!file || !file.split(/[\\/]/).some((part) => part.startsWith("."))) change();
            });
            watcher.on("error", () => {
              if (!stopped) {
                stop();
                controller.close();
              }
            });
            watchers.push(watcher);
          } catch {
            continue;
          }
        }
        if (stopped) return;
        controller.enqueue(new TextEncoder().encode("retry: 10000\n\n"));
        if (!watchers.length) {
          stop();
          controller.close();
        }
      },
      cancel: stop,
    });
    return new Response(stream, {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

const grant = z.object({
  root: z.string().min(1),
  expires: z.number().int(),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const key = process.env.KVALI_FOLDER_KEY;
    if (!key) return jsonError("请在桌面端打开知识文件夹", 403);
    const body = await request.json();
    if (body.action === "refresh") return Response.json(await syncVaults(user.id));
    const selection = grant.safeParse(body);
    if (!selection.success) return jsonError("请选择知识文件夹", 400);
    const { root, expires, signature } = selection.data;
    const expected = createHmac("sha256", Buffer.from(key, "hex"))
      .update(JSON.stringify([user.id, root, expires]))
      .digest();
    if (expires < Date.now() || !timingSafeEqual(expected, Buffer.from(signature, "hex")))
      return jsonError("请重新选择知识文件夹", 403);
    return Response.json(await syncVaults(user.id, root));
  } catch (error) {
    if (error instanceof Error && "code" in error)
      return jsonError("知识文件夹无法同步，请检查目录、权限和文件名冲突", 409);
    return errorResponse(error);
  }
}
