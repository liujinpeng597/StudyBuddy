import { openChannel } from "@studybuddy/db";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { requireApiUser } from "@/lib/server/auth";

export async function GET() {
  await requireApiUser();
  if (!process.env.KVALI_CORE_ID) return new Response(null, { status: 503 });
  const channel = openChannel("performance");
  const lines = createInterface({ input: channel.stdout });
  try {
    const signal = AbortSignal.any([channel.closed.signal, AbortSignal.timeout(2000)]);
    const [line] = await once(lines, "line", { signal });
    return Response.json(JSON.parse(line), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return new Response(null, { status: 503 });
  } finally {
    lines.close();
    channel.stop();
  }
}
