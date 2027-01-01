import { execFileSync } from "node:child_process";
import path from "node:path";

const dir = path.resolve(".runtime/search");
for (const args of [
  ["-S", "native/search", "-B", dir, "-G", "Visual Studio 17 2022", "-A", "x64"],
  ["--build", dir, "--config", "Release"]
]) execFileSync("cmake", args, { stdio: "inherit", windowsHide: true });
export const coreExe = path.join(dir, "Release/kvali-core.exe");
export const searchExe = path.join(dir, "Release/kvali-search.exe");
export const relationsExe = path.join(dir, "Release/kvali-relations.exe");
export const watchExe = path.join(dir, "Release/kvali-watch.exe");
export const graphExe = path.join(dir, "Release/kvali-graph.exe");
