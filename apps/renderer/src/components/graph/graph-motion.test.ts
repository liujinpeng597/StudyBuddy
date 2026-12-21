import { layoutFiles } from "./file-layout";
import { expect, test } from "vitest";
import { adjacency, dragFollowers, separate } from "./graph-motion";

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

test("nested folders and large outlines have full rings", () => {
  const ids = Array.from({ length: 50 }, (_, i) => String(i));
  const nodes = [{ id: "folder" }, {id: "note", kind: "note" as const, noteId: "note"},
    ...ids.map(id => ({id, kind: "section" as const, noteId: "note"}))];
  const edges = [{source:"folder", target:"note", type:"membership"},
    ...ids.map((target, i) => ({source:ids[i - 1] ?? "note", target, type:"section"}))];
  const p = layoutFiles(nodes, edges);
  const distances = ids.map(id => Math.round(Math.hypot(p[id]!.x-p.note!.x, p[id]!.y-p.note!.y)));
  expect(new Set(distances).size).toBe(2);
  expect(Math.hypot(p.note!.x-p.folder!.x, p.note!.y-p.folder!.y)).toBeGreaterThan(Math.max(...distances));
});

test("disconnected nodes yield before contact without disturbing distant nodes", () => {
  const start = { a:{x:0,y:0}, b:{x:220,y:0}, c:{x:650,y:0} };
  const target = {x:110,y:0};
  const atRest = separate({ ...start, a:target }, Object.keys(start).map(id => ({id,width:50})), undefined, 24, 1, 1, 12);
  expect(atRest.a!.x).toBeLessThan(110);
  expect(atRest.b!.x).toBeGreaterThan(220);
  expect(atRest.a!.x + atRest.b!.x).toBeCloseTo(330);
});

test("follow strength fades with distance and link depth without cycle feedback",()=>{
  const points = {a:{x:0,y:0}, b:{x:100,y:0}, c:{x:230,y:0}, d:{x:300,y:0}, e:{x:400,y:0}, f:{x:500,y:0}};
  const links = adjacency(["ab","ac","bc","cd","de","ef"].map(pair=>({source:pair[0]!,target:pair[1]!})));
  const followers = dragFollowers("a",points,links);
  expect(followers.map(f=>f.id)).toEqual(["b","c","d","e"]);
  for(let i=1;i<followers.length;i++) expect(followers[i]!.weight).toBeLessThan(followers[i-1]!.weight);
});
