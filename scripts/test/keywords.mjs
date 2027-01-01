import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { openChannel } from "../../packages/db/src/core-channel.cjs";
import { extractTopicKeywords, extractVaultRelationTerms } from "../../packages/db/src/vault-relations.ts";

const id = randomBytes(24).toString("hex");
const key = randomBytes(64).toString("hex");
const child = spawn(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe", [], { windowsHide: true });
const exit = once(child, "exit");
const signal = AbortSignal.timeout(15000);
const timer = setTimeout(() => child.kill(), 20000);
try {
  child.stdin.write(id + "\n" + key + "\n");
  await once(child.stdout, "data", {signal});
  process.env.KVALI_CORE_ID = id;
  process.env.KVALI_CORE_KEY = key;
  const note = {
    title: "智能指针内存管理",
    content: "## 引用计数\n我们使用 C++ shared_ptr 和 unique_ptr 管理对象生命周期。🎉\n~~~cpp\n线程池\n~~~\n```\nsecret_token\n```",
  };
  const docs = Array.from({length: 65}, (_, i) => ({ ...note, content: note.content + "\nlabel_" + i }));
  const rows = await extractTopicKeywords(docs);
  assert.equal(rows.length, docs.length);
  rows.forEach((row, i) => {
    const words = new Set(row.map(t => t.term));
    for (const token of ["智能指针","内存管理","引用计数","生命周期","c++","shared_ptr","unique_ptr","label_"+i])
      assert.ok(words.has(token), token);
    for (const token of ["能指","针内","我们","使用","线程池","secret_token"]) assert.ok(!words.has(token));
    assert.ok(Math.abs(row.reduce((s,t) => s+t.weight*t.weight,0)-1)<0.00001);
    assert.ok(row[0].weight > row.at(-1).weight);
  });
  const [empty, general, many] = await extractTopicKeywords([
    {title:"", content:""},
    {title:"北京大学", content:"图书馆 经济发展"},
    {title:"", content:"智能指针 ".repeat(4000) + Array.from({length:100},(_,i)=>"word_"+i).join(" ")},
  ]);
  assert.deepEqual(empty, []);
  assert.ok(general.some(t => t.term === "图书馆"));
  assert.equal(many.length, 48);
  const channel = openChannel("search");
  const lines = createInterface({input:channel.stdout});
  async function command(text) {
    const response = once(lines, "line", {signal});
    channel.stdin.write(text);
    return (await response)[0];
  }
  const put = (i,text) => "P " + i + " " + Buffer.byteLength(text) + "\n" + text;
  const q = "Q 智能指针内存管理\n";
  assert.equal(await command(put(1,"智能指针负责内存管理")+put(2,"智能指针")+q), "OK 1");
  assert.equal(await command(put(3,"智能指针内存管理")+q), "OK 3");
  assert.equal(await command("Q 智能指针\n").then(s=>s.split(" ").length), 4);
  channel.stop();
  child.stdin.end();
  await exit;
  assert.deepEqual(await extractTopicKeywords([note]), [extractVaultRelationTerms(note.title,note.content)]);
  console.log("Chinese keywords, ICU, batch order, ranking, exact search, segmented search and fallback passed");
} finally {
  clearTimeout(timer);
  if (child.exitCode === null) child.kill();
  await exit;
}
