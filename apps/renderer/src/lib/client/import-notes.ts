type ImportOptions = {
  parentPath?: string;
  onSubmitted?: () => void;
  onProgress?: (message: string) => void;
};

export async function importMarkdownFiles(files: File[], options: ImportOptions = {}) {
  const markdownFiles = files.filter((file) => /\.(md|markdown)$/i.test(file.name));
  if (!markdownFiles.length) throw new Error("请选择 Markdown 文件");
  for (const file of markdownFiles) {
    if (!file.size || file.size > 5 * 1024 * 1024) throw new Error(`${file.name} 为空或超过 5 MiB`);
  }
  const jobs = new Map<string, number>();
  for (let start = 0; start < markdownFiles.length; start += 20) {
    const batch = markdownFiles.slice(start, start + 20);
    try {
      const id = await submitBatch(batch, options);
      jobs.set(id, batch.length);
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : "提交失败";
      throw new Error(`已提交 ${start} 篇，第 ${jobs.size + 1} 批提交失败：${error}`);
    }
  }
  options.onProgress?.("正在保存到笔记库…");
  let completed = 0;
  for (let attempt = 0; attempt < 30 && jobs.size; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 800));
    for (const [id, count] of jobs) {
      const response = await fetch(`/api/imports/${id}`, { cache: "no-store" }).catch(() => null);
      if (!response?.ok) continue;
      const job = (await response.json()) as { status: string; errorMessage?: string };
      if (job.status === "failed" || job.status === "undone") {
        throw new Error(
          `已确认完成 ${completed} 篇，部分任务未完成：${job.errorMessage ?? "请检查导入记录"}`
        );
      }
      if (job.status === "completed") {
        completed += count;
        jobs.delete(id);
      }
    }
  }
  return { completed, pending: markdownFiles.length - completed, pendingIds: [...jobs.keys()] };
}

async function submitBatch(markdownFiles: File[], options: ImportOptions) {
  options.onProgress?.("正在创建导入任务…");
  const createResponse = await fetch("/api/imports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ studyDate: new Date().toISOString().slice(0, 10) })
  });
  const created = (await createResponse.json()) as { id?: string; error?: string };
  if (!createResponse.ok || !created.id) throw new Error(created.error ?? "创建导入任务失败");

  for (let index = 0; index < markdownFiles.length; index += 1) {
    const file = markdownFiles[index]!;
    options.onProgress?.(`正在导入 ${index + 1}/${markdownFiles.length}：${file.name}`);
    const body = new FormData();
    body.append("file", file);
    const browserPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
    const relativePath = options.parentPath
      ? `${options.parentPath.replace(/^\/+|\/+$/g, "")}/${browserPath || file.name}`
      : browserPath || file.name;
    body.append("path", relativePath);
    const upload = await fetch(`/api/imports/${created.id}/assets`, {
      method: "POST",
      body
    });
    const data = (await upload.json()) as { error?: string };
    if (!upload.ok) throw new Error(data.error ?? `上传 ${file.name} 失败`);
  }
  const submit = await fetch(`/api/imports/${created.id}/submit`, { method: "POST" });
  const submitted = (await submit.json()) as { error?: string };
  if (!submit.ok) throw new Error(submitted.error ?? "提交导入失败");
  options.onSubmitted?.();
  return created.id;
}
