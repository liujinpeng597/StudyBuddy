import type { Positions } from "./graph-motion";

type Node = { id: string; noteId?: string; kind?: "note" | "section" | "folder" };
type Edge = { source: string; target: string; type?: string };

export function layoutFiles(nodes: Node[], edges: Edge[]): Positions {
  const children = new Map<string, string[]>();
  const owner = new Map(nodes.map((n) => [n.id, n.noteId]));
  for (const { source, target, type } of edges) {
    if (type === "reference" || type === "related" || type === "wikilink") continue;
    if (type !== "membership" && (!owner.get(source) || owner.get(source) !== owner.get(target))) continue;
    const list = children.get(source) ?? [];
    list.push(target);
    children.set(source, list);
  }
  const weights = new Map<string, number>();
  function leaves(id: string): number {
    if (weights.has(id)) return weights.get(id)!;
    weights.set(id, 0);
    const weight = Math.max(
      1,
      (children.get(id) ?? []).reduce((sum, child) => sum + leaves(child), 0),
    );
    weights.set(id, weight);
    return weight;
  }
  // Balance branches by leaf count. Deeper levels grow away from the spine.
  const placed = new Set<string>();
  const groups = [];
  for (const node of nodes) {
    if (placed.has(node.id)) continue;
    const local: Positions = { [node.id]: { x: 0, y: 0 } };
    placed.add(node.id);
    const sides: string[][] = [[], []];
    const totals = [0, 0];
    for (const child of children.get(node.id) ?? []) {
      const side = totals[0]! <= totals[1]! ? 0 : 1;
      sides[side]!.push(child);
      totals[side]! += leaves(child);
    }
    function branch(ids: string[], dir: number, offset: number, depth: number, total: number) {
      const fan = ids.length > 7 && ids.every(id => !children.has(id));
      let index = 0;
      for (const id of ids) {
        if (placed.has(id)) continue;
        placed.add(id);
        const size = leaves(id);
        const row = offset + size / 2;
        const phase = (placed.size + groups.length) * 2.39996;
        if (fan) {
          const angle = ((index * 0.618034 + (dir > 0 ? 0.5 : 0.28)) % 1 - 0.5) * 2.72;
          const radius = 96 * Math.sqrt(++index);
          local[id] = { x: dir * (depth * 161 - 72 + radius * 1.55 * Math.cos(angle)), y: (offset + total / 2) * 91 + radius * Math.sin(angle) };
          continue;
        }
        const bend = Math.cos(row / total * 2.6);
        local[id] = {
          x: dir * (depth * 161 + bend * Math.min(93, total * 15) + Math.sin(phase) * 28),
          y: row * (total <= 4 ? 132 : 91) + Math.cos(phase) * 26,
        };
        branch(children.get(id) ?? [], dir, offset, depth + 1, total);
        offset += size;
      }
    }
    sides.forEach((ids, i) => branch(ids, i ? -1 : 1, -totals[i]! / 2, 1, totals[i]!));
    // Vary the axis of each outline, keeping both sides readable at full zoom.
    const tilt = Math.sin(groups.length * 2.39996 + 0.68) * (nodes.length > 35 ? 0.69 : 0.32);
    let width = 0, height = 0;
    for (const p of Object.values(local)) {
      const x = p.x;
      const y = p.y;
      const angle = tilt + 0.24 * Math.sin(x * 0.04 + y * 0.07);
      const turn = Math.abs(x) > 290 || Math.abs(y) > 260 ? tilt : angle;
      p.x = x * Math.cos(turn) - y * Math.sin(turn);
      p.y = x * Math.sin(turn) + y * Math.cos(turn);
      width = Math.max(width, Math.abs(p.x));
      height = Math.max(height, Math.abs(p.y));
    }
    groups.push({ local, radius: Math.max((width + 94) / 1.55, height + 70) });
  }
  // Pack larger outlines first, then fill outwards in elliptical rings.
  groups.sort((a,b) => b.radius - a.radius);
  const output: Positions = {};
  let inner = 0;
  for (let i = 0; i < groups.length;) {
    const radius = groups[i]!.radius;
    const orbit = inner ? inner + radius : 0;
    const capacity = orbit ? Math.floor(Math.PI / Math.asin(radius / orbit)) : 1;
    const count = Math.min(capacity, groups.length - i);
    for (let j = 0; j < count; j++) {
      const angle = j * 2 * Math.PI / count + (i > 1 ? i * 2.39996 : 0.46);
      const distance = orbit + (capacity > 6 ? radius * 0.29 * Math.sin(j * 4) : 0);
      const x = Math.cos(angle) * distance * 1.55;
      const y = Math.sin(angle) * distance;
      for (const [id, point] of Object.entries(groups[i+j]!.local))
        output[id] = { x: x + point.x, y: y + point.y };
    }
    inner = orbit + radius;
    i += count;
  }
  return output;
}
