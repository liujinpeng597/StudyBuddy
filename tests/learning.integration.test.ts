import { buildVaultGraphStructure, type VaultGraphSourceNote } from "@/lib/server/vault-graph";
import { GET as noteVersions } from "@/app/api/notes/[id]/history/route";
import * as ai from "@studybuddy/ai";
import { GET as knowledgeDetail } from "@/app/api/knowledge/[id]/route";
import { GET as searchApi } from "@/app/api/search/route";
import { semanticMatches } from "@/lib/server/native-vector";
import { directoryIndex, indexPlan } from "@/lib/server/index-manager";
import { nativeMatches } from "@/lib/server/native-search";
import {mkdtemp,rename as moveFile,rm,writeFile} from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import * as dbClient from "../packages/db/src/client";
import {ensureVaultRelationsIndexed, indexVaultNoteRelations, syncVaults} from "@studybuddy/db";
import {GET as trash, POST as changeTrash} from "@/app/api/trash/route";
import {DELETE as deleteFolder} from "@/app/api/folders/route";
import { GET as template, PUT as saveTemplate } from "@/app/api/cards/template/route";
import { POST as summarize } from "@/app/api/notes/[id]/summarize/route";
import { POST as buildGraph } from "@/app/api/graph/build/route";
import { test, expect, vi, afterAll, beforeEach } from "vitest";
import { query, closePool } from "@studybuddy/db";
import { POST as create } from "@/app/api/notes/route";
import { PATCH as edit, DELETE as remove, GET as read } from "@/app/api/notes/[id]/route";
import { POST as move } from "@/app/api/vault/move/route";
import { POST as rename } from "@/app/api/vault/rename/route";
import { GET as graph } from "@/app/api/graph/route";
import { GET as history } from "@/app/api/quiz-sets/route";
import { GET as attempts } from "@/app/api/attempts/route";
import { getTodayOverview } from "@/lib/server/today";
import { undoImport } from "@/lib/server/import-recovery";
import { saveVaultNote } from "../apps/worker/src/save-vault-note";
import { randomUUID } from "node:crypto";
import { POST as generate } from "@/app/api/questions/generate/route";
import { GET as questions } from "@/app/api/questions/route";
import { POST as answer } from "@/app/api/attempts/route";

const auth = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/server/auth", () => ({ requireApiUser: async () => auth }));
beforeEach(async () => {
  process.env.STORAGE_DRIVER = "local";
  process.env.LOCAL_STORAGE_PATH = "./tests/empty-review-8f24";
  auth.id = randomUUID();
  await query("INSERT INTO users (id,email,password_hash) VALUES ($1,$2,'hash')", [
    auth.id,
    auth.id + "@example.org"
  ]);
});
afterAll(closePool);
const req = (body = {}) =>
  new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
async function add(name: string, parentPath = "") {
  const response = await create(req({ name, parentPath }));
  expect(response.status).toBe(201);
  const { note } = await response.json();
  return (await query("select * from vault_notes where id=$1", [note.id])).rows[0]!;
}
test("knowledge detail ranks large batches and keeps four card suggestions",async()=>{
  const node=(await query("INSERT INTO knowledge_nodes(user_id,canonical_title,summary,sections) VALUES($1,'C++ 指针','unique_ptr','{}') RETURNING id",[auth.id])).rows[0]!;
  await query(`INSERT INTO knowledge_nodes(user_id,canonical_title,summary,sections)
    SELECT $1,'指针 '||i,'unique_ptr','{}' FROM generate_series(1,20) i`,[auth.id]);
  const response=await knowledgeDetail(req(),ctx(node.id));
  expect(response.status).toBe(200);
  const {related}=await response.json();
  expect(related).toHaveLength(4);
  expect(related.every((r:{kind:string})=>r.kind==="knowledge")).toBe(true);
});

test("knowledge suggestions keep cross-folder links and restrict text matches to siblings",async()=>{
  const a=await add("Alpha","A");
  const b=await add("Beta","A");
  const c=await add("Gamma","A/child");
  const d=await add("Delta","B");
  for (const item of [a,b,c,d]){
    await query("UPDATE vault_notes SET content=$2,checksum=md5($2),relation_index_checksum=NULL,link_targets=NULL WHERE id=$1",
      [item.id,item===a?"shared_token [[B/Delta]]":"shared_token"]);
  }
  const node=(await query("INSERT INTO knowledge_nodes(user_id,canonical_title,summary,sections) VALUES($1,'Primary','','{}') RETURNING id",[auth.id])).rows[0]!;
  await query("INSERT INTO source_node_links(user_id,source_asset_id,node_id,source_excerpt) VALUES($1,$2,$3,'')",[auth.id,a.source_asset_id,node.id]);
  const response=await knowledgeDetail(req(),ctx(node.id));
  expect(response.status).toBe(200);
  expect((await response.json()).related.map((r:{id:string})=>r.id)).toEqual([d.id,b.id]);
});

// The notes PATCH endpoint requires the checksum the editor loaded.
async function editWithChecksum(id: string, content: string) {
  const current = await read(req(), ctx(id));
  const { note } = (await current.json()) as { note: { checksum: string } };
  return edit(req({ content, baseChecksum: note.checksum }), ctx(id));
}
test("version history preserves exact text, rejects stale restores and supports undo", async () => {
  const note = await add("版本测试");
  const load = async (version = "") => (await noteVersions(
    new Request("http://localhost/history?version=" + version), ctx(note.id))).json();
  const a = "## 标题\r\n中文🙂\n末尾\n";
  const b = "## 标题\r\n中文🙃\n末尾\n";
  for (const text of [a, b, "", b]) expect((await editWithChecksum(note.id,text)).status).toBe(200);
  const {versions} = await load();
  expect((await load(versions[0].version)).content).toBe("");
  const old = await load(versions[2].version);
  expect(old.content).toBe(a);
  if (process.env.KVALI_CORE_ID) expect(old.ops).toBe("=-+=");
  const patch = () => edit(req({ content:old.content, baseChecksum:old.checksum }), ctx(note.id));
  expect((await patch()).status).toBe(200);
  expect((await patch()).status).toBe(409);
  expect((await load((await load()).versions[0].version)).content).toBe(b);
});

test("history mixes legacy and multi-run patches, verifies digests and restarts at full images", async () => {
  const note = await add("分段历史");
  const load = async (version: string) => dbClient.withUserTransaction(auth.id, async client =>
    (await import("@studybuddy/db")).noteHistory(client, auth.id, note.id, version));
  const block = "中文🙂\r\n".repeat(100);
  const a = "A\n"+block+"B\n"+block+"C", b = "D\n"+block+"E\n"+block+"F";
  for (const text of [a,b,"",a,b])
    expect((await editWithChecksum(note.id,text)).status).toBe(200);
  const {rows} = await query("SELECT seq::text AS version,encoding FROM vault_note_history WHERE note_id=$1 ORDER BY seq DESC",[note.id]);
  if (process.env.KVALI_CORE_ID) expect(rows.slice(0,4).map(r=>r.encoding)).toEqual([1,0,0,1]);
  for (const [i,content] of [a,"",b,a].entries())
    expect(await load(rows[i]!.version)).toMatchObject({content});
  await query("UPDATE vault_note_history SET digest='broken' WHERE note_id=$1 AND seq=$2",[note.id,rows[0]!.version]);
  expect(await load(rows[0]!.version)).toBeNull();
  expect(await load(rows[3]!.version)).toMatchObject({content:a});
});

test("history pruning keeps all 100 remaining versions readable", async () => {
  const note = await add("裁剪历史");
  const {archiveNote,noteHistory} = await import("@studybuddy/db");
  const text = (n:number) => n + "\n" + "共享内容\n".repeat(50) + n;
  await dbClient.withUserTransaction(auth.id,async client=>{
    for(let n=0;n<103;n++) await archiveNote(client,auth.id,note.id,text(n),text(n+1),true);
    await client.query("UPDATE vault_notes SET content=$1 WHERE id=$2",[text(103),note.id]);
    const {rows} = await client.query("SELECT seq::text AS version FROM vault_note_history WHERE note_id=$1 ORDER BY seq DESC",[note.id]);
    expect(rows).toHaveLength(100);
    expect(await noteHistory(client,auth.id,note.id,rows[99].version)).toMatchObject({content:text(3)});
    expect(await noteHistory(client,auth.id,note.id,rows[0].version)).toMatchObject({content:text(102)});
  });
});

test("RRF promotes a BM25 note linked to a semantic hit even with a full lexical page", async () => {
  const a = await add("alpha");
  const b = await add("beta");
  for (const [note, content] of [[a, "needle needle needle"], [b, "needle with many other terms"]] as const) {
    await query("UPDATE vault_notes SET content=$2, checksum=md5($2) WHERE id=$1", [note.id, content]);
  }
  await query(
    "INSERT INTO search_documents(user_id,document_type,title,body) SELECT $1,'source','doc-'||i,'needle' FROM generate_series(1,20) AS i",
    [auth.id],
  );
  const node = (await query(
    "INSERT INTO knowledge_nodes(user_id,canonical_title,summary,sections,embedding) VALUES ($1,'target','','{}','[1,0]') RETURNING id",
    [auth.id],
  )).rows[0]!;
  await query("INSERT INTO source_node_links(user_id,source_asset_id,node_id,source_excerpt) VALUES ($1,$2,$3,'excerpt')",
    [auth.id,b.source_asset_id,node.id]);
  const embed = vi.mocked(ai.generateEmbedding);
  const search = () => searchApi(new Request("http://localhost/api/search?q=needle"));
  try {
    embed.mockRejectedValueOnce(Error("offline"));
    const plain = await (await search()).json();
    expect(plain.results).toHaveLength(20);
    if (process.env.KVALI_CORE_ID) expect(plain.results[0].href).toBe("/notes/" + a.id);
    embed.mockResolvedValue([1,0]);
    const response = await search();
    expect(response.headers.get("X-Kvali-Fusion")).toBe(process.env.KVALI_CORE_ID ? "native-rrf" : "rrf");
    const {results} = await response.json();
    expect(results).toHaveLength(20);
    expect(results[0].href).toBe("/notes/" + b.id);
    expect(results[1].href).toBe("/notes/" + a.id);
    await query("UPDATE vault_notes SET title='needle' WHERE id=$1", [a.id]);
    expect((await (await search()).json()).results[0].href).toBe("/notes/" + a.id);
  } finally { embed.mockReset(); }
});

test("semantic candidates supplement literal matches without duplicates", async () => {
  await query(
    `INSERT INTO knowledge_nodes(user_id,canonical_title,summary,sections,embedding)
     SELECT $1,'point-' || i,'summary','{}',jsonb_build_array(1,i/100.0)
     FROM generate_series(0,299) AS i`, [auth.id],
  );
  await query(
    `INSERT INTO search_documents(user_id,document_type,title,body,node_id)
     SELECT user_id,'knowledge','literal-hit','literal-hit',id FROM knowledge_nodes
     WHERE user_id=$1 AND canonical_title='point-0'`, [auth.id],
  );
  const embed = vi.mocked(ai.generateEmbedding).mockResolvedValue([1,0]);
  try {
    const response = await searchApi(new Request("http://localhost/api/search?q=literal-hit"));
    const { results } = await response.json();
    expect(results).toHaveLength(20);
    expect(results[0]).toMatchObject({ title: "literal-hit", semantic: false });
    expect(results[1]).toMatchObject({ title: "point-1", semantic: true });
    expect(new Set(results.map((r: { nodeId: string }) => r.nodeId)).size).toBe(20);
    embed.mockRejectedValueOnce(Error("offline"));
    const offline = await searchApi(new Request("http://localhost/api/search?q=literal-hit"));
    expect((await offline.json()).results).toHaveLength(1);
  } finally {
    embed.mockReset();
  }
});

test("vector search refreshes after writes and never mixes owners or dimensions", async () => {
  const insert = async (title: string, embedding: number[]) => {
    await query(
      "INSERT INTO knowledge_nodes(user_id,canonical_title,summary,sections,embedding) VALUES ($1,$2,'','{}',$3)",
      [auth.id,title,JSON.stringify(embedding)],
    );
  };
  const search = async () => (await semanticMatches(auth.id, [1,0])).map(n => n.canonical_title);
  expect(await search()).toEqual([]);
  await insert("partial", [0.8,0.6]);
  await insert("nearest", [2,0]);
  await insert("incompatible", [1,0,0]);
  await insert("zero", [0,0]);
  await insert("unrelated", [0,1]);
  expect(await search()).toEqual(["nearest","partial"]);
  const spy = vi.spyOn(dbClient.getPool(), "query");
  try {
    expect(await search()).toEqual(["nearest","partial"]);
    if (process.env.KVALI_CORE_ID) {
      expect(spy.mock.calls.some(args => String(args[0]).includes("embedding::text"))).toBe(false);
      const fetch = spy.mock.calls.find(args => String(args[0]).includes("n.id=ANY"));
      expect((fetch?.[1] as unknown as unknown[])?.[1]).toHaveLength(3);
    }
  } finally { spy.mockRestore(); }
  await query("UPDATE knowledge_nodes SET embedding='[-1,0]' WHERE user_id=$1 AND canonical_title='nearest'", [auth.id]);
  expect(await search()).toEqual(["partial"]);
  await query("DELETE FROM knowledge_nodes WHERE user_id=$1 AND canonical_title='partial'", [auth.id]);
  expect(await search()).toEqual([]);
  expect((await semanticMatches(auth.id, [1,0,0])).map(n => n.canonical_title)).toEqual(["incompatible"]);
  expect(await semanticMatches(randomUUID(), [1,0,0])).toEqual([]);
});

test("index journal rolls back deletes and routes metadata changes separately", async () => {
  const note = await add("日志验证");
  const events = async () => (await query(
    "SELECT revision,note_id,impact FROM vault_search_changes WHERE user_id=$1 ORDER BY revision", [auth.id],
  )).rows;
  const before = await events();
  expect(before).toHaveLength(1);
  await query("UPDATE vault_notes SET title='改名' WHERE id=$1", [note.id]);
  await expect(dbClient.withTransaction(async client => {
    await client.query("DELETE FROM vault_notes WHERE id=$1", [note.id]);
    throw Error("rollback");
  })).rejects.toThrow("rollback");
  expect((await events()).map(r=>r.impact)).toEqual([15,6]);
  await query("UPDATE vault_notes SET relative_path='renamed.md' WHERE id=$1",[note.id]);
  await query("UPDATE vault_notes SET ai_graph='{}' WHERE id=$1",[note.id]);
  await query("UPDATE vault_notes SET link_targets=ARRAY['test'] WHERE id=$1",[note.id]);
  await query("DELETE FROM vault_notes WHERE id=$1", [note.id]);
  expect((await events()).map(row => row.impact)).toEqual([15,6,14,4,2,15]);
});

test.runIf(process.env.KVALI_CORE_ID)("shared index plans route deltas and repair lost journal entries",async()=>{
  const a=await add("Alpha");
  const b=await add("Beta");
  const directory=directoryIndex<{id:string;relative_path:string;title:string}>("links","id,relative_path,title");
  const load=()=>directory(auth.id);
  const before=await load();
  expect(await load()).toBe(before);
  const head=async()=>Number((await query("SELECT revision FROM vault_search_heads WHERE user_id=$1",[auth.id])).rows[0]!.revision);
  const from=await head();
  await query("UPDATE vault_notes SET ai_graph='{}' WHERE id=$1",[a.id]);
  expect(await load()).toBe(before);
  await query("UPDATE vault_notes SET title='New' WHERE id=$1",[b.id]);
  await query("UPDATE vault_notes SET relative_path='000.md' WHERE id=$1",[b.id]);
  const to=await head();
  expect(await indexPlan(auth.id,"links",from,to)).toEqual({ids:[b.id],sort:true});
  expect(await indexPlan(auth.id,"search",from,to)).toEqual({ids:[],sort:false});
  expect(await indexPlan(auth.id,"graph",from,to)).toEqual({ids:[a.id,b.id],sort:true});
  expect((await load())[0]).toMatchObject({id:b.id,title:"New"});
  await query("DELETE FROM vault_notes WHERE id=$1",[b.id]);
  await query("DELETE FROM vault_search_changes WHERE user_id=$1",[auth.id]);
  expect((await load()).map(item=>item.id)).toEqual([a.id]);
  expect(before).toHaveLength(2);
});

test.runIf(process.env.KVALI_CORE_ID || process.env.KVALI_SEARCH_EXE)(
  "warm searches skip full manifests, coalesce saves and repair journal gaps", async () => {
    const note = await add("搜索索引");
    const editBody = (body: string) => query(
      "UPDATE vault_notes SET content=$2,checksum=md5($2) WHERE id=$1", [note.id, body],
    );
    await editBody("first-token");
    const search = (text: string) => nativeMatches(auth.id, text);
    expect(await search("first-token")).toEqual([note.id]);
    const spy = vi.spyOn(dbClient.getPool(), "query");
    try {
      expect(await search("first-token")).toEqual([note.id]);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![0]).toContain("vault_search_heads");
      await query("UPDATE vault_notes SET title='renamed' WHERE id=$1",[note.id]);
      expect(await search("first-token")).toEqual([note.id]);
      await editBody("second-token");
      await editBody("third-token");
      expect(await search("second-token")).toEqual([]);
      expect(await search("third-token")).toEqual([note.id]);
      expect(spy.mock.calls.filter(args => String(args[0]).includes("lower(content) AS body"))).toHaveLength(1);
      expect(spy.mock.calls.some(args => String(args[0]).includes("ORDER BY updated_at DESC, id"))).toBe(false);
      await editBody("fourth-token");
      await query("DELETE FROM vault_search_changes WHERE user_id=$1", [auth.id]);
      expect(await search("fourth-token")).toEqual([note.id]);
      expect(spy.mock.calls.some(args => String(args[0]).includes("ORDER BY updated_at DESC, id"))).toBe(true);
      await query("DELETE FROM vault_notes WHERE id=$1", [note.id]);
      expect(await search("fourth-token")).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  },
);

test("legacy keywords upgrade without changing the note, and remain usable offline", async () => {
  const note = await add("智能指针内存管理");
  const readTerms = async () => (await query(
    "SELECT term FROM vault_note_terms WHERE note_id=$1 ORDER BY term", [note.id],
  )).rows.map(row => row.term);
  vi.stubEnv("KVALI_CORE_ID", "");
  try {
    await indexVaultNoteRelations(auth.id, note.id);
    expect(await readTerms()).toContain("能指");
  } finally {
    vi.unstubAllEnvs();
  }
  await ensureVaultRelationsIndexed(auth.id);
  const terms = await readTerms();
  if (process.env.KVALI_CORE_ID) {
    expect(terms).toEqual(expect.arrayContaining(["智能指针", "内存管理"]));
    expect(terms).not.toContain("能指");
  } else expect(terms).toContain("能指");
  vi.stubEnv("KVALI_CORE_ID", "");
  try {
    expect(await ensureVaultRelationsIndexed(auth.id)).toEqual({ indexed: 0 });
    expect(await readTerms()).toEqual(terms);
  } finally {
    vi.unstubAllEnvs();
  }
  const saved = (await query("SELECT title,content,checksum FROM vault_notes WHERE id=$1", [note.id])).rows[0];
  expect(saved).toEqual({ title: note.title, content: note.content, checksum: note.checksum });
});

test("semantic links keep the top four candidates and the same evidence after reindexing", async () => {
  for (const label of ["alpha", "bravo", "charlie", "delta", "echo"]) {
    const candidate = await add("RAII unique_ptr 智能指针 " + label);
    await indexVaultNoteRelations(auth.id, candidate.id);
  }
  const source = await add("RAII unique_ptr 智能指针");
  const rank = async () => {
    expect(await indexVaultNoteRelations(auth.id, source.id)).toEqual({related: 4});
    return (await query(
      "SELECT target_note_id,score,relation_type,evidence FROM vault_note_relations WHERE user_id=$1 AND source_note_id=$2 ORDER BY target_note_id",
      [auth.id, source.id],
    )).rows;
  };
  const links = await rank();
  expect(links).toHaveLength(4);
  expect(links[0]!.evidence.length).toBeGreaterThanOrEqual(2);
  vi.stubEnv("KVALI_RELATIONS_EXE", "");
  try {
    expect(await rank()).toEqual(links);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("shared card", async () => {
  const a = await add("A"),
    b = await add("B");
  const node = randomUUID();
  await query(
    "insert into knowledge_nodes(id,user_id,canonical_title,summary,sections) values($1,$2,'shared','sample','{}')",
    [node, auth.id]
  );
  for (const n of [a, b])
    await query(
      "insert into source_node_links(user_id,source_asset_id,node_id,source_excerpt) values($1,$2,$3,'example')",
      [auth.id, n.source_asset_id, node]
    );
  expect((await remove(req(), ctx(a.id))).status).toBe(200);
  const count = (
    await query("select * from source_node_links where source_asset_id=$1", [b.source_asset_id])
  ).rowCount;
  expect(count).toBe(1);
});

test("folder rename", async () => {
  await add("A", "CS_1");
  await add("B", "CSX1");
  const res = await rename(req({ kind: "folder", path: "CS_1", newName: "Math" }));
  const paths = (
    await query("select relative_path from vault_notes where user_id=$1 order by title", [auth.id])
  ).rows;
  expect(res.status).toBe(200);
  expect(paths[0]!.relative_path).toBe("Math/A.md");
  expect(paths[1]!.relative_path).toBe("CSX1/B.md");
  await add("C", "100%");
  await add("D", "1000");
  const moved = await move(req({ kind: "folder", path: "100%", destinationPath: "To" }));
  expect(moved.status).toBe(200);
  const changed = await query(
    "SELECT relative_path FROM vault_notes WHERE user_id=$1 ORDER BY title",
    [auth.id]
  );
  expect(changed.rows.map((row) => row.relative_path)).toEqual([
    "Math/A.md",
    "CSX1/B.md",
    "To/100%/C.md",
    "1000/D.md"
  ]);
});

test("link rendering", async () => {
  const a = await add("A"),
    b = await add("B");
  const before = await read(req(), ctx(b.id));
  const patch = await edit(
    req({ content: "[progress](100%.md)", baseChecksum: a.checksum }),
    ctx(a.id)
  );
  const res = await read(req(), ctx(b.id));
  const g = await graph(req());
  expect([before.status, patch.status, g.status]).toEqual([200, 200, 200]);
  expect(res.status).toBe(200);
  expect((await edit(req({ content: "no checksum" }), ctx(a.id))).status).toBe(400);
});

test("scores", async () => {
  const a = await add("A"),
    q = randomUUID();
  await query(
    "insert into questions(id,user_id,import_job_id,type,prompt,explanation,source_node_ids) values($1,$2,$3,'fill_blank','a','b','{}')",
    [q, auth.id, a.import_job_id]
  );
  await query(
    "insert into attempts(user_id,question_id,answer,score,feedback) values($1,$2,'{}',2,$3)",
    [auth.id, q, { ai: true }]
  );
  await query(
    "insert into quiz_sets(user_id,title,mode,question_types,question_ids) values($1,'set','note','{fill_blank}',$2)",
    [auth.id, [q]]
  );
  const s = await (await history()).json(),
    t = await (await attempts(req())).json();
  expect(t.attempts[0].isCorrect).toBe(false);
  expect(s.sets[0].correct).toBe(0);
  expect(s.sets[0].mistakes).toBe(1);
  await query(
    "insert into attempts(user_id,question_id,answer,feedback,created_at) values($1,$2,'{}',$3,now()+interval '1 minute')",
    [auth.id, q, { unavailable: true }]
  );
  expect((await (await history()).json()).sets[0]).toMatchObject({
    mistakes: 0,
    correct: 0,
    ungraded: 1
  });
});
vi.mock("@studybuddy/ai", () => ({
  resolveModelProfile: async () => ({}),
  generateEmbedding: vi.fn(),
  generateJson: async (_: unknown, __: unknown, prompt: { user: string; system: string }) => prompt.system.includes("一句话速记") ? {
    candidates: [{title:"互斥锁",sections:[["保护共享资源"],["避免重复加锁"]],sourceExcerpts:["互斥锁"]}]
  } : "markdown" in JSON.parse(prompt.user) ? {
    concepts: [{title:"互斥锁",summary:"保护共享资源",position:{x:150,y:0}},{title:"死锁",summary:"相互等待",position:{x:250,y:115}}],
    relations: [{from:"互斥锁",to:"死锁",reason:"循环等待持有的锁可能造成死锁"}]
  } : ({
    questions: [
      {
        type: "true_false",
        prompt: "1+1=2",
        answerKey: true,
        sourceNodeIds: [JSON.parse(prompt.user).notes[0].id]
      }
    ]
  })
}));
test("review and undo", async () => {
  const a = await add("A"),
    b = await add("B");
  const response = await generate(req({ mode: "note", noteId: a.id, types: ["true_false"] }));
  expect((await response.json()).created).toBe(1);
  expect(response.status).toBe(200);
  const q = (await (await questions(req())).json()).questions[0];
  const graded = await (await answer(req({ questionId: q.id, answer: "0" }))).json();
  expect.soft(graded.correct).toBe(true);
  const created = await query("SELECT import_job_id FROM questions WHERE id = $1", [q.id]);
  expect(created.rows[0]!.import_job_id).toBeNull();
  // Simulate a quiz generated before the standalone-quiz migration.
  await query("UPDATE questions SET import_job_id = $2 WHERE id = $1", [q.id, b.import_job_id]);
  const result = await undoImport(auth.id, b.import_job_id);
  expect(result.ok).toBe(true);
  const stillAvailable = (await (await questions(req())).json()).questions.length;
  expect(stillAvailable).toBe(1);
  const res = await answer(req({ questionId: q.id, answer: "0" }));
  expect(res.status).toBe(200);
});

test("mistakes window", async () => {
  const a = await add("A"),
    q = randomUUID(),
    r = randomUUID();
  for (const id of [q, r])
    await query(
      "insert into questions(id,user_id,import_job_id,type,prompt,explanation,source_node_ids) values($1,$2,$3,'single_choice','a','b','{}')",
      [id, auth.id, a.import_job_id]
    );
  await query(
    "insert into attempts(user_id,question_id,answer,score,feedback,created_at) values($1,$2,'{}',0,$3,now()-interval '1 day')",
    [auth.id, q, { correct: false }]
  );
  await query(
    "insert into attempts(user_id,question_id,answer,score,feedback) select $1,$2,'{}',1,$3 from generate_series(1,500)",
    [auth.id, r, { correct: true }]
  );
  const t = await (await attempts(new Request("http://localhost/?view=mistakes&limit=50"))).json();
  expect(t.total).toBe(1);
  const progress = await (
    await attempts(new Request("http://localhost/?view=progress&question=" + q))
  ).json();
  expect(progress.attempts[0].questionId).toBe(q);
  expect(t.attempts.some((x: { questionId: string }) => x.questionId === q)).toBe(true);
});

test("conflicting imports keep local edits and a retry keeps the same copy", async () => {
  const a = await add("Notes");
  const id = randomUUID();
  await query(
    "INSERT INTO source_assets (id,user_id,import_job_id,type,file_name,mime_type,storage_path,checksum,byte_size) VALUES ($1,$2,$3,'markdown','notes.md','text/markdown','fixtures/notes.md','new',3)",
    [id, auth.id, a.import_job_id]
  );
  const job = { id: a.import_job_id, user_id: auth.id, study_date: "2026-12-15" };
  const asset = { id, relative_path: null, file_name: "notes.md", checksum: "new" };
  const copy = await saveVaultNote(job, asset, "new");
  expect(copy.relativePath).toBe("notes (2).md");
  expect((await editWithChecksum(copy.id, "local edit")).status).toBe(200);
  expect(await saveVaultNote(job, asset, "new")).toEqual(copy);
  const notes = await query("SELECT content FROM vault_notes WHERE user_id=$1", [auth.id]);
  expect(notes.rows.map((n) => n.content).sort()).toEqual(["", "local edit"]);
});

test("maintains encoded links, backlinks and old notes after a cache backfill", async () => {
  const a = await add("Source"),
    b = await add("Target File", "dir");
  const save = async (content: string) =>
    expect((await editWithChecksum(a.id, content)).status).toBe(200);
  await save("[broken](100%.md) [link](Target%20File.md)");
  await query("UPDATE vault_notes SET link_targets=NULL WHERE id=$1", [a.id]);
  const note = async (id: string) => (await (await read(req(), ctx(id))).json()).note;
  expect((await note(b.id)).backlinks.map((n: { id: string }) => n.id)).toEqual([a.id]);
  expect((await note(a.id)).outgoing[0].id).toBe(b.id);
  expect(
    (await query("SELECT link_targets FROM vault_notes WHERE id=$1", [a.id])).rows[0]!.link_targets
  ).toEqual(["100%", "Target File"]);
  await save("no links");
  expect((await note(b.id)).backlinks).toEqual([]);
});

test("today uses the local day, latest grade per question and first unanswered item", async () => {
  const now = new Date("2026-12-14T18:30:00Z");
  const overview = () => getTodayOverview(auth.id, "Asia/Shanghai", now);
  const initial = await overview();
  expect(initial.today).toBe("2026-12-15");
  expect(initial.library.total).toBe(0);
  expect(initial.days).toHaveLength(7);
  expect(initial.quiz).toBeNull();
  const note = await add("掌握指针", "C++/基础");
  await query("UPDATE vault_notes SET updated_at=$1 WHERE id=$2", [now, note.id]);
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  for (const id of ids)
    await query(
      "INSERT INTO questions(id,user_id,type,prompt,explanation,source_node_ids) VALUES($1,$2,'fill_blank','题目','说明',$3)",
      [id, auth.id, [note.id]],
    );
  await query(
    "INSERT INTO quiz_sets(user_id,title,mode,question_types,question_ids) VALUES ($1,'专题','note','{fill_blank}',$2)",
    [auth.id, ids],
  );
  async function grade(index: number, time: string, score: number | null) {
    await query(
      "INSERT INTO attempts(user_id,question_id,answer,score,feedback,created_at) VALUES($1,$2,'{}',$3,$4,$5)",
      [
        auth.id,
        ids[index],
        score,
        score === null ? { unavailable: true } : { ai: true },
        "2026-12-14T" + time + ":00Z",
      ],
    );
  }
  await grade(0, "15:59", 2);
  await grade(0, "16:00", 3);
  await grade(0, "17:00", 4);
  await grade(2, "18:00", null);
  await grade(3, "18:10", 2);
  const result = await overview();
  expect(result.notes[0]).toMatchObject({ title: "掌握指针", folder: "C++/基础" });
  expect(result.library.updated).toBe(1);
  expect(result.days[5]).toMatchObject({ answered: 1, graded: 1, correct: 0 });
  expect(result.days[6]).toMatchObject({ answered: 3, graded: 2, correct: 1 });
  expect(result.quiz).toMatchObject({ answered: 3, total: 4, next: ids[1] });
  expect(result.mistakeCount).toBe(1);
  expect(result.mistakes[0]).toMatchObject({ source: "掌握指针", id: ids[3] });
});

test("incremental graph matches full construction after edits, moves and deletion", async () => {
  const a = await add("Alpha");
  const b = await add("Beta");
  await add("Gamma");
  async function check(hits: number) {
    const response = await graph(req());
    if (process.env.KVALI_CORE_ID) expect(response.headers.get("x-kvali-graph-hits")).toBe(String(hits));
    const { nodes, edges, vaults } = await response.json();
    const notes = await query<VaultGraphSourceNote>(
      `select id, title, content, relative_path, import_job_id = (
        select id from import_jobs where user_id=$1 and status='completed'
        order by finished_at desc nulls last limit 1
      ) as changed from vault_notes where user_id=$1 order by relative_path`, [auth.id]);
    expect({ nodes, edges }).toEqual(await buildVaultGraphStructure(notes.rows, vaults));
  }
  await check(0);
  await check(3);
  await editWithChecksum(a.id, "# Alpha\n## 章节\n" + "词".repeat(6100) + " [[Beta]]");
  await check(2);
  await check(3);
  await query("update vault_notes set relative_path='other/Beta.md' where id=$1", [b.id]);
  await check(2);
  await query("delete from vault_notes where id=$1", [a.id]);
  await check(2);
});

test("AI builds only the selected file, caches it and invalidates on edit", async () => {
  const note = await add("线程");
  const other = await add("其他");
  const content = "# 线程\n## 互斥锁\n循环等待可能导致死锁。";
  expect((await editWithChecksum(note.id, content)).status).toBe(200);
  const before = await query("select checksum,updated_at,content from vault_notes where id=$1",[note.id]);
  expect((await buildGraph(req({noteId:randomUUID()}))).status).toBe(404);
  const result = await buildGraph(req({noteId:note.id}));
  expect(await result.json()).toMatchObject({concepts:2,relations:1});
  expect(await (await buildGraph(req({noteId:note.id}))).json()).toMatchObject({skipped:true});
  const after = await query("select checksum,updated_at,content from vault_notes where id=$1",[note.id]);
  expect(after.rows).toEqual(before.rows);
  const load = async () => (await graph(req())).json();
  const data = await load();
  expect(data.nodes.filter((n:{title:string}) => n.title === "互斥锁")).toHaveLength(1);
  expect(data.nodes).toContainEqual(expect.objectContaining({title:"死锁",ai:true,noteId:note.id}));
  expect(data.nodes).toContainEqual(expect.objectContaining({id:other.id,built:false}));
  expect(data.edges).toContainEqual(expect.objectContaining({type:"ai",source:note.id+"::section:0",target:note.id+"::ai:1"}));
  expect((await editWithChecksum(note.id, "新内容")).status).toBe(200);
  expect((await load()).nodes.some((n:{ai:boolean}) => n.ai)).toBe(false);
});

test("custom card templates keep their own headings and reject incomplete replacements", async () => {
  const note = await add("互斥锁");
  const defaults = await (await template()).json();
  expect(defaults.template).toBe(defaults.defaultTemplate);
  expect((await saveTemplate(req({template:"重复\n重复"}))).status).toBe(400);
  const text = "一句话速记：用一句话解释\n易错点";
  expect((await saveTemplate(req({template:text}))).status).toBe(200);
  expect((await (await template()).json()).template).toBe(text);
  const response = await summarize(req(), ctx(note.id));
  expect(await response.json()).toMatchObject({created:1});
  const getCard = async () => (await (await read(req(),ctx(note.id))).json()).note.cards[0];
  const card = await getCard();
  expect(card.sections).toMatchObject({customTitle0:"一句话速记",customBody0:"保护共享资源",
    customTitle1:"易错点",customBody1:"避免重复加锁"});
  await saveTemplate(req({template:text+"\n例子"}));
  expect((await summarize(req({force:true}), ctx(note.id))).ok).toBe(false);
  await saveTemplate(req({template:defaults.defaultTemplate}));
  expect((await (await template()).json()).template).toBe(defaults.defaultTemplate);
  expect((await getCard()).sections).toEqual(card.sections);
});

test("trash restores unbound folders and protects newer notes", async () => {
  const note = await add("复习", "数学/基础");
  await editWithChecksum(note.id, "保留正文");
  expect((await deleteFolder(req({path:"数学",ids:[note.id]}))).status).toBe(200);
  const entries = async () => (await (await trash()).json()).entries;
  const [{key}] = await entries();
  expect((await changeTrash(req({action:"restore", keys:[key]}))).status).toBe(200);
  const restored = (await query("SELECT id,content,relative_path FROM vault_notes WHERE user_id=$1",[auth.id])).rows[0]!;
  expect(restored).toMatchObject({content:"保留正文",relative_path:"数学/基础/复习.md"});
  expect((await remove(req(),ctx(restored.id))).status).toBe(200);
  const keys = [(await entries())[0].key];
  const other = await add("复习","数学/基础");
  expect((await changeTrash(req({action:"restore",keys}))).ok).toBe(false);
  expect(await entries()).toHaveLength(1);
  expect((await changeTrash(req({action:"purge",keys}))).ok).toBe(true);
  expect(await entries()).toHaveLength(0);
  expect((await read(req(),ctx(other.id))).ok).toBe(true);
});

test("full scans preserve IDs across renames and reconcile only actual changes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kvali-scan-"));
  try {
    const file = (name: string) => path.join(root, name + ".md");
    await Promise.all(Array.from({ length: 24 }, (_, i) => writeFile(file("笔记" + i), "内容" + i)));
    await writeFile(file(".hidden"), "ignored");
    const first = await syncVaults(auth.id, root);
    expect(first.added).toBe(24);
    if (process.env.KVALI_CORE_ID) expect(first.nativeScans).toBe(1);
    const rows = async () => (await query<{ id: string; relative_path: string }>(
      "SELECT id,relative_path FROM vault_notes WHERE user_id=$1", [auth.id],
    )).rows;
    const before = await rows();
    const id = before.find(n => n.relative_path.endsWith("/笔记0.md"))!.id;
    await moveFile(file("笔记0"), file("已移动"));
    await writeFile(file("笔记1"), "同长度");
    await rm(file("笔记2"));
    const changes = await syncVaults(auth.id);
    expect(changes).toMatchObject({ added: 0, updated: 1, renamed: [{ id }] });
    expect(changes.removed).toHaveLength(1);
    expect((await rows()).find(n => n.id === id)?.relative_path).toBe(first.prefix + "/已移动.md");
    expect(await syncVaults(auth.id)).toMatchObject({ added: 0, updated: 0, removed: [], renamed: [] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a stale vault scan cannot remove a moved note with the same checksum", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kvali-move-"));
  const original = dbClient.withUserTransaction;
  const transaction = vi.spyOn(dbClient, "withUserTransaction");
  try {
    await writeFile(path.join(root, "before.md"), "unchanged");
    const {prefix} = await syncVaults(auth.id, root);
    const {rows:[note]} = await query("SELECT id FROM vault_notes WHERE user_id=$1",[auth.id]);
    const dest = prefix + "/after.md";
    // Simulate a move committed immediately after the scan read its snapshot.
    // Use the same connection so this also runs on single-connection PGlite.
    transaction.mockImplementationOnce((user, run) => original(user, async client => {
      const execute = client.query.bind(client);
      const hook = vi.spyOn(client, "query");
      hook.mockImplementation((async (sql:string, args:unknown[])=>{
        const result = await execute(sql,args);
        if(sql.startsWith("SELECT id,relative_path,checksum,source_asset_id FROM vault_notes")) {
          await execute("UPDATE vault_notes SET relative_path=$1 WHERE id=$2",[dest,note!.id]);
          await moveFile(path.join(root,"before.md"),path.join(root,".kvali","after.md"));
          // A directory enumeration may already have passed the new location.
        }
        return result;
      }) as typeof client.query);
      try { return await run(client); } finally {hook.mockRestore();}
    }));
    expect((await syncVaults(auth.id)).removed).toEqual([]);
    await moveFile(path.join(root,".kvali","after.md"),path.join(root,"after.md"));
    expect((await syncVaults(auth.id)).added).toBe(0);
    expect((await query("SELECT id,relative_path FROM vault_notes WHERE user_id=$1",[auth.id])).rows)
      .toEqual([{id:note!.id, relative_path:dest}]);
  } finally {
    transaction.mockRestore();
    await rm(root,{recursive:true,force:true});
  }
});

test("a watcher batch only reconciles the named notes and leaves other folders intact", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kvali-batch-"));
  try {
    const a = path.join(root, "一.md");
    const b = path.join(root, "二.md");
    await writeFile(a, "first");
    await writeFile(b, "second");
    await syncVaults(auth.id, root);
    const { rows } = await query<{ vault_id: string }>(
      "SELECT vault_id FROM local_vaults WHERE user_id=$1", [auth.id],
    );
    const batch = new Map([[rows[0]!.vault_id, new Set(["一.md"])]]);
    await writeFile(a, "edited");
    await rm(b);
    expect(await syncVaults(auth.id, undefined, batch)).toMatchObject({
      incrementalFiles: 1, updated: 1, removed: [], staleFolders: [],
    });
    expect((await syncVaults(auth.id)).removed).toHaveLength(1);
    await moveFile(root, root + "-offline");
    try {
      expect(await syncVaults(auth.id, undefined, batch)).toMatchObject({
        relocated: true, incrementalFiles: 0, removed: [],
      });
    } finally {
      await moveFile(root + "-offline", root);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
