"use client";

import { useEffect, useState, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast-provider";
import type { LatestJob } from "./latest-job";

export function useImportMonitor(
  initialJob: LatestJob,
  pendingImports: RefObject<Set<string>>,
  refreshTreeRef: RefObject<(notify?: boolean) => Promise<void>>,
) {
  const { showToast } = useToast();
  const router = useRouter();
  const [latestJob, setLatestJob] = useState(initialJob);
  useEffect(() => {
    let active = true;
    let timer: number;
    let loading = false;
    let queued = false;
    let job = initialJob;
    const schedule = () => {
      if (!active || document.hidden) return;
      const busy =
        pendingImports.current.size ||
        (job && !["completed", "failed", "undone"].includes(job.status));
      timer = window.setTimeout(loadJob, busy ? 4000 : 60000);
    };
    const loadJob = async () => {
      if (!active || document.hidden || loading) return;
      loading = true;
      try {
        const response = await fetch("/api/imports/latest");
        if (!active) return;
        if (response.status === 401) {
          router.replace("/login");
          return;
        }
        if (response.ok) {
          const next = (await response.json()) as LatestJob;
          if (!active) return;
          if (
            next?.status === "completed" &&
            (job?.status !== "completed" || job.id !== next.id) &&
            !pendingImports.current.has(next.id)
          )
            await refreshTreeRef.current(false);
          job = next;
          setLatestJob(next);
        }
        for (const id of pendingImports.current) {
          const detail = await fetch(`/api/imports/${id}`, { cache: "no-store" });
          if (!active || !detail.ok) continue;
          const job = await detail.json();
          if (
            ["completed", "failed", "undone"].includes(job.status) &&
            pendingImports.current.delete(id)
          ) {
            await refreshTreeRef.current();
            if (job.status === "failed") showToast(job.errorMessage ?? "后台导入失败", "error");
            if (job.status === "completed") showToast("后台导入完成，目录已更新。");
          }
        }
      } catch {
        // Keep the last successful snapshot while the local service reconnects.
      } finally {
        loading = false;
        if (queued && active) {
          queued = false;
          void loadJob();
        } else schedule();
      }
    };
    const resume = () => {
      clearTimeout(timer);
      if (loading) queued = true;
      else if (!document.hidden) void loadJob();
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("kvali:import-submitted", resume);
    schedule();
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("kvali:import-submitted", resume);
    };
  }, [initialJob, router, showToast, refreshTreeRef, pendingImports]);

  return latestJob;
}
