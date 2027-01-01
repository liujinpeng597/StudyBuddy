import { extractNoteLinkTargets } from "@studybuddy/core";
import { extractTopicKeywords, nativeRelations } from "@studybuddy/db";
import type { VaultGraphStructureEdge } from "./vault-graph";

export type Topic = { id: string; title: string; text: string; path?: string; links?: string[]; keywords?: { term: string; weight: number }[] };

// Each batch is one directory of notes or one file's outline.
export async function connectTopics(
  topics: Topic[],
  edges: VaultGraphStructureEdge[],
  seen: Set<string>,
) {
  if (topics.length < 2) return;
  const byName = new Map<string, string>();
  for (const item of topics) {
    if (!item.path) continue;
    const path = item.path.replace(/\.(md|markdown)$/i, "").toLowerCase();
    byName.set(path, item.id);
    byName.set(path.split("/").pop()!, item.id);
  }
  function connect(
    source: string,
    target: string,
    type: "related" | "wikilink",
    evidence: string,
    confidence: number,
  ) {
    const pair = [source, target].sort().join("|");
    if (source === target || seen.has(pair)) return false;
    seen.add(pair);
    edges.push({
      id: type + ":" + pair,
      source,
      target,
      type,
      confidence,
      origin: "knowledge",
      evidence,
      needsReview: false,
    });
    return true;
  }
  for (const item of topics) {
    if (!item.path) continue;
    for (const name of item.links ?? extractNoteLinkTargets(item.text)) {
      const target = byName.get(name.toLowerCase());
      if (target) connect(item.id, target, "wikilink", "笔记引用", 1);
    }
  }

  // Bounded postings avoid comparing every pair in a large folder.
  const titles = new Map(topics.map((item) => [item.id, item.title.toLowerCase()]));
  const postings = new Map<string, { id: string; weight: number }[]>();
  const keywords = topics.every(item => item.keywords) ? topics.map(item => item.keywords!) :
    await extractTopicKeywords(topics.map(item => ({
    title: item.title, content: item.text.slice(0, 6000),
  })));
  const terms = keywords.map((list) =>
    list
      .filter((t) => !["c++", "未命", "命名", "新建", "笔记", "章节"].includes(t.term))
      .slice(0, 24),
  );
  const native = await nativeRelations("G", topics.map(({ id }, i) => ({
    id, title: titles.get(id), terms: terms[i]!,
  })), seen);
  if (native) {
    for (const { source, target, score, shared } of native) {
      const words = shared.slice(0, 3).map(item => item.term);
      connect(source, target, "related", "共同关键词 · " + words.join("、"), Math.min(1, score));
    }
    return;
  }
  terms.forEach((list, index) => {
    for (const { term, weight } of list) {
      const bucket = postings.get(term) ?? [];
      if (bucket.length <= 32) bucket.push({ id: topics[index]!.id, weight });
      postings.set(term, bucket);
    }
  });
  const ranked: { source: string; target: string; score: number; words: string[] }[] = [];
  terms.forEach((list, index) => {
    const source = topics[index]!.id;
    const scores = new Map<string, { score: number; words: string[] }>();
    for (const { term, weight } of list) {
      const bucket = postings.get(term)!;
      if (bucket.length > 32) continue;
      for (const other of bucket) {
        if (source >= other.id) continue;
        const match = scores.get(other.id) ?? { score: 0, words: [] };
        match.score += weight * other.weight;
        match.words.push(term);
        scores.set(other.id, match);
      }
    }
    for (const [target, match] of scores) {
      const sharedTitleTerm = match.words.some(
        (word) => titles.get(source)!.includes(word) && titles.get(target)!.includes(word),
      );
      if (match.score >= 0.1 && (match.words.length >= 2 || sharedTitleTerm || match.score >= 0.23))
        ranked.push({ source, target, ...match });
    }
  });
  const degree = new Map<string, number>();
  ranked.sort((a, b) => b.score - a.score);
  for (const { source, target, score, words } of ranked) {
    if ((degree.get(source) ?? 0) >= 2 || (degree.get(target) ?? 0) >= 2) continue;
    if (
      connect(
        source,
        target,
        "related",
        "共同关键词 · " + words.slice(0, 3).join("、"),
        Math.min(1, score),
      )
    ) {
      for (const id of [source, target]) degree.set(id, (degree.get(id) ?? 0) + 1);
    }
  }
}
