import { expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile, readdir } from "node:fs/promises";
import { EventEmitter } from "node:events";
import path from "node:path";
import os from "node:os";
import updater from "../apps/desktop/updates.cjs";

const bytes = Buffer.from("Kvali test installer");
const name = "Kvali-Setup-0.1.10-x64.exe";
const asset = {
  name,
  state: "uploaded",
  size: bytes.length,
  digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
  browser_download_url:
    "https://github.com/liujinpeng597/StudyBuddy/releases/download/v0.1.10/" + name,
};
const release = { tag_name: "v0.1.10", assets: [asset] };

test("only newer stable releases from the configured repository are offered", () => {
  expect(updater.selectRelease(release, "0.1.9").version).toBe("0.1.10");
  for (const current of ["0.1.10", "0.2.0", "1.0.0"])
    expect(updater.selectRelease(release, current)).toBeNull();
  for (const override of [{ draft: true }, { prerelease: true }, { tag_name: "v0.2.0-beta" }])
    expect(updater.selectRelease({ ...release, ...override }, "0.1.5")).toBeNull();
  for (const override of [
    { digest: null },
    { size: 0 },
    { browser_download_url: "https://example.org/setup.exe" },
    { state: "starter" },
  ])
    expect(() =>
      updater.selectRelease({ ...release, assets: [{ ...asset, ...override }] }, "0.1.5"),
    ).toThrow();
});

test("a failed check is distinct from a repository with no published releases", async () => {
  expect(
    await updater.checkRelease("0.1.5", async () => new Response(null, { status: 404 })),
  ).toBeUndefined();
  await expect(
    updater.checkRelease("0.1.5", async () => new Response(null, { status: 503 })),
  ).rejects.toThrow();
});

test("corrupt and partial downloads are discarded, verified files are rechecked before launch", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kvali-test-"));
  try {
    const selected = updater.selectRelease(release, "0.1.5");
    for (const bad of [
      Buffer.alloc(bytes.length),
      bytes.subarray(1),
      Buffer.concat([bytes, bytes]),
    ]) {
      await expect(
        updater.download(selected, dir, async () => new Response(bad), vi.fn()),
      ).rejects.toThrow();
      expect(await readdir(dir)).toEqual([]);
    }
    const progress = vi.fn();
    const file = await updater.download(selected, dir, async () => new Response(bytes), progress);
    expect(progress).toHaveBeenCalled();
    await writeFile(file, "changed");
    await expect(updater.verify(file, selected)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("automatic discovery, manual download, postpone and cancel on unsaved edits", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kvali-ui-"));
  const window = new EventEmitter();
  window.webContents = {
    mainFrame: {},
    getURL: () => "http://127.0.0.1:1234/today",
    isDestroyed: () => false,
    send: vi.fn(),
  };
  window.close = vi.fn();
  const app = new EventEmitter();
  Object.assign(app, { isPackaged: true, getPath: () => dir, getVersion: () => "0.1.5" });
  const handle = vi.fn();
  const fetch = vi.fn(async (url) =>
    url === asset.browser_download_url ? new Response(bytes) : Response.json(release),
  );
  const dialog = {
    showMessageBox: vi
      .fn()
      .mockResolvedValueOnce({ response: 1 })
      .mockResolvedValue({ response: 0 }),
  };
  vi.useFakeTimers();
  try {
    const cancel = updater.registerUpdates(
      { app, dialog, ipcMain: { handle }, net: { fetch } },
      window,
      "http://127.0.0.1:1234",
    );
    const handler = handle.mock.calls[0][1];
    const invoke = (action) => handler({ senderFrame: window.webContents.mainFrame }, action);
    expect(await handler({ senderFrame: {} }, "install")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(4000);
    expect((await invoke("status")).phase).toEqual("available");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await invoke("install")).phase).toEqual("ready");
    expect(window.close).not.toHaveBeenCalled();
    await invoke("install");
    expect(window.close).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    cancel();
    window.emit("closed");
    expect(app.listenerCount("quit")).toBe(0);
  } finally {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  }
});
