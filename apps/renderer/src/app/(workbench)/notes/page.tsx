import { requireUser } from "@/lib/server/auth";
import { DocumentTabsWorkspace } from "@/components/workbench/document-tabs-workspace";

export default async function NotesPage() {
  return <DocumentTabsWorkspace workspace={(await requireUser()).id} noteId={null} />;
}
