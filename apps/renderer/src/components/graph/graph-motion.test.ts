import { expect, test } from "vitest";
import { adjacency, createDragMotion, drift, separate } from "./graph-motion";

const links = adjacency([
  { source: "b", target: "a" },
  { source: "b", target: "c" },
  { source: "b", target: "a" },
]);
const initial = {
  a: { x: 0, y: 0 },
  b: { x: 0, y: 115 },
  c: { x: 0, y: 245 },
  d: { x: 380, y: 0 },
};
const target = { x: 100, y: 0 };

test("a sideways pull rotates links and travels to the next branch with a delay", () => {
  const motion = createDragMotion("a", initial, links);
  let frame = motion.advance(target, 1 / 60);
  expect(frame.positions.a).toEqual(target);
  expect(frame.positions.b!.x).toBeGreaterThan(frame.positions.c!.x);
  expect(frame.positions.b!.x).toBeLessThan(2);
  let peak = 0;
  for (let i = 0; i < 120 && !frame.settled; i++) {
    frame = motion.advance(target, 1 / 60, false, true);
    peak = Math.max(peak, frame.positions.b!.x);
  }
  expect(frame.settled).toBe(true);
  expect(frame.positions.b!.y).toBeLessThan(initial.b.y - 5);
  expect(frame.positions.c!.y).toBeLessThan(initial.c.y - 5);
  expect(peak - frame.positions.b!.x).toBeLessThan(1);
  expect(frame.positions.d).toEqual(initial.d);
  expect(initial.b.x).toBe(0);
});

test("compressed neighbours ease apart after release without snapping", () => {
  const motion = createDragMotion("a", initial, links);
  const drop = { x: 0, y: 110 };
  let frame = motion.advance(drop, 1 / 60);
  const gap = frame.positions.b!.y - drop.y;
  expect(gap).toBeLessThan(70);
  for (let i = 0; i < 120 && !frame.settled; i++) {
    const before = frame.positions.b!.y;
    frame = motion.advance(drop, 1 / 60, false, true);
    expect(Math.abs(frame.positions.b!.y - before)).toBeLessThan(5);
  }
  expect(frame.positions.a).toEqual(drop);
  expect(frame.positions.b!.y - drop.y).toBeGreaterThan(77);
  expect(frame.positions.c!.y - frame.positions.b!.y).toBeGreaterThan(77);
});

test("reduced motion resolves spacing in one frame", () => {
  const frame = createDragMotion("a", initial, links).advance(
    { x: 0, y: 110 },
    1 / 120,
    true,
    true,
  );
  expect(frame.settled).toBe(true);
  expect(frame.positions.b!.y).toBeGreaterThan(187);
});

test("separates coincident saved nodes and keeps the dragged node fixed", () => {
  const positions = { a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, c: { x: 0, y: 0 }, d: { x: 1, y: 1 } };
  const nodes = Object.keys(positions).map((id) => ({ id, width: 143 }));
  const result = separate(positions, nodes, "a", 24);
  expect(result.a).toEqual(positions.a);
  for (const [id, a] of Object.entries(result))
    for (const [other, b] of Object.entries(result)) {
      if (id !== other)
        expect(Math.hypot((a.x - b.x) / 167, (a.y - b.y) / 78)).toBeGreaterThan(0.99);
    }
  expect(positions.b).toEqual({ x: 0, y: 0 });
});

test("an unrelated node is repelled during a drag, even without edges", () => {
  const motion = createDragMotion("a", initial, new Map());
  for (let x = 0; x < 480; x += 6) {
    const { positions } = motion.advance({ x, y: 0 }, 1 / 60);
    expect(positions.a!.x).toBe(x);
    expect(positions.d!.x - x).toBeGreaterThan(49);
  }
});

test("idle movement is small, independent and bounded even after hours", () => {
  const a = { x: 300, y: 120 };
  for (const time of [0.1, 1, 3, 7, 200, 36000]) {
    const p = drift(a, 1, time, 4);
    expect(p).not.toEqual(drift(a, 2, time, 4));
    expect(Math.abs(p.x - a.x)).toBeLessThanOrEqual(4);
    expect(Math.abs(p.y - a.y)).toBeLessThanOrEqual(4);
  }
  expect(a).toEqual({ x: 300, y: 120 });
});
