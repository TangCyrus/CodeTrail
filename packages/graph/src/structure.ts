import { summarizeResolution, type ExplorerEdge, type StructureReport } from "@codetrail/shared";
import type { ProjectExplorer } from "./explorer.js";

// A strongly connected component can include an indirect cycle through several modules.
function cyclicGroups(out: Map<string, Set<string>>, incoming: Map<string, Set<string>>) {
  const seen = new Set<string>(), finished: string[] = [];
  for (const root of out.keys()) {
    if (seen.has(root)) continue;
    const stack = [{ id: root, next: out.get(root)!.values() }];
    seen.add(root);
    while (stack.length) {
      const top = stack[stack.length - 1]!, child = top.next.next();
      if (child.done) { finished.push(top.id); stack.pop(); }
      else if (!seen.has(child.value)) {
        seen.add(child.value); stack.push({ id: child.value, next: out.get(child.value)!.values() });
      }
    }
  }
  seen.clear();
  const groups: string[][] = [];
  for (const root of finished.reverse()) {
    if (seen.has(root)) continue;
    const members: string[] = [], stack = [root];
    seen.add(root);
    while (stack.length) {
      const id = stack.pop()!;
      members.push(id);
      for (const other of incoming.get(id)!) if (!seen.has(other)) { seen.add(other); stack.push(other); }
    }
    if (members.length > 1) groups.push(members.sort());
  }
  return groups;
}

export function projectStructure(explorer: ProjectExplorer, includeTypes: boolean): StructureReport {
  const out = new Map(explorer.modules.map(m => [m.id, new Set<string>()]));
  const incoming = new Map(explorer.modules.map(m => [m.id, new Set<string>()]));
  const edges = new Map<string, ExplorerEdge>();
  for (const relation of explorer.snapshot.relations) {
    if (relation.origin !== "static" || relation.kind === "CONTAINS") continue;
    if (!includeTypes && relation.usage === "type") continue;
    const from = explorer.nodes.get(relation.from)?.moduleId, to = explorer.nodes.get(relation.to)?.moduleId;
    if (!from || !to || from === to) continue;
    out.get(from)!.add(to); incoming.get(to)!.add(from);
    const id = JSON.stringify([from, to, relation.kind, relation.usage ?? "value"]);
    let edge = edges.get(id);
    if (!edge) {
      edge = { id, from, to, kind: relation.kind, usage: relation.usage ?? "value", origin: "static", count: 0, evidenceIds: [] };
      edges.set(id, edge);
    }
    edge.count++;
    if (edge.evidenceIds.length < 12) edge.evidenceIds.push(relation.evidenceId);
  }
  const cycles = cyclicGroups(out, incoming);
  const membership = new Map(cycles.flatMap((group, i) => group.map(id => [id, i] as const)));
  const modules = explorer.modules.map(module => ({
    module, fanIn: incoming.get(module.id)!.size, fanOut: out.get(module.id)!.size, cycle: membership.get(module.id) ?? null,
  })).sort((a,b) => b.fanIn - a.fanIn || b.fanOut - a.fanOut || a.module.path.localeCompare(b.module.path));
  const summary = explorer.snapshot.resolutionSummary ?? summarizeResolution(explorer.snapshot.unresolved);
  return { snapshotId: explorer.snapshot.id, modules, edges: [...edges.values()], cycles, gaps: summary.gaps, external: summary.external };
}
