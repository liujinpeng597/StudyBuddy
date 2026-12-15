import { z } from "zod";
import { ReviewView } from "@/components/review/review-view";

export default async function ReviewPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const initialTab = params.tab === "mistakes" || params.tab === "history" ? params.tab : "practice";
  const setId = z.uuid().safeParse(params.setId).data;
  const questionId = z.uuid().safeParse(params.question).data;
  return (
    <ReviewView
      key={`${initialTab}-${setId}-${questionId}`}
      initialTab={initialTab}
      setId={setId}
      questionId={questionId}
    />
  );
}
