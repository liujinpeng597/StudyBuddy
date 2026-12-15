import { test, expect, vi, afterEach } from "vitest";
import { importMarkdownFiles } from "@/lib/client/import-notes";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("submits batches of 20 and reports only confirmed files as completed", async () => {
  vi.useFakeTimers();
  const sizes: number[] = [];
  const submitted: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/imports") return Response.json({ id: String(sizes.push(0)) });
      const index = Number(url.split("/")[3]) - 1;
      if (url.endsWith("/assets")) sizes[index] = sizes[index]! + 1;
      if (url.endsWith("/submit")) submitted.push(sizes[index]!);
      return Response.json({ status: index === 0 ? "completed" : "queued" });
    })
  );
  const onSubmitted = vi.fn();
  const result = importMarkdownFiles(
    Array.from({ length: 21 }, (_, i) => new File([String(i)], i + ".md")),
    { onSubmitted }
  );
  await vi.runAllTimersAsync();
  expect(await result).toEqual({ completed: 20, pending: 1, pendingIds: ["2"] });
  expect(onSubmitted).toHaveBeenCalledTimes(2);
  expect(submitted).toEqual([20, 1]);
});
