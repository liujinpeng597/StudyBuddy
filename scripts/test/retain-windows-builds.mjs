import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { retainWindowsBuilds } from "../ops/retain-windows-builds.mjs";

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "kvali-retention-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, "dist");
  mkdirSync(dist);
  function build(version, { legacy = false, external, failed = false } = {}) {
    const stage = mkdtempSync(path.join(dist, "Kvali-"));
    const web = external ?? mkdtempSync(path.join(dist, "renderer-"));
    const app = path.join(stage, "resources/app");
    mkdirSync(path.join(app, "web/ops"), { recursive: true });
    writeFileSync(path.join(stage, "Kvali.exe"), "test");
    writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "Kvali", main: "main.cjs", version }));
    for (const file of ["main.cjs", "web/links.json", "web/ops/kvali-core.exe"])
      writeFileSync(path.join(app, file), "test");
    writeFileSync(path.join(web, "start.mjs"), "test");
    const exe = path.join(dist, "Kvali-Setup-" + version + "-x64.exe");
    if (!failed) writeFileSync(exe, "verified");
    if (!legacy) retainWindowsBuilds(dist, version, stage, web, !external);
    return { stage, web, exe };
  }
  return { root, dist, build };
}

test("keeps three numeric versions, never follows junctions or removes unrelated files", t => {
  const { root, dist, build } = fixture(t);
  const source = path.join(root, "source");
  mkdirSync(source);
  const sentinel = path.join(source, "keep.txt");
  writeFileSync(sentinel, "source");
  const old = build("0.1.8", { legacy: true });
  symlinkSync(source, path.join(old.stage, "link"), "junction");
  symlinkSync(source, path.join(dist, "Kvali-abcdef"), "junction");
  const unrelated = path.join(dist, "Kvali-Setup-0.1.1-x64.exe.bak");
  writeFileSync(unrelated, "keep");
  const nine = build("0.1.9");
  const ten = build("0.1.10");
  build("0.1.11", { failed: true });
  assert.ok(existsSync(old.exe));
  const eleven = build("0.1.11");
  for (const p of [old.stage, old.exe]) assert.ok(!existsSync(p));
  for (const p of [old.web, unrelated, sentinel, nine.exe, ten.exe, eleven.exe]) assert.ok(existsSync(p));
  build("0.1.12");
  for (const p of Object.values(nine)) assert.ok(!existsSync(p));
  assert.equal(readdirSync(dist).filter(n => n.endsWith(".exe")).length, 3);
});

test("rebuild replaces tagged outputs only, explicit renderer and downgrade survive", t => {
  const { dist, build } = fixture(t);
  const custom = mkdtempSync(path.join(dist, "renderer-"));
  const first = build("1.0.0", { external: custom });
  build("1.0.1");
  const prev = build("1.0.2");
  const next = build("1.0.2");
  assert.ok(!existsSync(prev.web) && !existsSync(prev.stage));
  for (const p of Object.values(next)) assert.ok(existsSync(p));
  assert.ok(existsSync(first.exe));
  build("1.0.3");
  assert.ok(existsSync(custom));
  const older = build("0.9.0");
  assert.ok(existsSync(older.exe) && existsSync(next.exe));
});
