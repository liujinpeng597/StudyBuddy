type ImportOptions = {
  parentPath?: string;
  onProgress?: (message: string) => void;
};

export async function importMarkdownFiles(files: File[], options: ImportOptions = {}) {
  const markdownFiles = files.filter((file) => /\.(md|markdown)$/i.test(file.name));
  if (!markdownFiles.length) throw new Error("请选择 Markdown 文件");
  options.onProgress?.(`正在创建导入任务…`);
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
  options.onProgress?.("正在保存到笔记库…");

  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 800));
    const detail = await fetch(`/api/imports/${created.id}`, { cache: "no-store" });
    if (!detail.ok) continue;
    const job = (await detail.json()) as { status?: string; errorMessage?: string };
    if (job.status === "completed") return { jobId: created.id, count: markdownFiles.length };
    if (job.status === "failed") throw new Error(job.errorMessage ?? "导入失败");
  }
  return { jobId: created.id, count: markdownFiles.length, pending: true };
}
