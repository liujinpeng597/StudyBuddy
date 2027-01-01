import { readdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

async function list(home: string) {
  const files = await readdir(path.join(home,"backups-v1")).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  return files.filter(name => /^\d{13}\.bak$/.test(name)).map(name => name.slice(0,13)).sort().reverse();
}

export async function GET() {
  try {
    await requireApiUser();
    const home = process.env.KVALI_BACKUP_HOME;
    if (!home) return jsonError("本地备份不可用",503);
    const read = (name: string) => readFile(path.join(home,name),"utf8").catch(()=>"");
    return Response.json({ ids:await list(home), pending:await read("backup-request"),
      status:await read("backup-status") }, { headers: {"Cache-Control":"no-store"} });
  } catch(error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    await requireApiUser();
    const home = process.env.KVALI_BACKUP_HOME;
    if (!home) return jsonError("本地备份不可用",503);
    const { id } = await request.json();
    const file = path.join(home,"backup-request");
    if (id === null) await rm(file,{force:true});
    else if ((await list(home)).includes(id)) await writeFile(file,id,{flag:"wx"});
    else return jsonError("备份不存在",404);
    return Response.json({ok:true});
  } catch(error) { return errorResponse(error); }
}
