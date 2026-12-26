"use client";

import Link from "next/link";
import { VaultDisplayPath } from "@/lib/client/vault-display-path";
import { useContext, useEffect, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  CalendarDays,
  ChartColumn,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  FileText,
  Folder,
  History,
  NotebookPen,
  Plus,
  RotateCcw,
  Upload
} from "lucide-react";
import { LatestJobContext, type LatestJob } from "@/lib/client/latest-job";
import type { TodayOverview } from "@/lib/server/today";
import { StudyBooks } from "./study-books";
import styles from "./today.module.css";

const openFile = () => window.dispatchEvent(new Event("kvali:open-file"));
const createNote = () => window.dispatchEvent(new Event("kvali:create-note"));
const weekdays = ["日", "一", "二", "三", "四", "五", "六"];

function weekday(date: string) {
  return weekdays[new Date(date).getUTCDay()];
}

function reviewUrl(set: string, question: string) {
  return `/review?setId=${set}&question=${question}`;
}

export function TodayView() {
  const job = useContext(LatestJobContext);
  const [data, setData] = useState<TodayOverview>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const completed = job?.status === "completed" ? job.id : undefined;

  useEffect(() => {
    let controller: AbortController | undefined;
    let timer: number;
    async function load() {
      window.clearTimeout(timer);
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      try {
        const response = await fetch(`/api/today?timeZone=${encodeURIComponent(zone)}`, {
          signal,
          cache: "no-store"
        });
        if (!response.ok) throw new Error();
        const overview = await response.json();
        if (!signal.aborted) {
          setData(overview);
          setError(false);
        }
      } catch {
        if (!signal.aborted) setError(true);
      }
      if (!signal.aborted) {
        const now = new Date();
        timer = window.setTimeout(load, new Date(now).setHours(24, 0, 1, 0) - now.getTime());
      }
    }
    // Allow Strict Mode's development-only effect replay to cancel the first request before it starts.
    if (process.env.NODE_ENV === "development") timer = window.setTimeout(load, 0);
    else void load();
    const events = ["focus", "kvali:tree-updated", "studybuddy:delete-node"];
    events.forEach((event) => window.addEventListener(event, load));
    return () => {
      controller?.abort();
      window.clearTimeout(timer);
      events.forEach((event) => window.removeEventListener(event, load));
    };
  }, [retry, completed]);

  const date = data?.today;
  return (
    <section className={styles.home}>
      <header className={styles.header}>
        <div>
          <h1>今日整合</h1>
          {date && (
            <time dateTime={date}>
              <CalendarDays size={15} />
              {Number(date.slice(5, 7))}月{Number(date.slice(8))}日 星期{weekday(date)}
            </time>
          )}
        </div>
        <div className={styles.actions}>
          <button type="button" className="button" onClick={createNote}>
            <Plus size={17} />
            新建笔记
          </button>
          {data && !data.library.total && !data.quiz ? (
            <button className="button primary" type="button" onClick={openFile}>
              <Upload size={16} />
              导入笔记
            </button>
          ) : (
            <Link className="button primary" href="/review">
              <ClipboardCheck size={16} />
              开始测试
            </Link>
          )}
        </div>
      </header>
      {error && (
        <div className={styles.notice} role="alert">
          学习记录加载失败
          <button className="button" onClick={() => setRetry((n) => n + 1)}>
            重试
          </button>
        </div>
      )}
      <ImportStatus job={job} />
      {!data && !error && (
        <p role="status" className="muted">
          正在读取学习记录…
        </p>
      )}
      {data && (
        <div className={styles.grid}>
          <ContinueLearning data={data} />
          <Overview data={data} />
          <RecentNotes data={data} />
          <Mistakes data={data} />
        </div>
      )}
      {job?.status === "completed" && <ImportDetails job={job} />}
    </section>
  );
}

function ContinueLearning({ data }: { data: TodayOverview }) {
  const displayPath = useContext(VaultDisplayPath);
  const { quiz, notes } = data;
  const note = notes[0];
  return (
    <section className={styles.feature}>
      <div className={styles.illustration}>
        <StudyBooks />
      </div>
      <div className={styles.content}>
        <div className={styles.kicker}>
          <BookOpen size={17} />
          {quiz ? "待完成练习" : note ? "上次编辑" : "开始学习"}
        </div>
        <h2 title={quiz?.title ?? note?.title}>
          {quiz?.title ?? note?.title ?? "写下第一篇学习笔记"}
        </h2>
        {quiz ? (
          <div className={styles.progress}>
            <progress aria-label="练习进度" max={quiz.total} value={quiz.answered} />
            已答 {quiz.answered} / {quiz.total} 题
          </div>
        ) : note ? (
          <span className={styles.folder}>
            <Folder size={15} />
            {displayPath(note.folder) || "根目录"}
          </span>
        ) : null}
        {quiz || note ? (
          <Link
            className={styles.resume}
            href={quiz ? reviewUrl(quiz.id, quiz.next) : `/notes/${note!.id}`}
          >
            {quiz ? (quiz.answered ? "继续练习" : "打开试卷") : "继续阅读"} <ArrowRight size={16} />
          </Link>
        ) : (
          <button type="button" className={styles.resume} onClick={createNote}>
            新建第一篇笔记 <ArrowRight size={16} />
          </button>
        )}
      </div>
    </section>
  );
}

function Overview({ data }: { data: TodayOverview }) {
  const { days, library } = data;
  const today = days[6]!;
  const max = Math.max(...days.map((d) => d.answered));
  const total = days.reduce((n, d) => n + d.answered, 0);
  return (
    <section className={styles.panel}>
      <div className={styles.heading}>
        <h2>
          <ChartColumn size={18} />
          {max ? "近 7 天练习" : "知识库概览"}
        </h2>
        {max ? (
          <Link href="/review?tab=history">
            做题记录 <ChevronRight size={14} />
          </Link>
        ) : (
          <Link href="/graph">
            知识图 <ChevronRight size={14} />
          </Link>
        )}
      </div>
      <dl className={styles.stats}>
        <div>
          <dt>今日更新</dt>
          <dd>
            {library.updated}
            <small>篇</small>
          </dd>
        </div>
        {max ? (
          <>
            <div>
              <dt>今日答题</dt>
              <dd>
                {today.answered}
                <small>题</small>
              </dd>
            </div>
            <div title="按今天每题的最后一次作答统计，未评分的题目不计入正确率">
              <dt>今日正确率</dt>
              <dd>{today.graded ? Math.round((100 * today.correct) / today.graded) + "%" : "—"}</dd>
            </div>
          </>
        ) : (
          <>
            <div>
              <dt>全部笔记</dt>
              <dd>
                {library.total}
                <small>篇</small>
              </dd>
            </div>
            <div>
              <dt>知识卡片</dt>
              <dd>
                {library.cards}
                <small>张</small>
              </dd>
            </div>
          </>
        )}
      </dl>
      {max ? (
        <figure
          className={styles.chart}
          aria-label={`近 7 天共答 ${total} 题，同一天重复作答只计一次`}
        >
          {days.map((day, i) => (
            <div
              key={day.date}
              title={`${day.date} · 作答 ${day.answered} 题，答对 ${day.correct} 题`}
            >
              <b>{day.answered || ""}</b>
              <i style={{ height: Math.max(2, (day.answered / max) * 36) }} />
              <span>{i === 6 ? "今天" : "周" + weekday(day.date)}</span>
            </div>
          ))}
        </figure>
      ) : (
        <div className={styles.coverage}>
          <div>
            <span>已生成卡片的笔记</span>
            <strong>
              {library.summarized} / {library.total} 篇
            </strong>
          </div>
          <progress
            aria-label="已生成卡片的笔记"
            max={library.total || 1}
            value={library.summarized}
          />
        </div>
      )}
    </section>
  );
}

function RecentNotes({ data }: { data: TodayOverview }) {
  const displayPath = useContext(VaultDisplayPath);
  return (
    <section className={styles.panel}>
      <div className={styles.heading}>
        <h2>
          <History size={18} />
          最近更新
        </h2>
        <button onClick={openFile} type="button">
          <Upload size={14} />
          导入笔记
        </button>
      </div>
      {data.notes.length ? (
        <ul className={styles.list}>
          {data.notes.map((note) => {
            const day = note.updated.slice(0, 10);
            return (
              <li key={note.id}>
                <Link href={`/notes/${note.id}`} title={note.title}>
                  <FileText size={19} />
                  <div>
                    <strong>{note.title}</strong>
                    <small>
                      {displayPath(note.folder) || "根目录"} ·{" "}
                      {note.cards ? `${note.cards} 张知识卡片` : "未生成卡片"}
                    </small>
                  </div>
                  <time dateTime={note.updated.replace(" ", "T")}>
                    {day === data.today
                      ? note.updated.slice(-5)
                      : day === data.days[5]?.date
                        ? "昨天"
                        : day.slice(0, 4) === data.today.slice(0, 4)
                          ? day.slice(5).replace("-", "/")
                          : day}
                  </time>
                  <ChevronRight size={15} />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.explanation}>暂无笔记</p>
      )}
    </section>
  );
}

function Mistakes({ data }: { data: TodayOverview }) {
  const { mistakes, mistakeCount, library } = data;
  return (
    <section className={mistakeCount ? `${styles.panel} ${styles.hasMistakes}` : styles.panel}>
      <div className={styles.heading}>
        <h2>
          <RotateCcw size={18} />
          错题回顾{mistakeCount > 0 && <span>{mistakeCount}</span>}
        </h2>
        <Link href="/review?tab=mistakes">
          查看全部 <ChevronRight size={14} />
        </Link>
      </div>
      {mistakes.length ? (
        <ul className={styles.missed}>
          {mistakes.map((item) => (
            <li key={item.id}>
              <Link href={item.set_id ? reviewUrl(item.set_id, item.id) : "/review?tab=mistakes"}>
                <CircleAlert size={16} />
                <div>
                  <strong>{item.prompt}</strong>
                  <small>{item.source ?? "综合练习"}</small>
                </div>
                <ChevronRight size={16} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className={styles.empty}>
          <CheckCircle2 size={22} />
          <div>
            <strong>暂无待复习的错题</strong>
            {!!library.total && (
              <Link href="/review">
                <NotebookPen size={16} />
                去练习 <ArrowRight size={15} />
              </Link>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function ImportStatus({ job }: { job: LatestJob }) {
  if (!job) return null;
  if (job.status === "failed" || job.errorMessage)
    return (
      <div className={styles.notice} role="alert">
        <span>
          {job.status === "failed" ? "上次导入未完成" : "部分文件处理失败"}　{job.errorMessage}
        </span>
        <Link href="/settings/models">检查模型</Link>
      </div>
    );
  if (job.status === "completed") return null;
  if (job.status === "undone")
    return (
      <div className={styles.notice}>
        上次导入已撤销
        <button type="button" className="button" onClick={openFile}>
          重新导入
        </button>
      </div>
    );
  return (
    <div role="status" className={styles.notice}>
      {stageLabel(job.status)} · {job.progress}%{" "}
      <progress aria-label="导入进度" value={job.progress} max={100} />
    </div>
  );
}

type IntegrationSummary = {
  createdNodes?: Array<{ id: string; title: string }>;
  updatedNodes?: Array<{ id: string; title: string }>;
  newRelations?: Array<{ source: string; target: string; type: string }>;
  needsReview?: Array<{ id: string; title: string }>;
  sourceCount?: number;
  notesCreated?: Array<{ id: string }>;
  problemCount?: number;
  questionCount?: number;
};

function ImportDetails({ job }: { job: NonNullable<LatestJob> }) {
  const summary = (job.summary ?? {}) as IntegrationSummary;
  return (
    <>
      {summary.createdNodes?.length || summary.updatedNodes?.length ? (
        <details className="panel today-disclosure">
          <summary className="today-disclosure-summary">
            <span>
              <strong>最近导入的知识点</strong>
              <span className="badge">
                {(summary.createdNodes?.length ?? 0) + (summary.updatedNodes?.length ?? 0)} 个知识点
              </span>
            </span>
            <ChevronRight
              aria-hidden="true"
              className="today-disclosure-chevron"
              size={17}
              strokeWidth={1.5}
            />
          </summary>
          <div className="panel-body">
            <div className="today-disclosure-action">
              <Link href="/graph" className="badge accent">
                查看知识图
              </Link>
            </div>
            <ul className="surface-list">
              {[...(summary.createdNodes ?? []), ...(summary.updatedNodes ?? [])].map((node) => (
                <li className="surface-list-item" key={node.id}>
                  <Link href={`/knowledge/${node.id}`}>{node.title}</Link>
                </li>
              ))}
            </ul>
          </div>
        </details>
      ) : null}
      {summary.newRelations?.length ? (
        <details className="panel today-disclosure">
          <summary className="today-disclosure-summary">
            <span>
              <strong>最近导入的关联</strong>
              <span className="badge">{summary.newRelations.length} 条</span>
            </span>
            <ChevronRight
              aria-hidden="true"
              className="today-disclosure-chevron"
              size={17}
              strokeWidth={1.5}
            />
          </summary>
          <div className="panel-body">
            <ul className="surface-list">
              {summary.newRelations.map((relation, index) => (
                <li
                  className="surface-list-item"
                  key={`${relation.source}-${relation.target}-${index}`}
                >
                  {relation.source}{" "}
                  <span className="muted">→ {relationLabel(relation.type)} →</span>{" "}
                  {relation.target}
                </li>
              ))}
            </ul>
          </div>
        </details>
      ) : null}
    </>
  );
}

function stageLabel(status: string) {
  const labels: Record<string, string> = {
    queued: "排队中",
    parsing: "解析来源",
    extracting: "AI 整理",
    resolving: "合并旧知识",
    committing: "写入知识网络",
    completed: "已完成",
    failed: "失败",
    undone: "已撤销"
  };
  return labels[status] ?? status;
}

function relationLabel(type: string) {
  const labels: Record<string, string> = {
    prerequisite: "前置",
    part_of: "组成",
    related: "相关",
    contrast: "易混",
    applies_to: "应用"
  };
  return labels[type] ?? type;
}
