import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { closePool, query } from "@studybuddy/db";
import { loadQuestionScopeNotes } from "./question-scope";

async function createUser(): Promise<string> {
  const result = await query<{ id: string }>(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'hash') RETURNING id",
    [`question-scope-${randomUUID()}@example.com`]
  );
  return result.rows[0]!.id;
}

async function seedNote(
  userId: string,
  jobId: string,
  relativePath: string,
  title: string
): Promise<string> {
  const assetId = randomUUID();
  const noteId = randomUUID();
  const content = `# ${title}\n\n${title} 的测试内容`;
  await query(
    `INSERT INTO source_assets
       (id, user_id, import_job_id, type, file_name, relative_path, mime_type,
        storage_path, checksum, byte_size, extracted_text, status)
     VALUES ($1, $2, $3, 'markdown', $4, $5, 'text/markdown', $6, $7, $8, $9, 'processed')`,
    [
      assetId,
      userId,
      jobId,
      relativePath.split("/").pop(),
      relativePath,
      `fixtures/${assetId}.md`,
      assetId,
      Buffer.byteLength(content),
      content
    ]
  );
  await query(
    `INSERT INTO vault_notes
       (id, user_id, source_asset_id, import_job_id, relative_path, title, content, checksum)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [noteId, userId, assetId, jobId, relativePath, title, content, assetId]
  );
  return noteId;
}

describe("question generation scope", () => {
  beforeEach(async () => {
    await query("TRUNCATE users CASCADE");
  });

  afterAll(async () => {
    await closePool();
  });

  test("selects notes inside the requested folder and its subfolders", async () => {
    const userId = await createUser();
    const job = await query<{ id: string }>(
      "INSERT INTO import_jobs (user_id, status) VALUES ($1, 'completed') RETURNING id",
      [userId]
    );
    const jobId = job.rows[0]!.id;
    await seedNote(userId, jobId, "C++/智能指针.md", "智能指针");
    await seedNote(userId, jobId, "C++/C++进阶/移动语义.md", "移动语义");
    await seedNote(userId, jobId, "C++/C++进阶/模板.md", "模板");
    await seedNote(userId, jobId, "C++笔记/伪匹配.md", "伪匹配");
    await seedNote(userId, jobId, "Python/装饰器.md", "装饰器");

    const folder = await loadQuestionScopeNotes(userId, {
      mode: "folder",
      folderPath: "\\C++/"
    });
    expect(folder.folderPath).toBe("C++");
    expect(folder.notes.map((note) => note.relative_path).sort()).toEqual([
      "C++/C++进阶/模板.md",
      "C++/C++进阶/移动语义.md",
      "C++/智能指针.md"
    ]);

    const caseInsensitive = await loadQuestionScopeNotes(userId, {
      mode: "folder",
      folderPath: "c++"
    });
    expect(caseInsensitive.notes).toHaveLength(3);
  });

  test("keeps note and random scopes limited to the current user", async () => {
    const userId = await createUser();
    const otherUserId = await createUser();
    const job = await query<{ id: string }>(
      "INSERT INTO import_jobs (user_id, status) VALUES ($1, 'completed') RETURNING id",
      [userId]
    );
    const otherJob = await query<{ id: string }>(
      "INSERT INTO import_jobs (user_id, status) VALUES ($1, 'completed') RETURNING id",
      [otherUserId]
    );
    const noteId = await seedNote(userId, job.rows[0]!.id, "C++/智能指针.md", "智能指针");
    await seedNote(otherUserId, otherJob.rows[0]!.id, "Python/装饰器.md", "装饰器");

    const note = await loadQuestionScopeNotes(userId, { mode: "note", noteId });
    expect(note.notes.map((item) => item.relative_path)).toEqual(["C++/智能指针.md"]);

    const random = await loadQuestionScopeNotes(userId, { mode: "random" });
    expect(random.notes.map((item) => item.relative_path)).toEqual(["C++/智能指针.md"]);
  });
});
