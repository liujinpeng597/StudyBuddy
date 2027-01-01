import { openChannel } from "@studybuddy/db";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { z } from "zod";

const section = z.tuple([z.number().int().min(1).max(6), z.string(), z.array(z.string()), z.string()]);
const structure = z.tuple([z.array(section), z.string()]);
type Structure = z.infer<typeof structure>;

// Reuse one authenticated channel and keep only the current document in memory.
export async function* parseDocuments<T extends { content: string }>(notes: T[]) {
  let channel: ReturnType<typeof openChannel> | undefined;
  let lines: ReturnType<typeof createInterface> | undefined;
  let enabled = Boolean(process.env.KVALI_CORE_ID);
  try {
    for (const note of notes) {
      const text = note.content;
      let parsed: Structure | undefined;
      // Keep JS whitespace semantics and ambiguous multi-backtick spans.
      if (enabled && text.length <= 4194304 && Buffer.byteLength(text) <= 4194304 &&
          !/[^\S \t\r\n\v\f]|\r(?!\n)|^(?! {0,3}\x60{3,}).*\x60{2}/m.test(text)) {
        try {
          channel ??= openChannel("markdown");
          lines ??= createInterface({ input: channel.stdout });
          const signal = AbortSignal.any([channel.closed.signal, AbortSignal.timeout(3000)]);
          const reply = once(lines, "line", { signal });
          channel.stdin.write(Buffer.byteLength(text) + "\n" + text);
          parsed = structure.parse(JSON.parse((await reply)[0]));
        } catch {
          channel?.stop();
          enabled = false;
        }
      }
      const [sections, body] = parsed ?? parseLocal(text);
      yield { note, sections, body };
    }
  } finally {
    lines?.close();
    channel?.stop();
  }
}

function parseLocal(markdown: string): Structure {
  const sections: Structure[0] = [];
  const body: string[] = [];
  let fence = "";
  let current: Structure[0][number] | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = "";
      continue;
    }
    if (marker) {
      fence = marker[1]!;
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})(\s+.+)$/.exec(line);
    if (heading) {
      current = [heading[1]!.length, heading[2]!, [], ""];
      sections.push(current);
      continue;
    }
    const plain = line.replace(/(\x60+).*?\1/g, "");
    body.push(plain);
    if (current && line.trim()) {
      if (current[3]) current[3] += "\n";
      current[3] += line;
      for (const m of plain.matchAll(
        /(?<![\\!])(?:\[\[#([^\]|]+)(?:\|[^\]]+)?\]\]|\[[^\]]*\]\(#([^)]+)\))/g,
      )) current[2].push(m[1] ?? m[2]!);
    }
  }
  return [sections, body.join("\n")];
}
