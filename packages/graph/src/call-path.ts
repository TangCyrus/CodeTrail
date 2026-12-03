import type { CallPathBranch, CallPathStep } from "@codetrail/shared";
import type { ProjectExplorer } from "./explorer.js";

const branchLimit = 8;

/** One snapshot-bound step; the reader chooses the next branch. */
export function buildCallPathStep(explorer: ProjectExplorer, focusId: string, offset = 0): CallPathStep | null {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError("Invalid call-path offset");
  const focus = explorer.nodes.get(focusId);
  if (!focus || focus.kind === "file" || focus.kind === "module") return null;

  const { snapshot, nodes } = explorer;
  const proofs = new Map(snapshot.evidence.map(proof => [proof.id, proof]));
  const sites: CallPathBranch[] = [];
  for (const edge of snapshot.relations) {
    if (edge.from !== focusId || edge.origin !== "static" || edge.usage === "type") continue;
    if (edge.kind !== "CALLS" && edge.kind !== "RENDERS") continue;
    const target = nodes.get(edge.to);
    const proof = proofs.get(edge.evidenceId);
    const file = proof && nodes.get(proof.fileId);
    if (!target || !proof || !file) throw new Error("Missing call-path evidence in saved snapshot");
    sites.push({ target, kind: edge.kind, sites: 1, fileId: proof.fileId, evidenceId: proof.id,
      path: file.path, line: proof.range.start.line, column: proof.range.start.column });
  }
  sites.sort((a, b) => a.path.localeCompare(b.path, "en") || a.line - b.line || a.column - b.column
    || a.target.id.localeCompare(b.target.id, "en") || a.kind.localeCompare(b.kind, "en"));
  const grouped = new Map<string, CallPathBranch>();
  for (const site of sites) {
    const key = `${site.kind}:${site.target.id}`;
    const branch = grouped.get(key);
    if (branch) branch.sites++;
    else grouped.set(key, site);
  }

  let unresolvedCalls = 0, externalCalls = 0;
  for (const item of snapshot.unresolved) {
    if (item.from !== focusId || (item.kind !== "CALLS" && item.kind !== "RENDERS")) continue;
    if (item.reason === "external") externalCalls++;
    else unresolvedCalls++;
  }
  const branches = Array.from(grouped.values()).slice(offset, offset + branchLimit);
  return { snapshotId: snapshot.id, focusId, focus, offset, branches,
    totalBranches: grouped.size, unresolvedCalls, externalCalls, truncated: offset + branches.length < grouped.size };
}
