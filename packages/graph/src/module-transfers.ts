import type { ModuleTransfer, RelationRecord, TransferReport } from "@codetrail/shared";
import type { ProjectExplorer } from "./explorer.js";
import { readSimpleReturn } from "./return-expression.js";

/** Only recognize a returned call when its closing parenthesis ends the entire expression. */
function returnedCall(expression: string, callee: string) {
  const tail = expression.slice(callee.length).trim();
  if (!tail.startsWith("(")) return false;
  let depth = 0;
  for (let i = 0; i < tail.length; i++) {
    if (tail[i] === "(") depth++;
    if (tail[i] === ")") {
      depth--;
      if (!depth) return i === tail.length - 1;
    }
  }
  return false;
}

export function moduleTransfers(model: ProjectExplorer, read: (fileId: string) => string | null): TransferReport {
  const { snapshot, nodes } = model;
  const proofs = new Map(snapshot.evidence.map(p => [p.id,p]));
  const symbols = new Map(snapshot.symbols.map(s => [s.id,s]));
  const files = new Map(snapshot.files.map(f => [f.id,f]));
  const byFile = new Map<string, RelationRecord[]>();
  const transfers = new Map<string, ModuleTransfer>();
  let examined = 0, matched = 0;
  for (const edge of snapshot.relations) {
    if (edge.kind !== "CALLS" || edge.origin !== "static") continue;
    const caller = nodes.get(edge.from), target = nodes.get(edge.to), proof = proofs.get(edge.evidenceId);
    if (!caller || !target || caller.moduleId === target.moduleId || !proof) continue;
    const group = byFile.get(proof.fileId) ?? [];
    group.push(edge); byFile.set(proof.fileId,group);
  }
  for (const [fileId, edges] of byFile) {
    const file = files.get(fileId)!, source = read(fileId);
    const returns = new Map<string, ReturnType<typeof readSimpleReturn>>();
    for (const edge of edges) {
      examined++;
      const proof = proofs.get(edge.evidenceId)!;
      if (source === null || file.parseStatus !== "ok" || /\.(call|apply|bind)$/.test(proof.excerpt)) continue;
      const a = nodes.get(edge.from)!, b = nodes.get(edge.to)!;
      function add(kind: ModuleTransfer["kind"], example: string) {
        const from = kind === "argument" ? a.moduleId : b.moduleId, to = kind === "argument" ? b.moduleId : a.moduleId;
        const key = JSON.stringify([from,to,kind]);
        const known = transfers.get(key);
        if (known) { known.edge.count++; if (known.edge.evidenceIds.length < 12) known.edge.evidenceIds.push(proof.id); }
        else transfers.set(key,{ kind, example, fileId, path: file.path, line: proof.range.start.line,
          edge: { id: key, from, to, kind: "CALLS", origin: "static", count: 1, evidenceIds: [proof.id] } });
      }
      const arg = /^\s*\(\s*([\p{ID_Start}_$][\p{ID_Continue}$]*|\d+(?:\.\d+)?)\s*(?=[,)])/u.exec(source.slice(proof.range.endOffset, proof.range.endOffset + 256));
      const owner = symbols.get(edge.from);
      if (owner && !returns.has(owner.id)) returns.set(owner.id, readSimpleReturn(source, owner, file.language));
      const ret = returns.get(edge.from);
      const directReturn = ret?.startOffset === proof.range.startOffset && returnedCall(ret.expression, proof.excerpt);
      if (arg) add("argument", `${a.name} 把 ${arg[1]} 作为首个实参传入 ${b.name}`);
      if (directReturn) add("return", `${a.name} 直接返回 ${b.name} 的调用结果`);
      if (arg || directReturn) matched++;
    }
  }
  return { snapshotId: snapshot.id, examined, matched, transfers: [...transfers.values()] };
}
