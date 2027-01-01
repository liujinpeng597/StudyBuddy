import { once } from "node:events";
import { createInterface } from "node:readline";
import { openChannel, query } from "@studybuddy/db";

type Plan = { ids:string[]; sort:boolean };
const kinds = { search:1, links:2, graph:4 };
type Event = { revision:string; note_id:string; impact:number };

// A missing plan means "load a fresh snapshot", never "no changes".
export async function indexPlan(owner:string, kind:keyof typeof kinds, cursor:number, head:number):Promise<Plan | undefined> {
  if (head===cursor) return {ids:[],sort:false};
  if (cursor<0 || head<cursor || head-cursor>4096 || !Number.isSafeInteger(head)) return;
  const {rows}=await query<Event>(
    "SELECT revision,note_id,impact FROM vault_search_changes WHERE user_id=$1 AND revision>$2 AND revision<=$3 ORDER BY revision",
    [owner,cursor,head]);
  if (!process.env.KVALI_CORE_ID) {
    if (rows.length!==head-cursor || rows.some((r,i)=>Number(r.revision)!==cursor+i+1)) return;
    return {ids:[...new Set(rows.map(r=>r.note_id))],sort:true};
  }
  let channel;
  try {
    channel=openChannel("index");
    const lines=createInterface({input:channel.stdout});
    const signal=AbortSignal.any([channel.closed.signal,AbortSignal.timeout(2500)]);
    const reply=once(lines,"line",{signal});
    const entries=rows.map(r=>[r.revision,r.note_id,r.impact].join(" "));
    channel.stdin.write([kinds[kind],cursor,head,rows.length,...entries].join(" ")+"\n");
    const [mode,...ids]=String((await reply)[0]).split(" ");
    const allowed=new Set(rows.map(r=>r.note_id));
    if ((mode==="patch" || mode==="sort") && ids.every(id=>allowed.has(id)))
      return {ids,sort:mode==="sort"};
  } catch { return; }
  finally { channel?.stop(); }
}

type Item = {id:string; relative_path:string};
type Snapshot<T> = {owner:string; head:number; dependency:string; rows:T[]; positions:Map<string,number>};

// Keep one immutable snapshot per consumer. In-flight readers retain their
// own array even when a later request publishes a newer version.
export function directoryIndex<T extends Item>(kind:"graph"|"links",columns:string) {
  let cache:Snapshot<T>|undefined;
  return async (owner:string)=>{
    const read=async(ids?:string[]) => (await query<T>(
      "SELECT "+columns+" FROM vault_notes n WHERE n.user_id=$1"+
      (ids?" AND n.id=ANY($2::uuid[])":" ORDER BY n.relative_path"),ids?[owner,ids]:[owner])).rows;
    const state=async()=>{
      const dependency=kind==="graph" ?
        "(SELECT id FROM import_jobs WHERE user_id=$1 AND status='completed' ORDER BY finished_at DESC NULLS LAST LIMIT 1)" : "''";
      const result=await query<{head:string;dependency:string}>(
        "SELECT COALESCE((SELECT revision FROM vault_search_heads WHERE user_id=$1),0) AS head,"+dependency+" AS dependency",[owner]);
      return result.rows[0]!;
    };
    const base=cache;
    const stamp=await state();
    const head=Number(stamp.head);
    if (!Number.isSafeInteger(head)) return read();
    const plan=base?.owner===owner && base.dependency===stamp.dependency ?
      await indexPlan(owner,kind,base.head,head) : undefined;
    if (base && plan && !plan.ids.length) {
      if (base===cache) cache={...base,head};
      return base.rows;
    }
    let rows:T[];
    if (base && plan) {
      const changed=await read(plan.ids);
      if (plan.sort) {
        // Database collation determines duplicate suffix priority.
        const order=await query<{id:string}>("SELECT id FROM vault_notes WHERE user_id=$1 ORDER BY relative_path",[owner]);
        const byId=new Map(changed.map(row=>[row.id,row]));
        rows=[];
        for (const {id} of order.rows) {
          const row=byId.get(id) ?? base.rows[base.positions.get(id) ?? -1];
          if (!row) return read();
          rows.push(row);
        }
      } else {
        if (changed.length!==plan.ids.length) return read();
        rows=base.rows.slice();
        for (const row of changed) {
          const i=base.positions.get(row.id);
          if (i===undefined) return read();
          rows[i]=row;
        }
      }
    } else rows=await read();
    const check=await state();
    if (check.head!==stamp.head || check.dependency!==stamp.dependency) return read();
    if (base===cache) cache=rows.length<=100000 ? {
      owner,head,dependency:stamp.dependency,rows,
      positions:base && plan && !plan.sort ? base.positions : new Map(rows.map((row,i)=>[row.id,i]))
    } : undefined;
    return rows;
  };
}
