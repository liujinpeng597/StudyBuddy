import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { openChannel } from "./core-channel.cjs";

type Row = {path:string; title:string; links:string[]};
type Snapshot = { identity?:object; revision:string; rows:Row[] };
let previous: Snapshot | undefined;
const limit = 16 * 1024 * 1024;

async function request(body:Buffer) {
  const channel = openChannel("links");
  try {
    const lines = createInterface({input:channel.stdout});
    const signal = AbortSignal.any([channel.closed.signal,AbortSignal.timeout(2500)]);
    const answer = once(lines,"line",{signal});
    channel.stdin.write(body);
    return (await answer)[0] as string;
  } finally { channel.stop(); }
}

function same(a:Row, b?:Row) {
  return b && a.path===b.path && a.title===b.title && a.links.length===b.links.length &&
    a.links.every((name,i)=>name===b.links[i]);
}

// The native process owns one snapshot. A restart or competing writer rejects
// the old token; replay a complete directory once, otherwise let the caller fall back.
export async function nativeLinks(rows:Row[], focus:number, identity?:object) {
  if (!process.env.KVALI_CORE_ID || focus<0 || focus>=rows.length || rows.length>100000) return;
  try {
    let base=previous;
    for (let attempt=0;attempt<2;attempt++) {
      const changes:string[]=[];
      const reused=identity && identity===base?.identity;
      const copy:Row[]=reused ? base!.rows : [];
      let size=0, suffixBytes=0, references=0;
      for (let i=0;!reused && i<rows.length;i++) {
        const row=rows[i]!;
        const old=base?.rows[i];
        if (same(row,old)) {
          copy.push(old!);
          continue;
        }
        if (!row.path || row.path.length>4096 || row.path.includes("\0") || row.title.includes("\0") ||
            row.links.some(name=>!name || /[\0\n]/.test(name))) return;
        copy.push({path:row.path,title:row.title,links:row.links.slice()});
        changes.push(String(i),row.path,row.title,row.links.join("\n"));
      }
      const changed=changes.length>0 || base?.rows.length!==rows.length;
      if (changed) {
        for (const row of copy) {
          size+=row.path.length+row.title.length+5;
          for (const name of row.links) size+=name.length+1;
          for (let p=row.path.indexOf("/");p!==-1;p=row.path.indexOf("/",p+1))
            suffixBytes+=row.path.length-p;
          references+=row.links.length;
          if (size>limit || suffixBytes>limit || references>1000000) return;
        }
      }
      const revision=changed ? randomBytes(16).toString("hex") : base!.revision;
      const fields=[base?.revision ?? "",revision,String(rows.length),String(focus),...changes];
      const body=Buffer.from("    "+fields.join("\0")+"\0");
      if (body.length-4>limit) return;
      body.writeUInt32LE(body.length-4);
      const response=await request(body);
      if (response==="reset") { base=undefined; continue; }
      const data=JSON.parse(response);
      if (Array.isArray(data) && data.length===2 && data.every(list=>Array.isArray(list) &&
          list.every(i=>Number.isInteger(i) && i>=0 && i<rows.length && i!==focus))) {
        if (changed) previous={revision,rows:copy,identity};
        return data as [number[],number[]];
      }
      return;
    }
  } catch { return; }
}
