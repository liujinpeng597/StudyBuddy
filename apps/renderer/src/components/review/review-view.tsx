"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  ClipboardList,
  Clock3,
  FileText,
  Folder,
  FolderOpen,
  History,
  LoaderCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  XCircle
} from "lucide-react";
import { useToast } from "@/components/ui/toast-provider";
import {
  buildQuizScopeTree,
  countFolderNotes,
  filterQuizScopeTree,
  findScopeFolder,
  type QuizScopeFolderNode
} from "@/lib/quiz-scope-tree";

type QuestionType =
  | "single_choice"
  | "multiple_choice"
  | "fill_blank"
  | "true_false"
  | "short_answer";

type Question = {
  id: string;
  type: QuestionType;
  prompt: string;
  options: string[];
  answerKey: string | string[] | null;
  correctIndexes: number[];
  explanation: string;
  rubric: string[];
  sourceNodeIds: string[];
  sourceTitle: string | null;
  sourceRoute: string;
};

type Feedback = {
  correct?: boolean;
  explanation?: string;
  correctAnswer?: unknown;
  ai?: boolean;
  evaluation?: {
    coveredPoints: string[];
    missingPoints: string[];
    incorrectPoints: string[];
    clarityFeedback: string;
    score: number;
    confidence: number;
  };
  lowConfidence?: boolean;
  unavailable?: boolean;
  message?: string;
  rubric?: string[];
};

type AttemptRecord = {
  id: string;
  questionId: string;
  jobId: string | null;
  setId: string | null;
  type: QuestionType;
  prompt: string;
  options: string[];
  answerKey: unknown;
  correctIndexes: number[];
  explanation: string;
  rubric: string[];
  sourceTitle: string | null;
  answer: unknown;
  score: number | null;
  feedback: Record<string, unknown>;
  createdAt: string;
  isCorrect: boolean | null;
  mistakeDismissed: boolean;
};

type Tab = "practice" | "mistakes" | "history";

type NoteOption = {
  id: string;
  title: string;
  relativePath: string;
};

type QuizScope = "random" | "folder" | "note";

type QuizSetSummary = {
  id: string;
  title: string;
  mode: QuizScope;
  questionTypes: QuestionType[];
  questionCount: number;
  createdAt: string;
  answered: number;
  correct: number;
  mistakes: number;
};

const tabs: Array<{ id: Tab; label: string; icon: typeof ClipboardList }> = [
  { id: "practice", label: "做题", icon: ClipboardList },
  { id: "mistakes", label: "错题表", icon: CircleAlert },
  { id: "history", label: "做题记录", icon: History }
];

const mistakePageSize = 50;

async function fetchAttempts(params: URLSearchParams) {
  const response = await fetch(`/api/attempts?${params}`, { cache: "no-store" });
  const data = (await response.json()) as {
    attempts: AttemptRecord[];
    total?: number;
    error?: string;
  };
  if (!response.ok) throw new Error(data.error ?? "作答记录加载失败");
  return data;
}

export function ReviewView({
  initialTab = "practice",
  setId: requestedSet,
  questionId
}: { initialTab?: Tab; setId?: string; questionId?: string }) {
  const { showToast } = useToast();
  const [questions, setQuestions] = useState<Question[]>([]);
  const [mistakes, setMistakes] = useState<AttemptRecord[]>([]);
  const [mistakeTotal, setMistakeTotal] = useState(0);
  const [progress, setProgress] = useState<AttemptRecord[]>([]);
  const [attempts, setAttempts] = useState<AttemptRecord[]>([]);
  const [sets, setSets] = useState<QuizSetSummary[]>([]);
  const [notes, setNotes] = useState<NoteOption[]>([]);
  const [currentSet, setCurrentSet] = useState<QuizSetSummary | null>(null);
  const [scope, setScope] = useState<QuizScope>("random");
  const [selectedFolderPath, setSelectedFolderPath] = useState("");
  const [selectedNoteId, setSelectedNoteId] = useState("");
  const [selectedTypes, setSelectedTypes] = useState<QuestionType[]>([
    "single_choice",
    "multiple_choice",
    "fill_blank",
    "true_false",
    "short_answer"
  ]);
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [feedback, setFeedback] = useState<Record<string, Feedback>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [deletingSetId, setDeletingSetId] = useState<string | null>(null);
  const [dismissingMistakeId, setDismissingMistakeId] = useState<string | null>(null);
  const [clearingMistakes, setClearingMistakes] = useState(false);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [error, setError] = useState("");

  const loadMistakes = useCallback(async (offset = 0) => {
    const page = await fetchAttempts(
      new URLSearchParams({
        view: "mistakes",
        limit: String(mistakePageSize),
        offset: String(offset)
      })
    );
    setMistakes((previous) =>
      offset
        ? [
            ...previous,
            ...page.attempts.filter((row) => !previous.some((old) => old.id === row.id))
          ]
        : page.attempts
    );
    setMistakeTotal(page.total ?? 0);
  }, []);

  const loadProgress = useCallback(async (items: Question[]) => {
    const params = new URLSearchParams({ view: "progress" });
    for (const item of items) params.append("question", item.id);
    setProgress(items.length ? (await fetchAttempts(params)).attempts : []);
  }, []);

  const loadData = useCallback(
    async (setId?: string) => {
      const questionUrl = setId
        ? `/api/questions?setId=${encodeURIComponent(setId)}`
        : "/api/questions";
      const [questionResponse, attemptResponse, setResponse, noteResponse] = await Promise.all([
        fetch(questionUrl, { cache: "no-store" }),
        fetch("/api/attempts?limit=500", { cache: "no-store" }),
        fetch("/api/quiz-sets", { cache: "no-store" }),
        fetch("/api/notes", { cache: "no-store" }),
        loadMistakes()
      ]);
      const questionData = (await questionResponse.json()) as {
        questions?: Question[];
        set?: Omit<QuizSetSummary, "answered" | "correct" | "mistakes">;
        error?: string;
      };
      const attemptData = (await attemptResponse.json()) as {
        attempts?: AttemptRecord[];
        error?: string;
      };
      const setData = (await setResponse.json()) as { sets?: QuizSetSummary[] };
      const noteData = (await noteResponse.json()) as { notes?: NoteOption[] };
      if (!questionResponse.ok) throw new Error(questionData.error ?? "题目加载失败");
      if (!attemptResponse.ok) throw new Error(attemptData.error ?? "作答记录加载失败");
      await loadProgress(questionData.questions ?? []);
      setQuestions(questionData.questions ?? []);
      setAttempts(attemptData.attempts ?? []);
      setSets(setData.sets ?? []);
      const loadedNotes = noteData.notes ?? [];
      setNotes(loadedNotes);
      setSelectedNoteId((current) =>
        loadedNotes.some((note) => note.id === current) ? current : (loadedNotes[0]?.id ?? "")
      );
      const scopeTree = buildQuizScopeTree(loadedNotes);
      setSelectedFolderPath((current) =>
        current && findScopeFolder(scopeTree, current)
          ? current
          : (scopeTree.folders[0]?.path ?? "")
      );
      setCurrentSet(
        questionData.set
          ? {
              ...questionData.set,
              answered: 0,
              correct: 0,
              mistakes: 0
            }
          : null
      );
      setCurrentIndex(0);
      return questionData.questions ?? [];
    },
    [loadMistakes, loadProgress]
  );

  useEffect(() => {
    void Promise.resolve()
      .then(() => loadData(requestedSet))
      .then((items) => {
        if (!questionId) return;
        const index = items.findIndex((question) => question.id === questionId);
        if (index >= 0) setCurrentIndex(index);
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : "测试加载失败"))
      .finally(() => setLoading(false));
  }, [loadData, requestedSet, questionId]);

  const latestByQuestion = useMemo(
    () => new Map(progress.map((attempt) => [attempt.questionId, attempt])),
    [progress]
  );
  const answeredCount = useMemo(
    () => questions.filter((question) => latestByQuestion.has(question.id)).length,
    [questions, latestByQuestion]
  );
  const correctCount = useMemo(
    () =>
      questions.filter((question) => latestByQuestion.get(question.id)?.isCorrect === true)
        .length,
    [questions, latestByQuestion]
  );
  const wrongCount = questions.filter((q) => latestByQuestion.get(q.id)?.isCorrect === false).length;
  const currentQuestion = questions[currentIndex] ?? null;
  const currentAttempt = currentQuestion
    ? latestByQuestion.get(currentQuestion.id)
    : undefined;

  async function refreshAttempts() {
    const [attemptResponse, setResponse] = await Promise.all([
      fetch("/api/attempts?limit=500", { cache: "no-store" }),
      fetch("/api/quiz-sets", { cache: "no-store" }),
      loadMistakes(),
      loadProgress(questions)
    ]);
    const data = (await attemptResponse.json()) as { attempts?: AttemptRecord[]; error?: string };
    const setData = (await setResponse.json()) as { sets?: QuizSetSummary[] };
    if (!attemptResponse.ok) throw new Error(data.error ?? "作答记录刷新失败");
    setAttempts(data.attempts ?? []);
    setSets(setData.sets ?? []);
  }

  async function submit(question: Question) {
    setBusy(question.id);
    try {
      const response = await fetch("/api/attempts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          questionId: question.id,
          answer: answers[question.id] ?? ""
        })
      });
      const data = (await response.json()) as Feedback & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "提交失败");
      setFeedback((current) => ({ ...current, [question.id]: data }));
      await refreshAttempts();
      if (data.unavailable) {
        showToast("AI 评卷暂时不可用，已保留本次作答。", "info");
      } else if (data.correct === false || (data.evaluation && data.evaluation.score < 3.5)) {
        showToast("本题已加入错题表", "info");
      } else if (data.evaluation) {
        showToast("AI 评卷通过，作答已保存。");
      } else {
        showToast("作答已保存。");
      }
    } catch (cause) {
      setFeedback((current) => ({
        ...current,
        [question.id]: { message: cause instanceof Error ? cause.message : "提交失败" }
      }));
    } finally {
      setBusy(null);
    }
  }

  async function generateMore() {
    if (!selectedTypes.length) {
      showToast("至少选择一种题型。", "error");
      return;
    }
    if (scope === "note" && !selectedNoteId) {
      showToast("请选择要出题的文档。", "error");
      return;
    }
    if (scope === "folder" && !selectedFolderPath) {
      showToast("请选择要出题的文件夹。", "error");
      return;
    }
    setGenerating(true);
    try {
      const response = await fetch("/api/questions/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: scope,
          noteId: scope === "note" ? selectedNoteId : undefined,
          folderPath: scope === "folder" ? selectedFolderPath : undefined,
          types: selectedTypes,
          count: 10
        })
      });
      const data = (await response.json()) as { created?: number; setId?: string; error?: string };
      if (!response.ok) throw new Error(data.error ?? "新题生成失败");
      await loadData(data.setId);
      showToast(`已生成一套 ${data.created ?? 0} 道题`);
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "新题生成失败", "error");
    } finally {
      setGenerating(false);
    }
  }

  async function retryAttempt(attempt: AttemptRecord) {
    let targetQuestions = questions;
    let index = targetQuestions.findIndex((question) => question.id === attempt.questionId);
    if (index < 0) {
      setBusy("retry");
      try {
        targetQuestions = await loadData(attempt.setId ?? undefined);
        index = targetQuestions.findIndex((item) => item.id === attempt.questionId);
        if (index < 0) throw new Error("原题已不可用");
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : "原题加载失败", "error");
        setBusy(null);
        return;
      }
      setBusy(null);
    }
    if (index >= 0) setCurrentIndex(index);
    setFeedback((current) => {
      const next = { ...current };
      delete next[attempt.questionId];
      return next;
    });
    setTab("practice");
  }

  async function openSet(setId: string) {
    setLoading(true);
    try {
      await loadData(setId);
      setAnswers({});
      setFeedback({});
      setTab("practice");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "套题加载失败", "error");
    } finally {
      setLoading(false);
    }
  }

  async function deleteSet(setId: string) {
    const target = sets.find((item) => item.id === setId);
    const message = target
      ? `确认删除试卷“${target.title}”？这套题的作答记录也会一起删除。`
      : "确认删除当前试卷？这套题的作答记录也会一起删除。";
    if (!confirm(message)) return;
    setDeletingSetId(setId);
    try {
      const response = await fetch(`/api/quiz-sets/${encodeURIComponent(setId)}`, {
        method: "DELETE"
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "试卷删除失败");
      if (currentSet?.id === setId) {
        setAnswers({});
        setFeedback({});
      }
      await loadData();
      showToast("试卷已删除。");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "试卷删除失败", "error");
    } finally {
      setDeletingSetId(null);
    }
  }

  async function dismissMistake(attemptId: string) {
    setDismissingMistakeId(attemptId);
    try {
      const response = await fetch("/api/attempts/mistakes", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attemptIds: [attemptId] })
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "移除错题失败");
      await refreshAttempts();
      showToast("已从错题本移除。");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "移除错题失败", "error");
    } finally {
      setDismissingMistakeId(null);
    }
  }

  async function clearMistakes() {
    if (!confirm("确认清空错题本？作答历史会保留。")) return;
    setClearingMistakes(true);
    try {
      const response = await fetch("/api/attempts/mistakes", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: "{}"
      });
      const data = (await response.json()) as { dismissed?: number; error?: string };
      if (!response.ok) throw new Error(data.error ?? "清空错题本失败");
      await refreshAttempts();
      showToast(`已清空 ${data.dismissed ?? 0} 道错题。`);
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "清空错题本失败", "error");
    } finally {
      setClearingMistakes(false);
    }
  }

  function moveQuestion(direction: -1 | 1) {
    setCurrentIndex((index) =>
      Math.max(0, Math.min(questions.length - 1, index + direction))
    );
  }

  function moveToNextUnanswered() {
    const next = questions.findIndex(
      (question, index) => index > currentIndex && !latestByQuestion.has(question.id)
    );
    if (next >= 0) setCurrentIndex(next);
    else moveQuestion(1);
  }

  if (error) {
    return (
      <div className="mx-auto max-w-5xl rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
        {error}
      </div>
    );
  }

  return (
    <section className="mx-auto max-w-5xl rounded-2xl bg-slate-50 px-4 py-5 text-slate-900 sm:px-6 sm:py-7">
      <header className="flex flex-col gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-slate-950">测试与错题</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 shadow-sm transition-colors hover:bg-slate-100"
            type="button"
            disabled={loading}
            onClick={() => {
              setLoading(true);
              void Promise.resolve()
                .then(() => loadData())
                .catch((cause) =>
                  showToast(cause instanceof Error ? cause.message : "刷新失败", "error")
                )
                .finally(() => setLoading(false));
            }}
          >
            <RefreshCw size={16} strokeWidth={1.5} />
            刷新
          </button>
        </div>
      </header>

      <div className="mt-5 grid grid-cols-3 gap-3">
        <Metric label="题目" value={questions.length} />
        <Metric label="已答" value={answeredCount} />
        <Metric label="错题" value={mistakeTotal} tone="danger" />
      </div>

      <div className="mt-5 flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist">
        {tabs.map((item) => {
          const Icon = item.icon;
          const count =
            item.id === "mistakes"
              ? mistakeTotal
              : item.id === "history"
                ? sets.length || attempts.length
                : questions.length;
          return (
            <button
              className={`flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-sm transition-colors ${
                tab === item.id
                  ? "border-emerald-700 font-medium text-slate-950"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
            >
              <Icon size={16} strokeWidth={1.5} />
              {item.label}
              <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-500">
                {count}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-5">
        {tab === "practice" ? (
          <>
            <QuizBuilder
              deletingCurrentSet={currentSet ? deletingSetId === currentSet.id : false}
              generating={generating}
              notes={notes}
              onDeleteCurrentSet={
                currentSet ? () => void deleteSet(currentSet.id) : undefined
              }
              onGenerate={generateMore}
              onScopeChange={setScope}
              onSelectedFolderChange={setSelectedFolderPath}
              onSelectedNoteChange={setSelectedNoteId}
              onToggleType={(type) =>
                setSelectedTypes((current) =>
                  current.includes(type)
                    ? current.filter((item) => item !== type)
                    : [...current, type]
                )
              }
              scope={scope}
              selectedFolderPath={selectedFolderPath}
              selectedNoteId={selectedNoteId}
              selectedTypes={selectedTypes}
              setTitle={currentSet?.title ?? null}
            />
            {loading ? (
            <LoadingPanel />
          ) : currentQuestion ? (
            <div className="grid gap-4 lg:grid-cols-[210px_minmax(0,1fr)]">
              <aside className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>答题进度</span>
                  <span className="font-mono tabular-nums">
                    {answeredCount}/{questions.length}
                  </span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-emerald-600 transition-[width] duration-300"
                    style={{
                      width: `${questions.length ? (answeredCount / questions.length) * 100 : 0}%`
                    }}
                  />
                </div>
                <div className="mt-4 grid grid-cols-6 gap-2 lg:grid-cols-5">
                  {questions.map((question, index) => {
                    const attempt = latestByQuestion.get(question.id);
                    const active = index === currentIndex;
                    return (
                      <button
                        className={`grid size-8 place-items-center rounded-md border font-mono text-xs tabular-nums transition-colors ${
                          active
                            ? "border-slate-900 bg-slate-900 text-white"
                            : attempt?.isCorrect === true
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                              : attempt?.isCorrect === false
                                ? "border-red-200 bg-red-50 text-red-700"
                                : "border-slate-200 bg-white text-slate-500 hover:bg-slate-100"
                        }`}
                        key={question.id}
                        type="button"
                        aria-label={`第 ${index + 1} 题`}
                        aria-current={active ? "step" : undefined}
                        onClick={() => setCurrentIndex(index)}
                      >
                        {index + 1}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-4 space-y-1.5 border-t border-slate-100 pt-3 text-xs text-slate-500">
                  <Legend className="bg-emerald-500" label={`答对 ${correctCount}`} />
                  <Legend className="bg-red-500" label={`错题 ${wrongCount}`} />
                  <Legend className="bg-slate-300" label="未作答" />
                </div>
              </aside>

              <article className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
                  <div className="flex items-center gap-2">
                    <span className="rounded-md bg-slate-900 px-2 py-1 font-mono text-xs tabular-nums text-white">
                      {String(currentIndex + 1).padStart(2, "0")}
                    </span>
                    <span className="text-sm font-medium text-slate-700">
                      {typeLabel(currentQuestion.type)}
                    </span>
                  </div>
                  {currentQuestion.sourceNodeIds[0] ? (
                    <a
                      className="text-xs text-emerald-700 hover:text-emerald-800"
                      href={currentQuestion.sourceRoute || `/knowledge/${currentQuestion.sourceNodeIds[0]}`}
                    >
                      {currentQuestion.sourceTitle ?? "查看来源"}
                    </a>
                  ) : null}
                </div>
                <div className="p-5 sm:p-6">
                  <h2 className="text-xl font-semibold leading-8 text-slate-900">
                    {currentQuestion.prompt}
                  </h2>
                  <div className="mt-5">
                    {renderAnswerControl(
                      currentQuestion,
                      answers[currentQuestion.id],
                      (value) =>
                        setAnswers((current) => ({
                          ...current,
                          [currentQuestion.id]: value
                        }))
                    )}
                  </div>
                  {feedback[currentQuestion.id] ? (
                    <AnswerFeedback
                      feedback={feedback[currentQuestion.id]!}
                      question={currentQuestion}
                    />
                  ) : currentAttempt ? (
                    <PreviousAttempt attempt={currentAttempt} />
                  ) : null}
                  <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
                    <div className="flex gap-2">
                      <button
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-40"
                        type="button"
                        disabled={currentIndex === 0}
                        onClick={() => moveQuestion(-1)}
                      >
                        <ArrowLeft size={15} strokeWidth={1.5} />
                        上一题
                      </button>
                      <button
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-40"
                        type="button"
                        disabled={currentIndex === questions.length - 1}
                        onClick={() => moveQuestion(1)}
                      >
                        下一题
                        <ArrowRight size={15} strokeWidth={1.5} />
                      </button>
                    </div>
                    <div className="flex gap-2">
                      {feedback[currentQuestion.id] ? (
                        <button
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-sm text-emerald-800 transition-colors hover:bg-emerald-100"
                          type="button"
                          onClick={moveToNextUnanswered}
                        >
                          下一道未答题
                          <ArrowRight size={15} strokeWidth={1.5} />
                        </button>
                      ) : null}
                      <button
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-700 px-4 text-sm font-medium text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        disabled={
                          busy === currentQuestion.id || !hasAnswer(answers[currentQuestion.id])
                        }
                        onClick={() => submit(currentQuestion)}
                      >
                        {busy === currentQuestion.id ? (
                          <LoaderCircle className="animate-spin" size={15} strokeWidth={1.5} />
                        ) : (
                          <Check size={15} strokeWidth={1.5} />
                        )}
                        提交答案
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            </div>
          ) : (
            <EmptyQuestions onGenerate={generateMore} generating={generating} />
          )}
          </>
        ) : null}

        {tab === "mistakes" ? (
          <>
            <MistakeTable
              total={mistakeTotal}
              attempts={mistakes}
              busy={busy === "retry"}
              clearing={clearingMistakes}
              dismissingId={dismissingMistakeId}
              onClear={clearMistakes}
              onDismiss={dismissMistake}
              onRetry={retryAttempt}
            />
            {mistakes.length < mistakeTotal && (
              <button
                className="button"
                type="button"
                disabled={busy === "more"}
                onClick={async () => {
                  setBusy("more");
                  try {
                    await loadMistakes(mistakes.length);
                  } catch {
                    showToast("加载错题失败，请重试。", "error");
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                加载更多错题
              </button>
            )}
          </>
        ) : null}

        {tab === "history" ? (
          <AttemptHistory
            attempts={attempts}
            deletingSetId={deletingSetId}
            onDeleteSet={(setId) => void deleteSet(setId)}
            onOpenSet={openSet}
            sets={sets}
          />
        ) : null}
      </div>
    </section>
  );
}

function QuizBuilder({
  deletingCurrentSet,
  generating,
  notes,
  onDeleteCurrentSet,
  onGenerate,
  onScopeChange,
  onSelectedFolderChange,
  onSelectedNoteChange,
  onToggleType,
  scope,
  selectedFolderPath,
  selectedNoteId,
  selectedTypes,
  setTitle
}: {
  deletingCurrentSet: boolean;
  generating: boolean;
  notes: NoteOption[];
  onDeleteCurrentSet?: () => void;
  onGenerate: () => void;
  onScopeChange: (scope: QuizScope) => void;
  onSelectedFolderChange: (folderPath: string) => void;
  onSelectedNoteChange: (noteId: string) => void;
  onToggleType: (type: QuestionType) => void;
  scope: QuizScope;
  selectedFolderPath: string;
  selectedNoteId: string;
  selectedTypes: QuestionType[];
  setTitle: string | null;
}) {
  const [scopeQuery, setScopeQuery] = useState("");
  const scopeTree = useMemo(() => buildQuizScopeTree(notes), [notes]);
  const filteredTree = useMemo(
    () => filterQuizScopeTree(scopeTree, scopeQuery),
    [scopeTree, scopeQuery]
  );
  const selectedFolder =
    scope === "folder" && selectedFolderPath
      ? findScopeFolder(scopeTree, selectedFolderPath)
      : null;
  const selectedNote = notes.find((note) => note.id === selectedNoteId) ?? null;
  const forceExpanded = Boolean(scopeQuery.trim());
  const allTypes: QuestionType[] = [
    "single_choice",
    "multiple_choice",
    "fill_blank",
    "true_false",
    "short_answer"
  ];

  function chooseFolder(folderPath: string) {
    onSelectedFolderChange(folderPath);
    onScopeChange("folder");
  }

  function chooseNote(noteId: string) {
    onSelectedNoteChange(noteId);
    onScopeChange("note");
  }

  return (
    <div className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-slate-800">生成一套新题</h2>
        </div>
        {setTitle ? (
          <div className="flex items-center gap-1.5">
            <span className="rounded-md bg-emerald-50 px-2 py-1 text-xs text-emerald-700">
              当前：{setTitle}
            </span>
            {onDeleteCurrentSet ? (
              <button
                aria-label="删除当前试卷"
                className="grid size-7 place-items-center rounded-md border border-slate-200 bg-white text-slate-400 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                title="删除当前试卷"
                type="button"
                disabled={deletingCurrentSet}
                onClick={onDeleteCurrentSet}
              >
                {deletingCurrentSet ? (
                  <LoaderCircle className="animate-spin" size={13} />
                ) : (
                  <Trash2 size={13} strokeWidth={1.5} />
                )}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="mt-4 grid gap-4">
        <div className="grid min-w-0 gap-2">
          <span className="text-xs font-medium text-slate-600">出题范围</span>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="flex shrink-0 flex-wrap gap-2" role="group" aria-label="出题范围">
              <button
                aria-pressed={scope === "random"}
                className={`h-9 rounded-lg border px-3 text-sm transition-colors ${
                  scope === "random"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
                type="button"
                onClick={() => onScopeChange("random")}
              >
                随机全库
              </button>
              <button
                aria-pressed={scope !== "random"}
                className={`h-9 rounded-lg border px-3 text-sm transition-colors ${
                  scope !== "random"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
                type="button"
                onClick={() => {
                  if (scope === "random") {
                    onScopeChange(selectedFolderPath ? "folder" : selectedNoteId ? "note" : "folder");
                  }
                }}
              >
                按目录选择
              </button>
            </div>
          </div>
          {scope !== "random" ? (
            <div className="mt-1 overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70">
              <div className="relative border-b border-slate-200 bg-white">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                  size={15}
                />
                <input
                  aria-label="搜索出题目录"
                  className="h-10 w-full bg-transparent pl-9 pr-3 text-sm text-slate-700 outline-none placeholder:text-slate-400"
                  placeholder="搜索文件夹或笔记"
                  value={scopeQuery}
                  onChange={(event) => setScopeQuery(event.target.value)}
                />
              </div>
              <div
                aria-label="出题目录树"
                className="max-h-64 overflow-y-auto p-2"
                role="tree"
              >
                {filteredTree.folders.length || filteredTree.notes.length ? (
                  <>
                    {filteredTree.folders.map((folder) => (
                      <ScopeFolderItem
                        key={folder.path}
                        depth={0}
                        forceExpanded={forceExpanded}
                        node={folder}
                        onSelectFolder={chooseFolder}
                        onSelectNote={chooseNote}
                        scope={scope}
                        selectedFolderPath={selectedFolderPath}
                        selectedNoteId={selectedNoteId}
                      />
                    ))}
                    {filteredTree.notes.map((note) => (
                      <button
                        aria-label={`选择文档 ${note.relativePath}`}
                        aria-selected={scope === "note" && selectedNoteId === note.id}
                        className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
                          scope === "note" && selectedNoteId === note.id
                            ? "bg-emerald-50 font-medium text-emerald-800"
                            : "text-slate-700 hover:bg-white"
                        }`}
                        key={note.id}
                        role="treeitem"
                        type="button"
                        onClick={() => chooseNote(note.id)}
                      >
                        <FileText className="shrink-0 text-slate-400" size={14} />
                        <span className="truncate">{note.title}</span>
                      </button>
                    ))}
                  </>
                ) : (
                  <p className="px-2 py-4 text-center text-xs text-slate-500">
                    没有找到匹配的文件夹或笔记
                  </p>
                )}
              </div>
              <div className="border-t border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
                {scope === "folder" && selectedFolder
                  ? `将使用「${selectedFolder.path}」及子文件夹中的 ${countFolderNotes(selectedFolder)} 篇笔记出题`
                  : scope === "note" && selectedNote
                    ? `将只使用「${selectedNote.relativePath}」出题`
                    : scope === "folder"
                      ? "请选择一个文件夹"
                      : "请选择一篇文档"}
              </div>
            </div>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="grid min-w-0 gap-2">
            <span className="text-xs font-medium text-slate-600">题型</span>
            <div className="flex flex-wrap gap-2">
              {allTypes.map((type) => {
                const selected = selectedTypes.includes(type);
                return (
                  <button
                    aria-pressed={selected}
                    className={`rounded-full border px-3 py-1.5 text-xs transition-colors ${
                      selected
                        ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                        : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
                    }`}
                    key={type}
                    type="button"
                    onClick={() => onToggleType(type)}
                  >
                    {typeLabel(type)}
                  </button>
                );
              })}
            </div>
          </div>
          <button
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-60"
            type="button"
            disabled={generating}
            onClick={onGenerate}
          >
            {generating ? (
              <LoaderCircle className="animate-spin" size={16} />
            ) : (
              <Plus size={16} />
            )}
            {generating ? "正在生成" : "生成一套题"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ScopeFolderItem({
  depth,
  forceExpanded,
  node,
  onSelectFolder,
  onSelectNote,
  scope,
  selectedFolderPath,
  selectedNoteId
}: {
  depth: number;
  forceExpanded: boolean;
  node: QuizScopeFolderNode;
  onSelectFolder: (folderPath: string) => void;
  onSelectNote: (noteId: string) => void;
  scope: QuizScope;
  selectedFolderPath: string;
  selectedNoteId: string;
}) {
  const [expanded, setExpanded] = useState(true);
  const open = forceExpanded || expanded;
  const selected = scope === "folder" && selectedFolderPath === node.path;
  const paddingLeft = depth * 14;

  return (
    <div aria-expanded={open} aria-selected={selected} role="treeitem">
      <div className="flex items-center gap-1 rounded-md pr-1" style={{ paddingLeft }}>
        <button
          aria-label={open ? `折叠 ${node.name}` : `展开 ${node.name}`}
          className="grid size-7 shrink-0 place-items-center rounded-md text-slate-400 transition-colors hover:bg-white hover:text-slate-700"
          type="button"
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronDown
            className={`transition-transform ${open ? "" : "-rotate-90"}`}
            size={14}
          />
        </button>
        <button
          aria-label={`选择文件夹 ${node.path}`}
          className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
            selected ? "bg-emerald-50 font-medium text-emerald-800" : "text-slate-700 hover:bg-white"
          }`}
          type="button"
          onClick={() => onSelectFolder(node.path)}
        >
          {open ? (
            <FolderOpen className="shrink-0 text-emerald-600" size={15} />
          ) : (
            <Folder className="shrink-0 text-slate-400" size={15} />
          )}
          <span className="truncate">{node.name}</span>
          <span className="ml-auto rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-500">
            {countFolderNotes(node)}
          </span>
        </button>
      </div>
      {open ? (
        <div role="group">
          {node.folders.map((folder) => (
            <ScopeFolderItem
              key={folder.path}
              depth={depth + 1}
              forceExpanded={forceExpanded}
              node={folder}
              onSelectFolder={onSelectFolder}
              onSelectNote={onSelectNote}
              scope={scope}
              selectedFolderPath={selectedFolderPath}
              selectedNoteId={selectedNoteId}
            />
          ))}
          {node.notes.map((note) => {
            const noteSelected = scope === "note" && selectedNoteId === note.id;
            return (
              <button
                aria-label={`选择文档 ${note.relativePath}`}
                aria-selected={noteSelected}
                className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
                  noteSelected
                    ? "bg-emerald-50 font-medium text-emerald-800"
                    : "text-slate-700 hover:bg-white"
                }`}
                key={note.id}
                role="treeitem"
                style={{ paddingLeft: paddingLeft + 36 }}
                type="button"
                onClick={() => onSelectNote(note.id)}
              >
                <FileText className="shrink-0 text-slate-400" size={14} />
                <span className="truncate">{note.title}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function scopeLabel(mode: QuizScope): string {
  if (mode === "random") return "随机全库";
  if (mode === "folder") return "指定文件夹";
  return "指定文档";
}

function Metric({
  label,
  value,
  tone = "default"
}: {
  label: string;
  value: number;
  tone?: "default" | "danger";
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <div className="text-xs text-slate-500">{label}</div>
      <div
        className={`mt-1 font-mono text-2xl tabular-nums ${
          tone === "danger" && value > 0 ? "text-red-700" : "text-slate-900"
        }`}
      >
        {value}
      </div>
    </div>
  );
}

function Legend({ className, label }: { className: string; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className={`size-2 rounded-full ${className}`} />
      {label}
    </div>
  );
}

function renderAnswerControl(
  question: Question,
  value: string | string[] | undefined,
  onChange: (value: string | string[]) => void
) {
  if (question.type === "short_answer") {
    return (
      <textarea
        className="min-h-36 w-full resize-y rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-[15px] leading-7 text-slate-800 outline-none transition-colors placeholder:text-slate-400 focus:border-emerald-500 focus:bg-white"
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onChange(event.target.value)}
        aria-label="简答题答案"
      />
    );
  }
  if (question.type === "fill_blank") {
    return (
      <input
        className="h-12 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 text-[15px] text-slate-800 outline-none transition-colors placeholder:text-slate-400 focus:border-emerald-500 focus:bg-white"
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onChange(event.target.value)}
        aria-label="填空题答案"
      />
    );
  }
  const multiple = question.type === "multiple_choice";
  const selected = Array.isArray(value) ? value : [];
  return (
    <div className="grid gap-2.5">
      {question.options.map((option, index) => {
        const active = multiple ? selected.includes(String(index)) : value === String(index);
        return (
          <label
            className={`flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3.5 text-[15px] leading-6 transition-colors ${
              active
                ? "border-emerald-300 bg-emerald-50 text-slate-900"
                : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50"
            }`}
            key={`${question.id}-${index}`}
          >
            <input
              className="mt-1 accent-emerald-700"
              type={multiple ? "checkbox" : "radio"}
              name={question.id}
              checked={active}
              onChange={(event) => {
                if (multiple) {
                  onChange(
                    event.target.checked
                      ? [...selected, String(index)]
                      : selected.filter((item) => item !== String(index))
                  );
                } else {
                  onChange(String(index));
                }
              }}
            />
            <span>{option}</span>
          </label>
        );
      })}
    </div>
  );
}

function AnswerFeedback({ feedback, question }: { feedback: Feedback; question: Question }) {
  if (feedback.message && !feedback.evaluation && !feedback.unavailable) {
    return <div className="mt-4 rounded-lg bg-red-50 p-4 text-sm text-red-700">{feedback.message}</div>;
  }
  if (feedback.correct !== undefined) {
    return (
      <div
        className={`mt-4 rounded-xl border p-4 ${
          feedback.correct
            ? "border-emerald-200 bg-emerald-50"
            : "border-red-200 bg-red-50"
        }`}
      >
        <div
          className={`flex items-center gap-2 text-sm font-medium ${
            feedback.correct ? "text-emerald-800" : "text-red-800"
          }`}
        >
          {feedback.correct ? (
            <CheckCircle2 size={18} strokeWidth={1.5} />
          ) : (
            <XCircle size={18} strokeWidth={1.5} />
          )}
          {feedback.correct ? "回答正确" : "回答不正确"}
        </div>
        {!feedback.correct ? (
          <p className="mt-2 text-sm text-red-800">
            正确答案：{formatCorrectAnswer(question, feedback.correctAnswer)}
          </p>
        ) : null}
        <p className="mt-2 text-sm leading-6 text-slate-700">{feedback.explanation}</p>
      </div>
    );
  }
  if (feedback.evaluation) {
    const evaluation = feedback.evaluation;
    const passed = evaluation.score >= 3.5;
    return (
      <div
        className={`mt-4 rounded-xl border p-4 ${
          passed ? "border-emerald-200 bg-emerald-50/70" : "border-red-200 bg-red-50/70"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className={`text-sm ${passed ? "text-emerald-800" : "text-red-800"}`}>
            AI 评卷 {evaluation.score} / 5 · {passed ? "通过" : "未通过"}
          </strong>
          {feedback.lowConfidence ? (
            <span className="text-xs text-amber-700">低置信度，请对照评分要点</span>
          ) : null}
        </div>
        <div className="mt-3 grid gap-2 text-sm leading-6 text-slate-700">
          <p>
            <span className="font-medium text-slate-900">已覆盖：</span>
            {evaluation.coveredPoints.join("；") || "暂无"}
          </p>
          <p>
            <span className="font-medium text-slate-900">遗漏：</span>
            {evaluation.missingPoints.join("；") || "暂无"}
          </p>
          {evaluation.incorrectPoints.length ? (
            <p>
              <span className="font-medium text-slate-900">错误点：</span>
              {evaluation.incorrectPoints.join("；")}
            </p>
          ) : null}
          <p>
            <span className="font-medium text-slate-900">表达建议：</span>
            {evaluation.clarityFeedback}
          </p>
        </div>
      </div>
    );
  }
  if (feedback.unavailable) {
    return (
      <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
        <div className="flex items-center gap-2 text-sm font-medium text-amber-900">
          <AlertTriangle size={17} strokeWidth={1.5} />
          {feedback.message}
        </div>
        {feedback.correctAnswer !== undefined ? (
          <p className="mt-2 text-sm leading-6 text-amber-900">
            标准答案：{formatCorrectAnswer(question, feedback.correctAnswer)}
          </p>
        ) : null}
        {feedback.explanation ? (
          <p className="mt-1 text-sm leading-6 text-amber-900">{feedback.explanation}</p>
        ) : null}
        {feedback.rubric?.length ? (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-amber-900">
            {feedback.rubric.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }
  return null;
}

function PreviousAttempt({ attempt }: { attempt: AttemptRecord }) {
  return (
    <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
      上次作答：
      <span className="ml-1 text-slate-800">{formatAttemptAnswer(attempt.answer, attempt.options)}</span>
      <span className="ml-2 text-xs text-slate-500">
        {formatDate(attempt.createdAt)}
      </span>
    </div>
  );
}

function MistakeTable({
  total,
  attempts,
  busy,
  clearing,
  dismissingId,
  onClear,
  onDismiss,
  onRetry
}: {
  total: number;
  attempts: AttemptRecord[];
  busy: boolean;
  clearing: boolean;
  dismissingId: string | null;
  onClear: () => void;
  onDismiss: (attemptId: string) => void;
  onRetry: (attempt: AttemptRecord) => void;
}) {
  if (!attempts.length) {
    return (
      <EmptyPanel
        icon={<CheckCircle2 size={24} strokeWidth={1.5} />}
        title="当前没有错题"
        description="文字题低于 3.5 分计入错题"
      />
    );
  }
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
        <div>
          <h2 className="font-semibold text-slate-800">错题表</h2>
          <p className="mt-0.5 text-xs text-slate-500">按每道题最近一次作答统计</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-xs text-slate-600 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
            type="button"
            disabled={clearing || Boolean(dismissingId)}
            onClick={onClear}
          >
            {clearing ? (
              <LoaderCircle className="animate-spin" size={13} />
            ) : (
              <Trash2 size={13} strokeWidth={1.5} />
            )}
            清空错题本
          </button>
          <span className="font-mono text-xl tabular-nums text-red-700">{total}</span>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px] border-collapse text-left text-sm">
          <thead>
            <tr className="bg-slate-50 text-xs text-slate-500">
              <th className="px-4 py-3 font-medium">知识点</th>
              <th className="px-4 py-3 font-medium">题目</th>
              <th className="px-4 py-3 font-medium">你的答案</th>
              <th className="px-4 py-3 font-medium">正确答案 / 评分</th>
              <th className="px-4 py-3 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {attempts.map((attempt, index) => (
              <tr
                className={index % 2 ? "bg-slate-50/70" : "bg-white"}
                key={attempt.id}
              >
                <td className="border-t border-slate-100 px-4 py-4 align-top">
                  <div className="font-medium text-slate-700">{attempt.sourceTitle ?? "未关联"}</div>
                  <div className="mt-1 text-xs text-slate-500">{typeLabel(attempt.type)}</div>
                </td>
                <td className="max-w-xs border-t border-slate-100 px-4 py-4 align-top leading-6 text-slate-700">
                  {attempt.prompt}
                </td>
                <td className="border-t border-slate-100 px-4 py-4 align-top leading-6 text-red-700">
                  {formatAttemptAnswer(attempt.answer, attempt.options)}
                </td>
                <td className="border-t border-slate-100 px-4 py-4 align-top leading-6 text-slate-600">
                  {attempt.type === "short_answer" ||
                  (attempt.type === "fill_blank" && attempt.feedback.ai === true)
                    ? `评分 ${attempt.score ?? 0} / 5`
                    : formatAttemptCorrectAnswer(attempt)}
                </td>
                <td className="border-t border-slate-100 px-4 py-4 text-right align-top">
                  <div className="flex justify-end gap-1.5">
                    <button
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-xs text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50"
                      type="button"
                      disabled={busy || dismissingId === attempt.id}
                      onClick={() => onRetry(attempt)}
                    >
                      <RotateCcw size={13} strokeWidth={1.5} />
                      重练
                    </button>
                    <button
                      aria-label={`移除错题：${attempt.prompt}`}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-xs text-slate-600 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                      type="button"
                      disabled={busy || dismissingId === attempt.id}
                      onClick={() => onDismiss(attempt.id)}
                    >
                      {dismissingId === attempt.id ? (
                        <LoaderCircle className="animate-spin" size={13} />
                      ) : (
                        <Trash2 size={13} strokeWidth={1.5} />
                      )}
                      移除
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function AttemptHistory({
  attempts,
  sets,
  deletingSetId,
  onDeleteSet,
  onOpenSet
}: {
  attempts: AttemptRecord[];
  sets: QuizSetSummary[];
  deletingSetId: string | null;
  onDeleteSet: (setId: string) => void;
  onOpenSet: (setId: string) => void;
}) {
  if (!attempts.length && !sets.length) {
    return (
      <EmptyPanel
        icon={<Clock3 size={24} strokeWidth={1.5} />}
        title="还没有作答记录"
      />
    );
  }
  return (
    <div className="grid gap-5">
      {sets.length ? (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <h2 className="font-semibold text-slate-800">套题记录</h2>
          <div className="mt-3 grid gap-2">
            {sets.map((item) => (
              <div
                className="flex items-center gap-2 rounded-lg border border-slate-200 transition-colors hover:border-emerald-300 hover:bg-emerald-50/40"
                key={item.id}
              >
                <button
                  className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3 px-4 py-3 text-left"
                  type="button"
                  onClick={() => void onOpenSet(item.id)}
                >
                  <span className="min-w-0">
                    <strong className="block truncate text-sm text-slate-800">{item.title}</strong>
                    <span className="mt-1 block text-xs text-slate-500">
                      {scopeLabel(item.mode)} ·{" "}
                      {item.questionTypes.map((type) => typeLabel(type)).join(" / ")} ·{" "}
                      {formatDate(item.createdAt)}
                    </span>
                  </span>
                  <span className="flex items-center gap-3 font-mono text-xs tabular-nums text-slate-500">
                    <span>
                      {item.answered}/{item.questionCount} 已答
                    </span>
                    <ArrowRight size={15} />
                  </span>
                </button>
                <button
                  aria-label={`删除试卷 ${item.title}`}
                  className="mr-2 grid size-8 shrink-0 place-items-center rounded-md text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                  title="删除试卷"
                  type="button"
                  disabled={deletingSetId === item.id}
                  onClick={() => onDeleteSet(item.id)}
                >
                  {deletingSetId === item.id ? (
                    <LoaderCircle className="animate-spin" size={15} />
                  ) : (
                    <Trash2 size={15} strokeWidth={1.5} />
                  )}
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {attempts.length ? <div className="grid gap-3">
      {attempts.map((attempt) => (
        <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" key={attempt.id}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span>{typeLabel(attempt.type)}</span>
                <span>·</span>
                <span>{attempt.sourceTitle ?? "未关联知识点"}</span>
                <span>·</span>
                <span className="font-mono tabular-nums">{formatDate(attempt.createdAt)}</span>
              </div>
              <h3 className="mt-2 font-medium leading-6 text-slate-800">{attempt.prompt}</h3>
            </div>
            <ResultBadge attempt={attempt} />
          </div>
          <p className="mt-3 line-clamp-2 text-sm leading-6 text-slate-600">
            你的答案：{formatAttemptAnswer(attempt.answer, attempt.options)}
          </p>
        </article>
      ))}
      </div> : null}
    </div>
  );
}

function ResultBadge({ attempt }: { attempt: AttemptRecord }) {
  if (attempt.isCorrect === null) {
    return (
      <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-800">
        待评分
      </span>
    );
  }
  return (
    <span
      className={`rounded-md border px-2 py-1 text-xs ${
        attempt.isCorrect
          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
          : "border-red-200 bg-red-50 text-red-700"
      }`}
    >
      {attempt.isCorrect ? "答对" : "答错"}
      {(attempt.type === "short_answer" ||
        (attempt.type === "fill_blank" && attempt.feedback.ai === true)) &&
      attempt.score !== null
        ? ` · ${attempt.score}/5`
        : ""}
    </span>
  );
}

function EmptyQuestions({
  onGenerate,
  generating
}: {
  onGenerate: () => void;
  generating: boolean;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-5 py-12 text-center shadow-sm">
      <div className="mx-auto grid size-11 place-items-center rounded-xl bg-slate-100 text-slate-500">
        <ClipboardList size={22} strokeWidth={1.5} />
      </div>
      <h2 className="mt-4 text-lg font-semibold text-slate-800">今天还没有测试题</h2>
      <button
        className="mt-4 inline-flex h-10 items-center gap-2 rounded-lg bg-emerald-700 px-4 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-60"
        type="button"
        disabled={generating}
        onClick={onGenerate}
      >
        {generating ? (
          <LoaderCircle className="animate-spin" size={16} strokeWidth={1.5} />
        ) : (
          <Plus size={16} strokeWidth={1.5} />
        )}
        生成测试题
      </button>
    </div>
  );
}

function EmptyPanel({
  icon,
  title,
  description
}: {
  icon: React.ReactNode;
  title: string;
  description?: string;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-5 py-12 text-center shadow-sm">
      <div className="mx-auto grid size-11 place-items-center rounded-xl bg-slate-100 text-slate-500">
        {icon}
      </div>
      <h2 className="mt-4 text-lg font-semibold text-slate-800">{title}</h2>
      {description && <p className="mt-2 text-sm text-slate-500">{description}</p>}
    </div>
  );
}

function LoadingPanel() {
  return (
    <div className="grid gap-4 lg:grid-cols-[210px_minmax(0,1fr)]">
      <div className="h-48 rounded-xl bg-white shadow-sm" />
      <div className="h-80 rounded-xl bg-white shadow-sm" />
    </div>
  );
}

function hasAnswer(value: string | string[] | undefined) {
  return Array.isArray(value) ? value.length > 0 : Boolean(value?.trim());
}

function formatCorrectAnswer(question: Question, value: unknown) {
  if (Array.isArray(value) && value.every((item) => typeof item === "number")) {
    return value.map((index) => question.options[index as number]).filter(Boolean).join("；");
  }
  if (Array.isArray(value)) return value.join("；");
  if (typeof value === "string" && question.options.length && /^\d+$/.test(value)) {
    return question.options[Number(value)] ?? value;
  }
  return typeof value === "string" ? value : question.answerKey?.toString() ?? "查看解析";
}

function formatAttemptCorrectAnswer(attempt: AttemptRecord) {
  if (attempt.correctIndexes.length) {
    return attempt.correctIndexes
      .map((index) => attempt.options[index])
      .filter(Boolean)
      .join("；");
  }
  if (Array.isArray(attempt.answerKey)) return attempt.answerKey.join("；");
  return typeof attempt.answerKey === "string" ? attempt.answerKey : "查看解析";
}

function formatAttemptAnswer(answer: unknown, options: string[]) {
  if (Array.isArray(answer)) {
    if (!answer.length) return "未作答";
    if (answer.every((item) => typeof item === "number" || /^\d+$/.test(String(item)))) {
      return answer
        .map((item) => options[Number(item)])
        .filter(Boolean)
        .join("；");
    }
    return answer.join("；");
  }
  if (typeof answer === "string") {
    if (options.length && /^\d+$/.test(answer)) return options[Number(answer)] ?? answer;
    return answer || "未作答";
  }
  return "未作答";
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function typeLabel(type: QuestionType) {
  const labels: Record<QuestionType, string> = {
    single_choice: "单选",
    multiple_choice: "多选",
    fill_blank: "填空",
    true_false: "判断",
    short_answer: "问答"
  };
  return labels[type];
}
