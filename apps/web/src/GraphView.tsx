import { useEffect, useRef, useState } from "react";
import { ReactFlow, Background, BackgroundVariant, BaseEdge, EdgeLabelRenderer, Handle, MarkerType, Position, type Node, type NodeProps, type Edge, type EdgeProps, type ReactFlowInstance } from "@xyflow/react";
import type { ExplorerEdge, ExplorerGraph, ExplorerNode } from "@codetrail/shared";
import type { LayoutReply } from "./layout-worker.js";
import { Icon, kindLabel, NodeGlyph, relationLabel, InlineError } from "./ui.js";

const nodeSize = { width: 216, height: 94 };
const minZoom = 0.3, maxZoom = 1.6;
type FlowNode = Node<{ item: ExplorerNode; active: boolean; dimmed: boolean; vertical: boolean }, "explorer">;
function ExplorerCard({ data }: NodeProps<FlowNode>) {
  return <div className={`graph-card ${data.active ? "is-selected" : ""} ${data.dimmed ? "is-dimmed" : ""}`} style={nodeSize}>
    <Handle type="target" position={data.vertical ? Position.Top : Position.Left}/>
    <div className="graph-card-title">
      <NodeGlyph node={data.item}/><strong title={data.item.name}>{data.item.name}</strong>
      {data.item.kind === "module" && <span className="graph-card-enter"><Icon name="chevron" size={15}/></span>}
    </div>
    <div className="graph-card-type"><span>{kindLabel(data.item.kind)}</span>{data.item.exported && <span className="export-mark">导出</span>}</div>
    <span className="graph-card-caption" title={data.item.path}>{data.item.kind === "module" ? `${data.item.fileCount} 个文件 · ${data.item.symbolCount} 个符号` : data.item.path}{data.item.range && `:${data.item.range.start.line}`}</span>
    <Handle type="source" position={data.vertical ? Position.Bottom : Position.Right}/>
  </div>;
}
const nodeTypes = { explorer: ExplorerCard };
interface RouteData extends Record<string, unknown> { path: string; labelX: number; labelY: number; verticalLabel: boolean }
function RoutedEdge(props: EdgeProps<Edge<RouteData>>) {
  if (!props.data) return null;
  return <><BaseEdge id={props.id} path={props.data.path} {...(props.markerEnd ? { markerEnd: props.markerEnd } : {})} style={props.style} interactionWidth={24}/>{props.label && <EdgeLabelRenderer><span className={`routed-edge-label ${props.data.verticalLabel ? "along-vertical" : ""}`} style={{ left: props.data.labelX, top: props.data.labelY }}>{props.label}</span></EdgeLabelRenderer>}</>;
}
const edgeTypes = { routed: RoutedEdge };
function route(points: { x: number; y: number }[], vertical: boolean): RouteData {
  let best = { x: points[0]?.x ?? 0, y: points[0]?.y ?? 0, vertical, score: -1 };
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1]!; const b = points[index]!;
    const length = Math.hypot(a.x - b.x, a.y - b.y);
    const segmentVertical = Math.abs(a.y - b.y) > Math.abs(a.x - b.x);
    // Prefer a segment that crosses the gap between layers so the label clears nearby cards.
    const score = length >= 24 && segmentVertical === vertical ? length + 1000 : length;
    if (score > best.score) best = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, vertical: segmentVertical, score };
  }
  return { path: points.map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`).join(" "), labelX: best.x, labelY: best.y, verticalLabel: best.vertical };
}

export function GraphView({ graph, selected, onSelect, onNavigate, onEdge, edgeLabel }: {
  graph: ExplorerGraph; selected: string | null;
  onSelect: (node: ExplorerNode) => void; onNavigate: (node: ExplorerNode, moveFocus?: boolean) => void; onEdge: (edge: ExplorerEdge) => void;
  edgeLabel?: (edge: ExplorerEdge) => string;
}) {
  const [layout, setLayout] = useState<{ id: ExplorerGraph; nodes: FlowNode[]; routes?: Map<string, RouteData>; error?: string } | null>(null);
  const [vertical, setVertical] = useState(() => window.matchMedia("(max-width: 560px)").matches);
  const [zoom, setZoom] = useState(100);
  const [hoveredEdge, setHoveredEdge] = useState<{ graph: ExplorerGraph; id: string } | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<FlowNode> | null>(null);
  const userMoved = useRef(false);
  const maxFitZoom = graph.nodes.length <= 6 ? 1.18 : 1;
  useEffect(() => {
    const media = window.matchMedia("(max-width: 560px)");
    const update = (event: MediaQueryListEvent) => setVertical(event.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!container.current) return;
    let timer: ReturnType<typeof setTimeout>;
    let width = container.current.clientWidth, height = container.current.clientHeight;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || Math.abs(entry.contentRect.width - width) < 1 && Math.abs(entry.contentRect.height - height) < 1) return;
      width = entry.contentRect.width; height = entry.contentRect.height;
      clearTimeout(timer); timer = setTimeout(() => { if (!userMoved.current) void flow.current?.fitView({ padding: 0.17, maxZoom: maxFitZoom }); }, 80);
    });
    observer.observe(container.current);
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [layout, maxFitZoom]);
  useEffect(() => {
    let valid = true;
    let worker: Worker | undefined;
    let settled = false;
    userMoved.current = false;
    const graphNode = (item: ExplorerNode, position: { x: number; y: number }): FlowNode => ({ id: item.id, type: "explorer", position,
      data: { item, active: false, dimmed: false, vertical }, ariaLabel: `${kindLabel(item.kind)} ${item.name}` });
    const fallback = (message: string) => {
      if (!valid || settled) return;
      settled = true; clearTimeout(timeout); worker?.terminate();
      const columns = vertical ? 1 : 3;
      setLayout({ id: graph, error: message, nodes: graph.nodes.map((item, index) => graphNode(item, { x: (index % columns) * 270, y: Math.floor(index / columns) * 154 })) });
    };
    const timeout = setTimeout(() => fallback("自动布局耗时较长，已使用网格布局。也可切换列表查看。"), 2000);
    try {
      worker = new Worker(new URL("./layout-worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<LayoutReply>) => {
        if (!valid || settled) return;
        const result = event.data.result;
        if (!result) { fallback("自动布局未完成，已使用网格布局。也可切换列表查看。"); return; }
        settled = true; clearTimeout(timeout); worker?.terminate();
        const routes = new Map<string, RouteData>();
        for (const edge of result.edges ?? []) {
          const section = edge.sections?.[0];
          if (section) routes.set(edge.id, route([section.startPoint, ...(section.bendPoints ?? []), section.endPoint], vertical));
        }
        setLayout({ id: graph, routes, nodes: graph.nodes.map((item) => {
          const position = result.children?.find((entry) => entry.id === item.id);
          return graphNode(item, { x: position?.x ?? 0, y: position?.y ?? 0 });
        }) });
      };
      worker.onerror = (event) => { event.preventDefault(); fallback("自动布局未完成，已使用网格布局。也可切换列表查看。"); };
      worker.onmessageerror = () => fallback("自动布局未完成，已使用网格布局。也可切换列表查看。");
      worker.postMessage({ nodes: graph.nodes.map((node) => ({ id: node.id, ...nodeSize })), edges: graph.edges.map((edge) => ({ id: edge.id, from: edge.from, to: edge.to })), direction: vertical ? "DOWN" : "RIGHT" });
    } catch { fallback("自动布局未完成，已使用网格布局。也可切换列表查看。"); }
    return () => { valid = false; clearTimeout(timeout); worker?.terminate(); };
  }, [graph, vertical]);
  if (!graph.nodes.length) return <div className="graph-empty"><Icon name="graph" size={30}/><h2>当前范围没有可展示的节点</h2><p>可以返回概览，或检查文件范围与解析诊断。</p></div>;
  if (layout?.id !== graph || layout.nodes[0]?.data.vertical !== vertical) return <div className="graph-loading" role="status">正在排列 {graph.nodes.length} 个节点…</div>;
  const names = new Map(graph.nodes.map(node => [node.id, node.name]));
  const activeId = selected && names.has(selected) ? selected : null;
  const neighborhood = new Set<string>();
  if (activeId) {
    neighborhood.add(activeId);
    for (const edge of graph.edges) if (edge.from === activeId || edge.to === activeId) { neighborhood.add(edge.from); neighborhood.add(edge.to); }
  }
  const showAllLabels = graph.edges.length <= 6;
  const edges: Edge[] = graph.edges.map((edge) => {
    const pointed = hoveredEdge?.graph === graph && hoveredEdge.id === edge.id;
    const dimmed = !pointed && !!activeId && edge.from !== activeId && edge.to !== activeId;
    const active = pointed || !!activeId && (edge.from === activeId || edge.to === activeId);
    const color = dimmed ? "var(--graph-edge-dim)" : active ? "var(--accent)" : "var(--graph-edge)";
    return {
      id: edge.id, source: edge.from, target: edge.to, type: layout.routes?.has(edge.id) ? "routed" : "smoothstep",
      ...(layout.routes?.has(edge.id) ? { data: layout.routes.get(edge.id)! } : {}),
      ...(!dimmed && (showAllLabels || pointed) ? { label: `${edgeLabel?.(edge) ?? relationLabel(edge.kind)}${edge.usage === "type" ? " · 类型" : edge.usage === "mixed" ? " · 混合" : ""}${edge.count > 1 ? ` ×${edge.count}` : ""}` } : {}),
      markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, color },
      style: { stroke: color, strokeWidth: active ? 2.1 : edge.kind === "CONTAINS" ? 1 : 1.4,
        ...(edge.origin === "rule" ? { strokeDasharray: "1 4", strokeLinecap: "round" } : edge.usage === "type" ? { strokeDasharray: "6 4" } : {}) },
      labelStyle: { fill: "var(--muted)", fontSize: 12 }, labelBgStyle: { fill: "var(--surface)" }, labelBgPadding: [5, 3],
      ariaLabel: `${names.get(edge.from)} ${edgeLabel?.(edge) ?? relationLabel(edge.kind)} ${names.get(edge.to)}，${edge.count} 处证据`,
    };
  });
  function zoomGraph(action: "in" | "out" | "fit") {
    userMoved.current = action !== "fit";
    if (action === "in") void flow.current?.zoomIn();
    else if (action === "out") void flow.current?.zoomOut();
    else void flow.current?.fitView({ padding: 0.17, maxZoom: maxFitZoom });
  }
  function activateNode(node: ExplorerNode, moveFocus = false) {
    if (node.kind === "module") onNavigate(node, moveFocus);
    else onSelect(node);
  }
  return <div className="flow-container" data-testid="graph-canvas" onKeyDownCapture={(event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const element = (event.target as Element).closest(".react-flow__node, .react-flow__edge");
    const item = graph.nodes.find((node) => node.id === element?.getAttribute("data-id"));
    const edge = graph.edges.find((item) => item.id === element?.getAttribute("data-id"));
    if (!item && !edge) return;
    event.preventDefault();
    event.stopPropagation();
    if (item) activateNode(item, true);
    else if (edge) onEdge(edge);
  }}>
    {layout.error && <InlineError message={layout.error}/>}
    <div className="flow-viewport" ref={container}>
    <ReactFlow<FlowNode, Edge> key={`${graph.scope}:${graph.breadcrumbs.at(-1)?.id ?? "root"}:${graph.nodes.length}:${vertical}`} nodes={layout.nodes.map((node) => ({ ...node, selected: node.id === activeId, data: { ...node.data, active: node.id === activeId, dimmed: !!activeId && neighborhood.size > 1 && !neighborhood.has(node.id) } }))} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      fitView fitViewOptions={{ padding: 0.17, maxZoom: maxFitZoom }} minZoom={minZoom} maxZoom={maxZoom} nodesDraggable={false} nodesConnectable={false}
      onNodeClick={(_event, node) => activateNode(node.data.item)}
      onNodeDoubleClick={(_event, node) => { if (node.data.item.kind !== "module") onNavigate(node.data.item); }}
      onInit={(instance) => { flow.current = instance; setZoom(Math.round(instance.getZoom() * 100)); }}
      onMoveEnd={(event, viewport) => { if (event) userMoved.current = true; setZoom(Math.round(viewport.zoom * 100)); }}
      onEdgeMouseEnter={(_event, edge) => setHoveredEdge({ graph, id: edge.id })}
      onEdgeMouseLeave={() => setHoveredEdge(null)}
      onEdgeClick={(_event, edge) => { const item = graph.edges.find((candidate) => candidate.id === edge.id); if (item) onEdge(item); }}
      proOptions={{ hideAttribution: true }} ariaLabelConfig={{ "node.a11yDescription.default": "按 Enter 打开模块，或选中文件和符号。" }}>
      <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--grid-dot)"/>
    </ReactFlow>
    </div>
    <div className="graph-dock">
      <div className="graph-hint" aria-label="关系图例">{graph.edges.length ? <>
        <span><i className="legend-link"/>静态关系</span>
        {graph.edges.some(edge => edge.usage === "type") && <span><i className="legend-type"/>类型</span>}
        {graph.edges.some(edge => edge.origin === "rule") && <span><i className="legend-candidate"/>回调候选</span>}
        <span className="hint-action">点连线查看依据</span>
      </> : "当前范围没有连线"}</div>
      <div className="graph-controls" role="group" aria-label="图谱视图控制">
        <button type="button" onClick={() => zoomGraph("out")} disabled={zoom <= minZoom * 100} aria-label="缩小图谱" title="缩小图谱"><Icon name="minus"/></button>
        <span className="graph-zoom" aria-label="图谱缩放比例">{zoom}%</span>
        <button type="button" onClick={() => zoomGraph("in")} disabled={zoom >= maxZoom * 100} aria-label="放大图谱" title="放大图谱"><Icon name="plus"/></button>
        <button type="button" className="graph-fit" onClick={() => zoomGraph("fit")} aria-label="适应画布" title="适应画布"><Icon name="fit"/></button>
      </div>
    </div>
  </div>;
}
