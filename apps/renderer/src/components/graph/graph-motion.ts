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

// A bounded display offset: idle time never changes the saved graph coordinates.
export function drift(point: Position, seed: number, seconds: number, amplitude: number): Position {
  if (!seconds) return point;
  const phase = seed * 2.399963;
  const t = seconds * (0.62 + (seed % 11) * 0.022);
  const scale = amplitude * Math.min(1, seconds / 1.6);
  return {
    x: point.x + scale * (0.68 * Math.sin(t + phase) + 0.32 * Math.sin(0.46 * t - phase)),
    y: point.y + scale * (0.73 * Math.cos(0.82 * t + phase) + 0.27 * Math.sin(1.21 * t + phase)),
  };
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
            const b = result[other.id]!;
            const width = clearance * Math.max(78, (node.width + other.width) / 2 + 24);
            const dx: number = (a.x - b.x) / width;
            const height = clearance * 78;
            const dy: number = (a.y - b.y) / height;
            const distance = Math.hypot(dx, dy);
            if (distance >= 0.999) continue;
            const share = node.id === pinned ? 0 : other.id === pinned ? 1 : 0.5;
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

// Springs act along the current link, so a neighbour can swing around the grabbed point.
export function createDragMotion(
  root: string,
  initial: Positions,
  links: Map<string, Set<string>>,
  nodes: Footprint[] = Object.keys(initial).map((id) => ({ id, width: 50 })),
) {
  const bodies = nodes
    .filter(({ id }) => initial[id])
    .map(({ id }) => ({
      id,
      ...initial[id]!,
      vx: 0,
      vy: 0,
      fx: 0,
      fy: 0,
      mass: Math.sqrt(Math.max(1, links.get(id)?.size ?? 0)),
    }));
  const byId = new Map(bodies.map((b) => [b.id, b]));
  const pin = byId.get(root)!;
  const springs = bodies.flatMap((a) => {
    const edges = [];
    for (const id of links.get(a.id) ?? []) {
      const b = byId.get(id);
      if (b && a.id < id) edges.push({ a, b, rest: Math.hypot(b.x - a.x, b.y - a.y) });
    }
    return edges;
  });
  let releaseTime = 0;
  let previous = initial;
  function advance(target: Position, elapsed: number, reduced = false, released = false) {
    const interval = reduced ? 0.65 : Math.min(0.05, Math.max(0.001, elapsed));
    const steps = Math.ceil(interval * 120);
    const dt = interval / steps;
    if (released) releaseTime += interval;
    const dx = target.x - pin.x,
      dy = target.y - pin.y;
    const duration = Math.max(interval, Math.hypot(dx, dy) / 900);
    pin.vx = dx / duration;
    pin.vy = dy / duration;
    for (let i = 0; i < steps; i++) {
      pin.x += dx / steps;
      pin.y += dy / steps;
      for (const b of bodies) {
        b.fx = 0;
        b.fy = 0;
      }
      for (const { a, b, rest } of springs) {
        const x = b.x - a.x,
          y = b.y - a.y;
        const distance = Math.hypot(x, y);
        if (!distance) continue;
        // Compressed links yield more easily than stretched links. Limit the
        // pull of a fast sweep and let a little velocity travel across links.
        const stretch = distance - rest;
        const pull = Math.max(-1800, Math.min(7200, stretch * (stretch < 0 ? 24 : 88))) / distance;
        const fx = x * pull + 3 * (b.vx - a.vx);
        const fy = y * pull + 3 * (b.vy - a.vy);
        a.fx += fx;
        a.fy += fy;
        b.fx -= fx;
        b.fy -= fy;
      }
      for (const b of bodies) {
        if (b === pin) continue;
        const home = initial[b.id]!;
        // A weak bias toward the old layout keeps distant branches quiet.
        b.vx += ((b.fx + 18 * (home.x - b.x)) / b.mass - 17 * b.vx) * dt;
        b.vy += ((b.fy + 18 * (home.y - b.y)) / b.mass - 17 * b.vy) * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
      }
    }
    pin.x = target.x;
    pin.y = target.y;
    const base = { ...initial };
    for (const { id, x, y } of bodies) base[id] = { x, y };
    // Give dots room to pass, then ease the label clearance back in on release.
    const t = reduced ? 1 : Math.min(1, releaseTime / 0.44);
    const clearance = 0.64 + 0.36 * t * t * (3 - 2 * t);
    const nudged = separate(base, nodes, root, 1, 1, 1 - Math.exp(-10 * interval));
    const positions = separate(nudged, nodes, root, t === 1 ? 10 : 4, clearance);
    let speed = 0;
    for (const b of bodies) {
      const p = positions[b.id]!;
      const x = p.x - b.x,
        y = p.y - b.y;
      const length2 = x * x + y * y;
      // Remove inward velocity on contact without reflecting it back.
      if (length2) {
        const inward = Math.min(0, (b.vx * x + b.vy * y) / length2);
        b.vx -= inward * x;
        b.vy -= inward * y;
        b.x = p.x;
        b.y = p.y;
      }
      const old = previous[b.id]!;
      speed = Math.max(speed, Math.hypot(p.x - old.x, p.y - old.y) / interval);
    }
    previous = positions;
    const settled = reduced || releaseTime >= 1.6 || ((!released || t === 1) && speed < 0.6);
    return { positions, settled };
  }
  return { advance };
}
