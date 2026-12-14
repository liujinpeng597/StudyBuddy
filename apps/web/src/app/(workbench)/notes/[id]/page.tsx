import { DocumentTabsWorkspace } from "@/components/workbench/document-tabs-workspace";

export default async function NotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DocumentTabsWorkspace noteId={id} />;
}
