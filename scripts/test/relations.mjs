import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { relationsExe } from "../ops/build-search.mjs";
import { nativeRelations } from "../../packages/db/src/native-relations.ts";
import { extractVaultRelationTerms } from "../../packages/db/src/vault-relations.ts";
import { connectTopics } from "../../apps/renderer/src/lib/server/graph-relations.ts";

const exe = process.argv[2] || relationsExe;
// Run both paths on the same stream. Reuse counts prove this is not a full rebuild.
const rows = Array.from({ length: 300 }, (_, i) => [i, 1, i >> 1, 0.7, 1]);
const requests = [];
function snapshot(input, blocked = []) {
  const payload = [input.length, blocked.length, ...input.flat(), ...blocked.flat()].join(" ");
  requests.push("I 1 " + payload, "G " + payload);
}
snapshot(rows);
snapshot(rows);
rows[1][3] = 0.1;
snapshot(rows);
snapshot(rows, [[2, 3]]);
[rows[4][0], rows[5][0]] = [5, 4];
snapshot(rows);
snapshot(rows.slice(0, -1));
snapshot(rows);
const common = rows.slice(0, 33).map(([i]) => [i, 1, 42, 0.7, 1]);
snapshot(common.slice(0, 32));
snapshot(common);
snapshot(common.slice(0, 32));
const lines = execFileSync(exe, { input: requests.join("\n") + "\n", encoding: "utf8", windowsHide: true })
  .trim().split(/\r?\n/);
assert.equal(lines.length, requests.length);
const counts = [];
for (let i = 0; i < lines.length; i += 2) {
  const [hits, result] = lines[i].split(" ");
  assert.equal(result, lines[i + 1]);
  counts.push(Number(hits));
}
assert.deepEqual(counts, [0, 300, 298, 298, 296, 298, 298, 0, 0, 0]);

const topics = Array.from({ length: 300 }, (_, i) => ({
  id: String(i),
  title: ["智能指针", "作用域", "网络连接", "RAII", "资源释放"][i % 5] + i,
  text: "共同内容 shared_ptr unique_ptr socket" + (i % 7) + " topic" + (i % 13) +
    (i === 1 ? " [[0]]" : ""),
  path: i + ".md",
}));
async function graph(input) {
  const edges = [];
  await connectTopics(input, edges, new Set(["0|2"]));
  return edges;
}
for (const size of [2, 7, 32, 33, 96, 300]) {
  const group = topics.slice(0, size);
  delete process.env.KVALI_RELATIONS_EXE;
  const expected = await graph(group);
  process.env.KVALI_RELATIONS_EXE = exe;
  assert.deepEqual(await graph(group), expected);
}
for (let i = 0; i < 60; i++) {
  const docs = topics.slice(i, i + 33).map(({ id, title, text }) => ({
    id, terms: extractVaultRelationTerms(title, text),
  }));
  const expected = docs.slice(1).map(({ id, terms }) => {
    const weights = new Map(terms.map(t => [t.term, t.weight]));
    let score = 0;
    const shared = [];
    for (const { term, weight } of docs[0].terms) {
      if (!weights.has(term)) continue;
      const product = weight * weights.get(term);
      score += product;
      shared.push({ term, weight: Number(product.toFixed(4)) });
    }
    return { source: docs[0].id, target: id, score, shared };
  }).filter(m => m.shared.length >= 2 && m.score >= 0.09)
    .sort((a, b) => b.score - a.score || a.target.localeCompare(b.target)).slice(0, 4);
  assert.deepEqual(await nativeRelations("N", docs), expected);
}
const pair = [0,1].map(id => ({id:String(id), terms:[{term:"raii",weight:0.7}]}));
assert.deepEqual(await nativeRelations("N", pair), []);
assert.equal((await nativeRelations("G", pair)).length, 1);
assert.deepEqual(await nativeRelations("G", pair, new Set(["0|1"])), []);
console.log("Native note ranking, graph parity and explicit links passed");
