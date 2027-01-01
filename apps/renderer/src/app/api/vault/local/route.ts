import { verifyFolder } from "@/lib/server/folder-grant";
import { syncVaults, vaultIdentity, withUserTransaction, type LocalVault } from "@studybuddy/db";
import { takeChanges, watchVault } from "@/lib/server/vault-watch";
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
    const watchers: { close(): void }[] = [];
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
          if (timer) return;
          timer = setTimeout(() => {
            timer = undefined;
            if (!stopped) controller.enqueue(new TextEncoder().encode("data: changed\n\n"));
          }, 100);
        };
        for (const root of roots) {
          try {
            if ((await vaultIdentity(root.root)) !== root.vault_id) continue;
            if (stopped || request.signal.aborted) return;
            const watcher = watchVault(user.id, root, change, () => {
              if (!stopped) {
                stop();
                controller.close();
              }
            });
            if (stopped) return watcher.close();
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

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const key = process.env.KVALI_FOLDER_KEY;
    if (!key) return jsonError("请在桌面端打开知识文件夹", 403);
    const body = await request.json();
    if (body.action === "changes") {
      const batch = takeChanges(user.id);
      try {
        return Response.json(await syncVaults(user.id, undefined, batch));
      } catch (error) {
        if (!batch) throw error;
        return Response.json(await syncVaults(user.id));
      }
    }
    if (body.action === "refresh") return Response.json(await syncVaults(user.id));
    const root = verifyFolder(body, user.id, key);
    if (typeof root !== 'string') return root;
    return Response.json(await syncVaults(user.id, root));
  } catch (error) {
    if (error instanceof Error && "code" in error)
      return jsonError("知识文件夹无法同步，请检查目录、权限和文件名冲突", 409);
    return errorResponse(error);
  }
}
