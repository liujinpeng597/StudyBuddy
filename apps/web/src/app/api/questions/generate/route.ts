import { NextResponse } from "next/server";
import { z } from "zod";
import { generateJson, resolveModelProfile } from "@studybuddy/ai";
import {
  normalizeGeneratedQuestionCandidates,
  normalizeText,
  questionTypeSchema
} from "@studybuddy/core";
import { query, withUserTransaction } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";

const generationRequestSchema = z.object({
  mode: z.enum(["random", "note"]).default("random"),
  noteId: z.uuid().optional(),
  types: z.array(questionTypeSchema).min(1).max(5),
  count: z.number().int().min(5).max(12).default(10)
});

const generationSchema = z.object({
  questions: z.array(z.unknown()).min(1).max(16)
});

const typeLabels = {
  single_choice: "单选题",
  multiple_choice: "多选题",
  fill_blank: "填空题",
  true_false: "判断题",
  short_answer: "问答题"
} as const;

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    enforceRateLimit(`question-generate:${user.id}`, 8, 60 * 60_000);
    const parsedRequest = generationRequestSchema.safeParse(await request.json());
    if (!parsedRequest.success) return jsonError("出题参数不正确");
    const { mode, noteId, types, count } = parsedRequest.data;
    if (mode === "note" && !noteId) return jsonError("请选择要出题的 Markdown 笔记");

    const notes =
      mode === "note"
        ? await query<{ id: string; title: string; content: string; relative_path: string }>(
            `SELECT id, title, content, relative_path
               FROM vault_notes WHERE id = $1 AND user_id = $2`,
            [noteId, user.id]
          )
        : await query<{ id: string; title: string; content: string; relative_path: string }>(
            `SELECT id, title, content, relative_path
               FROM vault_notes
              WHERE user_id = $1
              ORDER BY random()
              LIMIT 6`,
            [user.id]
          );
    if (!notes.rows.length) return jsonError("知识库中还没有 Markdown 笔记，请先导入笔记");
    const allowedIds = new Set(notes.rows.map((note) => note.id));
    const profile = await resolveModelProfile(user.id, "question_generation");
    const typeDescription = types.map((type) => typeLabels[type]).join("、");
    const generated = await generateJson(profile, generationSchema, {
      system: `你是基于个人 Markdown 笔记出题的计算机学习教练。只输出 JSON。
生成 ${count} 道新题，题型只能从以下范围选择：${typeDescription}。
如果只有一种题型，则全部生成该题型；如果有多种，尽量均衡覆盖。
难度要求：基础题不超过 20%，以机制、区别、应用和排错等中等难度为主，并包含一定比例综合题。
不要生成只考名称记忆、复述原句或靠常识猜的送分题。
每道题必须引用至少一个 sourceNodeIds，所有 ID 必须来自输入笔记。
问答题至少 3 个 rubric 要点；多选题至少 2 个正确答案；单选题必须有 4 个清晰选项。
输出 {"questions":[...]}。`,
      user: JSON.stringify({
        requestedTypes: types,
        notes: notes.rows.map((note) => ({
          id: note.id,
          title: note.title,
          path: note.relative_path,
          content: note.content.slice(0, 7000)
        }))
      }),
      maxTokens: 7000,
      thinking: "disabled"
    });
    const existingPrompts = new Set<string>();
    const valid = normalizeGeneratedQuestionCandidates(generated).filter((question) => {
      if (!types.includes(question.type)) return false;
      if (!question.sourceNodeIds.every((id) => allowedIds.has(id))) return false;
      const normalized = normalizeText(question.prompt).toLocaleLowerCase("zh-CN");
      if (existingPrompts.has(normalized)) return false;
      existingPrompts.add(normalized);
      return true;
    }).slice(0, count);
    if (!valid.length) return jsonError("模型没有生成符合所选题型的新题，请重试");

    const created = await withUserTransaction(user.id, async (client) => {
      const latestJob = await client.query<{ id: string }>(
        `SELECT id FROM import_jobs
          WHERE user_id = $1 AND status = 'completed'
          ORDER BY finished_at DESC NULLS LAST LIMIT 1`,
        [user.id]
      );
      const questionIds: string[] = [];
      for (const question of valid) {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO questions
             (user_id, import_job_id, type, prompt, options, answer_key, correct_indexes,
              explanation, rubric, source_node_ids)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id`,
          [
            user.id,
            latestJob.rows[0]?.id,
            question.type,
            question.prompt,
            JSON.stringify(question.options),
            question.answerKey === undefined ? null : JSON.stringify(question.answerKey),
            question.correctIndexes,
            question.explanation,
            JSON.stringify(question.rubric),
            question.sourceNodeIds
          ]
        );
        const id = inserted.rows[0]?.id;
        if (id) questionIds.push(id);
      }
      const title =
        mode === "note"
          ? `${notes.rows[0]!.title} · 专项练习`
          : `随机综合练习 · ${notes.rows.map((note) => note.title).slice(0, 2).join("、")}`;
      const set = await client.query<{ id: string }>(
        `INSERT INTO quiz_sets
           (user_id, title, mode, source_note_id, question_types, question_ids)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          user.id,
          title,
          mode,
          mode === "note" ? noteId : null,
          types,
          questionIds
        ]
      );
      return { setId: set.rows[0]?.id, created: questionIds.length };
    });
    return NextResponse.json(created);
  } catch (error) {
    return errorResponse(error);
  }
}
