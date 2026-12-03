import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ExplorerNode, ReadingGuide, SearchResults } from "@codetrail/shared";
import { api, messageOf, snapshotPath } from "./api.js";
import { Icon, InlineError, NodeGlyph, kindLabel } from "./ui.js";
import "./task-reading.css";

const locationOf = (node: ExplorerNode) => node.range ? `${node.path}:${node.range.start.line}` : node.path;

export function TaskReading({ snapshotId, renderSteps }: {
  snapshotId: string; renderSteps: (guide: ReadingGuide) => ReactNode;
}) {
  const [roots, setRoots] = useState<ExplorerNode[]>([]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchResults | null>(null);
  const [searchError, setSearchError] = useState("");
  const [searchRetry, setSearchRetry] = useState(0);
  const [guide, setGuide] = useState<ReadingGuide | null>(null);
  const [guideError, setGuideError] = useState("");
  const [guideRetry, setGuideRetry] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const term = query.trim();
  const endpoint = snapshotPath(snapshotId, "/reading/focus");

  useEffect(() => {
    setSearch(null);
    setSearchError("");
    if (!term) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api<SearchResults>(`${endpoint}?q=${encodeURIComponent(term)}`, { signal: controller.signal, timeoutMs: 8_000 })
        .then(result => { if (!controller.signal.aborted) setSearch(result); })
        .catch(failure => { if (!controller.signal.aborted) setSearchError(messageOf(failure)); });
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [endpoint, term, searchRetry]);

  useEffect(() => {
    setGuide(null);
    setGuideError("");
    if (!roots.length) return;
    const controller = new AbortController();
    const focusNodeIds = roots.map(node => node.id);
    void api<ReadingGuide>(endpoint, {
      method: "POST", body: JSON.stringify({ focusNodeIds }), signal: controller.signal, timeoutMs: 8_000,
    }).then(result => {
      if (controller.signal.aborted) return;
      if (result.snapshotId !== snapshotId || result.scope.mode !== "focused" || result.scope.focusNodeIds.length !== roots.length
        || result.scope.focusNodeIds.some((id, index) => id !== roots[index]?.id)) throw new Error("这条阅读路径与所选起点不匹配，请重试。");
      setGuide(result);
    }).catch(failure => { if (!controller.signal.aborted) setGuideError(messageOf(failure)); });
    return () => controller.abort();
  }, [snapshotId, endpoint, roots, guideRetry]);

  function selectRoot(node: ExplorerNode) {
    if (roots.length >= 3 || roots.some(root => root.id === node.id)) return;
    setGuide(null);
    setRoots([...roots, node]);
    setQuery("");
    input.current?.focus({ preventScroll: true });
  }

  function removeRoot(id: string) {
    setGuide(null);
    setRoots(roots.filter(node => node.id !== id));
    input.current?.focus({ preventScroll: true });
  }

  return <section className="task-reading" aria-label="按任务定位代码">
    <div className="task-reading-heading"><h2>选择任务起点</h2><span>{roots.length} / 3</span></div>
    <label className="task-reading-query"><Icon name="search" size={16}/>
      <input ref={input} type="search" aria-label="搜索任务起点符号" maxLength={200} placeholder="按符号名称或文件路径搜索"
        value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Escape") setQuery(""); }}/>
    </label>
    {term && <div className="task-reading-results">
      {searchError ? <InlineError message={searchError} retry={() => setSearchRetry(value => value + 1)}/>
        : search?.query !== term ? <p role="status">正在搜索可用起点…</p> : <>
          {search.results.length > 0 ? <ul aria-label="候选起点">{search.results.map(node => {
            const selected = roots.some(root => root.id === node.id);
            return <li key={node.id}><button disabled={selected || roots.length >= 3} onClick={() => selectRoot(node)}>
              <NodeGlyph node={node}/><span><strong>{node.name}</strong><small>{locationOf(node)}</small></span>
              <small>{selected ? "已选择" : kindLabel(node.kind)}</small>
            </button></li>;
          })}</ul> : <p>未找到可作为起点的符号，请试试具体函数、类型名或文件路径。</p>}
          {search.truncated && <p>显示前 {search.results.length} 个，共 {search.total} 个。添加路径或名称可缩小范围。</p>}
        </>}
    </div>}
    {roots.length > 0 && <ul className="task-reading-roots" aria-label="已选任务起点">{roots.map(node => <li key={node.id}>
      <button onClick={() => removeRoot(node.id)} title={`移除 ${node.name} · ${locationOf(node)}`} aria-label={`移除 ${node.name} · ${locationOf(node)}`}>
        <span>{node.name} <small>{locationOf(node)}</small></span><Icon name="close" size={13}/>
      </button>
    </li>)}</ul>}
    {roots.length === 0 ? <p className="reading-intro">选择与当前改动有关的 1–3 个符号，查看声明位置和可追踪的调用。</p> : <>
      <div className="task-reading-heading"><h2>定位与阅读建议</h2></div>
      <p className="reading-intro">先核对所选符号的声明，再检查两跳以内的静态调用或组件使用。最多展示十步，具体修改位置需结合任务核实。</p>
      {guideError ? <InlineError message={guideError} retry={() => setGuideRetry(value => value + 1)}/>
        : guide ? renderSteps(guide) : <p role="status">正在整理任务阅读路径…</p>}
    </>}
  </section>;
}
