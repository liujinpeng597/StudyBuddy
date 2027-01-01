import sharp from "sharp";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  readdirSync,
  lstatSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { retainWindowsBuilds } from "./retain-windows-builds.mjs";

if (process.platform !== "win32" || process.arch !== "x64") throw Error("Windows x64 required");
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsx"))("esbuild");
const { version } = require("../../package.json");
const electron = "45.7.0";

async function download(file, url, hash) {
  const archive = path.resolve(".runtime", file);
  if (!existsSync(archive)) {
    const response = await fetch("https://github.com/" + url);
    if (!response.ok) throw Error(response.statusText);
    writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
  }
  if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== hash)
    throw Error("Checksum mismatch " + archive);
  return archive;
}

async function extract(file, url, hash, dest) {
  const archive = await download(file, url, hash);
  mkdirSync(dest, { recursive: true });
  execFileSync("tar.exe", ["-xf", archive, "-C", dest]);
}

mkdirSync(".runtime", { recursive: true });
mkdirSync("dist", { recursive: true });
const { coreExe } = await import("./build-search.mjs");
const dev = process.argv[2] === "--dev";
const stage = dev
  ? path.resolve(".runtime/electron-" + electron)
  : mkdtempSync(path.resolve("dist/Kvali-"));
if (!dev || !existsSync(path.join(stage, "electron.exe")))
  await extract(
    "electron-" + electron + ".zip",
    "electron/electron/releases/download/v" +
      electron +
      "/electron-v" +
      electron +
      "-win32-x64.zip",
    "911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82",
    stage,
  );
if (dev) {
  execFileSync(
    path.join(stage, "electron.exe"),
    [
      "--user-data-dir=" + path.resolve(".runtime/dev-profile"),
      path.resolve("apps/desktop/main.cjs"),
    ],
    { stdio: "inherit", env: { ...process.env, KVALI_DEV_NODE: process.execPath } },
  );
  process.exit(0);
}
const webBuild = process.argv[2] ?? (await import("./build-renderer.mjs")).output;
if (!existsSync(path.join(webBuild, "start.mjs"))) throw Error("Missing desktop renderer");
renameSync(path.join(stage, "electron.exe"), path.join(stage, "Kvali.exe"));
const icon = path.join(stage, "Kvali.ico");
const sizes = [16, 24, 32, 48, 64, 96, 128, 192, 256];
const images = await Promise.all(
  sizes.map((size) =>
    sharp("apps/renderer/public/icons/kvali-512.png").resize(size).png().toBuffer(),
  ),
);
// ICO directory followed by PNG frames. A zero dimension represents 256 px.
const directory = Buffer.alloc(6 + images.length * 16);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(images.length, 4);
let offset = directory.length;
images.forEach((png, i) => {
  const p = 6 + i * 16;
  directory[p] = directory[p + 1] = sizes[i] % 256;
  directory.writeUInt16LE(1, p + 4);
  directory.writeUInt16LE(32, p + 6);
  directory.writeUInt32LE(png.length, p + 8);
  directory.writeUInt32LE(offset, p + 12);
  offset += png.length;
});
writeFileSync(icon, Buffer.concat([directory, ...images]));
const editor = await download(
  "rcedit-2.0.0.exe",
  "electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe",
  "3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a",
);
execFileSync(editor, [path.join(stage, "Kvali.exe"), "--set-icon", icon], { windowsHide: true });
const app = path.join(stage, "resources/app");
const web = path.join(app, "web");
cpSync(webBuild, web, {
  recursive: true,
  filter: (file) => !lstatSync(file).isSymbolicLink(),
});
// Shorten pnpm store paths before NSIS hits the Windows path limit.
const store = path.join(web, "node_modules/.pnpm");
const links = path.join(web, "links.json");
const names = new Map(readdirSync(store).map((name, index) => [name, "p" + index]));
for (const [name, short] of names) renameSync(path.join(store, name), path.join(store, short));
const paths = JSON.parse(readFileSync(links, "utf8"));
writeFileSync(
  links,
  JSON.stringify(
    paths.map((pair) =>
      pair.map((file) => {
        const parts = file.split(path.sep);
        if (parts[1] === ".pnpm") parts[2] = names.get(parts[2]);
        return parts.join(path.sep);
      }),
    ),
  ),
);
cpSync("apps/desktop/main.cjs", path.join(app, "main.cjs"));
cpSync("apps/desktop/preload.cjs", path.join(app, "preload.cjs"));
cpSync("apps/desktop/updates.cjs", path.join(app, "updates.cjs"));
writeFileSync(
  path.join(app, "package.json"),
  JSON.stringify({ name: "Kvali", version, main: "main.cjs" }),
);
cpSync(coreExe, path.join(web, "ops/kvali-core.exe"));
cpSync(path.join(path.dirname(coreExe), "kvali-db.node"), path.join(web, "ops/kvali-db.node"));
cpSync("packages/db/src/core-channel.cjs", path.join(app, "core-channel.cjs"));
cpSync("packages/db/migrations", path.join(web, "migrations"), { recursive: true });
cpSync(
  path.resolve(require.resolve("@electric-sql/pglite"), "../.."),
  path.join(web, "node_modules/@electric-sql/pglite"),
  { recursive: true, filter: (file) => !file.endsWith(".map") },
);
await build({
  entryPoints: { desktop: "scripts/ops/desktop.mjs", worker: "apps/worker/src/index.ts" },
  platform: "node",
  target: "node24",
  format: "esm",
  bundle: true,
  outdir: path.join(web, "ops"),
  outExtension: { ".js": ".mjs" },
  external: ["@electric-sql/pglite"],
  banner: {
    js: "import {createRequire as makeRequire} from 'node:module';const require=makeRequire(import.meta.url);",
  },
  plugins: [
    {
      name: "web-auth-only",
      setup(ctx) {
        ctx.onResolve({ filter: /^@node-rs\/argon2$/ }, (args) => ({
          path: args.path,
          external: true,
          sideEffects: false,
        }));
      },
    },
  ],
});
const nsis = path.resolve(".runtime/nsis");
await extract(
  "nsis.7z",
  "electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z",
  "9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa",
  nsis,
);
const temp = path.resolve(".runtime", "package-temp");
mkdirSync(temp, { recursive: true });
const packageEnv = { ...process.env, TEMP: temp, TMP: temp };
execFileSync(
  path.join(nsis, "makensis.exe"),
  ["/V2", "/INPUTCHARSET", "UTF8", "/DSTAGE=" + stage, "/DVERSION=" + version, path.resolve("apps/desktop/setup.nsi")],
  { stdio: "inherit", env: packageEnv },
);
// Starting the stage creates junctions which NSIS would follow and pack as
// duplicate directories. Only test the installer after compression is done.
const setup = path.resolve("dist", "Kvali-Setup-" + version + "-x64.exe");
const extracted = mkdtempSync(path.resolve(".runtime/installer-check-"));
try {
  execFileSync(setup, ["/S", "/EXTRACT", "/D=" + extracted], {
    windowsHide: true,
    windowsVerbatimArguments: true,
    env: packageEnv,
  });
  const extractedWeb = path.join(extracted, "resources/app/web");
  for (const [link] of JSON.parse(readFileSync(path.join(extractedWeb, "links.json"), "utf8"))) {
    if (lstatSync(path.join(extractedWeb, link), { throwIfNoEntry: false }))
      throw Error("Packaged dependency blocks junction: " + link);
  }
  execFileSync(process.execPath, ["scripts/ops/check-desktop.mjs", path.join(extracted, "Kvali.exe")],
    { stdio: "inherit", windowsHide: true, env: packageEnv });
} finally {
  rmSync(extracted, { recursive: true, force: true, maxRetries: 3 });
}
console.log("Verified installer:", setup);
retainWindowsBuilds(path.resolve("dist"), version, stage, webBuild, !process.argv[2]);
