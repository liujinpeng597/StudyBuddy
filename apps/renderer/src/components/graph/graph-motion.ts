export type Position = { x: number; y: number };
export type Positions = Record<string, Position>;
type Edge = { source: string; target: string };

export function adjacency(edges: Edge[]) {
  const links = new Map<string, Set<string>>();
  function add(a: string, b: string) {
    if (!links.has(a)) links.set(a, new Set());
    links.get(a)!.add(b);
  }
  for (const { source, target } of edges) {
    add(source, target);
    add(target, source);
  }
  return links;
}

export type Footprint = { id: string; width: number };

// Resolve only nearby pairs. The wider horizontal clearance reserves room for
// labels, and the vertical clearance includes both lines and idle drift.
export function separate(
  positions: Positions,
  nodes: Footprint[],
  pinned?: string,
  passes = 8,
  clearance = 1,
  strength = 1,
  repelSteps = 0,
) {
  const result = { ...positions };
  const cell = 180;
  for (let pass = 0; pass < passes; pass++) {
    let changed = false;
    const grid = new Map<string, Footprint[]>();
    for (const node of nodes) {
      let a: Position | undefined = result[node.id];
      if (!a) continue;
      const gx = Math.floor(a.x / cell),
        gy = Math.floor(a.y / cell);
      for (let i = gx - 1; i <= gx + 1; i++) {
        for (let j = gy - 1; j <= gy + 1; j++) {
          const bucket = grid.get(i + "," + j);
          if (!bucket) continue;
          for (const other of bucket) {
            let b = result[other.id]!;
            const share = node.id === pinned ? 0 : other.id === pinned ? 1 : 0.5;
            // A short-range radial field acts even across disconnected groups.
            // Ease to zero at the boundary, keeping label collision as a last resort.
            if (pass < repelSteps) {
              const rx: number = a.x - b.x, ry: number = a.y - b.y;
              const squared = rx * rx + ry * ry;
              if (squared > 0 && squared < 155 * 155) {
                const r = Math.sqrt(squared);
                const gain = 13 * (1 - r / 155) ** 2 / r;
                const x = rx * gain, y = ry * gain;
                if (share) result[node.id] = a = { x: a.x + share * x, y: a.y + share * y };
                if (share < 1) result[other.id] = b = { x: b.x - (1-share) * x, y: b.y - (1-share) * y };
                changed = true;
              }
            }
            const width = clearance * Math.max(78, (node.width + other.width) / 2 + 24);
            const dx: number = (a.x - b.x) / width;
            const height = clearance * 78;
            const dy: number = (a.y - b.y) / height;
            const distance = Math.hypot(dx, dy);
            if (distance >= 0.999) continue;
            const angle = distance ? Math.atan2(dy, dx) : (bucket.indexOf(other) + pass + 1) * 2.4;
            const pushX = Math.cos(angle) * strength * (1 - distance) * width;
            const pushY = Math.sin(angle) * strength * (1 - distance) * height;
            if (share) result[node.id] = a = { x: a.x + share * pushX, y: a.y + share * pushY };
            if (share < 1)
              result[other.id] = { x: b.x - (1 - share) * pushX, y: b.y - (1 - share) * pushY };
            changed = true;
          }
        }
      }
      const key = Math.floor(a.x / cell) + "," + Math.floor(a.y / cell);
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key)!.push(node);
    }
    if (!changed) break;
  }
  return result;
}

// Compute once per drag. A cycle or multiple paths must not amplify a node.
export function dragFollowers(root: string, points: Positions, links: Map<string, Set<string>>) {
  const origin = points[root]!;
  const seen = new Set([root]);
  const followers: {id: string; weight: number; delay: number; x: number; y: number}[] = [];
  let frontier = [root];
  for (let hop = 0; hop < 3 && frontier.length; hop++) {
    const next: string[] = [];
    for (const key of frontier) {
      for (const id of links.get(key) ?? []) {
        const p = points[id];
        if (!p || seen.has(id)) continue;
        seen.add(id);
        next.push(id);
        const distance = Math.hypot(p.x-origin.x, p.y-origin.y);
        const weight = 0.34 * 0.39 ** hop / (1 + distance / 330);
        followers.push({id, weight, delay: 52 + hop * 24, x:0, y:0});
      }
    }
    frontier = next;
  }
  return followers;
}
