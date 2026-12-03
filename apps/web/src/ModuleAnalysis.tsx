import { useEffect, useState } from "react";
import type { ExplorerNode, ModuleAnalysis as ModuleAnalysisData, ModuleAnalysisLink } from "@codetrail/shared";
import { api, messageOf, snapshotPath } from "./api.js";
import { ExplanationPanel } from "./ExplanationPanel.js";
import type { SourceTarget } from "./Inspector.js";
import { Icon, InlineError } from "./ui.js";
import "./module-responsibility.css";

type ReadingSource = ModuleAnalysisData["sources"][number];
const displayPath = (path: string) => path === "." ? "项目根目录" : path;

function SourceLink({ source, onSource }: { source: ReadingSource; onSource: (target: SourceTarget) => void }) {
  const location = `${source.path}${source.line === undefined ? "" : `:${source.line}`}`;
  return <button className="module-source-link" title={location} onClick={() => onSource({
    fileId: source.fileId,
    ...(source.evidenceId ? { evidence: source.evidenceId } : source.line !== undefined ? { line: source.line } : {}),
  })}>
    <Icon name="file" size={14}/>
    <span>{source.symbol ? <><strong>{source.symbol}</strong> <small>{location}</small></> : location}</span>
    <Icon name="arrow" size={13}/>
  </button>;
}

function ModuleResponsibility({ responsibility, onSource }: {
  responsibility: NonNullable<ModuleAnalysisData["responsibility"]>;
  onSource: (target: SourceTarget) => void;
}) {
  return <section className="module-responsibility" aria-label="模块职责">
    <h3>模块职责</h3>
    <div>
      <p><span className="module-responsibility-basis">{responsibility.basis === "source" ? "源码说明" : "结构线索"}</span>{responsibility.text}</p>
      {responsibility.evidence.length > 0 && <ul className="module-responsibility-evidence" aria-label="模块职责的源码依据">
        {responsibility.evidence.map(proof => {
          const location = `${proof.path}:${proof.line}`;
          const filename = proof.path.split("/").at(-1);
          return <li key={proof.evidenceId ?? location}>
            <button title={location} aria-label={`查看模块职责的源码依据 ${location}`}
              onClick={() => onSource({
                fileId: proof.fileId,
                ...(proof.evidenceId ? { evidence: proof.evidenceId } : { line: proof.line }),
              })}>
              <Icon name="code" size={13}/><span>{filename}:{proof.line}</span>
            </button>
          </li>;
        })}
      </ul>}
    </div>
  </section>;
}

function ModuleLinks({ title, links, count, onModule, onSource }: {
  title: string; links: ModuleAnalysisLink[]; count: number;
  onModule: (id: string) => void; onSource: (target: SourceTarget) => void;
}) {
  return <section>
    <h3>{title} <span>{count}</span></h3>
    {links.length ? <ul>{links.map(link => <li className="module-dependency" key={link.moduleId}>
      <button className="module-dependency-name" onClick={() => onModule(link.moduleId)} title={link.path}>
        <strong>{displayPath(link.path)}</strong><small>{link.sites} 处关系</small>
      </button>
      <button className="text-action" aria-label={`查看与 ${displayPath(link.path)} 关联的源码依据`}
        onClick={() => onSource({ fileId: link.fileId, evidence: link.evidenceId })}>证据<Icon name="arrow" size={13}/></button>
    </li>)}</ul> : <p>当前快照未发现此方向的静态关联。</p>}
    {count > links.length && <p>显示前 {links.length} 个模块，其余可在架构图谱中探索。</p>}
  </section>;
}

export function ModuleAnalysis({ snapshotId, module, stale, onSource, onModule }: {
  snapshotId: string; module: ExplorerNode; stale: boolean;
  onSource: (target: SourceTarget) => void; onModule: (id: string) => void;
}) {
  const [analysis, setAnalysis] = useState<ModuleAnalysisData | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [explain, setExplain] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void api<ModuleAnalysisData>(snapshotPath(snapshotId, `/modules/${encodeURIComponent(module.id)}/analysis`), {
      signal: controller.signal, timeoutMs: 8_000,
    }).then(result => {
      if (controller.signal.aborted) return;
      if (result.snapshotId !== snapshotId || result.moduleId !== module.id) throw new Error("模块分析与当前快照不匹配，请重试。");
      setAnalysis(result);
    }).catch(failure => { if (!controller.signal.aborted) setError(messageOf(failure)); });
    return () => controller.abort();
  }, [snapshotId, module.id, retry]);

  const relation = analysis?.internalRelation;
  const responsibility = analysis?.responsibility;
  const first = analysis?.sources[0];
  const clue = analysis?.kind === "tests" ? "此目录分组包含测试文件。"
    : analysis?.kind === "examples" ? "此分组位于示例目录下。"
    : analysis?.entryCandidate ? "识别到入口候选，可从推荐源码入手。"
    : analysis?.incomingModuleCount ? `有 ${analysis.incomingModuleCount} 个模块静态依赖这里。`
    : analysis?.outgoingModuleCount ? `这里静态依赖 ${analysis.outgoingModuleCount} 个模块。`
    : "当前快照没有足够的调用线索，可从代表源码入手。";
  const relationText = relation ? `${relation.from} ${relation.kind === "CALLS" ? "调用" : "使用组件"} ${relation.to}` : "";

  return <section className="module-analysis" aria-labelledby="module-analysis-title">
    <header className="module-analysis-heading">
      <h2 id="module-analysis-title">模块分析</h2>
      <span>{module.fileCount} 个文件 · {module.symbolCount} 个符号</span>
      {analysis && <button className="module-analysis-toggle" aria-expanded={expanded} aria-controls="module-analysis-details"
        onClick={() => setExpanded(!expanded)}>{expanded ? "收起详情" : "查看详情"}<Icon name="chevron" size={13}/></button>}
    </header>
    {error && <InlineError message={error} retry={() => setRetry(value => value + 1)}/>}
    {!error && !analysis && <p className="module-analysis-loading" role="status">正在读取模块线索…</p>}
    {analysis && <>
      {responsibility && <ModuleResponsibility responsibility={responsibility} onSource={onSource}/>}
      <div className="module-analysis-summary">
        {(relation || !responsibility) && <div><span>{responsibility ? "内部关系" : "职责线索"}</span>{relation
          ? <button className="module-relation" aria-label={`查看 ${relationText} 的源码依据`} title={relationText}
              onClick={() => onSource({ fileId: relation.fileId, evidence: relation.evidenceId })}>{relationText}<Icon name="arrow" size={13}/></button>
          : <p>{clue}</p>}</div>}
        {first && <div><span>建议先读</span><SourceLink source={first} onSource={onSource}/></div>}
      </div>
      <div id="module-analysis-details" className="module-analysis-details" hidden={!expanded}>
        <div className="module-analysis-columns">
          <section><h3>代表源码</h3>
            <p>{analysis.entryCandidate ? "含入口候选。 " : ""}已索引 {analysis.exportedCallables} 个导出的函数、方法或类。</p>
            <ul>{analysis.sources.map((source, index) => <li key={source.evidenceId ?? `${source.fileId}:${index}`}><SourceLink source={source} onSource={onSource}/></li>)}</ul>
          </section>
          <ModuleLinks title="谁依赖它" links={analysis.usedBy} count={analysis.incomingModuleCount} onModule={onModule} onSource={onSource}/>
          <ModuleLinks title="它依赖谁" links={analysis.dependsOn} count={analysis.outgoingModuleCount} onModule={onModule} onSource={onSource}/>
        </div>
        <p className="module-scope-note">模块按目录分组。静态调用和导入提供职责线索，具体业务用途还需结合源码核实。</p>
        <details className="module-explanation" onToggle={event => setExplain(event.currentTarget.open)}>
          <summary>解释模块职责</summary>
          {explain && expanded && <ExplanationPanel snapshotId={snapshotId} node={module} stale={stale}
            onEvidence={proof => onSource({ fileId: proof.fileId, evidence: proof.id })}/>}
        </details>
      </div>
    </>}
  </section>;
}
