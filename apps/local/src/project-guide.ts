import { buildBeginnerGuide, type ProjectExplorer } from "@codetrail/graph";
import type { GuideSource, ProjectGuide } from "@codetrail/shared";

export function projectGuide(explorer: ProjectExplorer): ProjectGuide {
  const { coreModules, readingOrder } = buildBeginnerGuide(explorer, { moduleOffset: 0, moduleLimit: 0 });
  const first = readingOrder.find(step => step.kind === "entry") ?? readingOrder[0];
  const requested = new Set(coreModules.flatMap(item => item.reasons.map(reason => reason.evidenceId)));
  const sources = new Map<string, GuideSource>();
  for (const proof of explorer.snapshot.evidence) {
    if (!requested.has(proof.id)) continue;
    const file = explorer.nodes.get(proof.fileId);
    if (file) sources.set(proof.id, { fileId: file.id, path: file.path, line: proof.range.start.line, evidenceId: proof.id });
  }

  return {
    snapshotId: explorer.snapshot.id,
    firstRead: first ? explorer.nodes.get(first.nodeId) ?? null : null,
    modules: coreModules.map(item => ({
      module: explorer.nodes.get(item.moduleId)!,
      reasons: item.reasons.flatMap(reason => {
        let label: string;
        if (reason.kind === "entry-candidate") label = "含入口候选";
        else if (reason.kind === "used-by-modules" && "count" in reason) label = `${reason.count} 个源码模块依赖它`;
        else if (reason.kind === "depends-on-modules" && "count" in reason) label = `依赖 ${reason.count} 个源码模块`;
        else return [];
        const source = reason.evidenceId && sources.get(reason.evidenceId);
        return [{ label, ...(source ? { source } : {}) }];
      }),
      ...(item.firstSource ? { representative: item.firstSource } : {}),
    })),
  };
}
