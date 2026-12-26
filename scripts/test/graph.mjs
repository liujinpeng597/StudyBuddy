import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { graphExe } from "../ops/build-search.mjs";
import { graphPositions } from "../../apps/renderer/src/components/graph/file-layout.ts";

for (const size of [1, 8, 13, 24, 25, 1000, 5000]) {
  const nodes = Array.from({ length: size }, (_, i) => ({
    id: String(i),
    noteId: "0",
    kind: i ? "section" : "note",
    hint: i === 3 || i === 5 ? { x: 20, y: 20 } : undefined,
  }));
  const edges = nodes.slice(1).map(({ id }) => ({
    source: Number(id) < 6 ? "0" : String(1 + (Number(id) % 4)),
    target: id,
    type: "section",
    origin: "structure",
  }));
  for (let i = 6; i < Math.min(size, 20); i += 2)
    edges.push({
      source: String(i),
      target: String(i - 3),
      type: "reference",
      origin: "structure",
    });
  const sizes = nodes.map(({ id }) => ({ id, width: (Number(id) * 11) % 144 }));
  const reference = await graphPositions(nodes, edges, sizes);
  let called = false;
  const actual = await graphPositions(nodes, edges, sizes, async (input) => {
    const result = spawnSync(graphExe, [], {
      input,
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
    });
    if (result.status !== 0) return null;
    const numbers = result.stdout.trim().split(/\s+/).map(Number);
    called = numbers.length === 2 * size && numbers.every(Number.isFinite);
    return result.stdout;
  });
  assert.ok(called, "native helper failed");
  const max = Math.max(
    ...nodes.map(({ id }) =>
      Math.hypot(reference[id].x - actual[id].x, reference[id].y - actual[id].y),
    ),
  );
  console.log(size, "nodes, max drift", max);
  assert.ok(max < 0.001);
  if (size === 13)
    assert.deepEqual(await graphPositions(nodes, edges, sizes, async () => "NaN"), reference);
}
for (const input of ["50001 0", "1 0\nnan 0 1 0", "1 1\n0 0 10 0\n1 1 0\n0\n0 7"]) {
  const result = spawnSync(graphExe, [], { input, windowsHide: true });
  assert.equal(result.status, 1);
}
