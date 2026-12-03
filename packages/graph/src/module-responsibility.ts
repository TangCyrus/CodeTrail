import type { ModuleAnalysis, RelationRecord, SymbolRecord } from "@codetrail/shared";
import type { ProjectExplorer } from "./explorer.js";
import { readSimpleReturn } from "./return-expression.js";

type Responsibility = NonNullable<ModuleAnalysis["responsibility"]>;
type ReturnValue = { expression: string; startOffset: number };
const short = (name: string) => name.length <= 70 ? name : name.slice(0, 69) + "…";

function declarationNote(source: string, symbol: SymbolRecord, python: boolean) {
  const start = symbol.range.startOffset;
  if (python) {
    const head = source.slice(start, Math.min(start + 640, symbol.range.endOffset));
    const doc = /^[^\r\n]*:[ \t]*\r?\n[ \t]+("""|''')([^\r\n]{4,160}?)\1[ \t]*(?:\r?\n|$)/u.exec(head);
    if (doc) return { text: doc[2]!, line: symbol.range.start.line + 1 };
  } else {
    const before = source.slice(Math.max(0, start - 1000), start).trimEnd();
    if (!before.endsWith("*/")) return null;
    const begin = before.lastIndexOf("/*");
    if (begin < 0 || !before.startsWith("/**", begin)) return null;
    const lines = before.slice(begin + 3, -2).split(/\r\n|\r|\n/).map(line => line.replace(/^\s*\*?\s*/u, "").trim()).filter(Boolean);
    const text = lines[0];
    if (text && !text.startsWith("@") && text.length <= 160) {
      const offset = Math.max(0, start - 1000) + begin;
      return { text, line: source.slice(0, offset).split(/\r\n|\r|\n/).length };
    }
  }
  return null;
}

function outerCall(value: ReturnValue) {
  const open = /^(?:new\s+)?([\w$]+(?:\.[\w$]+)*)\s*\(/u.exec(value.expression);
  if (!open) return null;
  let depth = 1;
  for (let i = open[0].length; i < value.expression.length; i++) {
    if (value.expression[i] === "(") depth++;
    if (value.expression[i] !== ")") continue;
    depth--;
    if (depth !== 0) continue;
    if (i !== value.expression.length - 1) return null;
    const name = open[1]!;
    const args = value.expression.slice(open[0].length, i);
    return { name, offset: value.startOffset + open[0].lastIndexOf(name),
      argument: { expression: args.trim(), startOffset: value.startOffset + open[0].length + args.length - args.trimStart().length } };
  }
  return null;
}

function parameters(symbol: SymbolRecord, symbols: SymbolRecord[], python: boolean): string[] {
  if (!python) return symbols.filter(item => item.kind === "parameter" && item.parentId === symbol.id).map(item => item.name);
  // Read only simple signatures. Commas inside defaults or annotations are not parameter separators.
  const args = /^(?:async )?def \w+\(([^()[\]{}='"\n]*)\)/u.exec(symbol.signature)?.[1];
  if (!args) return [];
  return args.split(",").flatMap(arg => {
    const match = /^\s*\*{0,2}([\p{L}_][\p{L}\p{N}_]*)(?:\s*:\s*[\w.]+)?\s*$/u.exec(arg);
    return match && !(symbol.kind === "method" && ["self", "cls"].includes(match[1]!)) ? [match[1]!] : [];
  });
}

/** Describe one representative implementation using only the inspected snapshot and its captured files. */
export function describeModule(explorer: ProjectExplorer, module: ModuleAnalysis, primaryId: string | undefined,
  declarations: Map<string, string>, readSource?: (fileId: string) => string | null): Responsibility {
  const { snapshot } = explorer;
  const symbols = new Map(snapshot.symbols.map(item => [item.id, item]));
  const files = new Map(snapshot.files.map(file => [file.id, file]));
  const proofs = new Map(snapshot.evidence.map(proof => [proof.id, proof]));
  const evidence: Responsibility["evidence"] = [];
  function cite(fileId: string, line: number, evidenceId?: string) {
    const file = files.get(fileId);
    if (file && !evidence.some(item => item.fileId === fileId && item.line === line))
      evidence.push({ fileId, path: file.path, line, ...(evidenceId ? { evidenceId } : {}) });
  }
  function citeEdge(edge: RelationRecord) {
    const proof = proofs.get(edge.evidenceId);
    if (proof) cite(proof.fileId, proof.range.start.line, proof.id);
  }
  const moduleSymbols = snapshot.symbols.filter(item => explorer.nodes.get(item.id)?.moduleId === module.moduleId);
  const primary = (primaryId && symbols.get(primaryId)) || moduleSymbols.find(item => item.exported) || moduleSymbols[0];
  if (!primary) {
    const file = module.sources[0];
    if (file) cite(file.fileId, 1);
    const kind = module.kind === "tests" ? "测试文件" : module.kind === "examples" ? "示例文件" : "源码文件";
    return { basis: "structure", text: `此目录收录${kind}。快照中缺少可说明处理过程的声明，可从代表文件开始阅读。`, evidence };
  }
  const primaryFile = files.get(primary.fileId)!;
  const primarySource = readSource?.(primary.fileId) ?? null;
  cite(primary.fileId, primary.range.start.line, declarations.get(primary.id));
  const note = primarySource && declarationNote(primarySource, primary, primaryFile.language === "py");
  const noteText = note ? `源码对 ${short(primary.name)} 的说明是「${note.text}」。` : "";
  if (!["function", "method", "variable", "property"].includes(primary.kind)) {
    const member = moduleSymbols.find(item => item.parentId === primary.id && item.kind === "method");
    if (member) cite(member.fileId, member.range.start.line, declarations.get(member.id));
    const kind = primary.kind === "class" ? "类" : primary.kind === "interface" ? "接口" : "声明";
    if (note) cite(primary.fileId, note.line);
    return { basis: note ? "source" : "structure", text: noteText + `这里定义了${kind} ${short(primary.name)}。${member ? `可从其方法 ${short(member.name)} 阅读具体实现。` : "可从该声明查看具体约定。"}`, evidence };
  }
  const args = parameters(primary, moduleSymbols, primaryFile.language === "py");
  const name = short(primary.qualifiedName);
  const intro = args.length ? `以 ${name} 为例，它接收 ${args.slice(0, 3).map(short).join("、")}${args.length > 3 ? "等参数" : ""}。` : `以 ${name} 为例。`;
  function returned(symbol: SymbolRecord) {
    const f = files.get(symbol.fileId);
    if (!f || f.parseStatus !== "ok" || !readSource) return null;
    const source = f.id === primaryFile.id ? primarySource : readSource(f.id);
    if (source === null) return null;
    const result = readSimpleReturn(source, symbol, f.language);
    if (!result || result.expression.length > 180) return null;
    return { ...result, line: source.slice(0, result.startOffset).split(/\r\n|\r|\n/).length };
  }
  const calls = snapshot.relations.filter(edge => edge.from === primary.id && edge.origin === "static" && (edge.kind === "CALLS" || edge.kind === "RENDERS"));
  function targetAt(call: NonNullable<ReturnType<typeof outerCall>>) {
    const at = calls.filter(edge => {
      const p = proofs.get(edge.evidenceId);
      return edge.kind === "CALLS" && p?.fileId === primaryFile.id && p.range.startOffset === call.offset && p.excerpt === call.name;
    });
    return at.length === 1 ? symbols.get(at[0]!.to) : undefined;
  }
  const result = returned(primary);
  if (result) {
    cite(primary.fileId, result.line);
    const outer = outerCall(result);
    const inner = outer && outerCall(outer.argument);
    const callee = inner && targetAt(inner);
    if (outer && callee) {
      const innerResult = returned(callee);
      const product = innerResult && /^([\w$]+)\s*\*\s*([\w$]+)$/u.exec(innerResult.expression);
      const receiver = targetAt(outer)?.name ?? outer.name;
      if (product && innerResult) {
        cite(callee.fileId, innerResult.line);
        return { basis: "source", text: intro + `${short(callee.name)} 将 ${short(product[1]!)} 与 ${short(product[2]!)} 相乘。${name} 将计算结果传给 ${short(receiver)}，并返回这次调用的结果。`, evidence };
      }
      return { basis: "source", text: intro + `它把 ${short(callee.name)} 的结果传给 ${short(receiver)}，再返回这次调用的结果。`, evidence };
    }
    return { basis: "source", text: intro + `它返回 ${result.expression} 的值。`, evidence };
  }
  const edge = calls.find(item => item.evidenceId === module.internalRelation?.evidenceId) ?? calls[0];
  const target = edge && explorer.nodes.get(edge.to);
  const annotation = /(?:\)\s*->\s*|\):\s*)([\w.]+(?:<[\w.]+>)?)$/u.exec(primary.signature)?.[1];
  if (edge && target) citeEdge(edge);
  if (note) cite(primary.fileId, note.line);
  const action = edge && target ? `其实现${edge.kind === "RENDERS" ? "使用组件" : "调用"} ${short(target.name)}。` : "";
  return { basis: note ? "source" : "structure", text: noteText + intro + action + (annotation ? `签名标注的返回类型为 ${short(annotation)}。` : action ? "" : "从这处声明可以核对其具体用途。"), evidence };
}
