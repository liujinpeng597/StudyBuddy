import { execFileSync } from "node:child_process";
import { graphExe } from "../ops/build-search.mjs";
import assert from "node:assert/strict";
import path from "node:path";

const build = path.resolve(".runtime/search");
const options = { windowsHide: true, stdio: "inherit", timeout: 60000 };
execFileSync("cmake", ["--build", build, "--config", "Release", "--target", "scheduler-test"], options);
execFileSync(path.join(build, "Release/scheduler-test.exe"), [], { ...options, timeout: 10000 });

// Single-branch execution is serial. Distant groups have no shared collisions,
// so the multi-branch output should match the individual runs byte for byte.
function layout(groups) {
  const size = 12;
  const input = [groups.length * size + " " + groups.length];
  for (const group of groups) {
    for (let i = 0; i < size; i++) input.push((group * 10000 + i * 30) + " " + i * 20 + " 80 0");
  }
  for (let i = 0; i < groups.length; i++) {
    input.push(size + " " + (size - 1) + " 0");
    input.push(Array.from({ length: size }, (_, j) => i * size + j).join(" "));
    for (let j = 1; j < size; j++) input.push("0 " + j);
  }
  return execFileSync(graphExe, [], {
    input: input.join("\n") + "\n", windowsHide: true, encoding: "utf8", timeout: 5000,
  });
}
const groups = [0, 1, 2, 3, 4, 5, 6, 7];
const expected = groups.map(id => layout([id])).join("");
for (let i = 0; i < 5; i++) assert.equal(layout(groups), expected);
console.log("Parallel layout matches serial groups");
