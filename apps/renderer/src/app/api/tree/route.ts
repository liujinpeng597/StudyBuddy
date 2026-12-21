import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/server/auth";
import { errorResponse } from "@/lib/server/http";
import { getKnowledgeTree } from "@/lib/server/tree";

export async function GET() {
  try {
    const user = await requireApiUser();
    return NextResponse.json(await getKnowledgeTree(user.id));
  } catch (error) {
    return errorResponse(error);
  }
}
