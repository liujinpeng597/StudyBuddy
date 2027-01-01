import path from "node:path";
import type {
  KnowledgeTreeNode,
  KnowledgeTreePayload
} from "@studybuddy/core";
import { query } from "@studybuddy/db";
import { treePlan } from "./tree-plan";

type VaultNoteRow = {
  id: string;
  relative_path: string;
  title: string;
  changed: boolean;
};

type VaultFolder = {
  id: string;
  name: string;
  path: string;
  folders: Map<string, VaultFolder>;
  notes: KnowledgeTreeNode[];
};

export async function getKnowledgeTree(userId: string): Promise<KnowledgeTreePayload> {
  const [notes, folders, vaults] = await Promise.all([
    query<VaultNoteRow>(
      `SELECT n.id, n.relative_path, n.title,
              n.import_job_id = (
                SELECT id FROM import_jobs
                 WHERE user_id = $1 AND status = 'completed'
                 ORDER BY finished_at DESC NULLS LAST
                 LIMIT 1
              ) AS changed
         FROM vault_notes n
        WHERE n.user_id = $1
        ORDER BY n.relative_path`,
      [userId]
    ),
    query<{ path: string }>("SELECT path FROM vault_folders WHERE user_id = $1 ORDER BY path", [
      userId
    ]),
    query<{ prefix: string; root: string }>("SELECT prefix, root FROM local_vaults WHERE user_id = $1", [userId])
  ]);
  if (!notes.rows.length && !folders.rows.length) return getLegacyKnowledgeTree(userId);

  const paths = folders.rows.map(f => f.path);
  const plan = await treePlan(paths.concat(notes.rows.map(n => n.relative_path)), paths.length);
  return {
    vaultNames: Object.fromEntries(vaults.rows.map(v => [v.prefix, path.basename(v.root)])),
    rootPrefix: vaults.rows.length === 1 ? vaults.rows[0]?.prefix : undefined,
    ...(plan ? assembleTree(plan, notes.rows) : fallbackTree(paths, notes.rows))
  };
}

function topic(note: VaultNoteRow): KnowledgeTreeNode {
  return {
    id: note.id, name: note.title, kind: "topic", href: `/notes/${note.id}`,
    path: note.relative_path, changed: note.changed
  };
}

const collator = new Intl.Collator("zh-CN");
function byTitle(a: KnowledgeTreeNode, b: KnowledgeTreeNode) {
  return collator.compare(a.name, b.name);
}

export function assembleTree(plan: NonNullable<Awaited<ReturnType<typeof treePlan>>>, notes: VaultNoteRow[]) {
  const tree: KnowledgeTreeNode[] = [];
  const children = [tree];
  for (const { parent, id, name } of plan.folders) {
    const items: KnowledgeTreeNode[] = [];
    children[parent]!.push({ id, name, kind: "module", children: items });
    children.push(items);
  }
  const groups: KnowledgeTreeNode[][] = [];
  notes.forEach((note, i) => (groups[plan.parents[i]!] ??= []).push(topic(note)));
  groups.forEach((items, parent) => {
    if (parent) for (const item of items.sort(byTitle)) children[parent]!.push(item);
  });
  return { tree, uncategorized: groups[0] ?? [] };
}

export function fallbackTree(paths: string[], notes: VaultNoteRow[]) {
  const root: VaultFolder = {
    id: "vault-root",
    name: "笔记库",
    path: "",
    folders: new Map(),
    notes: []
  };
  function ensureFolder(parts: string[]) {
    let folder = root;
    for (const name of parts) {
      const path = folder.path ? `${folder.path}/${name}` : name;
      let child = folder.folders.get(name);
      if (!child) {
        child = { id: `folder:${path}`, name, path, folders: new Map(), notes: [] };
        folder.folders.set(name, child);
      }
      folder = child;
    }
    return folder;
  }
  for (const storedFolder of paths) {
    ensureFolder(storedFolder.split("/").filter(Boolean));
  }
  for (const note of notes) {
    const parts = note.relative_path.split("/").filter(Boolean);
    parts.pop();
    const folder = ensureFolder(parts);
    folder.notes.push(topic(note));
  }
  return {
    tree: [...root.folders.values()].map(folderNode),
    uncategorized: root.notes
  };
}

function folderNode(folder: VaultFolder): KnowledgeTreeNode {
  return {
    id: folder.id,
    name: folder.name,
    kind: "module",
    children: [
      ...[...folder.folders.values()].map(folderNode),
      ...folder.notes.sort(byTitle)
    ]
  };
}

async function getLegacyKnowledgeTree(userId: string): Promise<KnowledgeTreePayload> {
  const [modules, nodes] = await Promise.all([
    query<{ id: string; parent_id: string | null; kind: string; name: string }>(
      "SELECT id, parent_id, kind, name FROM knowledge_modules WHERE user_id = $1 ORDER BY sort_order, name",
      [userId]
    ),
    query<{
      id: string;
      module_id: string | null;
      canonical_title: string;
      review_status: string;
      changed: boolean;
    }>(
      `SELECT n.id, n.module_id, n.canonical_title, n.review_status,
              EXISTS (
                SELECT 1 FROM knowledge_revisions r
                 WHERE r.node_id = n.id AND r.job_id = (
                   SELECT id FROM import_jobs
                    WHERE user_id = $1 AND status = 'completed'
                    ORDER BY finished_at DESC NULLS LAST
                    LIMIT 1
                 )
              ) AS changed
         FROM knowledge_nodes n
        WHERE n.user_id = $1
        ORDER BY n.study_order, n.canonical_title`,
      [userId]
    )
  ]);
  const rootByModule = new Map<string, { id: string; name: string }>();
  const byId = new Map(modules.rows.map((item) => [item.id, item]));
  function rootOf(moduleId: string | null) {
    let current = moduleId ? byId.get(moduleId) : undefined;
    while (current?.parent_id) {
      current = byId.get(current.parent_id);
    }
    return current ?? null;
  }
  const grouped = new Map<string, KnowledgeTreeNode[]>();
  const uncategorized: KnowledgeTreePayload["uncategorized"] = [];
  for (const node of nodes.rows) {
    const root = rootOf(node.module_id);
    const item: KnowledgeTreeNode = {
      id: node.id,
      name: node.canonical_title,
      kind: "knowledge",
      href: `/knowledge/${node.id}`,
      changed: node.changed,
      needsReview: node.review_status === "needs_review"
    };
    if (!root) {
      uncategorized.push({
        id: item.id,
        name: item.name,
        href: item.href,
        changed: item.changed,
        needsReview: item.needsReview
      });
      continue;
    }
    rootByModule.set(root.id, root);
    grouped.set(root.id, [...(grouped.get(root.id) ?? []), item]);
  }
  return {
    tree: [...rootByModule.values()].map((root) => ({
      id: root.id,
      name: root.name,
      kind: "module",
      children: grouped.get(root.id) ?? []
    })),
    uncategorized
  };
}
