"use client";
import { useToast } from "@/components/ui/toast-provider";
import { useContextMenu } from "../ui/context-menu";

import { layoutFiles } from "./file-layout";
import { GraphBuilder } from "./graph-builder";
import { displayPath, GraphScopePicker, entireVault, type GraphScope } from "./graph-scope";
import {
  adjacency,
  dragFollowers,
  separate,
  type Position,
  type Positions,
} from "./graph-motion";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Maximize2, Minimize2, Minus, Plus, RotateCcw } from "lucide-react";

type GraphNode = {
  id: string;
  title: string;
  summary: string;
  module: string;
  clusterId?: string;
  clusterTitle?: string;
  noteId?: string;
  folderPath?: string;
  kind?: "note" | "section" | "folder";
  occurrence?: number;
  ai?: boolean;
  hint?: Position;
  built?: boolean;
  changed: boolean;
  needsReview: boolean;
};

type GraphEdge = {
  id?: string;
  source: string;
  target: string;
  type: string;
  origin?: string;
  evidence?: string;
  confidence?: number;
  needsReview?: boolean;
};

type Viewport = { x: number; y: number; width: number; height: number };

const POSITION_KEY = "kvali:free-graph:v1";
const WORLD = { width: 1600, height: 1000 };

function footprint(node: GraphNode) {
  const limit = node.kind === "section" ? 10 : 13;
  const width =
    Math.min(limit, Array.from(node.title).length) * (node.kind === "section" ? 10 : 11);
  return { id: node.id, width, seed: stableHash(node.id) % 4093 };
}

function manualKey(node: GraphNode) {
  return node.ai ? node.noteId + "::concept:" + node.title : node.id;
}

function nodeHref(node: GraphNode) {
  if (!node.noteId && !node.kind) return `/knowledge/${node.id}`;
  const section = node.kind === "section" && !node.ai ? `#section=${encodeURIComponent(node.title)}&occurrence=${node.occurrence ?? 0}` : "";
  return `/notes/${node.noteId ?? node.id}${section}`;
}

export function ObsidianGraph() {
  const router = useRouter();
  const {showToast} = useToast();
  const svgRef = useRef<SVGSVGElement>(null);
  const manual = useRef<Positions>({});
  const followFrame = useRef<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    followers: ReturnType<typeof dragFollowers>;
    lastFrame: number;
    target: Position;
    node: GraphNode;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const panRef = useRef<{
    startX: number;
    startY: number;
    viewX: number;
    viewY: number;
  } | null>(null);
  const [vaults, setVaults] = useState<string[]>([]);
  const [allNodes, setNodes] = useState<GraphNode[]>([]);
  const [allEdges, setEdges] = useState<GraphEdge[]>([]);
  const [showRelations, setShowRelations] = useState(true);
  const nodes = useMemo(() => showRelations ? allNodes : allNodes.filter(n => !n.ai), [allNodes, showRelations]);
  const edges = useMemo(() => showRelations ? allEdges : allEdges.filter(edge => edge.origin !== "knowledge"), [allEdges, showRelations]);
  const [positions, setPositions] = useState<Positions>({});
  const [viewport, setViewport] = useState<Viewport>({
    x: 0,
    y: 0,
    width: WORLD.width,
    height: WORLD.height,
  });
  const [scope, setScope] = useState<GraphScope>(entireVault);
  const [revision, setRevision] = useState(0);
  const menu = useContextMenu();
  const layoutTarget = useRef<Positions>({});
  const positionKey = POSITION_KEY + ":" + scope.type + ":" + scope.value;
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [immersive, setImmersive] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const reload = () => setRevision((n) => n + 1);
    window.addEventListener("kvali:tree-updated", reload);
    window.addEventListener("studybuddy:delete-node", reload);
    return () => {
      window.removeEventListener("kvali:tree-updated", reload);
      window.removeEventListener("studybuddy:delete-node", reload);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const query =
      scope.type === "random" ? "" : "?" + new URLSearchParams({ [scope.type]: scope.value });
    void Promise.resolve()
      .then(async () => {
        if (controller.signal.aborted) return;
        const response = await fetch("/api/graph" + query, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = (await response.json()) as {
          vaults?: string[];
          nodes?: GraphNode[];
          edges?: GraphEdge[];
          error?: string;
        };
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error(data.error ?? "知识图谱加载失败");
        const roots = data.vaults ?? [];
        setVaults(roots);
        let nextNodes = data.nodes ?? [];
        const byId = new Map(nextNodes.map(node => [node.id, node]));
        const nextEdges = (data.edges ?? []).filter(({source, target, origin}) => {
          const a = byId.get(source), b = byId.get(target);
          if (!a || !b || source === target) return false;
          if (a.noteId === b.noteId) return true;
          return origin === "knowledge" && a.kind === "note" && b.kind === "note" &&
            a.folderPath !== undefined && a.folderPath === b.folderPath;
        });
        // Directory membership is a display edge, never a knowledge relation.
        if (scope.type !== "note") {
          const folders = new Map<string, GraphNode>();
          for (const note of nextNodes) {
            const path = note.folderPath;
            if (note.kind !== "note" || path === undefined || roots.includes(path) || (!path && roots.length > 0)) continue;
            const id = "folder:" + path;
            if (!folders.has(path)) folders.set(path, {
              id, kind: "folder", folderPath: path, title: path.split("/").pop() || "根目录",
              module: "文件夹", summary: displayPath(path, roots), changed: false, needsReview: false
            });
            nextEdges.push({ source: id, target: note.id, type: "membership", origin: "folder" });
          }
          nextNodes = [...folders.values(), ...nextNodes];
        }
        let saved: Positions = {};
        try {
          saved = JSON.parse(localStorage.getItem(positionKey) ?? "{}") as Positions;
        } catch {
          localStorage.removeItem(positionKey);
        }
        manual.current = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
        const computed = layoutFiles(nextNodes, nextEdges);
        const sizes = nextNodes.map(footprint);
        const targetPositions = separate(computed, sizes, undefined, 24, 1, 1, 12);
        for (const node of nextNodes) {
          const point = manual.current[manualKey(node)];
          if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) targetPositions[node.id] = point;
        }
        setError("");
        setHoveredId(null);
        setHighlightId(null);
        setNodes(nextNodes);
        setEdges(nextEdges);
        layoutTarget.current = targetPositions;
        setPositions(targetPositions);

        const focusId =
          scope.type === "random" && new URLSearchParams(window.location.search).get("focus");
        const focusPoint = focusId ? targetPositions[focusId] : null;
        if (focusId && focusPoint && nextNodes.some((node) => node.id === focusId)) {
          const width = 1200;
          const height = 760;
          setViewport({
            x: focusPoint.x - width / 2,
            y: focusPoint.y - height / 2,
            width,
            height,
          });
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "知识图谱加载失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      if (followFrame.current !== null) cancelAnimationFrame(followFrame.current);
      followFrame.current = null;
      dragRef.current = null;
      setDragging(false);
      panRef.current = null;
    };
  }, [scope, positionKey, revision]);

  useEffect(() => {
    document.body.classList.toggle("graph-immersive", immersive);
    return () => document.body.classList.remove("graph-immersive");
  }, [immersive]);

  useEffect(() => {
    const exit = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setHoveredId(null);
        setHighlightId(null);
        setImmersive(false);
      }
    };
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, []);

  const fitNodes = useCallback(
    (items: GraphNode[], coords = positions) => {
      if (!items.length) return;
      let minX=Infinity, maxX=-Infinity, minY=Infinity, maxY=-Infinity;
      for(const item of items){
        const p=coords[item.id];
        if(!p)continue;
        minX=Math.min(minX,p.x-140);
        maxX=Math.max(maxX,p.x+140);
        minY=Math.min(minY,p.y-120);
        maxY=Math.max(maxY,p.y+120);
      }
      if(!Number.isFinite(minX))return;
      const rect = svgRef.current?.getBoundingClientRect();
      const aspect = rect?.height ? rect.width / rect.height : 16 / 9;
      let width = Math.max(700, maxX - minX);
      let height = Math.max(460, maxY - minY);
      if (width / height > aspect) height = width / aspect;
      else width = height * aspect;
      setViewport({
        x: (minX + maxX) / 2 - width / 2,
        y: (minY + maxY) / 2 - height / 2,
        width,
        height,
      });
    },
    [positions],
  );

  useEffect(() => {
    if (!nodes.length || Object.keys(positions).length < nodes.length) return;
    const frame = requestAnimationFrame(() => {
      const focusId =
        scope.type === "random" && new URLSearchParams(window.location.search).get("focus");
      if (focusId && nodes.some((node) => node.id === focusId)) return;
      fitNodes(nodes, layoutTarget.current);
    });
    return () => cancelAnimationFrame(frame);
    // Fit only when the data set first becomes available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const zoom = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const rect = svg.getBoundingClientRect();
      setViewport((current) => {
        const px = current.x + ((event.clientX - rect.left) / rect.width) * current.width;
        const py = current.y + ((event.clientY - rect.top) / rect.height) * current.height;
        const width = Math.max(
          260,
          Math.min(100000, current.width * Math.exp(event.deltaY * 0.0012)),
        );
        const height = current.height * (width / current.width);
        return {
          x: px - ((px - current.x) / current.width) * width,
          y: py - ((py - current.y) / current.height) * height,
          width,
          height,
        };
      });
    };
    svg.addEventListener("wheel", zoom, { passive: false });
    return () => svg.removeEventListener("wheel", zoom);
  }, [loading, scope]);

  const nodeRadius = Math.max(5, Math.min(20, viewport.width / 470));
  const renderNodes = useMemo(() => {
    if (nodes.length < 160) return nodes;
    return nodes.filter(({ id }) => {
      const p = positions[id];
      return (
        p &&
        p.x >= viewport.x - 180 &&
        p.x <= viewport.x + viewport.width + 180 &&
        p.y >= viewport.y - 100 &&
        p.y <= viewport.y + viewport.height + 100
      );
    });
  }, [nodes, positions, viewport]);
  const renderEdges = useMemo(() => {
    if (renderNodes.length === nodes.length) return edges;
    return edges.filter(({ source, target }) => {
      const a = positions[source],
        b = positions[target];
      return (
        a &&
        b &&
        Math.max(a.x, b.x) >= viewport.x - 10 &&
        Math.min(a.x, b.x) <= viewport.x + viewport.width + 10 &&
        Math.max(a.y, b.y) >= viewport.y - 10 &&
        Math.min(a.y, b.y) <= viewport.y + viewport.height + 10
      );
    });
  }, [edges, renderNodes, nodes, positions, viewport]);

  const links = useMemo(() => adjacency(edges), [edges]);
  const byId = useMemo(() => new Map(nodes.map(node => [node.id, node])), [nodes]);
  const preview = hoveredId ? byId.get(hoveredId) : undefined;
  const relations = useMemo(() => {
    if (!hoveredId) return [];
    return edges.flatMap(edge => {
      if (edge.origin !== "knowledge" && edge.type !== "reference" && !(showRelations && edge.evidence)) return [];
      const outgoing = edge.source === hoveredId;
      if (!outgoing && edge.target !== hoveredId) return [];
      const peer = byId.get(outgoing ? edge.target : edge.source);
      if (!peer) return [];
      const reason = edge.type === "related" ? edge.evidence
        : showRelations && edge.evidence && edge.type !== "wikilink" ? "AI · " + edge.evidence
        : outgoing ? "引用了" : "被引用";
      return [{ id: peer.id, title: peer.title, reason }];
    });
  }, [edges, hoveredId, byId, showRelations]);
  const connected = highlightId ? links.get(highlightId) : undefined;

  function highlight(id: string) {
    if (dragRef.current || panRef.current) return;
    setHighlightId(id);
  }

  function screenDelta(dx: number, dy: number) {
    const scale = svgRef.current?.getScreenCTM()?.a || 1;
    return { x: dx / scale, y: dy / scale };
  }

  function openNode(node: GraphNode) {
    if (node.kind !== "folder") return router.push(nodeHref(node));
    if (node.folderPath && (scope.type !== "folder" || scope.value !== node.folderPath)) {
      setScope({ type: "folder", value: node.folderPath, label: displayPath(node.folderPath, vaults) });
    } else {
      const members = links.get(node.id);
      fitNodes(nodes.filter(item => item.id === node.id || members?.has(item.noteId ?? "")));
    }
  }

  function follow(drag: NonNullable<typeof dragRef.current>) {
    if (!drag.followers.length || followFrame.current !== null) return;
    const tick = (now: number) => {
      const dt = Math.min(60, Math.max(1, now - drag.lastFrame));
      drag.lastFrame = now;
      const held = dragRef.current === drag;
      const dx = drag.target.x - drag.originX, dy = drag.target.y - drag.originY;
      // Saturate on long drags so an entire cluster never follows the cursor.
      const scale = held ? 1 / Math.hypot(1, Math.hypot(dx,dy) / 185) : 0;
      const base = layoutTarget.current;
      const next = {...base, [drag.node.id]: drag.target};
      let moving = false;
      for (const f of drag.followers) {
        const p = base[f.id];
        if (!p) continue;
        const x = dx * scale * f.weight, y = dy * scale * f.weight;
        const gain = 1 - Math.exp(-dt / (held ? f.delay : 74));
        f.x += (x-f.x) * gain;
        f.y += (y-f.y) * gain;
        if (Math.hypot(x-f.x,y-f.y) > 0.08) moving = true;
        next[f.id] = {x:p.x+f.x, y:p.y+f.y};
      }
      setPositions(!held && !moving ? base : next);
      followFrame.current = moving ? requestAnimationFrame(tick) : null;
    };
    drag.lastFrame = performance.now();
    followFrame.current = requestAnimationFrame(tick);
  }

  function startNode(event: ReactPointerEvent<SVGGElement>, node: GraphNode) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.stopPropagation();
    if (followFrame.current !== null) {
      cancelAnimationFrame(followFrame.current);
      followFrame.current = null;
      setPositions(layoutTarget.current);
    }
    const position = layoutTarget.current[node.id] ?? { x: 800, y: 500 };
    highlight(node.id);
    dragRef.current = {
      pointerId: event.pointerId,
      followers: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? [] : dragFollowers(node.id, layoutTarget.current, links),
      lastFrame: 0,
      target: position,
      node,
      startX: event.clientX,
      startY: event.clientY,
      originX: position.x,
      originY: position.y,
      moved: false,
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function movePointer(event: ReactPointerEvent<SVGSVGElement>) {
    if (!event.isPrimary) return;
    if (dragRef.current) {
      const drag = dragRef.current;
      const delta = screenDelta(event.clientX - drag.startX, event.clientY - drag.startY);
      if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4)
        return;
      if (!drag.moved) {
        setDragging(true);
        setHoveredId(null);
      }
      drag.moved = true;
      drag.target = { x: drag.originX + delta.x, y: drag.originY + delta.y };
      if (drag.followers.length) follow(drag);
      else setPositions({...layoutTarget.current, [drag.node.id]:drag.target});
      return;
    }
    if (panRef.current) {
      const pan = panRef.current;
      const delta = screenDelta(event.clientX - pan.startX, event.clientY - pan.startY);
      setViewport((current) => ({ ...current, x: pan.viewX - delta.x, y: pan.viewY - delta.y }));
    }
  }

  function endPointer(event: ReactPointerEvent<SVGSVGElement>) {
    if (!event.isPrimary) return;
    if (dragRef.current?.pointerId === event.pointerId) {
      const drag = dragRef.current;
      dragRef.current = null;
      setDragging(false);
      setHoveredId(null);
      setHighlightId(null);
      if (drag.moved) {
        manual.current[manualKey(drag.node)] = drag.target;
        layoutTarget.current = {...layoutTarget.current, [drag.node.id]:drag.target};
        setPositions(current => ({...current, [drag.node.id]:drag.target}));
        follow(drag);
        try {
          localStorage.setItem(positionKey, JSON.stringify(manual.current));
        } catch { showToast("布局保存失败，请检查本地存储空间","error"); }
      } else if (event.type === "pointerup") {
        openNode(drag.node);
      }
    }
    panRef.current = null;
    if (svgRef.current?.hasPointerCapture(event.pointerId)) {
      svgRef.current.releasePointerCapture(event.pointerId);
    }
  }

  return (
    <section className="stack">
      {menu.popup}
      <header className="page-header">
        <h1 className="page-title">知识关系图</h1>
      </header>

      <div className={`obsidian-graph-workspace ${immersive ? "is-immersive" : ""}`}>
        <div className="obsidian-graph-toolbar">
          <div className="obsidian-graph-zoom">
            <button
              className="icon-button"
              type="button"
              aria-label="缩小图谱"
              onClick={() => zoomViewport(setViewport, 1.18)}
            >
              <Minus size={16} />
            </button>
            <span className="mono">{Math.max(1, Math.round((1600 / viewport.width) * 100))}%</span>
            <button
              className="icon-button"
              type="button"
              aria-label="放大图谱"
              onClick={() => zoomViewport(setViewport, 0.84)}
            >
              <Plus size={16} />
            </button>
            <button className="button compact" type="button" onClick={() => fitNodes(nodes)}>
              <RotateCcw size={15} /> 适应
            </button>
          </div>
          <button type="button" className="button compact graph-relations-toggle"
            aria-pressed={showRelations} onClick={() => setShowRelations(value => !value)}>
            知识关联
          </button>
          <GraphBuilder key={positionKey} nodes={allNodes} disabled={loading || !!error}
            onBuilt={() => { setShowRelations(true); setRevision(r => r + 1); }} />
          <GraphScopePicker
            vaults={vaults}
            scope={scope}
            select={(next) => {
              if (next.type === scope.type && next.value === scope.value) {
                fitNodes(nodes);
                return;
              }
              setLoading(true);
              setHoveredId(null);
              setHighlightId(null);
              setScope(next);
            }}
          />
          <button
            className="icon-button"
            type="button"
            aria-label={immersive ? "退出沉浸模式" : "进入沉浸模式"}
            onClick={() => setImmersive((current) => !current)}
          >
            {immersive ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        </div>

        <div className="obsidian-graph-board panel">
          {loading || error || !nodes.length ? (
            <div className="absolute inset-0 grid place-items-center text-sm text-slate-500">
              {loading ? "正在加载图谱…" : error || "当前范围暂无笔记"}
            </div>
          ) : null}
          <svg
            style={{ visibility: loading || error ? "hidden" : "visible" }}
            ref={svgRef}
            aria-label="知识关系图"
            className="obsidian-graph-svg"
            role="application"
            onContextMenu={event => menu.open(event, [
              { label: "适应窗口", run: () => fitNodes(nodes) },
              { label: "重置布局", run: () => {
                localStorage.removeItem(positionKey);
                setRevision(n => n + 1);
              } },
              { label: immersive ? "退出沉浸模式" : "进入沉浸模式", run: () => setImmersive(!immersive) }
            ])}
            viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`}
            onPointerDown={(event) => {
              if (
                !event.isPrimary ||
                event.button !== 0 ||
                (event.target as Element).closest("[data-note-node]")
              )
                return;
              setHighlightId(null);
              setHoveredId(null);
              panRef.current = {
                startX: event.clientX,
                startY: event.clientY,
                viewX: viewport.x,
                viewY: viewport.y,
              };
              svgRef.current?.setPointerCapture(event.pointerId);
            }}
            onPointerMove={movePointer}
            onPointerUp={endPointer}
            onPointerCancel={endPointer}
          >
            <g className="obsidian-graph-edges" aria-hidden="true">
              {renderEdges.map((edge) => {
                const source = positions[edge.source];
                const target = positions[edge.target];
                if (!source || !target) return null;
                const highlighted = highlightId === edge.source || highlightId === edge.target;
                const dimmed = highlightId && !highlighted;
                if (edge.origin === "knowledge" && !highlighted && renderNodes.length > 350 && edge.type === "related") return null;
                return (
                  <path
                    className={`obsidian-graph-edge ${highlighted ? "is-active" : dimmed ? "is-dimmed" : ""}`}
                    data-edge-origin={edge.origin ?? "ai"}
                    data-edge-type={edge.type}
                    d={`M ${source.x} ${source.y} L ${target.x} ${target.y}`}
                    key={edge.id ?? `${edge.source}-${edge.target}`}
                  />
                );
              })}
            </g>
            <g className="obsidian-graph-nodes">
              {renderNodes.map((node) => {
                const point = positions[node.id];
                if (!point) return null;
                const radius = node.kind === "note" ? nodeRadius * 1.2 : nodeRadius;
                const isActive = highlightId === node.id;
                const isNeighbor = !isActive && connected?.has(node.id);
                const dimmed = highlightId && !isActive && !isNeighbor;
                const showLabel =
                  isActive ||
                  (!dragging && (
                    (node.kind === "folder" && viewport.width < 4200) ||
                    (node.kind !== "section" && viewport.width < 2450) ||
                    (isNeighbor && (connected?.size ?? 0) <= 6) ||
                    viewport.width < 1300 ||
                    ((scope.type === "note" || nodes.length <= 24) && viewport.width < 1900)
                  ));
                return (
                  <g
                    className={`obsidian-node ${dimmed ? "is-dimmed" : ""} ${
                      isActive ? "is-active" : ""
                    } ${isNeighbor ? "is-neighbor" : ""} ${
                      node.kind === "folder" ? "is-folder-node" : node.kind === "section" ? "is-section-node" : "is-note-root"
                    }`}
                    key={node.id}
                    data-note-node={node.id}
                    onPointerEnter={() => {
                      if (dragRef.current || panRef.current) return;
                      setHoveredId(node.id);
                      highlight(node.id);
                    }}
                    onPointerLeave={() => {
                      setHoveredId(null);
                      if (!dragRef.current) setHighlightId(null);
                    }}
                    onContextMenu={event => menu.open(event, [
                      { label: node.kind === "folder" ? "查看目录" : node.kind === "section" && !node.ai ? "跳转到章节" : "打开笔记", run: () => openNode(node) },
                      ...(node.noteId ? [{ label: "只看此文件", run: () => setScope({ type: "note" as const, value: node.noteId!, label: node.clusterTitle ?? node.title }) }] : [])
                    ])}
                    onPointerDown={(event) => startNode(event, node)}
                  >
                    <circle
                      aria-label={`${node.title}，${links.get(node.id)?.size ?? 0} 条关联`}
                      className="obsidian-node-hit"
                      cx={point.x}
                      cy={point.y}
                      fill="transparent"
                      r={Math.max(18, radius * 1.6)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          openNode(node);
                        }
                      }}
                      onFocus={() => highlight(node.id)}
                      onBlur={() => setHighlightId(null)}
                    />
                    <circle
                      aria-hidden="true"
                      className="obsidian-node-ring"
                      cx={point.x}
                      cy={point.y}
                      r={radius + 3.5}
                    />
                    <circle
                      aria-hidden="true"
                      className="obsidian-node-dot"
                      cx={point.x}
                      cy={point.y}
                      r={radius}
                    />
                    {showLabel ? (
                      <text className="obsidian-node-label" x={point.x} y={point.y + radius + 13}>
                        {graphLabelLines(node.title, node.kind === "section" ? 10 : 13).map(
                          (line, lineIndex) => (
                            <tspan
                              dy={lineIndex === 0 ? 0 : 13}
                              key={`${lineIndex}-${line}`}
                              x={point.x}
                            >
                              {line}
                            </tspan>
                          ),
                        )}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </g>
          </svg>

          {preview ? (
            <aside className="obsidian-node-inspector" aria-label="知识点预览">
              {(preview.ai || preview.module) && <span className="badge accent">{preview.ai ? "AI 知识点" : preview.module}</span>}
              <strong>{preview.title}</strong>
              {relations.length > 0 && <ul className="graph-related-list">
                {relations.slice(0, 3).map(item => (
                  <li key={item.id}><b>{item.title}</b><span>{item.reason}</span></li>
                ))}
                {relations.length > 3 && <li>另有 {relations.length - 3} 个关联</li>}
              </ul>}
              <p>{preview.kind === "folder" ? preview.summary + " · " + links.get(preview.id)?.size + " 篇笔记" : preview.summary}</p>
            </aside>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function zoomViewport(setter: React.Dispatch<React.SetStateAction<Viewport>>, factor: number) {
  setter((current) => {
    const width = Math.max(260, Math.min(100000, current.width * factor));
    const height = current.height * (width / current.width);
    return {
      x: current.x + (current.width - width) / 2,
      y: current.y + (current.height - height) / 2,
      width,
      height,
    };
  });
}

function stableHash(value: string) {
  let hash = 0;
  for (const character of value) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return Math.abs(hash);
}

function graphLabelLines(value: string, maxChars: number) {
  const characters = Array.from(value.trim());
  if (characters.length <= maxChars) return [value.trim()];
  const first = characters.slice(0, maxChars).join("");
  const remainder = characters.slice(maxChars);
  const second =
    remainder.length > maxChars - 1
      ? `${remainder.slice(0, maxChars - 1).join("")}…`
      : remainder.join("");
  return second ? [first, second] : [first];
}
