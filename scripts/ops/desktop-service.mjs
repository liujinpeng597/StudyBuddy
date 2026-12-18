import { readFileSync, realpathSync, symlinkSync, statSync } from "node:fs";
import path from "node:path";

const root = import.meta.dirname;
function resolveLocal(relative) {
  const file = path.resolve(root, relative);
  if (!file.startsWith(root + path.sep)) throw Error("Invalid desktop dependency");
  return file;
}

// Run in the extracted, writable service directory before loading Next.
for (const [source, destination] of JSON.parse(
  readFileSync(path.join(root, "links.json"), "utf8"),
)) {
  const link = resolveLocal(source);
  const target = resolveLocal(destination);
  try {
    symlinkSync(target, link, statSync(target).isDirectory() ? "junction" : "file");
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    if (realpathSync(link) !== realpathSync(target)) {
      console.error("Kvali dependency conflict:", source);
      process.exit(23);
    }
  }
}
process.env.HOSTNAME = "127.0.0.1";
if (process.env.KVALI_DESKTOP) process.once("disconnect", () => process.emit("SIGTERM"));
await import("./apps/renderer/server.js");
