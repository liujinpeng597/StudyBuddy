// @vitest-environment jsdom
import React from "react";
import { afterEach, vi, expect, test } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import { VaultNoteView } from "@/components/knowledge/vault-note-view";
vi.mock("next/dynamic", () => ({
  default: () =>
    function Editor({
      onReady,
      initialValue,
      onChange,
    }: {
      onReady: () => void;
      initialValue: string;
      onChange: (value: string) => void;
    }) {
      React.useEffect(onReady, [onReady]);
      return (
        <textarea
          aria-label="draft"
          defaultValue={initialValue}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    },
}));
vi.mock("@/components/ui/toast-provider", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const note = {
  id: "1",
  title: "sample",
  relativePath: "sample.md",
  content: "original",
  studyDate: "2026-01-01",
  updatedAt: "2026-01-01",
  tags: [],
  outgoing: [],
  backlinks: [],
  cards: [],
  autoRelations: [],
};
test("draft retention on failure", async () => {
  const fetchStub = vi.fn(async (_: unknown, init: RequestInit) =>
    init?.method === "PATCH"
      ? Response.json({ error: "offline" }, { status: 500 })
      : Response.json({ note }),
  );
  vi.stubGlobal("fetch", fetchStub);
  const {container} = render(<div />);
  render(<VaultNoteView noteId="1" toolbar={container} />);
  fireEvent.click(await screen.findByLabelText("切换到编辑视图"));
  fireEvent.change(screen.getByLabelText("draft"), { target: { value: "new version" } });
  await act(async () => {
    fireEvent.click(screen.getByLabelText("切换到阅读视图"));
  });
  expect(fetchStub.mock.calls.some((c) => c[1].method === "PATCH")).toBe(true);
  expect(screen.getByRole("status")).toHaveTextContent("保存失败");
  expect(screen.getByLabelText("draft")).toHaveValue("new version");
  fetchStub.mockResolvedValueOnce(Response.json({ ok: true }));
  fireEvent.click(screen.getByLabelText("切换到阅读视图"));
  expect(await screen.findByText("new version")).toBeInTheDocument();
});

test("reading shows the draft before a slow save completes and keeps the editor mounted", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: unknown, init: RequestInit) =>
      init?.method === "PATCH" ? pending : Response.json({ note }),
    ),
  );
  const {container} = render(<div />);
  render(<VaultNoteView noteId="1" toolbar={container} />);
  fireEvent.click(await screen.findByLabelText("切换到编辑视图"));
  const editor = screen.getByLabelText("draft");
  fireEvent.change(editor, { target: { value: "**新内容**" } });
  fireEvent.click(screen.getByLabelText("切换到阅读视图"));
  expect(screen.getByText("新内容", { selector: "strong" })).toBeVisible();
  fireEvent.click(screen.getByLabelText("切换到编辑视图"));
  await act(async () => {
    finish(Response.json({ ok: true }));
  });
  expect(screen.getByLabelText("draft")).toBe(editor);
  expect(editor).toBeVisible();
  expect(editor).toHaveValue("**新内容**");
});
