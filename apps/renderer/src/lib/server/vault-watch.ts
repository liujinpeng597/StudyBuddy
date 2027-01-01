import { watch, type FSWatcher } from "node:fs";
import { createInterface } from "node:readline";
import { openChannel, type LocalVault } from "@studybuddy/db";

// Only the desktop service can supply paths. A missing batch always means full scan.
type Changes = Map<string, Set<string>>;
const pending = new Map<string, Changes | null>();

export function takeChanges(user: string) {
  const batch = pending.get(user);
  pending.delete(user);
  return batch ?? undefined;
}

export function watchVault(
  user: string, vault: LocalVault, notify: () => void, disconnect: () => void,
) {
  let closed = false;
  let fallback: FSWatcher | undefined;
  const changed = (paths?: string[]) => {
    if (closed) return;
    const batch = pending.get(user);
    if (!paths || batch === null) {
      pending.set(user, null);
    } else {
      const changes = batch ?? new Map<string, Set<string>>();
      const files = changes.get(vault.vault_id) ?? new Set<string>();
      for (const file of paths) files.add(file);
      changes.set(vault.vault_id, files);
      pending.set(user, files.size > 256 ? null : changes);
    }
    notify();
  };
  const startFallback = () => {
    if (closed || fallback) return;
    try {
      fallback = watch(vault.root, { recursive: true }, (_, file) => {
        if (!file || !file.split(/[\\/]/).some(part => part.startsWith("."))) changed();
      });
      fallback.on("error", disconnect);
      changed();
    } catch {
      disconnect();
    }
  };
  const available = process.env.KVALI_CORE_ID || process.env.KVALI_WATCH_EXE;
  if (!available || process.platform !== "win32") {
    startFallback();
    return { close() { closed = true; fallback?.close(); } };
  }
  const channel = openChannel("watch", vault.root);
  const lines = createInterface({ input: channel.stdout });
  let files: string[] = [];
  const fail = () => {
    if (closed || fallback) return;
    clearTimeout(timeout);
    startFallback();
    channel.stop();
  };
  const timeout = setTimeout(fail, 5000);
  channel.closed.signal.addEventListener("abort", fail, {once: true});
  lines.on("line", line => {
    if (closed || fallback) return;
    if (line === "R") {
      clearTimeout(timeout);
      changed(); // reconcile changes between opening the stream and arming the watch
    } else if (line.startsWith("P ") && files.length < 256) {
      files.push(line.slice(2).replaceAll("\\", "/"));
    } else if (line === "E" || line === "F") {
      changed(line === "E" && files.length ? files : undefined);
      files = [];
    } else fail();
  });
  return {
    close() {
      closed = true;
      clearTimeout(timeout);
      fallback?.close();
      channel.stop();
    },
  };
}
