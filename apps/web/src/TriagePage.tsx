import { useEffect, useRef, useState, type FormEvent } from "react";
import { TRIAGE_SYMPTOM_LIMIT, type ExplorerNode, type InvestigationPlan, type ProjectGuide, type TriageLocation, type TriageReport } from "@codetrail/shared";
import { api, messageOf, snapshotPath } from "./api.js";
import type { SourceTarget } from "./Inspector.js";
import { Icon, InlineError } from "./ui.js";
import { OriginPanel } from "./TraceTools.js";
import { useReport } from "./use-snapshot-report.js";
import "./triage.css";

function SourceLink({ location, onSource }: { location: TriageLocation; onSource: (target: SourceTarget) => void }) {
  const text = `${location.path}${location.line === undefined ? "" : `:${location.line}`}`;
  return <button className="triage-source" title={text} onClick={() => onSource({
    fileId: location.fileId, ...(location.evidenceId ? { evidence: location.evidenceId } : {}),
    ...(location.line !== undefined ? { line: location.line, anchorLine: location.line } : {}),
  })}><Icon name="file" size={14}/><span>{text}</span><Icon name="arrow" size={13}/></button>;
}

const leadTitles = { "reported-location": "堆栈中的项目位置", "name-match": "同名候选位置", none: "未找到项目内位置" };
const severityLabels = { error: "错误", warning: "提示", info: "说明" };

const basis = { stack:"堆栈位置", dependency:"导入位置匹配", message:"提示原文命中", symbol:"名称匹配", symptom:"现象与代码名称匹配", unknown:"待补充信息" };

function ProjectClues({ guide, busy, onPick }: { guide: ProjectGuide; busy: boolean; onPick: (text: string) => void }) {
  const [choice, setChoice] = useState<"messages" | "symbols">("messages");
  const messages = (guide.triageMessages ?? []).map(m => ({ label: m.text, location: `${m.path}:${m.line}` }));
  const symbols = guide.modules.flatMap(({ representative: s }) => s?.symbol
    ? [{ label: s.symbol, location: `${s.path}${s.line ? ":" + s.line : ""}` }] : []);
  if (guide.firstRead && !symbols.some(s => s.label === guide.firstRead?.name)) {
    const n = guide.firstRead;
    symbols.unshift({ label: n.name, location: `${n.path}${n.range ? ":" + n.range.start.line : ""}` });
  }
  const showMessages = messages.length > 0 && (choice === "messages" || !symbols.length);
  const rows = showMessages ? messages : symbols;
  return <>
    {messages.length > 0 && symbols.length > 0 ? <div className="clue-kinds" role="group" aria-label="项目线索类型">
      <button aria-pressed={showMessages} onClick={() => setChoice("messages")}>源码提示</button>
      <button aria-pressed={!showMessages} onClick={() => setChoice("symbols")}>代表符号</button>
    </div> : rows.length > 0 && <p className="clue-kind">{showMessages ? "源码提示" : "代表符号"}</p>}
    {rows.length ? <ul className="clue-list">{rows.slice(0,3).map(row => <li key={row.location+row.label}>
      <button disabled={busy} onClick={() => onPick(row.label)} aria-label={`排查 ${row.label}`} title={row.label}>
        <span><strong>{row.label}</strong><small title={row.location}>{row.location}</small></span><Icon name="arrow" size={14}/>
      </button></li>)}</ul> : <p className="clue-kind">当前快照还没有可用线索，可以输入现象或堆栈开始排查。</p>}
  </>;
}

function Investigation({plan,snapshotId,onSource}:{plan:InvestigationPlan;snapshotId:string;onSource:(target:SourceTarget)=>void}) {
  const [index,setIndex]=useState(0);
  const candidate=plan.candidates[index];
  if(!candidate)return <div className="triage-empty"><h2>还没有能定位到源码的线索</h2><p>{plan.prompt}</p>
    {plan.messageScanLimited && <p>提示原文搜索已达到本次读取上限。</p>}</div>;
  return <section className="investigation" aria-label="排查路线">
    <header><h2>先查哪里</h2><span>{basis[plan.kind]}</span></header>
    {plan.candidates.length>1 && <label>排查入口 <select aria-label="排查入口" value={index} onChange={e=>setIndex(Number(e.target.value))}>
      {plan.candidates.map((c,i)=><option key={i} value={i}>{i+1}. {c.name} · {c.steps[0]?.location.path}:{c.steps[0]?.location.line}</option>)}
    </select></label>}
    <ol className="investigation-steps">{candidate.steps.map((s,i)=><li key={s.location.fileId+":"+i}>
      <div><h3>{s.title}</h3>{i===0 && <strong>{candidate.name}</strong>}</div>
      <SourceLink location={s.location} onSource={onSource}/>
      <p>{s.reason}</p><p className="investigation-check">{s.check}</p>
      {s.returnTarget && <OriginPanel key={s.location.fileId+s.location.line+s.returnTarget} snapshot={snapshotId}
        fileId={s.location.fileId} line={s.location.line} target={s.returnTarget} onSource={onSource}/>}
    </li>)}</ol>
    <p>以上是基于当前快照的排查顺序，根因需结合复现确认。{plan.hiddenCandidates>0 && `另有 ${plan.hiddenCandidates} 个候选，可补充关键词缩小范围。`}</p>
    {plan.messageScanLimited && <p>提示原文搜索达到本次读取上限，部分源码未检索。</p>}
  </section>;
}

export function TriagePage({ snapshotId, visible, onSource, onNavigate }: {
  snapshotId: string; visible: boolean; onSource: (target: SourceTarget) => void; onNavigate: (node: ExplorerNode) => void;
}) {
  const [symptom, setSymptom] = useState("");
  const [report, setReport] = useState<TriageReport | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const clues = useReport<ProjectGuide>(snapshotId, visible ? "/project-guide?triage=true" : null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setReport(null); setError(""); setBusy(false);
    return () => { request.current?.abort(); };
  }, [snapshotId]);

  const text = symptom.trim();
  const tooLong = text.length > TRIAGE_SYMPTOM_LIMIT;
  async function findLeads(input = text) {
    const query = input.trim();
    if (!query || query.length > TRIAGE_SYMPTOM_LIMIT || busy) return;
    setSymptom(query);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setReport(null); setError(""); setBusy(true);
    try {
      const result = await api<TriageReport>(snapshotPath(snapshotId, "/triage"), {
        method: "POST", body: JSON.stringify({ symptom: query }), signal: controller.signal, timeoutMs: 8_000,
      });
      if (controller.signal.aborted) return;
      if (result.snapshotId !== snapshotId) throw new Error("排查结果与当前快照不匹配，请重新定位。");
      setReport(result);
    } catch (failure) {
      if (!controller.signal.aborted) setError(messageOf(failure));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function submit(event: FormEvent) { event.preventDefault(); void findLeads(); }
  const current = report?.snapshotId === snapshotId ? report : null;
  useEffect(() => {
    if (current && visible) resultHeading.current?.focus({ preventScroll: true });
  }, [current, visible]);
  function editQuery() {
    setReport(null);
    requestAnimationFrame(() => editor.current?.focus());
  }
  const diagnosticsCount = current ? current.analysisDiagnostics.length + current.hiddenAnalysisDiagnostics : 0;
  return <section className="triage-page" hidden={!visible} aria-label="问题排查工作区">
    {!current && <div className="triage-start">
      <form className="triage-form" onSubmit={submit} aria-busy={busy}>
        <label htmlFor="triage-symptom">遇到了什么问题？</label>
        <p className="triage-guidance">描述触发操作和异常表现，或粘贴报错堆栈，查找对应的源码位置。</p>
        <div className="triage-composer">
          <textarea id="triage-symptom" ref={editor} rows={4} value={symptom}
            placeholder="执行了什么操作？预期和实际结果有什么不同？"
            aria-invalid={tooLong} aria-describedby="triage-input-status" onChange={event => {
              request.current?.abort(); setBusy(false); setReport(null); setError(""); setSymptom(event.target.value);
            }} onKeyDown={event => {
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
            }}/>
          <div className="triage-actions">
            <span id="triage-input-status" className={tooLong ? "is-invalid" : ""}>{tooLong ? `超出 ${(text.length - TRIAGE_SYMPTOM_LIMIT).toLocaleString()} 字` :
              text.length >= 5000 ? `${text.length.toLocaleString()} / 6,000` : <><kbd>Ctrl</kbd> + <kbd>Enter</kbd></>}</span>
            <button type="submit" className="triage-submit" disabled={!text || tooLong || busy}>{busy ? "正在排查…" : "开始排查"}<Icon name="arrow" size={15}/></button>
          </div>
        </div>
        {error && <InlineError message={error} retry={() => void findLeads()}/>}
      </form>
      <aside className="triage-clues" aria-labelledby="project-clues-title">
        <h2 id="project-clues-title"><Icon name="code" size={16}/>从项目线索开始</h2>
        {clues.notice}
        {clues.data && <ProjectClues guide={clues.data} busy={busy} onPick={input => void findLeads(input)}/>}
      </aside>
    </div>}
    {current && <div className="triage-results">
      <div className="triage-query">
        <Icon name="search" size={17}/><div><h2 ref={resultHeading} tabIndex={-1}>当前问题</h2><p title={symptom}>{symptom}</p></div>
        <button className="triage-edit" onClick={editQuery}>编辑问题</button>
      </div>
      {current.investigation && <Investigation plan={current.investigation} snapshotId={snapshotId} onSource={onSource}/>}
      {current.stack.ignored > 0 && <p>有 {current.stack.ignored} 个堆栈位置无法映射到当前快照。</p>}
      {(!current.investigation || current.leads.locations.length>0) && <details open={!current.investigation} className="triage-diagnostics"><summary>{leadTitles[current.leads.kind]}</summary>
      <ol className="triage-locations">{current.leads.locations.map(item => <li key={item.node?.id ? `${item.node.id}:${item.line ?? ""}` : `${item.fileId}:${item.line ?? ""}`}>
        <div>{item.node && <strong>{item.node.name}</strong>}<SourceLink location={item} onSource={onSource}/></div>
        {item.node && <button className="text-action" onClick={() => onNavigate(item.node!)}>查看上下游<Icon name="chevron" size={13}/></button>}
      </li>)}</ol>
      {current.leads.hiddenLocations > 0 && <p>另有 {current.leads.hiddenLocations} 个候选位置，可添加更准确的符号或堆栈缩小范围。</p>}
      <h3>建议核实顺序</h3>
      <ol className="triage-steps">{current.nextSteps.map(step => <li key={step}>{step}</li>)}</ol>
      </details>}
      <details className="triage-diagnostics">
        <summary>当前快照的分析诊断 · {diagnosticsCount}</summary>
        {diagnosticsCount > 0 ? <ul>{current.analysisDiagnostics.map((diagnostic, index) => <li key={index}>
          <strong>{severityLabels[diagnostic.severity]} · {diagnostic.code}</strong><p>{diagnostic.message}</p>
          {diagnostic.location ? <SourceLink location={diagnostic.location} onSource={onSource}/> : diagnostic.path && <small>{diagnostic.path}</small>}
        </li>)}</ul> : <p>当前快照没有错误或警告级别的分析诊断。</p>}
        {current.hiddenAnalysisDiagnostics > 0 && <p>其余 {current.hiddenAnalysisDiagnostics} 条可在「分析范围与诊断」中查看。</p>}
      </details>
    </div>}
  </section>;
}
