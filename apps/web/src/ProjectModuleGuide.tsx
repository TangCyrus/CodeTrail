import { useEffect, useState } from "react";
import type { ExplorerNode, GuideSource, ProjectGuide } from "@codetrail/shared";
import { api, messageOf, snapshotPath } from "./api.js";
import type { SourceTarget } from "./Inspector.js";
import { Icon, InlineError } from "./ui.js";
import "./project-module-guide.css";

const location = (source: GuideSource) => source.line === undefined ? source.path : `${source.path}:${source.line}`;
const sourceTarget = (source: GuideSource): SourceTarget => ({
  fileId: source.fileId,
  ...(source.evidenceId ? { evidence: source.evidenceId } : source.line !== undefined ? { line: source.line } : {}),
});

export function ProjectModuleGuide({ snapshotId, onNavigate, onSource, onReading }: {
  snapshotId: string; onNavigate: (node: ExplorerNode) => void; onSource: (target: SourceTarget) => void; onReading: () => void;
}) {
  const [guide, setGuide] = useState<ProjectGuide | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void api<ProjectGuide>(snapshotPath(snapshotId, "/project-guide"), { signal: controller.signal, timeoutMs: 8_000 })
      .then(result => {
        if (controller.signal.aborted) return;
        if (result.snapshotId !== snapshotId) throw new Error("关键模块导览与当前快照不匹配，请重试。");
        setGuide(result);
      })
      .catch(failure => { if (!controller.signal.aborted) setError(messageOf(failure)); });
    return () => controller.abort();
  }, [snapshotId, retry]);

  const first = guide?.firstRead;
  return <section className="project-module-guide" aria-label="关键模块导览">
    <header className="project-guide-heading">
      <h2>关键模块导览</h2>
      {first && <button className="graph-start-node" onClick={() => onNavigate(first)} title={first.path}>
        <span><small>建议先读</small><strong>{first.name}</strong></span><Icon name="arrow" size={13}/>
      </button>}
      <button className="graph-guide-link" onClick={onReading}>完整导览<Icon name="chevron" size={13}/></button>
    </header>
    {error ? <InlineError message={error} retry={() => setRetry(value => value + 1)}/>
      : !guide ? <p className="project-guide-notice" role="status">正在读取关键模块…</p>
      : !guide.modules.length ? <p className="project-guide-notice">当前快照缺少可据以推荐模块的入口或跨模块关系，可从目录开始阅读。</p>
      : <ul className="project-guide-modules">{guide.modules.map(({ module, reasons, representative }) =>
        <li key={module.id}>
          <button className="project-guide-module" onClick={() => onNavigate(module)} title={module.path} aria-label={`打开推荐模块 ${module.name}`}>
            <Icon name="folder" size={15}/><strong>{module.path === "." ? "项目根目录" : module.path}</strong><Icon name="chevron" size={12}/>
          </button>
          <div className="project-guide-reasons">{reasons.map(({ label, source }) => source
            ? <button key={label} title={`代表性依据 · ${location(source)}`} aria-label={`查看 ${module.name} 推荐理由「${label}」的代表性依据`} onClick={() => onSource(sourceTarget(source))}>{label}</button>
            : <span key={label}>{label}</span>)}</div>
          {representative && <button className="project-guide-source" onClick={() => onSource(sourceTarget(representative))}
            title={location(representative)} aria-label={`打开代表源码 ${location(representative)}`}>
            <Icon name="file" size={13}/><span>{location(representative)}</span>
          </button>}
        </li>
      )}</ul>}
  </section>;
}
