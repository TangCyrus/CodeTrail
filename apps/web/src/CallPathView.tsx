import { useEffect, useMemo, useState } from "react";
import type { CallPathStep, ExplorerGraph, ExplorerNode } from "@codetrail/shared";
import { api, messageOf, snapshotPath } from "./api.js";
import { GraphView } from "./GraphView.js";
import type { SourceTarget } from "./Inspector.js";
import { Icon, InlineError, relationLabel } from "./ui.js";
import "./call-path.css";

type Branch = CallPathStep["branches"][number];
const maxDepth = 8;

export function CallPathView({ snapshotId, root, onSource }: {
  snapshotId: string; root: ExplorerNode; onSource: (target: SourceTarget) => void;
}) {
  const [segments, setSegments] = useState<Branch[]>([]);
  const [index, setIndex] = useState(0);
  const [offset, setOffset] = useState(0);
  const [response, setResponse] = useState<CallPathStep | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const nodes = useMemo(() => [root, ...segments.map(item => item.target)], [root, segments]);
  const current = nodes[index]!;
  const cycle = nodes.slice(0, index).some(item => item.id === current.id);
  const stopped = cycle || index >= maxDepth;
  const choices = !stopped && response?.focusId === current.id && response.offset === offset ? response : null;

  useEffect(() => {
    setError("");
    if (stopped) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ focus: current.id, offset: String(offset) });
    void api<CallPathStep>(snapshotPath(snapshotId, `/call-path?${query}`), { signal: controller.signal, timeoutMs: 8000 })
      .then(value => {
        if (controller.signal.aborted) return;
        if (value.snapshotId !== snapshotId || value.focusId !== current.id || value.offset !== offset) throw new Error("调用关系与当前位置不匹配。");
        setResponse(value);
      }).catch(failure => { if (!controller.signal.aborted) setError(messageOf(failure)); });
    return () => controller.abort();
  }, [snapshotId, current.id, offset, retry, stopped]);

  const graph = useMemo<ExplorerGraph>(() => {
    const uniqueNodes = [...new Map(nodes.map(node => [node.id, node])).values()];
    return {
      title: root.name, scope: "symbol", breadcrumbs: [{ label: root.name, id: root.id, kind: "symbol" }],
      nodes: uniqueNodes, totalNodes: uniqueNodes.length, hiddenNodes: 0, truncated: false,
      edges: segments.map((item, i) => ({
        id: `step-${i}`, from: nodes[i]!.id, to: item.target.id, kind: item.kind, origin: "static",
        count: item.sites, evidenceIds: [item.evidenceId],
      })),
    };
  }, [nodes, root, segments]);

  function locate(step: number) {
    setIndex(step); setOffset(0);
    const source = segments[step - 1];
    if (source) onSource({ fileId: source.fileId, evidence: source.evidenceId });
    else if (root.fileId) onSource({ fileId: root.fileId, symbol: root.id });
  }
  function follow(branch: Branch) {
    setSegments([...segments.slice(0, index), branch]); setIndex(index + 1); setOffset(0);
    onSource({ fileId: branch.fileId, evidence: branch.evidenceId });
  }
  return <section className="call-path-view" aria-label="静态调用链">
    <div className="call-path-steps" aria-label="已选调用链">
      {nodes.map((item, i) => <button key={i} aria-current={index === i ? "step" : undefined}
        title={item.path} onClick={() => locate(i)}>{i > 0 && <Icon name="chevron" size={12}/>}<span>{i + 1}. {item.name}</span></button>)}
    </div>
    <div className="call-path-canvas">
      <GraphView graph={graph} selected={current.id}
        onSelect={item => locate(nodes.findIndex(node => node.id === item.id))}
        onNavigate={item => locate(nodes.findIndex(node => node.id === item.id))}
        onEdge={edge => { const i = graph.edges.findIndex(item => item.id === edge.id); if (i >= 0) locate(i + 1); }}/>
    </div>
    <div className="call-path-choices">
      <h3>{current.name} 的下一步</h3>
      {cycle ? <p>已回到链中出现过的符号。可点选前面的步骤，换一个分支。</p>
        : stopped ? <p>这条链已展开 {maxDepth} 层，可返回前面的步骤切换分支。</p>
        : error ? <InlineError message={error} retry={() => setRetry(n => n + 1)}/>
        : !choices ? <p role="status">正在读取此符号的调用…</p>
        : <>
          {choices.branches.length ? <ul>{choices.branches.map(branch => <li key={branch.kind + branch.target.id}>
            <button title={`${branch.path}:${branch.line}`} onClick={() => follow(branch)}>
              <span>{relationLabel(branch.kind)}</span> <strong>{branch.target.name}</strong>
              <small>{branch.target.moduleId !== current.moduleId ? `跨模块 · ${branch.target.path}` : branch.target.path}</small>
            </button>
          </li>)}</ul> : <p>当前快照未找到可继续追踪的静态调用或组件使用。</p>}
          {(choices.unresolvedCalls > 0 || choices.externalCalls > 0) &&
            <p>此处另有 {choices.unresolvedCalls} 处未解析调用、{choices.externalCalls} 处范围外调用。</p>}
          {choices.totalBranches > choices.branches.length && <div className="call-path-pages">
            <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 8))}>上一页</button>
            <span>{offset + 1}–{offset + choices.branches.length} / {choices.totalBranches} 个分支</span>
            <button disabled={offset + choices.branches.length >= choices.totalBranches} onClick={() => setOffset(offset + 8)}>下一页</button>
          </div>}
        </>}
    </div>
  </section>;
}
