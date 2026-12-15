"use client";

import { adjacency, createDragMotion, drift, separate, type Position, type Positions } from "./graph-motion";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Maximize2, Minimize2, Minus, Plus, RotateCcw } from "lucide-react";

type GraphNode = {
  id: string;
  title: string;
  summary: string;
  module: string;
  clusterId?: string;
  clusterTitle?: string;
  noteId?: string;
  kind?: "note" | "section";
  changed: boolean;
  needsReview: boolean;
};

type GraphEdge = {
  id?: string;
  source: string;
  target: string;
  type: string;
  origin?: string;
  confidence?: number;
  needsReview?: boolean;
};

type Viewport = { x: number; y: number; width: number; height: number };

const POSITION_KEY = "studybuddy:obsidian-graph:v1";
const WORLD = { width: 1600, height: 1000 };

function footprint(node: GraphNode) {
  const limit = node.kind === "section" ? 10 : 13;
  const width = Math.min(limit,Array.from(node.title).length) * (node.kind === "section" ? 10 : 11);
  return {id:node.id,width,seed: stableHash(node.id) % 4093};
}

function nodeHref(node: GraphNode) {
  if (!node.noteId && !node.kind) return `/knowledge/${node.id}`;
  const section = node.kind === "section" ? `#section=${encodeURIComponent(node.title)}` : "";
  return `/notes/${node.noteId ?? node.id}${section}`;
}

export function ObsidianGraph() {
  const router = useRouter();
  const svgRef = useRef<SVGSVGElement>(null);
  const [idleTime, setIdleTime] = useState(0);
  const idleAfter = useRef(0);
  const layoutFrameRef = useRef<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    motion: ReturnType<typeof createDragMotion>;
    reduced: boolean;
    target: Position;
    lastTime: number;
    href: string;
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
  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [positions, setPositions] = useState<Positions>({});
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, width: WORLD.width, height: WORLD.height });
  const [folder, setFolder] = useState("全部");
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [immersive, setImmersive] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const animateLayout = useCallback(
    (
      layoutNodes: GraphNode[],
      initial: Positions,
      target: Positions,
      animatedIds: Set<string>
    ) => {
      if (layoutFrameRef.current !== null) {
        cancelAnimationFrame(layoutFrameRef.current);
        layoutFrameRef.current = null;
      }
      if (
        !animatedIds.size ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        setPositions(target);
        return;
      }
      const startedAt = performance.now();
      const duration = 760;
      const sizes = layoutNodes.map(footprint);
      const tick = (now: number) => {
        const progress = Math.min(1, (now - startedAt) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        setPositions(
          separate(Object.fromEntries(
            layoutNodes.map((node) => {
              const destination = target[node.id]!;
              if (!animatedIds.has(node.id)) return [node.id, destination];
              const origin = initial[node.id]!;
              return [
                node.id,
                {
                  x: origin.x + (destination.x - origin.x) * eased,
                  y: origin.y + (destination.y - origin.y) * eased
                }
              ];
            })
          ), sizes, undefined, 3)
        );
        if (progress < 1) {
          layoutFrameRef.current = requestAnimationFrame(tick);
        } else {
          layoutFrameRef.current = null;
        }
      };
      layoutFrameRef.current = requestAnimationFrame(tick);
    },
    []
  );

  useEffect(() => {
    void Promise.resolve()
      .then(async () => {
        const response = await fetch("/api/graph", { cache: "no-store" });
        const data = (await response.json()) as {
          nodes?: GraphNode[];
          edges?: GraphEdge[];
          error?: string;
        };
        if (!response.ok) throw new Error(data.error ?? "知识图谱加载失败");
        const nextNodes = data.nodes ?? [];
        const nextEdges = data.edges ?? [];
        const computed = computeForceLayout(nextNodes, nextEdges);
        let saved: Positions = {};
        try {
          saved = JSON.parse(localStorage.getItem(POSITION_KEY) ?? "{}") as Positions;
        } catch {
          localStorage.removeItem(POSITION_KEY);
        }
        const sizes = nextNodes.map(footprint);
        const targetPositions = separate(Object.fromEntries(
          nextNodes.map((node) => [
            node.id,
            saved[node.id] ?? computed[node.id] ?? { x: 800, y: 500 }
          ])
        ), sizes, undefined, 24);
        const initialPositions = separate(Object.fromEntries(
          nextNodes.map((node) => [
            node.id,
            saved[node.id] ? targetPositions[node.id]! : initialLayoutPoint(targetPositions[node.id]!, node.id)
          ])
        ), sizes);
        const animatedIds = new Set(
          nextNodes.filter((node) => !saved[node.id]).map((node) => node.id)
        );
        setNodes(nextNodes);
        setEdges(nextEdges);
        setPositions(initialPositions);
        animateLayout(nextNodes, initialPositions, targetPositions, animatedIds);

        const focusId = new URLSearchParams(window.location.search).get("focus");
        const focusPoint = focusId ? targetPositions[focusId] : null;
        if (focusId && focusPoint && nextNodes.some((node) => node.id === focusId)) {
          const width = 1200;
          const height = 760;
          setViewport({
            x: focusPoint.x - width / 2,
            y: focusPoint.y - height / 2,
            width,
            height
          });
        }
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : "知识图谱加载失败"))
      .finally(() => setLoading(false));
  }, [animateLayout]);

  useEffect(() => {
    return () => {
      if (layoutFrameRef.current !== null) {
        cancelAnimationFrame(layoutFrameRef.current);
      }
    };
  }, []);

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

  const fitNodes = useCallback((items: GraphNode[]) => {
    if (!items.length) return;
    const points = items.map((node) => positions[node.id]).filter(Boolean) as Position[];
    if (!points.length) return;
    const minX = Math.min(...points.map((point) => point.x)) - 140;
    const maxX = Math.max(...points.map((point) => point.x)) + 140;
    const minY = Math.min(...points.map((point) => point.y)) - 120;
    const maxY = Math.max(...points.map((point) => point.y)) + 120;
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
      height
    });
  }, [positions]);

  useEffect(() => {
    if (!nodes.length || Object.keys(positions).length < nodes.length) return;
    const frame = requestAnimationFrame(() => {
      const focusId = new URLSearchParams(window.location.search).get("focus");
      if (focusId && nodes.some((node) => node.id === focusId)) return;
      fitNodes(nodes);
    });
    return () => cancelAnimationFrame(frame);
    // Fit only when the data set first becomes available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes.length]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const zoom = (event: WheelEvent) => {
      idleAfter.current = performance.now() + 1200;
      event.preventDefault();
      event.stopPropagation();
      const rect = svg.getBoundingClientRect();
      setViewport((current) => {
        const px = current.x + ((event.clientX - rect.left) / rect.width) * current.width;
        const py = current.y + ((event.clientY - rect.top) / rect.height) * current.height;
        const width = Math.max(260, Math.min(5000, current.width * Math.exp(event.deltaY * 0.0012)));
        const height = current.height * (width / current.width);
        return {
          x: px - ((px - current.x) / current.width) * width,
          y: py - ((py - current.y) / current.height) * height,
          width,
          height
        };
      });
    };
    svg.addEventListener("wheel", zoom, { passive: false });
    return () => svg.removeEventListener("wheel", zoom);
  }, [loading, folder]);

  const folders = useMemo(() => ["全部", ...new Set(nodes.map((node) => node.module))], [nodes]);
  const visibleNodes = useMemo(
    () => (folder === "全部" ? nodes : nodes.filter((node) => node.module === folder)),
    [folder, nodes]
  );
  const footprints = useMemo(() => visibleNodes.map(footprint), [visibleNodes]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = 0;
    const interval = 1000 / (footprints.length > 300 ? 15 : 30);
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (layoutFrameRef.current !== null || dragRef.current || panRef.current || now < idleAfter.current) {
        last = now;
        return;
      }
      if (now - last < interval) return;
      const elapsed = Math.min(0.08, (now - last) / 1000);
      last = now;
      setIdleTime(time => time + elapsed);
    };
    const resume = () => {
      cancelAnimationFrame(frame);
      if (media.matches) setIdleTime(0);
      else if (!document.hidden && footprints.length && !highlightId) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };
    resume();
    media.addEventListener("change", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      cancelAnimationFrame(frame);
      media.removeEventListener("change", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [footprints, highlightId]);

  const displayed = useMemo(() => {
    if (!idleTime) return positions;
    const result: Positions = {};
    const amplitude = Math.min(4.5, viewport.width / 230);
    for (const {id, seed} of footprints) {
      const point = positions[id];
      if (point) result[id] = drift(point,seed,idleTime,amplitude);
    }
    return result;
  }, [positions, footprints, idleTime, viewport.width]);

  const visibleIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () => edges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target)),
    [edges, visibleIds]
  );
  const links = useMemo(() => adjacency(visibleEdges), [visibleEdges]);
  const preview = visibleNodes.find((node) => node.id === hoveredId);
  const connected = highlightId ? links.get(highlightId) : undefined;

  function highlight(id: string) {
    if (dragRef.current || panRef.current) return;
    setHighlightId(id);
  }

  function screenDelta(dx: number, dy: number) {
    const scale = svgRef.current?.getScreenCTM()?.a || 1;
    return { x: dx / scale, y: dy / scale };
  }

  // One frame loop for the entire drag, including the short settling phase.
  function follow(drag: NonNullable<typeof dragRef.current>) {
    if (layoutFrameRef.current !== null) return;
    const tick = (now: number) => {
      const { positions: next, settled } = drag.motion.advance(
        drag.target, (now - drag.lastTime) / 1000, drag.reduced, dragRef.current !== drag
      );
      drag.lastTime = now;
      setPositions(next);
      layoutFrameRef.current = settled ? null : requestAnimationFrame(tick);
      if (settled && dragRef.current !== drag) {
        idleAfter.current = Math.max(idleAfter.current, now + 600);
        localStorage.setItem(POSITION_KEY, JSON.stringify(next));
      }
    };
    layoutFrameRef.current = requestAnimationFrame(tick);
  }

  function startNode(event: ReactPointerEvent<SVGGElement>, node: GraphNode) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.stopPropagation();
    if (layoutFrameRef.current !== null) {
      cancelAnimationFrame(layoutFrameRef.current);
      layoutFrameRef.current = null;
    }
    const position = positions[node.id] ?? { x: 800, y: 500 };
    highlight(node.id);
    dragRef.current = {
      pointerId: event.pointerId,
      target: position,
      motion: createDragMotion(node.id, positions, links, footprints),
      reduced: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      lastTime: event.timeStamp,
      href: nodeHref(node),
      startX: event.clientX,
      startY: event.clientY,
      originX: position.x,
      originY: position.y,
      moved: false
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function movePointer(event: ReactPointerEvent<SVGSVGElement>) {
    idleAfter.current = event.timeStamp + 1200;
    if (!event.isPrimary) return;
    if (dragRef.current) {
      const drag = dragRef.current;
      const delta = screenDelta(event.clientX - drag.startX, event.clientY - drag.startY);
      if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
      drag.moved = true;
      drag.target = { x: drag.originX + delta.x, y: drag.originY + delta.y };
      follow(drag);
      return;
    }
    if (panRef.current) {
      const pan = panRef.current;
      const delta = screenDelta(event.clientX - pan.startX, event.clientY - pan.startY);
      setViewport((current) => ({ ...current, x: pan.viewX - delta.x, y: pan.viewY - delta.y }));
    }
  }

  function endPointer(event: ReactPointerEvent<SVGSVGElement>) {
    idleAfter.current = event.timeStamp + 1500;
    if (!event.isPrimary) return;
    if (dragRef.current?.pointerId === event.pointerId) {
      const drag = dragRef.current;
      dragRef.current = null;
      setHoveredId(null);
      setHighlightId(null);
      if (drag.moved) {
        follow(drag);
      } else if (event.type === "pointerup") {
        router.push(drag.href);
      }
    }
    panRef.current = null;
    if (svgRef.current?.hasPointerCapture(event.pointerId)) {
      svgRef.current.releasePointerCapture(event.pointerId);
    }
  }

  if (error) return <p className="error-text">{error}</p>;

  return (
    <section className="stack">
      <header className="page-header">
        <h1 className="page-title">知识关系图</h1>
      </header>

      <div className={`obsidian-graph-workspace ${immersive ? "is-immersive" : ""}`}>
        <div className="obsidian-graph-toolbar">
          <div className="obsidian-graph-zoom">
            <button className="icon-button" type="button" aria-label="缩小图谱" onClick={() => zoomViewport(setViewport, 1.18)}>
              <Minus size={16} />
            </button>
            <span className="mono">{Math.max(20, Math.round((1600 / viewport.width) * 100))}%</span>
            <button className="icon-button" type="button" aria-label="放大图谱" onClick={() => zoomViewport(setViewport, 0.84)}>
              <Plus size={16} />
            </button>
            <button className="button compact" type="button" onClick={() => fitNodes(visibleNodes)}>
              <RotateCcw size={15} /> 适应
            </button>
          </div>
          <div className="obsidian-graph-folders" aria-label="按学科筛选">
            {folders.map((item) => (
              <button
                className={`button compact ${folder === item ? "is-active" : ""}`}
                key={item}
                type="button"
                onClick={() => {
                  setHighlightId(null);
                  setFolder(item);
                  setHoveredId(null);
                }}
              >
                {item}
              </button>
            ))}
          </div>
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
          <svg
            ref={svgRef}
            aria-label="Obsidian 风格知识关系图"
            className="obsidian-graph-svg"
            role="application"
            viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`}
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest("[data-note-node]")) return;
              setHighlightId(null);
              setHoveredId(null);
              panRef.current = {
                startX: event.clientX,
                startY: event.clientY,
                viewX: viewport.x,
                viewY: viewport.y
              };
              svgRef.current?.setPointerCapture(event.pointerId);
            }}
            onPointerMove={movePointer}
            onPointerUp={endPointer}
            onPointerCancel={endPointer}
          >
            <g className="obsidian-graph-edges" aria-hidden="true">
              {visibleEdges.map((edge) => {
                const source = displayed[edge.source];
                const target = displayed[edge.target];
                if (!source || !target) return null;
                const highlighted = highlightId === edge.source || highlightId === edge.target;
                const dimmed = highlightId && !highlighted;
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
              {visibleNodes.map((node) => {
                const point = displayed[node.id];
                if (!point) return null;
                const degreeCount = links.get(node.id)?.size ?? 0;
                const radius = Math.min(
                  node.kind === "section" ? 6 : 9,
                  (node.kind === "section" ? 2.8 : 4.6) + Math.sqrt(degreeCount) * 1.1
                );
                const isActive = highlightId === node.id;
                const isNeighbor = !isActive && connected?.has(node.id);
                const dimmed = highlightId && !isActive && !isNeighbor;
                const labelLines = graphLabelLines(node.title, node.kind === "section" ? 10 : 13);
                const showLabel =
                  isActive ||
                  node.kind !== "section" ||
                  isNeighbor ||
                  viewport.width < 680;
                return (
                  <g
                    className={`obsidian-node ${dimmed ? "is-dimmed" : ""} ${
                      isActive ? "is-active" : ""
                    } ${isNeighbor ? "is-neighbor" : ""} ${
                      node.kind === "section" ? "is-section-node" : "is-note-root"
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
                    onPointerDown={(event) => startNode(event, node)}
                  >
                    <circle
                      aria-label={`${node.title}，${links.get(node.id)?.size ?? 0} 条关联`}
                      className="obsidian-node-hit"
                      cx={point.x}
                      cy={point.y}
                      fill="transparent"
                      r={18}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          router.push(nodeHref(node));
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
                        {labelLines.map((line, lineIndex) => (
                          <tspan
                            dy={lineIndex === 0 ? 0 : 13}
                            key={`${lineIndex}-${line}`}
                            x={point.x}
                          >
                            {line}
                          </tspan>
                        ))}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </g>
          </svg>

          {preview ? (
            <aside className="obsidian-node-inspector" aria-label="知识点预览">
              <span className="badge accent">{preview.module}</span>
              <strong>{preview.title}</strong>
              <p>{preview.summary}</p>
            </aside>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function zoomViewport(
  setter: React.Dispatch<React.SetStateAction<Viewport>>,
  factor: number
) {
  setter((current) => {
    const width = Math.max(260, Math.min(5000, current.width * factor));
    const height = current.height * (width / current.width);
    return {
      x: current.x + (current.width - width) / 2,
      y: current.y + (current.height - height) / 2,
      width,
      height
    };
  });
}

function initialLayoutPoint(target: Position, id: string): Position {
  const hash = stableHash(id);
  const angle = ((hash % 360) * Math.PI) / 180;
  const spread = 14 + (Math.abs(Math.floor(hash / 7)) % 22);
  return {
    x: 800 + (target.x - 800) * 0.76 + Math.cos(angle) * spread,
    y: 500 + (target.y - 500) * 0.76 + Math.sin(angle) * spread
  };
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

function computeForceLayout(nodes: GraphNode[], edges: GraphEdge[]): Positions {
  if (!nodes.length) return {};
  const clusterKey = (node: GraphNode) => node.clusterId ?? node.module;
  const clusters = [...new Set(nodes.map(clusterKey))];
  const centers = new Map(
    clusters.map((name, index) => {
      if (index === 0) return [name, { x: 800, y: 500 }];
      const ring = Math.floor((index - 1) / 6) + 1;
      const ringStart = 1 + (ring - 1) * 6;
      const ringCount = Math.min(6, Math.max(1, clusters.length - ringStart));
      const slot = index - ringStart;
      const angle = (slot / ringCount) * Math.PI * 2 + ring * 0.55;
      const radiusX = Math.min(520, 250 * ring);
      const radiusY = Math.min(370, 190 * ring);
      return [
        name,
        {
          x: 800 + Math.cos(angle) * radiusX,
          y: 500 + Math.sin(angle) * radiusY
        }
      ];
    })
  );
  const groupIndex = new Map<string, number>();
  const positions: Positions = {};
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    const key = clusterKey(node);
    const center = centers.get(key) ?? { x: 800, y: 500 };
    const index = groupIndex.get(key) ?? 0;
    groupIndex.set(key, index + 1);
    const angle = index * 2.399963229728653;
    const radius = index === 0 ? 0 : 62 + Math.sqrt(index) * 24;
    positions[node.id] = {
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius
    };
  }
  const ids = nodes.map((node) => node.id);
  for (let iteration = 0; iteration < 130; iteration += 1) {
    for (let left = 0; left < ids.length; left += 1) {
      for (let right = left + 1; right < ids.length; right += 1) {
        const a = positions[ids[left]!]!;
        const b = positions[ids[right]!]!;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distance = Math.hypot(dx, dy);
        if (distance < 1) {
          dx = 1;
          dy = 0;
          distance = 1;
        }
        const sameCluster = clusterKey(nodeById.get(ids[left]!)!) === clusterKey(nodeById.get(ids[right]!)!);
        const minimum = sameCluster ? 62 : 128;
        if (distance < minimum) {
          const push = ((minimum - distance) / distance) * 0.48;
          a.x -= dx * push;
          a.y -= dy * push;
          b.x += dx * push;
          b.y += dy * push;
        }
      }
    }
    for (const edge of edges) {
      const source = positions[edge.source];
      const target = positions[edge.target];
      if (!source || !target) continue;
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const distance = Math.max(1, Math.hypot(dx, dy));
      const sourceNode = nodeById.get(edge.source);
      const targetNode = nodeById.get(edge.target);
      const internal =
        sourceNode && targetNode && clusterKey(sourceNode) === clusterKey(targetNode);
      const naturalLength = internal ? 82 : 195;
      const pull = ((distance - naturalLength) / distance) * (internal ? 0.032 : 0.02);
      source.x += dx * pull;
      source.y += dy * pull;
      target.x -= dx * pull;
      target.y -= dy * pull;
    }
    for (const node of nodes) {
      const point = positions[node.id]!;
      const center = centers.get(clusterKey(node)) ?? { x: 800, y: 500 };
      point.x += (center.x - point.x) * 0.026;
      point.y += (center.y - point.y) * 0.026;
      point.x = Math.max(90, Math.min(WORLD.width - 90, point.x));
      point.y = Math.max(75, Math.min(WORLD.height - 75, point.y));
    }
  }
  return positions;
}

