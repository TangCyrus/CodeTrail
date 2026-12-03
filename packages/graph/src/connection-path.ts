import type { ConnectionPath, RelationRecord } from "@codetrail/shared";
import type { ProjectExplorer } from "./explorer.js";

/** First shortest directed path. Predecessors store the exact edge used, including its call site. */
export function connectionPath(model: ProjectExplorer, fromId: string, toId: string, references = false): ConnectionPath | null {
  const from = model.nodes.get(fromId), to = model.nodes.get(toId);
  if (!from || !to || from.kind === "module" || to.kind === "module") return null;
  const report: ConnectionPath = { snapshotId: model.snapshot.id, from, to, found: fromId === toId, limited: false, steps: [] };
  if (report.found) return report;
  const outgoing = new Map<string, RelationRecord[]>();
  for (const edge of model.snapshot.relations) {
    if (edge.origin !== "static" || edge.usage === "type") continue;
    if (edge.kind !== "CALLS" && edge.kind !== "RENDERS" && edge.kind !== "IMPORTS" && !(references && edge.kind === "REFERENCES")) continue;
    const edges = outgoing.get(edge.from);
    if (edges) edges.push(edge); else outgoing.set(edge.from, [edge]);
  }
  const queue = [fromId], previous = new Map<string, RelationRecord>();
  let checked = 0;
  for (let i = 0; i < queue.length && !report.found; i++) {
    for (const edge of outgoing.get(queue[i]!) ?? []) {
      if (++checked > 50000) { report.limited = true; return report; }
      if (edge.to === fromId || previous.has(edge.to)) continue;
      previous.set(edge.to, edge);
      if (edge.to === toId) { report.found = true; break; }
      queue.push(edge.to);
    }
  }
  if (report.found) {
    const proofs = new Map(model.snapshot.evidence.map(p => [p.id, p]));
    for (let id = toId; id !== fromId;) {
      const edge = previous.get(id)!, proof = proofs.get(edge.evidenceId)!;
      report.steps.push({ from: model.nodes.get(edge.from)!, to: model.nodes.get(id)!, kind: edge.kind,
        source: { fileId: proof.fileId, path: model.nodes.get(proof.fileId)!.path, line: proof.range.start.line, evidenceId: proof.id } });
      id = edge.from;
    }
    report.steps.reverse();
  }
  return report;
}
