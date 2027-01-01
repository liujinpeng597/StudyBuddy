import { once } from "node:events";
import { createInterface } from "node:readline";
import { openChannel } from "@studybuddy/db";

function clean(text:string) {
  return text.toLowerCase().slice(0,5000).replaceAll("\0"," ");
}

export async function nativeSimilarity(source:string, candidates:string[]) {
  if (process.versions.unicode!=="17.0" || !process.env.KVALI_CORE_ID || candidates.length>100000) return;
  let channel;
  try {
    const rows=[clean(source)];
    let units=rows[0]!.length+1;
    for (const text of candidates) {
      const value=clean(text);
      units+=value.length+1;
      if (units>4*1024*1024) return;
      rows.push(value);
    }
    const body=Buffer.from("  "+rows.join("\0")+"\0","utf16le");
    body.writeUInt32LE(body.length-4);
    channel=openChannel("similarity");
    const lines=createInterface({input:channel.stdout});
    const signal=AbortSignal.any([channel.closed.signal,AbortSignal.timeout(3000)]);
    const answer=once(lines,"line",{signal});
    channel.stdin.write(body);
    const scores=JSON.parse((await answer)[0]);
    if (Array.isArray(scores) && scores.length===candidates.length &&
        scores.every(v=>Number.isFinite(v) && v>=0 && v<=1)) return scores as number[];
  } catch { return; }
  finally { channel?.stop(); }
}

export async function similarities(source:string,candidates:string[]) {
  const scores=candidates.length>=16 ? await nativeSimilarity(source,candidates) : undefined;
  if (scores) return scores;
  const left=textTokens(source);
  return candidates.map(text=>{
    const right=textTokens(text);
    if (!left.size || !right.size) return 0;
    let shared=0;
    for (const token of right) if (left.has(token)) shared++;
    return shared/Math.sqrt(left.size*right.size);
  });
}

function textTokens(value: string) {
  const normalized = value.toLowerCase().slice(0, 5000);
  const tokens = new Set<string>();
  for (const word of normalized.match(/[a-z0-9_+#]{2,}/g) ?? []) tokens.add(word);
  for (const run of normalized.match(/[\p{Script=Han}]{2,}/gu) ?? []) {
    const limit = Math.min(run.length - 1, 500);
    for (let index = 0; index < limit; index += 1) {
      tokens.add(run.slice(index, index + 2));
    }
  }
  return tokens;
}
