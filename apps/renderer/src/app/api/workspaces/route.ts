import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  withTransaction,
  syncVaultsInTransaction,
  validPart,
  vaultIdentity,
  type LocalVault,
} from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { verifyFolder } from "@/lib/server/folder-grant";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

type Client = Parameters<Parameters<typeof withTransaction>[0]>[0];

async function list(client: Client, lock = false) {
  const { rows } = await client.query<{
    id: string;
    workspace_active: boolean;
    workspace_hidden: boolean;
  }>(
    "SELECT id, workspace_active, workspace_hidden FROM users ORDER BY created_at,id" +
      (lock ? " FOR UPDATE" : ""),
  );
  const items = [];
  for (const row of rows) {
    await client.query("SELECT set_config('app.user_id',$1,true)", [row.id]);
    const { rows: roots } = await client.query<LocalVault>(
      "SELECT * FROM local_vaults WHERE user_id=$1",
      [row.id],
    );
    items.push({ id: row.id, active: row.workspace_active, hidden: row.workspace_hidden, roots });
  }
  return items;
}

export async function GET() {
  try {
    await requireApiUser();
    const items = await withTransaction((client) => list(client));
    return Response.json(
      items
        .filter((item) => !item.hidden)
        .map(({ id, active, roots }) => ({
          id,
          active,
          root: roots.length === 1 ? roots[0]!.root : "",
          name:
            roots.length === 1
              ? path.basename(roots[0]!.root)
              : roots.length
                ? "原有工作区"
                : "本地工作区",
        })),
    );
  } catch (error) {
    return errorResponse(error);
  }
}

function inside(a: string, b: string) {
  return (a.toLowerCase() + path.sep).startsWith(b.toLowerCase() + path.sep);
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const body = await request.json();
    const key = process.env.KVALI_FOLDER_KEY;
    if (!key || body.current !== user.id) return jsonError("工作区已变更，请刷新", 409);
    const selected = body.action === "open" ? verifyFolder(body, user.id, key) : "";
    if (typeof selected !== "string") return selected;
    return await withTransaction(async (client) => {
      const items = await list(client, true);
      if (!items.some((i) => i.active && i.id === user.id)) return jsonError("请刷新工作区", 409);
      const target = items.find((i) => i.id === body.id && !i.hidden);
      if (body.action === "hide" && target && !target.active && target.roots.length === 1) {
        await client.query("UPDATE users SET workspace_hidden=true WHERE id=$1", [target.id]);
        return Response.json({ ok: true });
      }
      let id: string;
      if (selected) {
        let root = await realpath(selected);
        if (body.name !== undefined) {
          if (typeof body.name !== "string" || !validPart(body.name))
            return jsonError("知识库名称无效");
          root = path.join(root, body.name);
        }
        if (!validPart(path.basename(root))) return jsonError("请选择普通文件夹");
        const roots = items.flatMap((i) => i.roots.map((v) => ({ ...v, id: i.id })));
        const same = roots.find((v) => v.root.toLowerCase() === root.toLowerCase());
        if (same && body.name) return jsonError("此知识库已存在");
        if (!same && roots.some((v) => inside(root, v.root) || inside(v.root, root)))
          return jsonError("知识库不能互相嵌套");
        if (body.name) await mkdir(root);
        const identity = await vaultIdentity(root, !same);
        if (same && same.vault_id !== identity) return jsonError("知识库标识已变化，请检查文件夹");
        const existing = roots.find((v) => v.vault_id === identity);
        id = existing?.id ?? randomUUID();
        if (!existing)
          await client.query("INSERT INTO users(id,email,password_hash) VALUES($1,$2,'!')", [
            id,
            "workspace-" + id + "@kvali.invalid",
          ]);
        if (!same) {
          await client.query("SELECT set_config('app.user_id',$1,true)", [id]);
          const result = await syncVaultsInTransaction(client, id, root);
          if (result.offline) throw Error("offline");
        }
      } else if (body.action === "switch" && target) {
        id = target.id;
      } else return jsonError("请选择知识库");
      await client.query("UPDATE users SET workspace_active=false WHERE workspace_active");
      await client.query(
        "UPDATE users SET workspace_active=true,workspace_hidden=false WHERE id=$1",
        [id],
      );
      return Response.json({ id });
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "EEXIST")
      return jsonError("文件夹已存在，请直接打开");
    return jsonError("无法打开，请检查目录权限、知识库标识或是否已在其他位置绑定", 409);
  }
}
