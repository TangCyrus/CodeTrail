import { useEffect, useMemo, useState } from "react";
import type { ConnectionPath, ExplorerGraph, ExplorerNode, OriginStep, SearchResults, ValueOrigin } from "@codetrail/shared";
import { GraphView } from "./GraphView.js";
import { api, messageOf, snapshotPath } from "./api.js";
import { useReport } from "./use-snapshot-report.js";
import type { SourceTarget } from "./Inspector.js";
import { InlineError, relationLabel } from "./ui.js";

type OpenSource = (target:SourceTarget)=>void;
function OriginBranch({ step,onSource }:{step:OriginStep;onSource:OpenSource}) {
  const loc=step.location;
  return <li><strong>{step.text}</strong> <button className="text-action" title={loc.path}
    onClick={()=>onSource({fileId:loc.fileId,line:loc.line})}>{loc.path}:{loc.line}</button>
    {step.boundary && <p>{step.boundary}</p>}
    {step.inputs.length>0 && <ul>{step.inputs.map((child,i)=><OriginBranch key={i} step={child} onSource={onSource}/>)}</ul>}
  </li>;
}
export function OriginPanel({snapshot,fileId,target,line,onSource}:{snapshot:string;fileId:string;target:string;line:number;onSource:OpenSource}) {
  const [open,setOpen]=useState(false);
  const query=new URLSearchParams({line:String(line),target});
  const {data,notice}=useReport<ValueOrigin>(snapshot,open?`/value-origin/${encodeURIComponent(fileId)}?${query}`:null);
  return <section className="trace-origin"><button className="refresh-button" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"收起值来源":"追踪这个值从哪里来"}</button>
    {open && <>{notice}{data && <><p>从当前写入或返回语句向上阅读。不同调用现场代表可能的输入。</p>
      <ul className="origin-tree"><OriginBranch step={data.root} onSource={onSource}/></ul>
      {data.limited && <p role="status">本次追踪达到范围或资源上限。</p>}</>}</>}
  </section>;
}
function Endpoint({label,snapshot,value,onChange}:{label:string;snapshot:string;value:ExplorerNode|null;onChange:(node:ExplorerNode|null)=>void}){
  const [term,setTerm]=useState(""),[result,setResult]=useState<SearchResults|null>(null),[error,setError]=useState("");
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    setResult(null);setError("");
    if(value||!term.trim())return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      void api<SearchResults>(snapshotPath(snapshot,`/search?q=${encodeURIComponent(term.trim())}&limit=40`),{signal:controller.signal,timeoutMs:8000})
        .then(r=>{if(!controller.signal.aborted)setResult(r);}).catch(e=>{if(!controller.signal.aborted)setError(messageOf(e));});
    },150);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[term,snapshot,value,retry]);
  const candidates=result?.results.filter(n=>n.kind!=="module");
  return <div className="trace-endpoint"><h3>{label}</h3>
    {value?<button className="endpoint-choice" title="重新选择" onClick={()=>{setTerm(value.name);onChange(null);}}><strong>{value.name}</strong> {value.path} ×</button>
      : <><input aria-label={`搜索${label}`} placeholder="搜索文件或符号" maxLength={200} value={term} onChange={e=>setTerm(e.target.value)}/>
      {error?<InlineError message={error} retry={()=>setRetry(v=>v+1)}/>:term.trim() && <ul>{!candidates?<li>正在搜索…</li>:!candidates.length?<li>未找到匹配位置</li>:candidates.map(n=><li key={n.id}>
        <button onClick={()=>onChange(n)}><strong>{n.name}</strong> · {n.path}{n.range && `:${n.range.start.line}`}</button></li>)}</ul>}</>}
  </div>;
}
export function ConnectionFinder({snapshot,onSource}:{snapshot:string;onSource:OpenSource}){
  const [from,setFrom]=useState<ExplorerNode|null>(null),[to,setTo]=useState<ExplorerNode|null>(null),[refs,setRefs]=useState(false);
  const q=from&&to?new URLSearchParams({from:from.id,to:to.id,references:String(refs)}):null;
  const {data,notice}=useReport<ConnectionPath>(snapshot,q?`/connection?${q}`:null);
  const graph=useMemo<ExplorerGraph|null>(() => {
    if(!data?.found || !data.steps.length || data.steps.length>30) return null;
    const nodes=[data.from,...data.steps.map(s=>s.to)];
    return {title:"两点路径",scope:"symbol",breadcrumbs:[],nodes,totalNodes:nodes.length,hiddenNodes:0,truncated:false,
      edges:data.steps.map((s,i)=>({id:String(i),from:s.from.id,to:s.to.id,kind:s.kind,origin:"static",count:1,evidenceIds:[s.source.evidenceId!]}))};
  },[data]);
  const openNode=(n:ExplorerNode)=>{if(n.fileId)onSource(n.kind==="file"?{fileId:n.fileId}:{fileId:n.fileId,symbol:n.id});};
  return <section className="connection-finder"><h2>查找两点之间的路径</h2>
    <p>按调用、组件使用和文件导入的方向查找一条最短路径。选中一般引用可扩大范围。</p>
    <div className="endpoint-grid"><Endpoint label="起点" snapshot={snapshot} value={from} onChange={setFrom}/><Endpoint label="终点" snapshot={snapshot} value={to} onChange={setTo}/></div>
    <div className="structure-controls"><button className="text-action" disabled={!from||!to} onClick={()=>{setFrom(to);setTo(from);}}>交换起终点</button>
      <label><input type="checkbox" checked={refs} onChange={e=>setRefs(e.target.checked)}/>包含一般引用</label></div>
    {notice}{data && (data.found?<><h3>已连接 · {data.steps.length} 跳</h3>
      {graph && <div className="connection-map"><GraphView graph={graph} selected={null} onSelect={openNode} onNavigate={openNode}
        onEdge={edge=>{const s=data.steps[Number(edge.id)]!.source;onSource({fileId:s.fileId,evidence:s.evidenceId!});}}/></div>}
      {data.steps.length===0?<p>起点与终点是同一位置。</p>:<ol className="connection-steps">{data.steps.map(step=><li key={step.source.evidenceId+step.to.id}>
        <strong>{step.from.name}</strong> → {relationLabel(step.kind)} → <strong>{step.to.name}</strong>
        <button className="text-action" onClick={()=>onSource({fileId:step.source.fileId,evidence:step.source.evidenceId!})}>{step.source.path}:{step.source.line}</button>
      </li>)}</ol>}</>:<p>{data.limited?"搜索达到边数预算，尚未找到路径。":"当前快照在所选方向与关系范围内没有已解析路径。"} 动态回调或跨进程交互需要另行核实。</p>)}
  </section>;
}
