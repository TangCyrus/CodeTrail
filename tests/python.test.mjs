import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { analyzeProject, isSnapshotStale } from "../packages/analyzer/dist/index.js";
import { recommendReading } from "../packages/graph/dist/index.js";
import { gitCommand } from "./git-fixture.mjs";
import { findSymbol, tempProject } from "./helpers.mjs";
import { root } from "../scripts/acceptance-projects.mjs";

const example = path.join(root, "examples/python-order");
const digest = text => createHash("sha256").update(text).digest("hex");

function pythonAvailable(t, snapshot) {
  const missing = snapshot.diagnostics.find(item => ["PYTHON_UNAVAILABLE", "PYTHON_VERSION"].includes(item.code));
  if (!missing) return true;
  if (process.env.CODETRAIL_REQUIRE_PYTHON === "1") assert.fail(missing.message);
  t.skip(missing.message);
  return false;
}

test("Python resolves local package imports and static calls, with UTF-16 evidence in mixed projects", t => {
  const files = {
    "src/shop/__init__.py": "",
    "src/shop/pricing.py": "def total(value):\n    return value\n",
    "src/shop/service.py": '\uFEFFimport shop.pricing as price\r\nfrom .pricing import total as alias\r\nimport math\r\nfrom unknown_dependency import fn\r\n\r\nclass Order:\r\n    def value(self):\r\n        return self.dynamic()\r\n\r\nasync def submit():\r\n    return ("🧾报价", price.total(2), alias(3), Order(), math.ceil(1), fn())\r\n',
    "consumer.py": "from shop import service\ndef main():\n    return service.submit()\n",
    "frontend.ts": "export function frontend() { return 1; }",
    ".venv/lib/private.py": "def should_not_scan(): pass",
  };
  const project = tempProject(t, files);
  const snapshot = project.analyze();
  if (!pythonAvailable(t, snapshot)) return;
  assert.equal(snapshot.status, "complete");
  assert.equal(snapshot.analyzer.name, "codetrail-multilanguage");
  assert.ok(!isSnapshotStale(snapshot));
  assert.deepEqual(new Set(snapshot.files.map(file => file.language)), new Set(["py", "ts"]));
  assert.ok(!snapshot.files.some(file => file.path.includes(".venv")));
  const submit = findSymbol(snapshot, "src/shop/service.py", "submit");
  const total = findSymbol(snapshot, "src/shop/pricing.py", "total");
  const main = findSymbol(snapshot, "consumer.py", "main");
  const order = findSymbol(snapshot, "src/shop/service.py", "Order");
  assert.match(submit.signature, /^async def submit\(/);
  assert.equal(findSymbol(snapshot, "src/shop/service.py", "Order.value").parentId, order.id);
  const calls = snapshot.relations.filter(edge => edge.kind === "CALLS" && edge.from === submit.id && edge.to === total.id);
  const proofs = new Map(snapshot.evidence.map(item => [item.id, item]));
  assert.deepEqual(calls.map(edge => proofs.get(edge.evidenceId).excerpt), ["price.total", "alias"]);
  assert.ok(snapshot.relations.some(edge => edge.kind === "CALLS" && edge.from === main.id && edge.to === submit.id));
  assert.ok(snapshot.relations.some(edge => edge.kind === "CALLS" && edge.from === submit.id && edge.to === order.id));
  assert.ok(snapshot.relations.some(edge => edge.kind === "IMPORTS" && edge.to === total.fileId));
  for (const [excerpt, reason] of [["self.dynamic", "dynamic"], ["math.ceil", "external"], ["fn", "unresolved"]]) {
    assert.ok(snapshot.unresolved.some(item => item.kind === "CALLS" && item.reason === reason && proofs.get(item.evidenceId).excerpt === excerpt));
  }
  for (const proof of snapshot.evidence) {
    const file = snapshot.files.find(file => file.id === proof.fileId);
    const content = files[file.path];
    assert.equal(proof.fileHash, digest(content));
    assert.equal(proof.excerpt, content.slice(proof.range.startOffset, proof.range.endOffset));
  }
  const multiline = files["src/shop/service.py"].split("\r\n")[10];
  assert.equal(proofs.get(calls[0].evidenceId).range.start.column, multiline.indexOf("price.total") + 1);
  const focused = recommendReading(snapshot, undefined, { focusNodeIds: [main.id] });
  assert.ok(focused.readingOrder.some(step => step.node.id === submit.id && step.kind === "follow"));
  project.write("new.py", "print('another file')\n");
  assert.ok(isSnapshotStale(snapshot));
});

test("syntax errors degrade one Python file and ambiguous or rebound call targets stay unresolved", t => {
  const project = tempProject(t, {
    "__init__.py": "from .core import target as local\ndef direct(): return local()\n",
    "broken.py": "def broken(:\n",
    "core.py": "def target(): return 1\n",
    "src/core.py": "def target(): return 2\n",
    "use.py": "from core import target\ndef stable(): return 1\ndef use(stable): return stable()\ndef run(): return target()\ndef ok(): return 2\nok = lambda: 3\nok()\n",
  });
  const snapshot = project.analyze();
  if (!pythonAvailable(t, snapshot)) return;
  assert.equal(snapshot.status, "partial");
  assert.equal(snapshot.statistics.parseErrors, 1);
  assert.ok(snapshot.diagnostics.some(item => item.code === "PYTHON_SYNTAX" && item.path === "broken.py"));
  assert.ok(snapshot.files.some(file => file.path === "core.py" && file.parseStatus === "ok"));
  const calls = snapshot.relations.filter(edge => edge.kind === "CALLS");
  assert.deepEqual(calls.map(edge => [edge.from, edge.to]), [[findSymbol(snapshot, "__init__.py", "direct").id, findSymbol(snapshot, "core.py", "target").id]]);
  assert.ok(snapshot.unresolved.some(item => item.kind === "CALLS" && item.reason === "ambiguous"));
  assert.ok(snapshot.unresolved.some(item => item.kind === "CALLS" && item.reason === "dynamic"));
});

test("no interpreter preserves captured Python sources and cannot launch a project-local executable", t => {
  const project = tempProject(t, { "main.py": "print('example')", "python.exe": "fake interpreter", "python": "fake interpreter" });
  const previous = process.env.CODETRAIL_PYTHON;
  try {
    process.env.CODETRAIL_PYTHON = path.join(project.root, process.platform === "win32" ? "python.exe" : "python");
    let sources;
    const snapshot = analyzeProject({ rootDir: project.root }, { onSources: value => { sources = value; } });
    assert.equal(snapshot.status, "partial");
    assert.ok(snapshot.diagnostics.some(item => item.code === "PYTHON_UNAVAILABLE"));
    assert.equal(snapshot.statistics.parseErrors, 0);
    assert.equal(snapshot.files[0].parseStatus, "skipped");
    assert.equal(sources[0].content, "print('example')");
    assert.ok(!isSnapshotStale(snapshot));
  } finally {
    if (previous === undefined) delete process.env.CODETRAIL_PYTHON;
    else process.env.CODETRAIL_PYTHON = previous;
  }
});

test("real Python MCP uses a Git baseline, locates related tests, and preserves old and new evidence", { timeout: 30_000 }, async t => {
  if (!pythonAvailable(t, analyzeProject({ rootDir: example }))) return;
  const files = Object.fromEntries(["main.py", "orders/__init__.py", "orders/pricing.py", "orders/service.py", "tests/test_service.py"]
    .map(file => [file, readFileSync(path.join(example, file), "utf8")]));
  const client = new Client({ name: "codetrail-python-test", version: "1" });
  t.after(async () => { await client.close(); });
  const project = tempProject(t, files), cache = tempProject(t);
  gitCommand(project.root, ["init", "--quiet", "--initial-branch=main"]);
  gitCommand(project.root, ["add", "--all"]);
  gitCommand(project.root, ["commit", "--quiet", "-m", "Python baseline"]);
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(root, "apps/local/dist/cli.js"), "mcp", project.root, "--data-dir", cache.root], stderr: "pipe" });
  transport.stderr.resume();
  await client.connect(transport);
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: args });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result.structuredContent;
  }
  const overview = await call("project_overview", { refresh: true });
  assert.equal(overview.status, "complete");
  assert.equal(overview.stale, false);
  assert.equal(overview.analyzer.name, "python-ast");
  assert.deepEqual(overview.languages, ["py"]);
  const pin = { snapshotId: overview.snapshotId };
  const trace = 'Traceback (most recent call last):\n  File "main.py", line 5, in main\n  File "orders/service.py", line 10, in submit\nValueError: quantity';
  const beginner = await call("project_overview", { ...pin, beginner: { symptom: trace } });
  assert.equal(beginner.beginner.triage.leads.kind, "reported-location");
  assert.deepEqual(beginner.beginner.triage.leads.locations.map(item => item.path), ["orders/service.py", "main.py"]);
  assert.equal(beginner.beginner.triage.diagnosis, "unconfirmed");
  const found = await call("search_symbols", { ...pin, query: "submit" });
  const submit = found.results.find(node => node.path === "orders/service.py" && node.name === "submit");
  assert.ok(submit);
  const guide = await call("recommend_reading", { ...pin, focusNodeIds: [submit.id] });
  assert.ok(guide.readingOrder.some(step => step.node.name === "total" && step.kind === "follow"));
  const target = "orders/pricing.py", before = files[target], after = before.replace("unit_price * quantity", "unit_price * quantity + 1");
  project.write(target, after);
  const comparison = await call("compare_worktree", { refresh: true, limit: 1 });
  assert.equal(comparison.totals.changes, 1);
  assert.equal(comparison.stale, false);
  assert.deepEqual(comparison.status, { base: "complete", current: "complete" });
  for (const side of ["base", "current"]) {
    const pin = { comparisonId: comparison.comparisonId };
    const symbols = await call("compare_worktree", { ...pin, symbolQuery: "total", symbolSide: side, limit: 5 });
    const node = symbols.symbols.find(item => item.node.name === "total").node;
    const impact = await call("compare_worktree", { ...pin, focus: { side, nodeId: node.id }, limit: 10 });
    assert.ok(impact.paths.every(item => item.side === side));
    const testPath = impact.paths.find(item => item.test && item.target.path === "tests/test_service.py");
    assert.ok(testPath && testPath.steps.length === 2 && testPath.steps.every(step => step.kind === "CALLS"));
    const edge = testPath.steps.find(step => step.from.path === "orders/service.py");
    const evidence = await call("read_evidence", { ...pin, side, evidenceId: edge.evidenceId });
    assert.equal(evidence.snapshotId, comparison.snapshotIds[side]);
    assert.equal(evidence.evidence[0].excerpt, "calculate_total");
    const source = await call("read_evidence", { ...pin, side, nodeId: node.id });
    assert.equal(source.fileHash, digest(side === "base" ? before : after));
    assert.equal(source.matchesCurrentFile, side === "current");
  }
  project.write(target, before);
  assert.equal((await call("compare_worktree", { comparisonId: comparison.comparisonId, limit: 1 })).stale, true);
  assert.equal((await call("compare_worktree", { refresh: true, limit: 1 })).totals.changes, 0);
  assert.equal(gitCommand(project.root, ["status", "--porcelain"]), "");
});
