import { normalizeVaultPath } from "@studybuddy/core";
import { query } from "@studybuddy/db";

export type QuestionScopeMode = "random" | "folder" | "note";

export type QuestionSourceNote = {
  id: string;
  title: string;
  content: string;
  relative_path: string;
};

const NOTE_COLUMNS = "id, title, content, relative_path";
const RANDOM_NOTE_LIMIT = 6;

export async function loadQuestionScopeNotes(
  userId: string,
  request: {
    mode: QuestionScopeMode;
    noteId?: string;
    folderPath?: string;
  }
): Promise<{ notes: QuestionSourceNote[]; folderPath: string }> {
  if (request.mode === "note") {
    if (!request.noteId) return { notes: [], folderPath: "" };
    const result = await query<QuestionSourceNote>(
      `SELECT ${NOTE_COLUMNS}
         FROM vault_notes
        WHERE id = $1 AND user_id = $2`,
      [request.noteId, userId]
    );
    return { notes: result.rows, folderPath: "" };
  }

  if (request.mode === "folder") {
    const folderPath = normalizeVaultPath(request.folderPath ?? "");
    if (!folderPath) return { notes: [], folderPath: "" };
    const result = await query<QuestionSourceNote>(
      `SELECT ${NOTE_COLUMNS}
         FROM vault_notes
        WHERE user_id = $1
          AND lower(left(relative_path, char_length($2) + 1)) = lower($2 || '/')
        ORDER BY random()
        LIMIT ${RANDOM_NOTE_LIMIT}`,
      [userId, folderPath]
    );
    return { notes: result.rows, folderPath };
  }

  const result = await query<QuestionSourceNote>(
    `SELECT ${NOTE_COLUMNS}
       FROM vault_notes
      WHERE user_id = $1
      ORDER BY random()
      LIMIT ${RANDOM_NOTE_LIMIT}`,
    [userId]
  );
  return { notes: result.rows, folderPath: "" };
}
