import path from "node:path";
import { fileURLToPath } from "node:url";
import { isTestSourcePath, type AnalysisDiagnostic, type ExplorerNode, type ModuleAnalysis, type RelationRecord } from "@codetrail/shared";
import type { ProjectExplorer } from "./explorer.js";
import { recommendReading } from "./reading.js";
import { investigate } from "./investigation.js";
import { describeModule } from "./module-responsibility.js";

interface GuideOptions { moduleOffset: number; moduleLimit: number; symptom?: string; readSource?: (fileId:string)=>string|null }
interface Location { fileId: string; path: string; line?: number; nodeId?: string; evidenceId?: string }
interface Link { moduleId: string; path: string; kind: RelationRecord["kind"]; sites: number; evidenceId: string }
type ModuleSource = ModuleAnalysis["sources"][number] & { nodeId?: string };
type ModuleKind = "source" | "tests" | "examples";
const examplePath = /(?:^|\/)(?:examples?|demos?|samples?|playgrounds?)(?:\/|$)/i;
const callable = new Set(["function", "method", "class"]);
const importantRelations = new Set(["IMPORTS", "CALLS", "RENDERS"]);
const evidenceLimit = 3;
const clip = (value: string, limit = 160): string => value.length > limit ? `${value.slice(0, limit)}…` : value;
const lexical = (a: string, b: string): number => a.localeCompare(b, "en");

function stackLocations(explorer: ProjectExplorer, symptom: string) {
  const { snapshot } = explorer;
  const key = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
  const byPath = new Map(snapshot.files.map(file => [key(file.path), file]));
  const results: Location[] = [];
  let suppliedFrames = 0, ignoredFrames = 0, pythonTrace = false;
  for (const text of symptom.split(/\r?\n/)) {
    const line = text.trim();
    const python = /^File\s+["']([^"']+)["'],\s*line\s+(\d+)/.exec(line);
    const javascript = line.replace(/^at\s+/, "");
    const wrapper = javascript.indexOf(" (");
    const location = wrapper >= 0 && javascript.endsWith(")") ? javascript.slice(wrapper + 2, -1) : javascript;
    const frame = python ?? /^(.+?\.(?:[jt]sx?|py)):(\d+)(?::\d+)?$/i.exec(location);
    if (!frame) continue;
    suppliedFrames++;
    pythonTrace ||= !!python;
    let candidate = frame[1]!;
    if (candidate.startsWith("file://")) {
      try { candidate = fileURLToPath(candidate); } catch { ignoredFrames++; continue; }
    }
    if (path.isAbsolute(candidate)) candidate = path.relative(snapshot.rootDir, candidate);
    const relative = candidate.replaceAll("\\", "/").replace(/^\.\//, "");
    const file = byPath.get(key(relative));
    const number = Number(frame[2]);
    if (!file || !Number.isSafeInteger(number) || number < 1 || number > file.lineCount) { ignoredFrames++; continue; }
    const owner = snapshot.symbols.filter(symbol => symbol.fileId === file.id && callable.has(symbol.kind)
      && symbol.range.start.line <= number && symbol.range.end.line >= number)
      .sort((a, b) => (a.range.endOffset - a.range.startOffset) - (b.range.endOffset - b.range.startOffset))[0];
    results.push({ fileId: file.id, path: file.path, line: number, ...(owner ? { nodeId: owner.id } : {}) });
  }
  // Python prints the innermost frame last. JavaScript usually prints it first.
  if (pythonTrace) results.reverse();
  const seen = new Set<string>();
  const unique = results.filter(item => {
    const key = `${item.fileId}:${item.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { locations: unique.slice(0, 5), suppliedFrames, ignoredFrames, hiddenLocations: Math.max(0, unique.length - 5) };
}

function namedLocations(explorer: ProjectExplorer, symptom: string, declarations: Map<string, string>) {
  // Frame paths must go through the exact in-project check above. Never resolve an outside frame by its basename.
  const text = symptom.split(/\r?\n/).filter(line => !/^\s*(?:at\s+|File\s+["'])/.test(line)
    && !/\.(?:[jt]sx?|py):\d+(?::\d+)?\)?\s*$/i.test(line)).join(" ");
  const terms = new Set((text.match(/[\p{L}_$][\p{L}\p{N}_$]*(?:\.[\p{L}_$][\p{L}\p{N}_$]*)*/gu) ?? [])
    .filter(term => term.length >= 3 && !/^(?:error|typeerror|referenceerror|syntaxerror|exception|return|function|class|module|undefined|null|false|true|none|this|that|with|from|file|line)$/i.test(term))
    .slice(0, 36));
  if (!terms.size) return { locations: [], hiddenLocations: 0 };
  const matches = [...explorer.nodes.values()].flatMap(node => {
    const leaf = node.name.split(".").at(-1)!;
    if (!node.fileId || (!callable.has(node.kind) && node.kind !== "file") || !(terms.has(node.name) || callable.has(node.kind) && terms.has(leaf))) return [];
    const evidenceId = declarations.get(node.id);
    return [{ fileId: node.fileId, path: node.path, nodeId: node.id, label: clip(node.name),
      ...(node.range ? { line: node.range.start.line } : {}), ...(evidenceId ? { evidenceId } : {}) }];
  }).sort((a, b) => lexical(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0));
  return { locations: matches.slice(0, 5), hiddenLocations: Math.max(0, matches.length - 5) };
}

function declarationEvidence(explorer: ProjectExplorer) {
  return new Map(explorer.snapshot.relations.filter(edge => edge.kind === "CONTAINS").map(edge => [edge.to, edge.evidenceId]));
}

function moduleCards(explorer: ProjectExplorer, reading: ReturnType<typeof recommendReading>, declarations: Map<string, string>, moduleId?: string) {
  const { snapshot } = explorer;
  const kind = new Map<string, ModuleKind>();
  const filesByModule = new Map<string, ExplorerNode[]>();
  const exported = new Map<string, ExplorerNode[]>();
  for (const file of explorer.files) {
    const files = filesByModule.get(file.moduleId) ?? [];
    files.push(file);
    filesByModule.set(file.moduleId, files);
  }
  for (const module of explorer.modules) {
    const files = filesByModule.get(module.id)!;
    kind.set(module.id, files.every(file => isTestSourcePath(file.path)) ? "tests"
      : files.every(file => examplePath.test(file.path)) ? "examples" : "source");
  }
  for (const node of explorer.nodes.values()) if (node.exported && callable.has(node.kind)) {
    const items = exported.get(node.moduleId) ?? [];
    items.push(node);
    exported.set(node.moduleId, items);
  }
  const entries = new Map<string, typeof reading.readingOrder>();
  for (const step of reading.readingOrder.filter(step => step.kind === "entry")) {
    const items = entries.get(step.node.moduleId) ?? [];
    items.push(step);
    entries.set(step.node.moduleId, items);
  }
  const incoming = new Map<string, Map<string, Link>>(), outgoing = new Map<string, Map<string, Link>>();
  const relationRank = (value: RelationRecord["kind"]) => value === "IMPORTS" ? 0 : 1;
  function link(collection: Map<string, Map<string, Link>>, moduleId: string, otherId: string, edge: RelationRecord) {
    const byOther = collection.get(moduleId) ?? new Map<string, Link>();
    collection.set(moduleId, byOther);
    const value = byOther.get(otherId);
    if (value) {
      value.sites++;
      if (relationRank(edge.kind) <= relationRank(value.kind)) return;
    }
    byOther.set(otherId, { moduleId: otherId, path: explorer.nodes.get(otherId)!.path, kind: edge.kind, sites: value?.sites ?? 1, evidenceId: edge.evidenceId });
  }
  for (const edge of snapshot.relations) {
    if (edge.origin !== "static" || edge.usage === "type" || !importantRelations.has(edge.kind)) continue;
    const from = explorer.nodes.get(edge.from), to = explorer.nodes.get(edge.to);
    if (!from || !to || from.moduleId === to.moduleId) continue;
    if (moduleId === undefined || from.moduleId === moduleId) link(outgoing, from.moduleId, to.moduleId, edge);
    if (moduleId === undefined || to.moduleId === moduleId) link(incoming, to.moduleId, from.moduleId, edge);
  }

  return explorer.modules.filter(module => moduleId === undefined || module.id === moduleId).map(module => {
    const classify = kind.get(module.id)!;
    const inLinks = [...(incoming.get(module.id)?.values() ?? [])], outLinks = [...(outgoing.get(module.id)?.values() ?? [])];
    const moduleEntries = entries.get(module.id) ?? [];
    const publicNodes = exported.get(module.id) ?? [];
    const candidates = [...new Map([...moduleEntries.map(step => step.node), ...publicNodes].map(node => [node.id, node])).values()];
    const firstFiles = filesByModule.get(module.id)!;
    const readingSources: ModuleSource[] = candidates.slice(0, evidenceLimit).map(node => {
      const line = node.range?.start.line, evidenceId = declarations.get(node.id);
      return { fileId: node.fileId!, nodeId: node.id, path: node.path, symbol: clip(node.name),
        ...(line === undefined ? {} : { line }), ...(evidenceId ? { evidenceId } : {}) };
    });
    const sources: ModuleSource[] = readingSources.length ? readingSources : firstFiles.slice(0, 2).map(file => ({ fileId: file.id, path: file.path }));
    const productionLinks = (links: Link[]) => links.filter(link => kind.get(link.moduleId) === "source");
    const bySites = (a: Link, b: Link) => b.sites - a.sites || lexical(a.path, b.path);
    const coreIn = productionLinks(inLinks).sort(bySites), coreOut = productionLinks(outLinks).sort(bySites);
    const reasons = [
      ...(moduleEntries[0] ? [{ kind: "entry-candidate", evidenceId: moduleEntries[0].evidenceIds[0] }] : []),
      ...(coreIn[0] ? [{ kind: "used-by-modules", count: coreIn.length, evidenceId: coreIn[0].evidenceId }] : []),
      ...(coreOut[0] ? [{ kind: "depends-on-modules", count: coreOut.length, evidenceId: coreOut[0].evidenceId }] : []),
    ];
    return { moduleId: module.id, path: module.path, kind: classify, fileCount: firstFiles.length, exportedCallables: publicNodes.length,
      scope: "directory-group" as const, roleClues: reasons,
      sources,
      usedBy: inLinks.sort(bySites).slice(0, 3), dependsOn: outLinks.sort(bySites).slice(0, 3),
      incomingModuleCount: inLinks.length, outgoingModuleCount: outLinks.length,
      importance: (moduleEntries.length ? 8 : 0) + coreIn.length * 3 + coreOut.length * 2 };
  });
}

export function buildModuleAnalysis(explorer: ProjectExplorer, moduleId: string, readSource?: (fileId: string) => string | null): ModuleAnalysis | null {
  if (explorer.nodes.get(moduleId)?.kind !== "module") return null;
  const { snapshot } = explorer;
  const reading = recommendReading(snapshot, explorer);
  const declarations = declarationEvidence(explorer);
  const [card] = moduleCards(explorer, reading, declarations, moduleId);
  if (!card) return null;

  const evidenceFiles = new Map(snapshot.evidence.map(proof => [proof.id, proof.fileId]));
  const sources = card.sources.map(({ nodeId: _nodeId, ...source }) => source);
  const links = (items: Link[]) => items.flatMap(link => {
    const fileId = evidenceFiles.get(link.evidenceId);
    return fileId ? [{ moduleId: link.moduleId, path: link.path, sites: link.sites, fileId, evidenceId: link.evidenceId }] : [];
  });

  const readingNodes = new Set(card.sources.flatMap(source => source.nodeId ? [source.nodeId] : []));
  const entryCandidate = card.roleClues.some(clue => clue.kind === "entry-candidate");
  let internalRelation: ModuleAnalysis["internalRelation"] = null;
  let callerId: string | undefined;
  let bestRank = -1;
  for (const edge of snapshot.relations) {
    if (edge.origin !== "static" || edge.usage === "type" || (edge.kind !== "CALLS" && edge.kind !== "RENDERS")) continue;
    const from = explorer.nodes.get(edge.from), to = explorer.nodes.get(edge.to);
    if (from?.moduleId !== moduleId || to?.moduleId !== moduleId) continue;
    const fileId = evidenceFiles.get(edge.evidenceId);
    if (!fileId) continue;
    // A call across files shows how the module divides work. Prefer a recommended caller when possible.
    const rank = Number(from.fileId !== to.fileId) * 2 + Number(readingNodes.has(from.id));
    if (rank <= bestRank) continue;
    bestRank = rank;
    callerId = from.id;
    internalRelation = { from: from.name, to: to.name, kind: edge.kind, fileId, evidenceId: edge.evidenceId };
    if (rank === 3) break;
  }
  const callerIndex = card.sources.findIndex(source => source.nodeId === callerId);
  if (!entryCandidate && callerIndex > 0) sources.unshift(sources.splice(callerIndex, 1)[0]!);
  const analysis: ModuleAnalysis = {
    snapshotId: snapshot.id, moduleId, kind: card.kind, exportedCallables: card.exportedCallables,
    entryCandidate,
    sources, internalRelation, usedBy: links(card.usedBy), dependsOn: links(card.dependsOn),
    incomingModuleCount: card.incomingModuleCount, outgoingModuleCount: card.outgoingModuleCount,
  };
  const primaryId = (!entryCandidate && callerIndex >= 0 ? callerId : undefined) ?? card.sources[0]?.nodeId ?? callerId;
  analysis.responsibility = describeModule(explorer, analysis, primaryId, declarations, readSource);
  return analysis;
}

/** Snapshot-only navigation and triage. The report separates observed evidence, user locations, and reading candidates. */
export function buildBeginnerGuide(explorer: ProjectExplorer, options: GuideOptions) {
  const { snapshot } = explorer;
  const reading = recommendReading(snapshot, explorer);
  const declarations = declarationEvidence(explorer);
  const cards = moduleCards(explorer, reading, declarations);
  const core = cards.filter(card => card.kind === "source" && card.importance > 0)
    .sort((a, b) => b.importance - a.importance || lexical(a.path, b.path)).slice(0, 3)
    .map(card => ({ moduleId: card.moduleId, path: card.path, reasons: card.roleClues, firstSource: card.sources[0] }));
  const { moduleOffset, moduleLimit } = options;
  const modules = cards.slice(moduleOffset, moduleOffset + moduleLimit).map(({ importance: _score, ...card }) => card);

  return { modules, modulePage: { total: cards.length, offset: moduleOffset,
    nextOffset: moduleOffset + moduleLimit < cards.length ? moduleOffset + moduleLimit : null },
    coreModules: core, readingOrder: reading.readingOrder.slice(0, 5).map(step => ({ name: clip(step.node.name), path: step.node.path,
      nodeId: step.node.id, kind: step.kind, reason: step.reason, evidenceIds: step.evidenceIds.slice(0, 2) })),
    triage: buildProblemTriage(explorer, options.symptom?.trim() ?? "", options.readSource, declarations),
    interpretation: ["模块来自目录分组。请打开代表源码，再说明业务职责。", "优先模块由入口候选和生产代码的静态关联决定。", "分析诊断、用户提供的报错位置和名称匹配是不同类型的线索。运行时根因仍需核实。"] };
}

export function buildProblemTriage(explorer: ProjectExplorer, symptom: string, readSource?: (fileId:string)=>string|null, declarations = declarationEvidence(explorer)) {
  const { snapshot } = explorer;
  const indexedFiles = new Map(snapshot.files.map(file => [file.path, file]));
  function diagnosis(item: AnalysisDiagnostic) {
    const file = item.path ? indexedFiles.get(item.path) : undefined;
    return { code: item.code, severity: item.severity, message: clip(item.message, 360), path: item.path,
      ...(file ? { location: { fileId: file.id, path: file.path, line: item.range?.start.line ?? 1 } } : {}) };
  }
  const warnings = snapshot.diagnostics.filter(item => item.severity !== "info");
  const diagnostics = [...warnings.filter(item => item.severity === "error"), ...warnings.filter(item => item.severity === "warning")];
  const frames = stackLocations(explorer, symptom);
  const names = frames.locations.length ? null : namedLocations(explorer, symptom, declarations);
  const leads = names ? { kind: names.locations.length ? "name-match" as const : "none" as const, ...names }
    : { kind: "reported-location" as const, locations: frames.locations, hiddenLocations: frames.hiddenLocations };
  const nextSteps = !symptom ? [...(diagnostics.length ? ["先检查分析诊断列出的语法、依赖或配置问题，确认它们是否阻碍继续取证。"] : []),
    "记录触发问题的操作、预期、实际结果和完整报错。", "从入口或触发功能的符号开始，检查报错位置、输入和调用方。"]
    : leads.kind === "reported-location" ? ["先打开第一条项目内堆栈位置，核对报错行和当时输入。", "查询该符号的调用方和依赖，逐层排除。"]
    : leads.kind === "name-match" ? ["打开同名候选的源码，确认哪个符号属于用户触发的流程。", "获取完整堆栈或最小复现，再检查对应调用方。"]
    : ["抓取完整报错与复现步骤。若有源码位置，提供项目内文件路径、行号或准确符号名。"];

  return { diagnosis: "unconfirmed" as const, symptomSupplied: !!symptom, leads,
      stack: { supplied: frames.suppliedFrames, ignored: frames.ignoredFrames }, analysisDiagnostics: diagnostics.slice(0, 6).map(diagnosis),
      hiddenAnalysisDiagnostics: Math.max(0, diagnostics.length - 6), nextSteps,
    ...(symptom ? {investigation:investigate(explorer,symptom,frames.locations,names?.locations??[],declarations,readSource)} : {}) };
}
