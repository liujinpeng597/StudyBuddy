import { useLayoutEffect, useRef, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { useToast } from "@/components/ui/toast-provider";
import "./card-template.css";

export function CardTemplateEditor() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState("");
  const [original, setOriginal] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { showToast } = useToast();

  const [opening, setOpening] = useState(false);
  useLayoutEffect(() => {
    if (!opening) return;
    dialog.current?.showModal();
  }, [opening]);

  async function open() {
    setBusy(true);
    try {
      const response = await fetch("/api/cards/template", { cache: "no-store" });
      if (!response.ok) throw Error();
      const data = await response.json();
      setDraft(data.template);
      setOriginal(data.defaultTemplate);
      setError("");
      setOpening(true);
    } catch {
      showToast("读取总结模板失败", "error");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    try {
      const response = await fetch("/api/cards/template", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({template: draft}),
      });
      const result = await response.json();
      if (!response.ok) return setError(result.error || "保存失败");
      dialog.current?.close();
    } catch {
      setError("保存失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button className="card-template-open" type="button" disabled={busy} onClick={open}>
        <SlidersHorizontal size={14} aria-hidden /> 总结模板
      </button>
      <dialog ref={dialog} onClose={() => setOpening(false)} className="card-template" aria-label="总结模板"
        onCancel={event => { if (busy) event.preventDefault(); }}
        onKeyDown={event => event.stopPropagation()}>
        <header>
          <strong>总结模板</strong>
          <button type="button" aria-label="关闭模板" disabled={busy} onClick={() => dialog.current?.close()}>
            <X size={16} />
          </button>
        </header>
        <p>每行一个栏目，冒号后可写总结要求。保存后对所有笔记的下次总结生效。</p>
        <div className="card-template-title">1. 该知识点名称 <span>取自笔记标题</span></div>
        <textarea aria-label="总结栏目" rows={10} maxLength={2400} value={draft}
          placeholder="核心概念：用一句话解释" readOnly={busy}
          onChange={event => {setDraft(event.target.value); setError("");}} />
        {error && <div role="alert">{error}</div>}
        <footer>
          <button type="button" disabled={busy} onClick={() => {setDraft(original); setError("");}}>恢复默认</button>
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>取消</button>
          <button type="button" disabled={busy} onClick={save}>保存模板</button>
        </footer>
      </dialog>
    </>
  );
}
