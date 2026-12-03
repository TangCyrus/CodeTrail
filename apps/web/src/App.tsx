import { useCallback, useEffect, useRef, useState } from "react";
import type { AnalysisJob, EvidenceDetail, ExplorerEdge, ExplorerGraph, ExplorerNode, ProjectOverview, SearchResults, SessionInfo } from "@codetrail/shared";
import { api, ignoredAbort, messageOf, sessionToken, snapshotPath, watchAnalysis } from "./api.js";
import { CallPathView } from "./CallPathView.js";
import { GraphView } from "./GraphView.js";
import { Inspector, type SourceTarget } from "./Inspector.js";
import { ReadingGuide } from "./ReadingGuide.js";
import { ImpactPage } from "./ImpactPage.js";
import { TriagePage } from "./TriagePage.js";
import { StructurePage } from "./StructurePage.js";
import { ModuleAnalysis } from "./ModuleAnalysis.js";
import { ProjectModuleGuide } from "./ProjectModuleGuide.js";
import { ComparisonSource } from "./ComparisonSource.js";
import type { ComparisonSourceTarget } from "@codetrail/shared";
import { BrandMark, Icon, InlineError, kindLabel, LoadingRows, NodeGlyph } from "./ui.js";

const sectionTitles = { reading: "阅读导览", impact: "改动影响", triage: "问题排查", structure: "项目结构分析" } as const;
type Section = "architecture" | keyof typeof sectionTitles;

const phaseLabel: Record<string, string> = { queued: "准备分析", scanning: "扫描文件", compiling: "解析符号", extracting: "提取引用关系", verifying: "核实输入版本", saving: "保存源码快照" };
const shortTime = (value: string): string => new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(value));

function ModuleDirectory({ modules, selected, onOpen }: {
  modules: ExplorerNode[]; selected: string | undefined; onOpen: (module: ExplorerNode) => void;
}) {
  return <nav className="map-directory" aria-label="项目地图模块">
    <div className="map-directory-title"><h2>模块目录</h2><span>{modules.length}</span></div>
    <div className="map-module-links">
      {modules.map(module => <button key={module.id} onClick={() => onOpen(module)}
        aria-current={selected === module.id ? "location" : undefined} title={module.path}>
        <Icon name="folder" size={16}/>
        <span><strong>{module.name}</strong><small>{module.fileCount ?? 0} 个文件</small></span>
        <Icon name="chevron" size={13}/>
      </button>)}
      {!modules.length && <p>当前快照没有可浏览的模块。</p>}
    </div>
  </nav>;
}

export default function App() {
  const [section, setSection] = useState<Section>(() => new URLSearchParams(window.location.search).get("view") === "triage" ? "triage" : "architecture");
  const [visitedReading, setVisitedReading] = useState<string>();
  const [readingRevision, setReadingRevision] = useState(0);
  const [comparisonTarget, setComparisonTarget] = useState<ComparisonSourceTarget | null>(null);
  const [comparisonStatus, setComparisonStatus] = useState<{ id: string; stale: boolean } | null>(null);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [overview, setOverview] = useState<ProjectOverview | null>(null);
  const [job, setJob] = useState<AnalysisJob | null>(null);
  const [booting, setBooting] = useState(true);
  const [error, setError] = useState("");
  const [streamError, setStreamError] = useState("");
  const [history, setHistory] = useState<(string | null)[]>([null]);
  const focus = history.at(-1) ?? null;
  const [selected, setSelected] = useState<ExplorerNode | null>(null);
  const [target, setTarget] = useState<SourceTarget | null>(null);
  const [activeEdge, setActiveEdge] = useState<ExplorerEdge | null>(null);
  const [diagnosticMode, setDiagnosticMode] = useState(false);
  const [loadedGraph, setLoadedGraph] = useState<{ snapshotId: string; focus: string | null; data: ExplorerGraph } | null>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [graphError, setGraphError] = useState("");
  const [graphRetry, setGraphRetry] = useState(0);
  const [view, setView] = useState<"graph" | "list">(() => window.matchMedia("(max-width: 640px)").matches ? "list" : "graph");
  const [traceMode, setTraceMode] = useState(false);
  const [includeTypes, setIncludeTypes] = useState(false);
  const [includeReferences, setIncludeReferences] = useState(false);
  const [includeCandidates, setIncludeCandidates] = useState(true);
  const [depth, setDepth] = useState(1);
  const [expandedModules, setExpandedModules] = useState<Set<string>>(new Set());
  const [navOpen, setNavOpen] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [sourceCollapsed, setSourceCollapsed] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchResults | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchBox = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const navToggle = useRef<HTMLButtonElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const sourceToggle = useRef<HTMLButtonElement>(null);
  const pageTitle = useRef<HTMLHeadingElement>(null);
  const overviewRequest = useRef(0);
  const snapshotId = overview?.snapshotId;
  const graph = loadedGraph && loadedGraph.snapshotId === snapshotId && loadedGraph.focus === focus ? loadedGraph.data : null;
  const running = job?.status === "running";
  useEffect(() => { if (section === "reading") setVisitedReading(snapshotId); }, [section, snapshotId]);
  const pathRoot = graph?.scope === "symbol" ? graph.nodes.find(node => node.id === focus) : undefined;
  const tracing = traceMode && !!pathRoot;
  useEffect(() => setTraceMode(false), [snapshotId, section, focus]);

  const loadSnapshot = useCallback(async (id: string) => {
    const request = ++overviewRequest.current;
    try {
      const result = await api<ProjectOverview>(snapshotPath(id, "/overview"), { timeoutMs: 8_000 });
      if (request !== overviewRequest.current) return;
      setOverview(result); setHistory([null]); setActiveEdge(null); setDiagnosticMode(false); setError("");
      // Identical source can produce the same snapshot ID after refresh. Re-request its graph explicitly.
      setGraphRetry(old => old + 1);
      const initial = result.files.find((file) => /(?:^|\/)(?:entry|main|index|__main__)\.(?:[jt]sx?|py)$/.test(file.path)) ?? result.files[0] ?? null;
      setSelected(initial); setTarget(initial ? { fileId: initial.id } : null); setSourceOpen(false);
      setExpandedModules(new Set(initial ? [initial.moduleId] : []));
    } catch (failure) { if (request === overviewRequest.current) setError(messageOf(failure)); }
  }, []);

  const bootstrap = useCallback(async () => {
    setError(""); setBooting(true);
    try {
      const info = await api<SessionInfo>("/session", { timeoutMs: 8_000 });
      setSession(info);
      if (info.latestSnapshotId) await loadSnapshot(info.latestSnapshotId);
      if (info.job) setJob(info.job);
      else if (!info.latestSnapshotId) setJob(await api<AnalysisJob>("/analyses", { method: "POST", body: "{}" }));
    } catch (failure) { setError(messageOf(failure)); }
    finally { setBooting(false); }
  }, [loadSnapshot]);
  useEffect(() => { if (sessionToken) void bootstrap(); else setBooting(false); }, [bootstrap]);

  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 640px)");
    const adapt = () => { if (mobile.matches) setView("list"); };
    mobile.addEventListener("change", adapt);
    return () => mobile.removeEventListener("change", adapt);
  }, []);

  useEffect(() => {
    if (!job || job.status !== "running") return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let completed = false;
    const update = (next: AnalysisJob) => {
      if (controller.signal.aborted) return;
      completed = next.status !== "running";
      setJob(next); setStreamError("");
      if (next.status === "completed" && next.snapshotId) void loadSnapshot(next.snapshotId);
    };
    const poll = async () => {
      if (completed || controller.signal.aborted) return;
      try {
        const next = await api<AnalysisJob>(`/analyses/${job.id}`, { signal: controller.signal, timeoutMs: 8_000 });
        update(next);
        if (next.status === "running") timer = setTimeout(() => { void poll(); }, 1000);
      } catch (failure) {
        if (!ignoredAbort(failure)) { setStreamError(messageOf(failure)); timer = setTimeout(() => { void poll(); }, 3000); }
      }
    };
    void watchAnalysis(job.id, controller.signal, update).then(() => { void poll(); }).catch((failure: unknown) => {
      if (!ignoredAbort(failure) && !controller.signal.aborted && !completed) { setStreamError("进度连接暂时中断，正在重新获取状态。"); void poll(); }
    });
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [job?.id, job?.status, loadSnapshot]);

  useEffect(() => {
    if (!snapshotId) return;
    const controller = new AbortController();
    setGraphLoading(true); setGraphError("");
    const params = new URLSearchParams({ includeTypes: String(includeTypes), includeReferences: String(includeReferences), includeCandidates: String(includeCandidates), depth: String(depth) });
    if (focus) params.set("focus", focus);
    void api<ExplorerGraph>(snapshotPath(snapshotId, `/graph?${params}`), { signal: controller.signal, timeoutMs: 8_000 })
      .then((result) => { if (!controller.signal.aborted) { setLoadedGraph({ snapshotId, focus, data: result }); setGraphLoading(false); } })
      .catch((failure: unknown) => { if (!controller.signal.aborted && !ignoredAbort(failure)) { setGraphError(messageOf(failure)); setGraphLoading(false); } });
    return () => controller.abort();
  }, [snapshotId, focus, includeTypes, includeReferences, includeCandidates, depth, graphRetry]);

  useEffect(() => {
    if (!snapshotId) return;
    let valid = true;
    const timer = setInterval(() => {
      if (document.hidden || running) return;
      void api<{ stale: boolean }>(snapshotPath(snapshotId, "/status")).then((result) => {
        if (valid) setOverview((old) => old?.snapshotId === snapshotId ? { ...old, stale: result.stale } : old);
      }).catch(() => { /* The next explicit action presents connection failures without interrupting reading. */ });
    }, 8000);
    return () => { valid = false; clearInterval(timer); };
  }, [snapshotId, running]);

  useEffect(() => {
    setSearch(null); setSearchError(""); setSearchIndex(0);
    if (!query.trim() || !snapshotId) { setSearchLoading(false); return; }
    const controller = new AbortController();
    setSearchLoading(true);
    const timer = setTimeout(() => {
      void api<SearchResults>(snapshotPath(snapshotId, `/search?q=${encodeURIComponent(query.trim())}`), { signal: controller.signal })
        .then((result) => { setSearch(result); setSearchLoading(false); })
        .catch((failure: unknown) => { if (!ignoredAbort(failure)) { setSearchError(messageOf(failure)); setSearchLoading(false); } });
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, snapshotId]);

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setNavOpen(false);
        searchRef.current?.focus();
        setSearchOpen(true);
      }
      if (event.key !== "Escape") return;
      if (searchBox.current?.contains(document.activeElement)) {
        setSearchOpen(false);
        searchRef.current?.blur();
      } else if (navOpen) setNavOpen(false);
      else if (sourceOpen && window.matchMedia("(max-width: 1100px)").matches) setSourceOpen(false);
    };
    const outside = (event: PointerEvent) => { if (!searchBox.current?.contains(event.target as Node)) setSearchOpen(false); };
    window.addEventListener("keydown", keyboard); window.addEventListener("pointerdown", outside);
    return () => { window.removeEventListener("keydown", keyboard); window.removeEventListener("pointerdown", outside); };
  }, [navOpen, sourceOpen]);

  useEffect(() => {
    if (!navOpen) return;
    navRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const buttons = [...(navRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      const first = buttons[0]; const last = buttons.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", trap);
    return () => {
      document.removeEventListener("keydown", trap);
      if (navRef.current?.contains(document.activeElement)) navToggle.current?.focus();
    };
  }, [navOpen]);

  useEffect(() => {
    if (!sourceOpen || !window.matchMedia("(max-width: 1100px)").matches) return;
    const panel = inspectorRef.current;
    const previous = document.activeElement as HTMLElement | null;
    panel?.querySelector<HTMLButtonElement>(".panel-close")?.focus({ preventScroll: true });
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const controls = [...(panel?.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex='0']") ?? [])]
        .filter((element) => getComputedStyle(element).visibility !== "hidden" && element.getClientRects().length > 0);
      const first = controls[0]; const last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", trap);
    return () => {
      document.removeEventListener("keydown", trap);
      if (!panel?.contains(document.activeElement) && document.activeElement !== document.body) return;
      if (previous && getComputedStyle(previous).visibility !== "hidden" && previous.getClientRects().length) previous.focus();
      else sourceToggle.current?.focus();
    };
  }, [sourceOpen]);

  async function refresh() {
    setError(""); setStreamError("");
    try { setJob(await api<AnalysisJob>("/analyses", { method: "POST", body: "{}", timeoutMs: 8_000 })); }
    catch (failure) { setError(messageOf(failure)); }
  }
  function openSource() { setSourceCollapsed(false); setSourceOpen(true); }
  function closeSource() {
    setSourceOpen(false);
    if (window.matchMedia("(min-width: 1101px)").matches) {
      setSourceCollapsed(true);
      requestAnimationFrame(() => sourceToggle.current?.focus());
    }
  }
  function select(node: ExplorerNode, revealInspector = true) {
    setSelected(node); setActiveEdge(null); setDiagnosticMode(false);
    setTarget(node.fileId ? { fileId: node.fileId, ...(node.kind !== "file" ? { symbol: node.id } : {}) } : null);
    if (revealInspector) openSource();
    else setSourceOpen(false);
  }
  function navigate(node: ExplorerNode, revealInspector = true) {
    setSection("architecture");
    setHistory((current) => current.at(-1) === node.id ? current : [...current, node.id]);
    setExpandedModules((current) => new Set([...current, node.moduleId]));
    setDepth(1); select(node, revealInspector); setSearchOpen(false); setNavOpen(false); searchRef.current?.blur();
  }
  function navigateFromGraph(node: ExplorerNode, moveFocus = false) {
    navigate(node, false);
    if (moveFocus) requestAnimationFrame(() => pageTitle.current?.focus({ preventScroll: true }));
  }
  function showSection(next: keyof typeof sectionTitles) { setSection(next); setNavOpen(false); setSourceOpen(false); }
  function showReading() { showSection("reading"); }
  function goTo(id: string | null) {
    setSection("architecture");
    setHistory((current) => current.at(-1) === id ? current : [...current, id]); setDepth(1); setActiveEdge(null); setDiagnosticMode(false); setNavOpen(false);
    if (id === null) setSourceOpen(false);
  }
  function showCapturedSource(next: SourceTarget) {
    const file = overview?.files.find((item) => item.id === next.fileId);
    if (!file) return;
    setSelected(file); setActiveEdge(null); setDiagnosticMode(false); setTarget(next); openSource();
  }
  function showEvidence(proof: EvidenceDetail) { showCapturedSource({ fileId: proof.fileId, evidence: proof.id }); }
  function inspectEdge(edge: ExplorerEdge) { setActiveEdge(edge); setDiagnosticMode(false); openSource(); }
  function diagnostics() { setSection("architecture"); setNavOpen(false); setDiagnosticMode(true); setActiveEdge(null); openSource(); }
  const inspectorHidden = sourceCollapsed || (section === "triage" && !sourceOpen);
  const noSession = !sessionToken;
  const currentTitle = section !== "architecture" ? sectionTitles[section] : !focus ? "项目架构" : graph?.title ?? (selected?.id === focus ? selected.name : "代码图谱");
  const architectureHome = section === "architecture" && !focus;
  const focusedModule = overview?.modules.find(module => module.id === focus);
  const graphSelection = view === "graph" && graph?.nodes.find(node => node.id === selected?.id);
  const breadcrumbs = section !== "architecture" ? [{ id: null, label: "架构概览", kind: "overview" }, { id: section, label: sectionTitles[section], kind: "section" }]
    : graph?.breadcrumbs ?? [{ id: null, label: "架构概览", kind: "overview" }];

  return <div className={`workbench ${navOpen ? "navigation-open" : ""} ${sourceOpen ? "source-open" : ""}`}>
    <header className="topbar"><button ref={navToggle} className="icon-button mobile-menu" onClick={() => setNavOpen(!navOpen)} aria-label="打开项目导航" aria-expanded={navOpen}><Icon name="menu"/></button><a className="brand" href="/" onClick={(event) => { event.preventDefault(); goTo(null); }}><BrandMark/><span>CodeTrail</span></a><div className="workspace-name compact-project-name" title={session?.rootDir}><Icon name="folder" size={15}/><span>{session?.projectName ?? "本地工作台"}</span></div>
      <div className="global-search" ref={searchBox}><Icon name="search"/><input ref={searchRef} type="search" aria-label="搜索文件或符号" placeholder="搜索文件、符号或路径" disabled={!overview} value={query} role="combobox" aria-expanded={searchOpen && !!query.trim()} aria-controls="search-results" aria-activedescendant={search?.results[searchIndex] ? `search-${searchIndex}` : undefined} onFocus={() => setSearchOpen(true)} onChange={(event) => { setQuery(event.target.value); setSearchOpen(true); }} onKeyDown={(event) => {
        if (event.key === "ArrowDown") { event.preventDefault(); setSearchIndex((value) => Math.min((search?.results.length ?? 1) - 1, value + 1)); }
        if (event.key === "ArrowUp") { event.preventDefault(); setSearchIndex((value) => Math.max(0, value - 1)); }
        if (event.key === "Enter" && search?.results[searchIndex]) { event.preventDefault(); navigate(search.results[searchIndex]!); }
      }}/><kbd>Ctrl K</kbd>
        {searchOpen && query.trim() && <div className="search-results" id="search-results" role="listbox" aria-label="搜索结果">{searchLoading ? <p role="status">正在搜索…</p> : searchError ? <InlineError message={searchError}/> : !search?.results.length ? <p>未找到“{query}”。试试文件名、符号名或路径片段。</p> : <><div className="search-summary">找到 {search.total} 项{search.truncated ? ` · 显示前 ${search.results.length} 项` : ""}</div>{search.results.map((node, index) => <button role="option" id={`search-${index}`} aria-selected={searchIndex === index} className={searchIndex === index ? "is-active" : ""} key={node.id} onPointerMove={() => setSearchIndex(index)} onClick={() => navigate(node)}><NodeGlyph node={node}/><span><strong>{node.name}</strong><small>{node.path}{node.range ? `:${node.range.start.line}` : ""}</small></span><small>{kindLabel(node.kind)}</small></button>)}</>}</div>}
      </div>
      <div className="topbar-state">
        {overview && <button className={"snapshot-state" + (overview.stale ? " is-stale" : overview.status === "partial" ? " is-partial" : "")} onClick={diagnostics} title={`分析于 ${shortTime(overview.createdAt)} · 点击查看诊断`}>
          <span/>{running ? "分析中" : overview.stale ? "快照已过期" : overview.status === "partial" ? "部分完成" : "分析完成"}<time className="snapshot-time" dateTime={overview.createdAt}>{shortTime(overview.createdAt)}</time>
        </button>}
        <span className="local-indicator" title="在本机读取项目"><Icon name="code" size={14}/>仅本机</span>
      </div>
    </header>
    {navOpen && <button className="navigation-backdrop" onClick={() => setNavOpen(false)} aria-label="关闭项目导航"/>}
    <aside className="sidebar" ref={navRef} aria-label="项目导航">
      <div className="sidebar-section-label sidebar-workspace-label"><span>工作区</span><button className="icon-button mobile-menu" onClick={() => setNavOpen(false)} aria-label="关闭项目导航"><Icon name="close"/></button></div>
      <button className={`overview-link ${section === "architecture" ? "is-active" : ""}`} aria-current={section === "architecture" ? "location" : undefined} onClick={() => goTo(null)}><Icon name="graph"/><span>架构概览</span></button>
      <button className={`overview-link ${section === "structure" ? "is-active" : ""}`} aria-current={section === "structure" ? "page" : undefined} onClick={() => showSection("structure")} disabled={!overview}><Icon name="graph"/><span>项目结构分析</span></button>
      <button className={`overview-link ${section === "reading" ? "is-active" : ""}`} aria-current={section === "reading" ? "page" : undefined} onClick={showReading} disabled={!overview}><Icon name="book"/><span>阅读导览</span></button>
      <button className={`overview-link ${section === "impact" ? "is-active" : ""}`} aria-current={section === "impact" ? "page" : undefined} onClick={() => showSection("impact")} disabled={!overview}><Icon name="link"/><span>改动影响</span></button>
      <button className={`overview-link ${section === "triage" ? "is-active" : ""}`} aria-current={section === "triage" ? "page" : undefined} onClick={() => showSection("triage")} disabled={!overview}><Icon name="search"/><span>问题排查</span></button>
      <div className="sidebar-section-label sidebar-tree-label"><span>目录与模块</span>{overview && <span title="纳入当前快照的源码文件数">{overview.statistics.files} 文件</span>}</div>
      <nav className="module-tree" aria-label="模块与文件">{!overview && booting && <LoadingRows label="读取项目…"/>}{overview?.modules.map((module) => <div className="tree-group" key={module.id}><div className="tree-module"><button className="tree-toggle" onClick={() => setExpandedModules((current) => { const next = new Set(current); if (next.has(module.id)) next.delete(module.id); else next.add(module.id); return next; })} aria-label={`${expandedModules.has(module.id) ? "收起" : "展开"} ${module.path}`} aria-expanded={expandedModules.has(module.id)}><Icon name="chevron" size={13} style={{ transform: expandedModules.has(module.id) ? "rotate(90deg)" : undefined }}/></button><button className={focus === module.id ? "is-active" : ""} onClick={() => navigate(module, false)} title={module.path}><Icon name="folder"/><span>{module.path}</span><small>{module.fileCount}</small></button></div>{expandedModules.has(module.id) && <div className="tree-files">{overview.files.filter((file) => file.moduleId === module.id).map((file) => <button key={file.id} className={selected?.fileId === file.id ? "is-active" : ""} onClick={() => navigate(file)} title={file.path}><Icon name="file" size={14}/><span>{file.name}</span></button>)}</div>}</div>)}</nav>
      <div className="sidebar-bottom"><button onClick={diagnostics} disabled={!overview}><Icon name="info"/><span>分析范围与诊断</span>{!!overview?.diagnostics.length && <span className="diagnostic-count">{overview.diagnostics.length}</span>}</button></div>
    </aside>
    <main className="workspace"><div className="workspace-main"><div className={`title-region${architectureHome ? " is-architecture-home" : ""}`}>{(!architectureHome || history.length > 1) && <div className="breadcrumb-row"><button className="icon-button" aria-label={section !== "architecture" ? "返回架构图谱" : "返回上一处图谱"} disabled={section === "architecture" && history.length <= 1} onClick={() => section !== "architecture" ? setSection("architecture") : setHistory((current) => current.slice(0, -1))}><Icon name="back"/></button><nav className="breadcrumbs" aria-label="图谱位置">{breadcrumbs.map((crumb, index, list) => <span key={crumb.id ?? "root"}>{index > 0 && <Icon name="chevron" size={12}/>}<button aria-current={index === list.length - 1 ? "page" : undefined} onClick={() => { if (crumb.kind !== "section") goTo(crumb.id); }} title={crumb.label}>{crumb.label}</button></span>)}</nav></div>}
      <div className="page-title-row">
        <div className="page-title"><h1 ref={pageTitle} title={currentTitle} tabIndex={-1}>{noSession ? "连接本地项目" : currentTitle}</h1>
          {overview && architectureHome && <div className="project-counts"><span><strong>{overview.modules.length.toLocaleString("zh-CN")}</strong> 个模块</span><span><strong>{overview.statistics.files.toLocaleString("zh-CN")}</strong> 个文件</span><span><strong>{overview.statistics.symbols.toLocaleString("zh-CN")}</strong> 个符号</span></div>}
        </div>
        <div className="page-actions">
          {overview && <button ref={sourceToggle} className={`source-toggle icon-button ${inspectorHidden ? "is-collapsed" : ""}`} onClick={openSource} aria-label="打开源码侧栏" aria-controls="source-inspector" title="打开源码侧栏"><Icon name="panel"/></button>}
          {section !== "impact" && <button className="refresh-button" disabled={running || !session} onClick={() => void refresh()}><Icon name="refresh"/>{running ? "分析中" : "刷新分析"}</button>}
        </div>
      </div>
      </div>
      {noSession ? <div className="setup-panel"><Icon name="link" size={28}/><h2>使用终端中的会话链接</h2><p>在项目根目录启动工作台，再打开终端输出的完整链接。</p><code>npm run open -- &quot;你的项目目录&quot;</code></div> : <>
        {error && <InlineError message={error} retry={() => void (session ? refresh() : bootstrap())}/>}
        {overview?.stale && !running && section !== "impact" && <div className="stale-banner"><Icon name="info"/><span>项目内容已变化，当前仍显示分析时的图谱与源码。</span><button onClick={() => void refresh()}>更新快照<Icon name="arrow" size={14}/></button></div>}
        {running && <div className="analysis-progress" role="status"><span className="progress-dot"/><div><strong>{phaseLabel[job.phase]}</strong><small>{overview ? "上一份快照仍可继续浏览" : "完成后将展示项目架构"}</small></div><button onClick={() => { void api<AnalysisJob>(`/analyses/${job.id}`, { method: "DELETE" }).then(setJob).catch((failure: unknown) => setError(messageOf(failure))); }}><Icon name="stop" size={13}/>取消</button></div>}
        {streamError && <div className="connection-notice" role="status">{streamError}</div>}
        {job?.status === "failed" && <InlineError message={`分析未完成：${job.error ?? "请重试"}`} retry={() => void refresh()}/>}
        {job?.status === "cancelled" && <div className="cancelled-notice" role="status">已取消本次分析。{overview ? "仍在显示上一份快照。" : "可以重新开始。"}<button onClick={() => void refresh()}>重新分析</button></div>}
        {!overview && !error && <div className="analysis-wait"><Icon name="graph" size={40}/><h2>{job?.status === "cancelled" ? "分析已取消" : job?.status === "failed" ? "暂时无法生成图谱" : "正在建立代码地图"}</h2><p>{job?.status === "running" ? phaseLabel[job.phase] : booting ? "连接本地项目…" : "重新分析后即可查看模块、文件与调用关系。"}</p></div>}
        {overview && section === "impact" && <ImpactPage onStatus={(id, stale) => setComparisonStatus({ id, stale })} onDefaultSource={(point) => setComparisonTarget((current) => current?.comparisonId === point.comparisonId ? current : point)} onOpen={(point) => { setComparisonTarget(point); openSource(); setNavOpen(false); }} onComparison={() => { setComparisonTarget(null); setComparisonStatus(null); setSourceOpen(false); }}/>}
        {overview && section === "structure" && <StructurePage key={overview.snapshotId} overview={overview} onSource={showCapturedSource} onEdge={inspectEdge} onModule={node=>navigate(node,false)}/>}
        {overview && <TriagePage snapshotId={overview.snapshotId} visible={section === "triage"} onSource={showCapturedSource} onNavigate={node => navigate(node, false)}/>}
        {overview && (section === "reading" || visitedReading === overview.snapshotId) && <ReadingGuide key={overview.snapshotId} visible={section === "reading"} snapshotId={overview.snapshotId} revision={readingRevision} onChange={() => setReadingRevision((value) => value + 1)} onSelect={select} onNavigate={navigate} onEvidence={showEvidence}/>}
        {overview && section === "architecture" && <>
          {focusedModule && <ModuleAnalysis key={`${overview.snapshotId}:${focusedModule.id}`} snapshotId={overview.snapshotId}
            module={focusedModule} stale={overview.stale} onSource={showCapturedSource} onModule={id => {
              const module = overview.modules.find(item => item.id === id);
              if (module) navigate(module, false);
            }}/>}
          {architectureHome && <ProjectModuleGuide key={overview.snapshotId} snapshotId={overview.snapshotId}
            onNavigate={node => navigate(node, false)} onSource={showCapturedSource} onReading={showReading}/>}
          <div className="graph-toolbar"><div className="view-tabs" role="tablist" aria-label="图谱展示方式"><button role="tab" aria-selected={!tracing && view === "graph"} onClick={() => { setTraceMode(false); setView("graph"); }}><Icon name="graph"/>图谱</button><button role="tab" aria-selected={!tracing && view === "list"} onClick={() => { setTraceMode(false); setView("list"); }}><Icon name="list"/>列表</button>
            {pathRoot && <button role="tab" aria-selected={tracing} onClick={() => { setTraceMode(true); setSourceOpen(false); }}><Icon name="link"/>追踪调用链</button>}
          </div>{!tracing && <><span className="graph-node-count" title="当前视图中的节点与关系数">{graph ? `${graph.nodes.length} 节点 · ${graph.edges.length} 连线` : "—"}</span><div className="graph-filters"><label><input type="checkbox" checked={includeTypes} onChange={(event) => setIncludeTypes(event.target.checked)}/>类型引用</label>{focus && <><label><input type="checkbox" checked={includeReferences} onChange={(event) => setIncludeReferences(event.target.checked)}/>一般引用</label><label><input type="checkbox" checked={includeCandidates} onChange={(event) => setIncludeCandidates(event.target.checked)}/>回调候选</label></>}</div></>}</div>
          {tracing && pathRoot ? <CallPathView key={overview.snapshotId + pathRoot.id} snapshotId={overview.snapshotId} root={pathRoot} onSource={showCapturedSource}/> : <>
          {graphSelection && <div className="graph-selection" aria-label="选中节点的操作"><span className="graph-selection-label" title={graphSelection.path}><NodeGlyph node={graphSelection}/><strong>{graphSelection.name}</strong></span><div className="graph-selection-actions"><button onClick={() => select(graphSelection)}><Icon name={graphSelection.kind === "module" ? "folder" : "code"} size={15}/>{graphSelection.kind === "module" ? "模块文件" : "查看源码"}</button>{graphSelection.kind !== "module" && focus !== graphSelection.id && <button className="graph-enter" onClick={() => navigate(graphSelection, false)}>展开关系<Icon name="arrow" size={14}/></button>}</div></div>}
          <div className={`map-body ${focus ? "is-focused" : ""} ${view === "list" && graph ? "is-list" : ""}`}>
            <ModuleDirectory modules={overview.modules} selected={graph?.breadcrumbs.find(crumb => crumb.kind === "module")?.id ?? undefined}
              onOpen={module => graph ? navigate(module, false) : select(module)}/>
            <div className={`graph-region ${graphLoading ? "is-loading" : ""}`} aria-busy={graphLoading}>
              {graphError && <div className={`map-graph-error ${graph ? "has-graph" : ""}`} role="alert">
                <Icon name="info" size={18}/>
                <div><strong>{graph ? "图谱未能更新" : "图谱暂时未加载"}</strong><p>{graphError}{graph ? " 仍显示上次加载的图谱。" : " 可以先从模块目录中选择文件。"}</p></div>
                <button onClick={() => setGraphRetry(value => value + 1)}><Icon name="refresh" size={15}/>重试图谱</button>
              </div>}
              {graph ? view === "graph"
                ? <GraphView graph={graph} selected={selected?.id ?? null} onSelect={node => select(node, false)} onNavigate={navigateFromGraph} onEdge={inspectEdge}/>
                : <div className="graph-list" aria-label="图谱节点列表">
                    <div className="graph-list-heading"><span>节点与位置</span><span>类型</span><span>操作</span></div>
                    {graph.nodes.length ? graph.nodes.map(node => <div className={`graph-list-row ${selected?.id === node.id ? "is-selected" : ""}`} key={node.id}>
                      <button className="node-list-name" onClick={() => node.kind === "module" ? navigate(node, false) : select(node)}><NodeGlyph node={node}/><span><strong>{node.name}</strong><small>{node.kind === "module" ? `${node.fileCount} 个文件 · ${node.symbolCount} 个符号` : node.path}</small></span></button>
                      <span>{kindLabel(node.kind)}</span>
                      <button className="text-action" onClick={() => node.kind === "module" ? select(node) : navigate(node)}>{node.kind === "module" ? "模块文件" : "展开关系"}<Icon name="arrow" size={14}/></button>
                    </div>) : <p className="quiet-empty">当前范围没有可展示的节点。</p>}
                  </div>
                : !graphError && <div className="map-loading" role="status"><Icon name="graph" size={26}/><strong>正在读取图谱</strong><p>可以先浏览模块目录。</p></div>}
              {graphLoading && graph && <span className="graph-updating" role="status">更新图谱…</span>}
            </div>
          </div>
          {graph?.truncated && <div className="truncation-note">当前显示 {graph.nodes.length} 个节点，另有 {graph.hiddenNodes} 个未展示。请缩小范围或通过搜索定位。</div>}
          </>}
          <div className="graph-footer"><span><Icon name="info" size={14}/>静态依赖关系，不代表运行时执行顺序。</span>{!tracing && focus && graph?.scope === "symbol" && <button onClick={() => setDepth((value) => value === 1 ? 2 : 1)}>{depth === 1 ? "展开到两层关系" : "收起为一层关系"}<Icon name="chevron" size={12}/></button>}<button onClick={diagnostics}>{overview.resolutionSummary.gaps} 处解析缺口 · {overview.resolutionSummary.external} 处外部引用<Icon name="chevron" size={12}/></button></div>
        </>}
      </>}
    </div>
    {overview && <aside id="source-inspector" ref={inspectorRef} className={`inspector ${inspectorHidden ? "is-collapsed" : ""}`} aria-label="源码与关系侧栏">{section === "impact" ? <ComparisonSource stale={Boolean(comparisonStatus && comparisonTarget && comparisonStatus.id === comparisonTarget.comparisonId && comparisonStatus.stale)} target={comparisonTarget} onClose={closeSource}/> : <Inspector overview={overview} selected={selected} target={target} activeEdge={activeEdge} diagnosticMode={diagnosticMode} onNavigate={navigate} onSelect={select} onEvidence={showEvidence} onEdge={inspectEdge} onTarget={setTarget} onClose={closeSource} onBack={() => { setActiveEdge(null); setDiagnosticMode(false); }} onRefresh={() => void refresh()} readingRevision={readingRevision} onReadingChange={() => setReadingRevision((value) => value + 1)}/>}</aside>}
    </main>
  </div>;
}
