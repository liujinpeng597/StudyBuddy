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
    if (realpathSync.native(link) !== realpathSync.native(target)) {
      console.error("Kvali dependency conflict:", source);
      process.exit(23);
    }
  }
}
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

// Some Windows junctions resolve only via the native API. Resolve dependencies
// from their physical pnpm directory so their own dependencies are visible.
if (process.platform === "win32") {
  const next = path.join(root, "node_modules", "next");
  if (realpathSync(next) !== realpathSync.native(next)) {
    registerHooks({
      resolve(specifier, context, nextResolve) {
        const result = nextResolve(specifier, context);
        if (!result.url.startsWith("file:")) return result;
        const file = fileURLToPath(result.url);
        if (
          !file.startsWith(root + path.sep) ||
          !file.includes(path.sep + "node_modules" + path.sep)
        )
          return result;
        return { ...result, url: pathToFileURL(realpathSync.native(file)).href };
      },
    });
  }
}
process.env.HOSTNAME = "127.0.0.1";
if (process.env.KVALI_DESKTOP) process.once("disconnect", () => process.emit("SIGTERM"));
await import("./apps/renderer/server.js");
