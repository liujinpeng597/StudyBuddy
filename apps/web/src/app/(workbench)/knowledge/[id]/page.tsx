import { KnowledgeCardReader } from "@/components/knowledge/knowledge-card-reader";

export default async function KnowledgePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <KnowledgeCardReader nodeId={id} />;
}
