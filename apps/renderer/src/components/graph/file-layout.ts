import { relaxBranch, type Branch } from "./relax-layout";
import { separate, type Footprint, type Position, type Positions } from "./graph-motion";

type Node = { hint?: Position; id: string; noteId?: string; kind?: "note" | "section" | "folder" };
type Edge = { source: string; target: string; type?: string; origin?: string };
type Ring = { ids: string[]; radius: number };
export type Orbits = { branches: Branch[]; rings: Map<string, Ring[]>; parent: Map<string, string> };

const tau = 2 * Math.PI;

// Reserve space for each subtree, including its labels. Large sibling sets
// occupy concentric rings instead of growing a single unbounded circumference.
export function buildOrbits(nodes: Node[], edges: Edge[]): Orbits {
  const children = new Map<string, string[]>();
  const parent = new Map<string, string>();
  const files = new Set(nodes.filter(n => n.kind === "note").map(n => n.id));
  const owner = new Map(nodes.map(n => [n.id, n.noteId]));
  function attach(source: string, target: string) {
    if (source === target || parent.has(target) || !owner.has(source) || !owner.has(target)) return;
    parent.set(target, source);
    const list = children.get(source) ?? [];
    list.push(target);
    children.set(source, list);
  }
  // Markdown headings belong to their actual parent. References and AI
  // links can form cycles, so they influence order but never define ancestry.
  for (const {source, target, type, origin} of edges) {
    if (type === "section" && origin === "structure" && owner.get(source) === owner.get(target)) {
      let ancestor = source;
      while (parent.has(ancestor)) ancestor = parent.get(ancestor)!;
      if (ancestor !== target) attach(source, target);
    }
  }
  for (const node of nodes) {
    if (node.kind === "section" && node.noteId && files.has(node.noteId)) attach(node.noteId, node.id);
  }
  for (const {source, target, type} of edges) {
    if (type === "membership") attach(source, target);
    else if ((!type || type === "section") && owner.get(source) && owner.get(source) === owner.get(target)) {
      // Older graphs can carry the file id without a node kind.
      attach(owner.get(target)!, target);
    }
  }
  const peers = new Map<string, Edge[]>();
  // A cross-reference also pulls its two branches next to each other.
  for (const edge of edges) {
    if (parent.get(edge.target) === edge.source || parent.get(edge.source) === edge.target) continue;
    const ancestors = new Map<string,string>();
    for (let a = edge.source; parent.has(a); a = parent.get(a)!) ancestors.set(parent.get(a)!, a);
    for (let b = edge.target; parent.has(b); b = parent.get(b)!) {
      const id = parent.get(b)!;
      const a = ancestors.get(id);
      if (!a || a === b) continue;
      const list = peers.get(id) ?? [];
      list.push({source:a, target:b});
      peers.set(id, list);
      break;
    }
  }
  const rings = new Map<string, Ring[]>();
  function measure(id: string): number {
    const ids = children.get(id);
    if (!ids) return 60;
    let size = 60;
    let total = 0;
    for (const child of ids) {
      const extent = measure(child);
      total += extent;
      size = Math.max(size, extent);
    }
    const relations = peers.get(id);
    if (relations && ids.length <= 24) shortenChords(ids, relations);
    const bands: Ring[] = [];
    let radius = 0;
    for (let i = 0; i < ids.length;) {
      const remaining = ids.length - i;
      const capacity = 24 + bands.length * 6;
      const count = remaining > capacity && remaining < capacity + 8
        ? Math.floor(remaining * 0.44)
        : Math.min(remaining, capacity);
      radius = Math.max(155, size + (total < size * ids.length ? 65 : 95), radius ? radius + 2 * size : 0, count * (total / ids.length) * 19 / 60);
      bands.push({ids: ids.slice(i, i + count), radius});
      i += count;
    }
    rings.set(id, bands);
    return radius + size;
  }
  for (const node of nodes) if (!parent.has(node.id)) measure(node.id);
  // Limit the crossing pass to local graphs. Large outlines use the radial seed.
  const filesById = new Map<string,Branch>();
  for (const {id,noteId} of nodes) {
    if (!noteId || !files.has(noteId)) continue;
    const branch = filesById.get(noteId) ?? {root:noteId,ids:[],edges:[]};
    branch.ids.push(id);
    filesById.set(noteId,branch);
  }
  for (const edge of edges) {
    const file = owner.get(edge.source);
    if (file && file === owner.get(edge.target)) filesById.get(file)?.edges.push(edge);
  }
  const branches = [...filesById.values()].filter(b => b.ids.length <= 24 && b.edges.length <= 40 &&
    b.edges.some(e => e.type !== "link" && e.source !== b.root && e.target !== b.root));
  return {rings, parent, branches};
}

// Shorten chords between related siblings without hiding any real edges.
// Bound the work to small rings, where individual crossings are most visible.
function shortenChords(ids: string[], edges: Edge[]) {
  const index = new Map(ids.map((id, i) => [id, i]));
  const pairs = edges.map(e => [index.get(e.source)!, index.get(e.target)!] as const);
  const slots = ids.map((_, i) => i);
  function cost() {
    let sum = 0;
    for (const [a, b] of pairs) {
      const gap = Math.abs(slots[a]! - slots[b]!);
      sum += Math.min(gap, slots.length - gap) ** 2;
    }
    return sum;
  }
  let best = cost();
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let i = 0; i < slots.length; i++) for (let j = i+1; j < slots.length; j++) {
      const a = slots[i]!, b = slots[j]!;
      slots[i] = b;
      slots[j] = a;
      const next = cost();
      if (next < best) {
        best = next;
        changed = true;
      } else {
        slots[i] = a;
        slots[j] = b;
      }
    }
    if (!changed) break;
  }
  const original = [...ids];
  slots.forEach((slot, i) => { ids[slot] = original[i]!; });
}

// Fit an evenly spaced ring to the current polar order. Choose its rotation
// from the live angles, so a drag can change both order and orientation.
export function orbitOffsets(
  root: string, orbits: Orbits, current: Positions, tilt = 0,
): Positions {
  const result: Positions = {};
  function place(id: string, centre: Position, phase: number) {
    result[id] = centre;
    for (const {ids, radius} of orbits.rings.get(id) ?? []) {
      const step = tau / ids.length;
      const origin = current[id];
      const angles = ids.map((child, i) => {
        const p = current[child];
        const angle = p && origin ? Math.atan2(p.y - origin.y, p.x - origin.x) : phase + step * i;
        return {child, angle};
      }).sort((a,b) => a.angle - b.angle);
      const rotation = angles.reduce((sum, item, i) => sum + item.angle - i * step, 0) / ids.length;
      angles.forEach(({child}, i) => {
        const angle = rotation + step * i;
        place(child, {x: centre.x + radius * Math.cos(angle), y: centre.y + radius * Math.sin(angle)}, angle + Math.PI + Math.PI / (orbits.rings.get(child)?.[0]?.ids.length ?? 1));
      });
    }
  }
  place(root, {x: 0, y: 0}, tilt);
  return result;
}

function prepareLayout(nodes: Node[], edges: Edge[], saved: Positions) {
  const orbits = buildOrbits(nodes, edges);
  const groups = [];
  for (const node of nodes) {
    if (orbits.parent.has(node.id)) continue;
    const local = orbitOffsets(node.id, orbits, saved, groups.length * 2.39996 + 0.32);
    let radius = 80;
    for (const p of Object.values(local)) radius = Math.max(radius, Math.hypot(p.x, p.y) + 80);
    groups.push({local, radius, anchor: saved[node.id]});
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
      const x = groups[i+j]!.anchor?.x ?? Math.cos(angle) * distance * 1.55;
      const y = groups[i+j]!.anchor?.y ?? Math.sin(angle) * distance;
      for (const [id, point] of Object.entries(groups[i+j]!.local))
        output[id] = { x: x + point.x, y: y + point.y };
    }
    inner = orbit + radius;
    i += count;
  }
  // Break up the regular seed without adding any ongoing forces.
  const refined = new Set(orbits.branches.map(b=>b.root));
  const hinted = new Set(nodes.filter(n=>n.hint).map(n=>n.id));
  for (const [i,node] of nodes.entries()) {
    const p = output[node.id];
    if (!p || !node.kind || saved[node.id] || node.hint) continue;
    if (node.noteId && (refined.has(node.noteId) || (orbits.rings.get(node.noteId)?.length ?? 0)>1)) continue;
    const phase = i * 2.399963;
    const parent = orbits.parent.get(node.id);
    const radius = parent && orbits.rings.get(parent)?.[0]?.radius;
    const spread = node.kind === "section" ? 29 : radius ? radius * 0.22 : 44;
    output[node.id] = {x:p.x+spread*Math.sin(phase),y:p.y+spread*Math.cos(phase)};
  }
  // Point a leaf with an external reference towards its peer, keeping it
  // on the same branch. Never reorder a saved layout.
  for (const {source, target, type} of edges) {
    if (type !== "reference") continue;
    for (const [leaf, peer] of [[source, target], [target, source]] as const) {
      const id = orbits.parent.get(leaf);
      if (!id || saved[id] || id === orbits.parent.get(peer) || !orbits.parent.has(id)) continue;
      const ring = orbits.rings.get(id)?.find(r => r.ids.includes(leaf));
      const p = output[peer];
      if (!ring || !p || ring.ids.length > 24 || ring.ids.some(key => orbits.rings.has(key))) continue;
      const distance = (key: string) => Math.hypot(output[key]!.x - p.x, output[key]!.y - p.y);
      const best = ring.ids.reduce((a,b) => distance(a) < distance(b) ? a : b);
      [output[leaf], output[best]] = [output[best]!, output[leaf]!];
    }
  }
  // Preserve the actual resting positions, including the angles chosen by
  // the simulation. The radial layout only seeds nodes without saved positions.
  for (const [id, bands] of orbits.rings) {
    const centre = saved[id];
    if (!centre) continue;
    for (const {ids, radius} of bands) {
      const valid = ids.every(child => {
        const p = saved[child];
        if (!p) return false;
        const distance = Math.hypot(p.x - centre.x, p.y - centre.y);
        return distance > radius * 0.45 && distance < radius * 1.7;
      });
      if (valid) for (const child of ids) output[child] = saved[child]!;
    }
  }
  for (const node of nodes) {
    const origin = node.noteId && output[node.noteId];
    if (!origin || !node.hint || saved[node.id]) continue;
    output[node.id] = {x:origin.x+node.hint.x,y:origin.y+node.hint.y};
  }
  // Bound total work when a vault contains many independent files.
  const branches: Branch[] = [];
  let budget = 3200;
  for (const branch of orbits.branches) {
    const work = branch.edges.length ** 2;
    if (branch.ids.every(id => Number.isFinite(saved[id]?.x) && Number.isFinite(saved[id]?.y))) {
      // Relaxed edges can be shorter than the original radial seed.
      for (const id of branch.ids) output[id] = saved[id]!;
      continue;
    }
    if (work > budget) continue;
    budget -= work;
    branches.push(branch);
  }
  return {output,branches,hinted};
}

export function layoutFiles(nodes: Node[], edges: Edge[], saved: Positions = {}): Positions {
  const {output,branches,hinted}=prepareLayout(nodes,edges,saved);
  return refine(output,branches,hinted);
}

function refine(output:Positions,branches:Branch[],hinted:Set<string>){
  for(const branch of branches){
    Object.assign(output, relaxBranch(branch, output, hinted));
  }
  return output;
}

// Only coordinates, dimensions and numeric indices cross the process boundary.
export async function graphPositions(
  nodes: Node[], edges: Edge[], sizes: Footprint[],
  compute?: (input: string) => Promise<string | null>,
): Promise<Positions> {
  const {output, branches, hinted} = prepareLayout(nodes, edges, {});
  if (compute && nodes.length && nodes.length <= 50000) {
    const index = new Map(nodes.map((n,i)=>[n.id,i]));
    const lines = [nodes.length+" "+branches.length];
    for (const {id,width} of sizes) {
      const p=output[id]!;
      lines.push([p.x,p.y,width,Number(hinted.has(id))].join(" "));
    }
    for (const {root, ids, edges} of branches) {
      lines.push([ids.length,edges.length,ids.indexOf(root)].join(" "));
      lines.push(ids.map(id=>index.get(id)).join(" "));
      for (const edge of edges) lines.push(ids.indexOf(edge.source)+" "+ids.indexOf(edge.target));
    }
    try {
      const reply=await compute(lines.join("\n")+"\n");
      const coords=reply?.trim().split(/\s+/).map(Number);
      if (coords?.length===nodes.length*2 && coords.every(Number.isFinite)) {
        for(const [i,node] of nodes.entries()) output[node.id]={x:coords[i*2]!,y:coords[i*2+1]!};
        return output;
      }
    } catch {
      // A missing or incompatible desktop helper must not block the graph.
    }
  }
  return separate(refine(output,branches,hinted),sizes,undefined,24,1,1,12);
}
