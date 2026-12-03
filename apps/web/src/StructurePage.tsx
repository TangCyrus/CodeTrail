import { useMemo, useState } from "react";
import type { ExplorerEdge, ExplorerGraph, ExplorerNode, FlowReport, FlowValue, ProjectOverview, StructureReport, TransferReport } from "@codetrail/shared";
import { useReport } from "./use-snapshot-report.js";
import { ConnectionFinder, OriginPanel } from "./TraceTools.js";
import { GraphView } from "./GraphView.js";
import type { SourceTarget } from "./Inspector.js";
import { relationLabel } from "./ui.js";
import "./structure.css";

type OpenSource = (target: SourceTarget) => void;
function FlowTree({ value, fileId, onSource }: { value: FlowValue; fileId: string; onSource: OpenSource }) {
  return <div className="value-tree">
    {value.inputs.length > 0 && <ul>{value.inputs.map((input,i) => <li key={i}>
      <FlowTree value={input.value} fileId={fileId} onSource={onSource}/><span className="value-arrow">{input.via} →</span>
    </li>)}</ul>}
    <div className={'value-node value-' + value.role}>
      <small>{{value:"表达式",operation:"运算",call:"调用",sink:"接收位置"}[value.role]}</small>
      <button onClick={() => onSource({ fileId, line: value.line })} title={`查看第 ${value.line} 行`}>{value.label}</button>
      {value.declaration && <button className="value-declaration" title={value.declaration.path} onClick={() =>
        onSource({ fileId: value.declaration!.fileId, symbol: value.declaration!.symbol })}>查看声明 ↗</button>}
    </div>
  </div>;
}
function FileFlows({ snapshot, fileId, onSource }: { snapshot: string; fileId: string; onSource: OpenSource }) {
  const [offset, setOffset] = useState(0);
  const [index, setIndex] = useState(0);
  const { data, notice } = useReport<FlowReport>(snapshot, `/data-flow/${encodeURIComponent(fileId)}?offset=${offset}`);
  const row = data?.statements[index];
  return <div className="file-flows">{notice}{data && <>
    {data.note && <p>{data.note}</p>}
    {row ? <>
      <label>选择语句 <select aria-label="选择语句" value={index} onChange={e => setIndex(Number(e.target.value))}>{data.statements.map((s,i) =>
        <option key={i} value={i}>L{s.line} · {s.label}</option>)}</select></label>
      {data.total > 12 && <div className="flow-pages"><button disabled={!offset} onClick={() => { setOffset(offset - 12); setIndex(0); }}>上一页</button>
        <span>{offset + 1}–{offset + data.statements.length} / {data.total}</span>
        <button disabled={offset + 12 >= data.total} onClick={() => { setOffset(offset + 12); setIndex(0); }}>下一页</button></div>}
      <div className="value-canvas" tabIndex={0} aria-label="语句数据流图"><FlowTree value={row} fileId={fileId} onSource={onSource}/></div>
      {row.role === "sink" && <OriginPanel key={offset + ":" + index} snapshot={snapshot} fileId={fileId} target={row.label} line={row.line} onSource={onSource}/>}
      <p>箭头从参与求值的表达式指向接收位置。点击节点查看快照源码。</p>
    </> : !data.note && <p>此文件没有可展开的赋值、调用或返回语句。</p>}
  </>}</div>;
}

function ModuleDiagram({ modules, edges, focus, onFocus, onEdge, edgeLabel }: {
  modules: ExplorerNode[]; edges: ExplorerEdge[]; focus: string; onFocus: (id: string) => void;
  onEdge: (edge: ExplorerEdge) => void; edgeLabel?: (edge: ExplorerEdge) => string;
}) {
  const graph = useMemo<ExplorerGraph>(() => {
    const adjacent = focus ? edges.filter(e => e.from === focus || e.to === focus) : edges;
    const neighbors = new Set(adjacent.flatMap(e => [e.from,e.to]));
    const pool = modules.filter(m => !focus || m.id === focus || neighbors.has(m.id));
    if (focus) pool.sort((a,b) => Number(b.id === focus) - Number(a.id === focus));
    const nodes = pool.slice(0,30), visible = new Set(nodes.map(n=>n.id));
    const inView = adjacent.filter(e => visible.has(e.from) && visible.has(e.to)).sort((a,b)=>b.count-a.count).slice(0,120);
    return { scope:"overview", title:"模块关系", nodes, edges:inView, breadcrumbs:[], totalNodes:pool.length,
      hiddenNodes:pool.length-nodes.length, truncated:pool.length>nodes.length || adjacent.length>inView.length };
  }, [modules, edges, focus]);
  return <>
    {graph.truncated && <p>图中展示 {graph.nodes.length} / {graph.totalNodes} 个模块、{graph.edges.length} 条关系，可选择模块缩小范围。</p>}
    <div className="structure-map"><GraphView graph={graph} selected={focus || null}
      onSelect={n => onFocus(n.id)} onNavigate={n => onFocus(n.id)} onEdge={onEdge} {...(edgeLabel ? {edgeLabel} : {})}/></div>
  </>;
}

const titles = { architecture: "架构图", coupling: "耦合分析", values: "数据流图", paths: "两点路径" };
export function StructurePage({ overview, onSource, onEdge, onModule }: {
  overview: ProjectOverview; onSource: OpenSource; onEdge: (edge: ExplorerEdge) => void; onModule: (node: ExplorerNode) => void;
}) {
  const [tab, setTab] = useState<keyof typeof titles>("architecture");
  const [includeTypes, setTypes] = useState(false);
  const [focus, setFocus] = useState("");
  const [fileId, setFile] = useState("");
  const [sort, setSort] = useState<"fanIn"|"fanOut">("fanIn");
  const { snapshotId } = overview;
  const structure = useReport<StructureReport>(snapshotId, tab === "values" || tab === "paths" ? null : `/structure?includeTypes=${includeTypes}`);
  const flows = useReport<TransferReport>(snapshotId, tab === "values" && !fileId ? "/data-flow" : null);
  const data = structure.data, flow = flows.data;
  const modules = useMemo(()=>data?.modules.map(m=>m.module) ?? [],[data]);
  const labels = useMemo(()=>new Map(overview.modules.map(m=>[m.id,m.path === "." ? "项目根目录" : m.path])),[overview.modules]);
  const transferMap = useMemo(()=>new Map(flow?.transfers.map(t=>[t.edge.id,t])),[flow]);
  const flowEdges = useMemo(()=>flow?.transfers.map(t=>t.edge) ?? [],[flow]);
  const flowNodes = useMemo(()=>{
    const ids = new Set(flowEdges.flatMap(e=>[e.from,e.to]));
    return overview.modules.filter(m=>ids.has(m.id));
  },[flowEdges,overview.modules]);
  const neighbors = data?.edges.filter(e => e.from === focus || e.to === focus) ?? [];
  return <section className="structure-page">
    <div className="reading-tabs" role="tablist" aria-label="项目结构视图">{(Object.keys(titles) as (keyof typeof titles)[]).map(key =>
      <button key={key} role="tab" aria-selected={tab===key} onClick={()=>{setTab(key);setFocus("");}}>{titles[key]}</button>)}</div>
    <div className="structure-body">
      {tab === "paths" ? <ConnectionFinder snapshot={snapshotId} onSource={onSource}/> : <>
      <div className="structure-controls">
        {tab === "values" && <label>范围 <select aria-label="范围" value={fileId} onChange={e=>setFile(e.target.value)}>
          <option value="">项目跨模块传值</option>{overview.files.map(f=><option key={f.id} value={f.id}>{f.path}</option>)}</select></label>}
        {!(tab==="values" && fileId) && <label>模块 <select aria-label="模块" value={focus} onChange={e=>setFocus(e.target.value)}>
          <option value="">全部模块</option>{overview.modules.map(m=><option key={m.id} value={m.id}>{labels.get(m.id)}</option>)}</select></label>}
        {tab !== "values" && <label><input type="checkbox" checked={includeTypes} onChange={e=>setTypes(e.target.checked)}/>包含纯类型关系</label>}
        {tab !== "values" && focus && <button className="text-action" onClick={()=>onModule(overview.modules.find(m=>m.id===focus)!)}>浏览模块 →</button>}
      </div>
      {tab !== "values" && structure.notice}
      {data && tab === "architecture" && <>
        <p>每个节点对应一个目录模块。箭头从使用方指向被依赖方，点连线可核对关系证据。</p>
        <ModuleDiagram modules={modules} edges={data.edges} focus={focus} onFocus={setFocus} onEdge={onEdge}/>
      </>}
      {tab === "coupling" && data && <>
        <p>扇入统计依赖当前模块的其他模块数，扇出统计它依赖的其他模块数。每个方向按模块去重。</p>
        <h2>循环依赖组 · {data.cycles.length}</h2>
        {data.cycles.length ? <ul className="coupling-cycles">{data.cycles.map((group,i)=><li key={group[0]}>组 {i+1} · {group.map(id=>
          <button key={id} onClick={()=>setFocus(id)}>{labels.get(id)}</button>)}</li>)}</ul> : <p>当前口径下未发现跨模块循环。</p>}
        <p>循环组内各模块可沿依赖相互到达。当前快照另有 {data.gaps} 处解析缺口、{data.external} 处外部引用。</p>
        <label>排序 <select aria-label="排序" value={sort} onChange={e=>setSort(e.target.value as typeof sort)}><option value="fanIn">扇入优先</option><option value="fanOut">扇出优先</option></select></label>
        <table><thead><tr><th>模块</th><th>扇入</th><th>扇出</th><th>循环组</th></tr></thead><tbody>
          {data.modules.filter(m=>!focus || m.module.id===focus).sort((a,b)=>b[sort]-a[sort]).map(m=><tr key={m.module.id}>
            <td><button onClick={()=>setFocus(m.module.id)}>{labels.get(m.module.id)}</button></td><td>{m.fanIn}</td><td>{m.fanOut}</td><td>{m.cycle===null?"—":m.cycle+1}</td>
          </tr>)}</tbody></table>
        {focus && <><h2>关联明细</h2>{neighbors.length ? neighbors.map(e=><button className="structure-proof" key={e.id} onClick={()=>onEdge(e)}>
          {labels.get(e.from)} → {labels.get(e.to)} · {relationLabel(e.kind)}{e.usage==="type"?"（纯类型）":""} ×{e.count} · 证据</button>) : <p>未发现跨模块静态依赖。</p>}</>}
      </>}
      {tab === "values" && (fileId ? <FileFlows key={fileId} snapshot={snapshotId} fileId={fileId} onSource={onSource}/> : <>
        {flows.notice}
        {flow && <><p>项目图汇总可确认的简单首个实参和直接返回值。已识别 {flow.matched} / {flow.examined} 处跨模块静态调用。切换文件可展开具体表达式。</p>
          {flow.transfers.length > 0 ? <><ModuleDiagram modules={flowNodes} edges={flowEdges} focus={focus} onFocus={setFocus}
            edgeLabel={e=>transferMap.get(e.id)?.kind==="argument"?"实参传入":"结果返回"}
            onEdge={e=>{const t=transferMap.get(e.id)!;onSource({fileId:t.fileId,evidence:e.evidenceIds[0]!});}}/>
            {flow.transfers.filter(t=>!focus||t.edge.from===focus||t.edge.to===focus).map(t=><button className="structure-proof" key={t.edge.id}
              onClick={()=>onSource({fileId:t.fileId,evidence:t.edge.evidenceIds[0]!})}>{labels.get(t.edge.from)} → {labels.get(t.edge.to)} · {t.example} · {t.path}:{t.line}</button>)}
          </> : <p>当前范围没有可确认的跨模块传值，请选择文件查看语句数据流。</p>}</>}
      </>)}
      </>}
    </div>
  </section>;
}
