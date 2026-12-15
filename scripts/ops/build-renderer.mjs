import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  mkdirSync,
} from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const web = path.resolve(import.meta.dirname, "../../apps/renderer");
const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
execFileSync(process.execPath, [next, "build"], {
  cwd: web,
  stdio: "inherit",
  env: { ...process.env, KVALI_DESKTOP_BUILD: "1", NEXT_TELEMETRY_DISABLED: "1" },
});

const root = path.join(web, ".next/standalone");
const service = path.join(root, "apps/renderer");
if (!existsSync(path.join(service, "server.js"))) throw Error("Missing standalone server");
// Resolve Next's generated absolute build roots inside the installed app.
const entry = path.join(service, "server.js");
const buildRoot = JSON.stringify(path.resolve(web, "../.."));
writeFileSync(
  entry,
  readFileSync(entry, "utf8").replaceAll(buildRoot, 'path.resolve(__dirname, "../..")'),
);
for (const dir of ["public", ".next/static"]) {
  cpSync(path.join(web, dir), path.join(service, dir), { recursive: true });
}
// pnpm junctions contain machine-specific absolute paths on Windows.
const dist = path.resolve(web, "../../dist");
mkdirSync(dist, { recursive: true });
export const output = mkdtempSync(path.join(dist, "renderer-"));
const links = [];
cpSync(root, output, {
  recursive: true,
  filter(file) {
    if (/^\.env($|\.)/.test(path.basename(file))) throw Error("Environment file in desktop output");
    if (!lstatSync(file).isSymbolicLink()) return true;
    const target = path.relative(root, realpathSync(file));
    if (target.startsWith("..") || path.isAbsolute(target))
      throw Error("External dependency: " + file);
    links.push([path.relative(root, file), target]);
    return false;
  },
});
writeFileSync(path.join(output, "links.json"), JSON.stringify(links));
cpSync(path.join(import.meta.dirname, "desktop-service.mjs"), path.join(output, "start.mjs"));
console.log("Desktop renderer:", output);
