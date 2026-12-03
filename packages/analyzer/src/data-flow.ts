import { spawnSync } from "node:child_process";
import path from "node:path";
import ts from "typescript";
import type { AnalysisSnapshot, FlowReport, FlowValue, SourceFileRecord } from "@codetrail/shared";
import { interpreter } from "./python.js";
import { PYTHON_FLOW } from "./python-flow.js";

function tsFlows(file: SourceFileRecord, source: string, offset: number) {
  const ast = ts.createSourceFile(file.path, source, ts.ScriptTarget.Latest, true);
  const line = (n: ts.Node) => ast.getLineAndCharacterOfPosition(n.getStart(ast)).line + 1;
  const label = (n: ts.Node) => {
    const start = n.getStart(ast);
    return source.slice(start, Math.min(start + 80, n.end)).replace(/\s+/g, " ") + (n.end - start > 80 ? "…" : "");
  };
  function parse(n: ts.Expression, budget: { left: number }, depth: number): FlowValue {
    const node: FlowValue = { role: "value", label: label(n), line: line(n), inputs: [] };
    budget.left--;
    if (depth >= 4 || !budget.left) { node.label += "（表达式折叠）"; return node; }
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n)) return parse(n.expression, budget, depth + 1);
    const add = (via: string, child: ts.Expression) => {
      if (budget.left > 0) node.inputs.push({ via, value: parse(child, budget, depth + 1) });
    };
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      node.role = "call"; node.label = label(n.expression) + "(…)";
      const pos = ast.getLineAndCharacterOfPosition(n.expression.getStart(ast));
      node.line = pos.line + 1; node.calleeColumn = pos.character + 1;
      const args = n.arguments ?? [];
      args.slice(0, 6).forEach((arg,i) => add(`实参 ${i + 1}`, arg));
      if (node.inputs.length < args.length) node.label += "（部分输入）";
    } else if (ts.isBinaryExpression(n) && n.operatorToken.kind < ts.SyntaxKind.FirstAssignment) {
      node.role = "operation"; add("左操作数", n.left); add("右操作数", n.right);
      if (node.inputs.length < 2) node.label += "（部分输入）";
    } else if (ts.isAwaitExpression(n)) {
      node.role = "operation"; node.label = "await"; add("等待", n.expression);
    }
    return node;
  }
  const rows: FlowValue[] = [];
  let total = 0;
  function record(n: ts.Node, expr: ts.Expression, target?: string, via = "赋值") {
    const index = total++;
    if (index < offset || index >= offset + 12) return;
    const child = parse(expr, { left: 32 }, 0);
    rows.push(target ? { role: "sink", label: target, line: line(n), inputs: [{ via, value: child }] } : child);
  }
  const stack: { n: ts.Node; scope: string }[] = [{ n: ast, scope: "模块" }];
  while (stack.length) {
    const item = stack.pop()!, n = item.n;
    let scope = item.scope;
    if (ts.isFunctionLike(n)) {
      scope = n.name ? label(n.name) : ts.isVariableDeclaration(n.parent) ? label(n.parent.name) : "匿名函数";
      if (ts.isArrowFunction(n) && !ts.isBlock(n.body)) record(n, n.body, scope + " 返回值", "返回");
    }
    if (ts.isReturnStatement(n) && n.expression) record(n, n.expression, scope + " 返回值", "返回");
    else if (ts.isVariableDeclaration(n) && n.initializer && !ts.isFunctionLike(n.initializer)) record(n, n.initializer, label(n.name));
    else if (ts.isExpressionStatement(n)) {
      const e = n.expression;
      if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) record(n, e.right, label(e.left));
      else if (ts.isCallExpression(e)) record(n, e);
    }
    const pending: ts.Node[] = [];
    ts.forEachChild(n, child => { pending.push(child); });
    for (let i = pending.length - 1; i >= 0; i--) stack.push({ n: pending[i]!, scope });
  }
  return { total, statements: rows };
}

export function fileDataFlow(snapshot: AnalysisSnapshot, file: SourceFileRecord, source: string, offset: number): FlowReport {
  const report: FlowReport = { snapshotId: snapshot.id, fileId: file.id, offset, total: 0, statements: [] };
  if (file.parseStatus !== "ok") return { ...report, note: "此文件在快照中未完整解析，可打开保留源码查看。" };
  if (file.language === "py") {
    const exe = interpreter(snapshot.rootDir, snapshot.rootDir);
    if (!exe) return { ...report, note: "需要本机 Python 3.10+ 读取快照语法。" };
    const run = spawnSync(exe, ["-I", "-S", "-B", "-X", "utf8", "-c", PYTHON_FLOW], {
      cwd: path.dirname(exe), windowsHide: true, timeout: 4000, maxBuffer: 2 * 1024 * 1024,
      input: JSON.stringify({ text: source, offset }), encoding: "utf8",
    });
    if (run.error || run.status !== 0) return { ...report, note: "Python 数据流提取未完成，可继续查看快照源码。" };
    Object.assign(report, JSON.parse(run.stdout));
  } else Object.assign(report, tsFlows(file, source, offset));
  const proofById = new Map(snapshot.evidence.filter(p => p.fileId === file.id).map(p => [p.id,p]));
  const symbols = new Map(snapshot.symbols.map(s => [s.id,s]));
  const files = new Map(snapshot.files.map(f => [f.id,f]));
  const targets = new Map<string, Set<string>>();
  for (const edge of snapshot.relations) {
    if (edge.kind !== "CALLS" || edge.origin !== "static") continue;
    const proof = proofById.get(edge.evidenceId);
    if (!proof) continue;
    const key = `${proof.range.start.line}:${proof.range.start.column}:${proof.excerpt}`;
    const ids = targets.get(key) ?? new Set<string>(); ids.add(edge.to); targets.set(key,ids);
  }
  function enrich(value: FlowValue) {
    if (value.role === "call") {
      const ids = targets.get(`${value.line}:${value.calleeColumn}:${value.label.split("(…)")[0]}`);
      const s = ids?.size === 1 ? symbols.get([...ids][0]!) : undefined;
      if (s) value.declaration = { fileId: s.fileId, symbol: s.id, path: files.get(s.fileId)!.path };
    }
    value.inputs.forEach(input => enrich(input.value));
  }
  report.statements.forEach(enrich);
  return report;
}
