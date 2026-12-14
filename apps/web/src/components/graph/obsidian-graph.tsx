"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Maximize2, Minimize2, Minus, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useToast } from "@/components/ui/toast-provider";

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

type Position = { x: number; y: number };
type Positions = Record<string, Position>;
type Viewport = { x: number; y: number; width: number; height: number };

const POSITION_KEY = "studybuddy:obsidian-graph:v1";
const WORLD = { width: 1600, height: 1000 };

export function ObsidianGraph() {
  const router = useRouter();
  const { showToast } = useToast();
  const svgRef = useRef<SVGSVGElement>(null);
  const layoutFrameRef = useRef<number | null>(null);
  const dragRef = useRef<{
    id: string;
    noteId: string;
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
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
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
      const duration = 900;
      const tick = (now: number) => {
        const progress = Math.min(1, (now - startedAt) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        setPositions(
          Object.fromEntries(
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
          )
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
        const targetPositions = Object.fromEntries(
          nextNodes.map((node) => [
            node.id,
            saved[node.id] ?? computed[node.id] ?? { x: 800, y: 500 }
          ])
        ) as Positions;
        const initialPositions = Object.fromEntries(
          nextNodes.map((node) => [
            node.id,
            saved[node.id] ?? initialLayoutPoint(targetPositions[node.id]!, node.id)
          ])
        ) as Positions;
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
          setSelectedId(focusId);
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
      if (event.key === "Escape") setImmersive(false);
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
  const visibleIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () => edges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target)),
    [edges, visibleIds]
  );
  const degree = useMemo(() => {
    const counts = new Map<string, number>();
    for (const edge of visibleEdges) {
      counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1);
      counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1);
    }
    return counts;
  }, [visibleEdges]);
  const activeNode = visibleNodes.find((node) => node.id === (hoveredId ?? selectedId)) ?? null;
  const connected = useMemo(() => {
    if (!activeNode) return new Set<string>();
    const ids = new Set<string>([activeNode.id]);
    for (const edge of visibleEdges) {
      if (edge.source === activeNode.id) ids.add(edge.target);
      if (edge.target === activeNode.id) ids.add(edge.source);
    }
    return ids;
  }, [activeNode, visibleEdges]);

  function screenDelta(dx: number, dy: number) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: (dx / rect.width) * viewport.width, y: (dy / rect.height) * viewport.height };
  }

  function startNode(event: ReactPointerEvent<SVGCircleElement>, node: GraphNode) {
    event.preventDefault();
    event.stopPropagation();
    if (layoutFrameRef.current !== null) {
      cancelAnimationFrame(layoutFrameRef.current);
      layoutFrameRef.current = null;
    }
    const position = positions[node.id] ?? { x: 800, y: 500 };
    setSelectedId(node.id);
    dragRef.current = {
      id: node.id,
      noteId: node.noteId ?? node.id,
      startX: event.clientX,
      startY: event.clientY,
      originX: position.x,
      originY: position.y,
      moved: false
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function movePointer(event: ReactPointerEvent<SVGSVGElement>) {
    if (dragRef.current) {
      const drag = dragRef.current;
      const delta = screenDelta(event.clientX - drag.startX, event.clientY - drag.startY);
      if (Math.abs(delta.x) + Math.abs(delta.y) > 3) drag.moved = true;
      setPositions((current) => ({
        ...current,
        [drag.id]: { x: drag.originX + delta.x, y: drag.originY + delta.y }
      }));
      return;
    }
    if (panRef.current) {
      const pan = panRef.current;
      const delta = screenDelta(event.clientX - pan.startX, event.clientY - pan.startY);
      setViewport((current) => ({ ...current, x: pan.viewX - delta.x, y: pan.viewY - delta.y }));
    }
  }

  function endPointer(event: ReactPointerEvent<SVGSVGElement>) {
    if (dragRef.current) {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag.moved) {
        setPositions((current) => {
          localStorage.setItem(POSITION_KEY, JSON.stringify(current));
          return current;
        });
      } else {
        router.push(`/notes/${drag.noteId}`);
      }
    }
    panRef.current = null;
    if (svgRef.current?.hasPointerCapture(event.pointerId)) {
      svgRef.current.releasePointerCapture(event.pointerId);
    }
  }

  async function deleteNode(node: GraphNode) {
    if (!confirm(`确认删除笔记“${node.title}”？这篇笔记生成的 AI 卡片也会一起删除。`)) return;
    try {
      const response = await fetch(`/api/notes/${node.id}`, { method: "DELETE" });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "删除失败");
      setNodes((current) => current.filter((item) => item.id !== node.id));
      setEdges((current) => current.filter((edge) => edge.source !== node.id && edge.target !== node.id));
      setPositions((current) => {
        const next = { ...current };
        delete next[node.id];
        localStorage.setItem(POSITION_KEY, JSON.stringify(next));
        return next;
      });
      setSelectedId(null);
      showToast("知识点已删除。");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "删除失败", "error");
    }
  }

  if (error) return <p className="error-text">{error}</p>;

  return (
    <section className="stack">
      <header className="page-header">
        <div>
          <h1 className="page-title">知识关系图</h1>
          <p className="page-subtitle">
            所有知识都在同一张画布上，每篇 Markdown 内部自成一组，跨文件关联由细线连接。
          </p>
        </div>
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
                  setFolder(item);
                  setSelectedId(null);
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
              if ((event.target as Element).closest("[data-note-node]")) return;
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
              {visibleEdges.map((edge, index) => {
                const source = positions[edge.source];
                const target = positions[edge.target];
                if (!source || !target) return null;
                const dimmed = activeNode && !connected.has(edge.source) && !connected.has(edge.target);
                const highlighted = activeNode && (edge.source === activeNode.id || edge.target === activeNode.id);
                return (
                  <path
                    className={`obsidian-graph-edge ${highlighted ? "is-active" : ""} ${
                      dimmed ? "is-dimmed" : ""
                    } ${edge.origin === "knowledge" ? "is-knowledge-edge" : ""} ${
                      edge.origin === "relation-index" ? "is-auto-edge" : ""
                    } ${edge.origin === "structure" ? "is-structure-edge" : ""}`}
                    data-edge-origin={edge.origin ?? "ai"}
                    data-edge-type={edge.type}
                    d={edgePath(source, target, edge.id ?? `${edge.source}-${edge.target}`, index)}
                    key={edge.id ?? `${edge.source}-${edge.target}`}
                  />
                );
              })}
            </g>
            <g className="obsidian-graph-nodes">
              {visibleNodes.map((node) => {
                const point = positions[node.id];
                if (!point) return null;
                const degreeCount = degree.get(node.id) ?? 0;
                const radius = Math.min(
                  node.kind === "section" ? 6 : 9,
                  (node.kind === "section" ? 2.8 : 4.6) + Math.sqrt(degreeCount) * 1.1
                );
                const dimmed = activeNode && !connected.has(node.id);
                const isActive = activeNode?.id === node.id;
                const isNeighbor = Boolean(activeNode && connected.has(node.id) && !isActive);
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
                  >
                    <circle
                      aria-label={`${node.title}，${degree.get(node.id) ?? 0} 条关联`}
                      className="obsidian-node-hit"
                      cx={point.x}
                      cy={point.y}
                      data-note-node={node.id}
                      fill="transparent"
                      r={18}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          router.push(`/notes/${node.noteId ?? node.id}`);
                        }
                      }}
                      onPointerEnter={() => setHoveredId(node.id)}
                      onPointerLeave={() => setHoveredId(null)}
                      onPointerDown={(event) => startNode(event, node)}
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

          {activeNode ? (
            <aside className="obsidian-node-inspector">
              <span className="badge accent">{activeNode.module}</span>
              <strong>{activeNode.title}</strong>
              <p>{activeNode.summary}</p>
              <div>
                <Link
                  className="button compact primary"
                  href={`/notes/${activeNode.noteId ?? activeNode.id}`}
                >
                  打开笔记
                </Link>
                {activeNode.kind !== "section" ? (
                  <button className="button compact danger" type="button" onClick={() => void deleteNode(activeNode)}>
                    <Trash2 size={14} /> 删除
                  </button>
                ) : null}
              </div>
            </aside>
          ) : (
            <div className="obsidian-graph-hint">悬停查看关联，拖拽调整位置，单击打开笔记</div>
          )}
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

function edgePath(source: Position, target: Position, seed: string, index: number) {
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const distance = Math.max(1, Math.hypot(dx, dy));
  const sign = (stableHash(seed) + index) % 2 === 0 ? 1 : -1;
  const bend = Math.min(24, Math.max(6, distance * 0.045)) * sign;
  const controlX = (source.x + target.x) / 2 - (dy / distance) * bend;
  const controlY = (source.y + target.y) / 2 + (dx / distance) * bend;
  return `M ${source.x.toFixed(2)} ${source.y.toFixed(2)} Q ${controlX.toFixed(2)} ${controlY.toFixed(2)} ${target.x.toFixed(2)} ${target.y.toFixed(2)}`;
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

