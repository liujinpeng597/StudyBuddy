import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import "../ops/build-search.mjs";

const build = path.resolve(".runtime/search");
const options = { windowsHide: true, stdio: "inherit", timeout: 60000 };
execFileSync("cmake", ["--build", build, "--config", "Release", "--target", "cache-test"], options);
const cwd = mkdtempSync(path.resolve(".runtime/cache-test-"));
try {
  execFileSync(path.join(build, "Release/cache-test.exe"), [], { ...options, cwd });
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
}
