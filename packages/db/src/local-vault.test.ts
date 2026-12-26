import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { PoolClient } from "pg";
import { afterEach, expect, test } from "vitest";
import { writeLocal } from "./local-vault";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture() {
  let dir = await mkdtemp(path.join(os.tmpdir(), "kvali-vault-"));
  dirs.push(dir);
  dir = await realpath(dir);
  const vaultId = randomUUID();
  await mkdir(path.join(dir, ".kvali"), { recursive: true });
  await writeFile(
    path.join(dir, ".kvali", "vault.json"),
    JSON.stringify({ version: 1, id: vaultId }),
  );
  const client = {
    query: async () => ({ rows: [{ prefix: "Vault", root: dir, vault_id: vaultId }] }),
  } as unknown as PoolClient;
  return { dir, client };
}

test("case-only rename keeps the note instead of reporting a duplicate", async () => {
  const { dir, client } = await fixture();
  await writeFile(path.join(dir, "Note.md"), "hello");
  await writeLocal(client, "user-1", "Vault/Note.md", {
    kind: "move",
    to: "Vault/note.md",
    folder: false,
  });
  expect(await readFile(path.join(dir, "note.md"), "utf8")).toBe("hello");
  const names = await readdir(dir);
  expect(names).toContain("note.md");
  expect(names).not.toContain("Note.md");
});

test("a real destination conflict is still rejected", async () => {
  const { dir, client } = await fixture();
  await writeFile(path.join(dir, "a.md"), "a");
  await writeFile(path.join(dir, "b.md"), "b");
  await expect(
    writeLocal(client, "user-1", "Vault/a.md", {
      kind: "move",
      to: "Vault/b.md",
      folder: false,
    }),
  ).rejects.toThrow("磁盘中已有同名文件");
  expect(await readFile(path.join(dir, "a.md"), "utf8")).toBe("a");
  expect(await readFile(path.join(dir, "b.md"), "utf8")).toBe("b");
});
