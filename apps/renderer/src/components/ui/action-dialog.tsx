"use client";

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { FolderOpen, Pencil, Sparkles, Trash2, X } from "lucide-react";

type Question = { title: string; message: string; action?: string; danger?: boolean };
type Pending = Question & { resolve: (accepted: boolean) => void };
const Confirmation = createContext<(question: Question) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(Confirmation);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const ask = useCallback(
    (question: Question) => new Promise<boolean>((resolve) => setPending({ ...question, resolve })),
    [],
  );
  function finish(accepted: boolean) {
    setPending(null);
    pending?.resolve(accepted);
  }
  return (
    <Confirmation.Provider value={ask}>
      {children}
      {pending && (
        <ActionDialog
          title={pending.title}
          kind={pending.danger === false ? "ai" : "delete"}
          onCancel={() => finish(false)}
          onSubmit={() => finish(true)}
          action={pending.action ?? "删除"}
        >
          <p id="action-description">{pending.message}</p>
        </ActionDialog>
      )}
    </Confirmation.Provider>
  );
}

export function ActionDialog({
  title,
  kind,
  action,
  busy,
  disabled,
  onCancel,
  onSubmit,
  children,
}: {
  title: string;
  kind: "move" | "rename" | "delete" | "ai";
  action: string;
  busy?: boolean;
  disabled?: boolean;
  onCancel: () => void;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const Icon = kind === "move" ? FolderOpen : kind === "rename" ? Pencil : kind === "ai" ? Sparkles : Trash2;
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLElement>("input, .action-cancel")?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="action-dialog"
      data-kind={kind}
      aria-labelledby="action-title"
      aria-describedby={kind === "move" || kind === "rename" ? undefined : "action-description"}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !disabled) onSubmit();
        }}
      >
        <header>
          <Icon size={18} aria-hidden="true" />
          <h2 id="action-title">{title}</h2>
          <button
            className="icon-button"
            type="button"
            aria-label="关闭"
            disabled={busy}
            onClick={onCancel}
          >
            <X size={16} />
          </button>
        </header>
        {children}
        <footer>
          <button type="button" className="button action-cancel" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="button primary" disabled={busy || disabled}>
            {action}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
