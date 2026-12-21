import type { Position, Positions } from "./graph-motion";

type Pair = { source: string; target: string; type?: string };
export type Branch = { root: string; ids: string[]; edges: Pair[] };

function side(a: Position, b: Position, c: Position) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function clearance(p: Position, a: Position, b: Position) {
  const x = b.x - a.x,
    y = b.y - a.y;
  const t = ((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1);
  if (t <= 0 || t >= 1) return 0;
  return 3 * Math.max(0, 66 - Math.sqrt((p.x - a.x - t * x) ** 2 + (p.y - a.y - t * y) ** 2)) ** 2;
}

// Only incident edges change when one vertex moves. Keep the other segments
// fixed while scoring its candidate positions, including actual line crossings.
export function relaxBranch(
  branch: Branch,
  positions: Positions,
  hinted: ReadonlySet<string>,
) {
  const points = branch.ids.map((id) => positions[id]!);
  const index = new Map(branch.ids.map((id, i) => [id, i]));
  const edges = branch.edges.map((e) => [index.get(e.source)!, index.get(e.target)!] as const);
  const moves = branch.ids.flatMap((id, i) => {
    if (id === branch.root) return [];
    const peers = edges.flatMap(([a, b]) => (a === i ? [b] : b === i ? [a] : []));
    const fixed = edges.filter(([a, b]) => a !== i && b !== i);
    function score(p: Position) {
      const hint = hinted.has(id) ? positions[id] : undefined;
      let cost = hint ? 0.45 * ((p.x-hint.x)**2 + (p.y-hint.y)**2) : 0;
      for (let j = 0; j < points.length; j++) {
        if (i === j) continue;
        const q = points[j]!;
        const d = Math.sqrt((p.x - q.x) ** 2 + (p.y - q.y) ** 2);
        cost += 4 * Math.max(0, 160 - d) ** 2;
        if (!peers.includes(j)) cost += 0.85 * Math.max(0, 198 - d) ** 2;
      }
      for (const [a, b] of fixed) cost += clearance(p, points[a]!, points[b]!);
      for (const j of peers) {
        const q = points[j]!;
        cost += (Math.sqrt((p.x - q.x) ** 2 + (p.y - q.y) ** 2) - 165) ** 2;
        for (let k = 0; k < points.length; k++) {
          if (k !== i && k !== j) cost += clearance(points[k]!, p, q);
        }
        for (const [a, b] of fixed) {
          if (a === j || b === j) continue;
          const u = points[a]!,
            v = points[b]!;
          if (side(p, q, u) * side(p, q, v) < 0 && side(u, v, p) * side(u, v, q) < 0) cost += 85000;
        }
      }
      return cost;
    }
    return [{ i, score }];
  });
  function optimize() {
    for (const step of [300, 220, 160, 120, 90, 64, 45, 32, 22, 15, 10, 7, 4, 2]) {
      for (const { i, score } of moves) {
        const p = points[i]!;
        let best = score(p);
        for (let j = 0; j < 12; j++) {
          const angle = (j * Math.PI) / 6;
          const q = { x: p.x + step * Math.cos(angle), y: p.y + step * Math.sin(angle) };
          const cost = score(q);
          if (cost < best) {
            points[i] = q;
            best = cost;
          }
        }
      }
    }
  }
  const seed = points.slice();
  optimize();
  const first = points.slice();
  const total = () => moves.reduce((sum, m) => sum + m.score(points[m.i]!), 0);
  const cost = total();
  // A second traversal can untangle an expensive first solution.
  if (cost >= 85000) {
    points.splice(0, points.length, ...seed);
    moves.reverse();
    optimize();
    if (cost <= total()) points.splice(0, points.length, ...first);
  }
  return Object.fromEntries(branch.ids.map((id, i) => [id, points[i]!]));
}
