import { requireApiUser } from "@/lib/server/auth";

export async function GET() {
  return Response.json(await requireApiUser());
}
