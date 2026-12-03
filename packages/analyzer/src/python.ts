import { spawnSync } from "node:child_process";
import { statSync, realpathSync } from "node:fs";
import path from "node:path";
import type { AnalysisDiagnostic, EvidenceRecord, RelationRecord, SourceFileRecord, SourceRange, SymbolRecord, UnresolvedRecord } from "@codetrail/shared";
import { hash, within, type ScannedFile } from "./scan.js";
import { PYTHON_PROGRAM } from "./python-program.js";

const id = (kind: string, value: string): string => `${kind}:${hash(value).slice(0, 24)}`;
const PYTHON_INPUT_BYTES = 8 * 1024 * 1024;
type Location = [number, number, number, number];
type Target = ["file", number] | ["symbol", number, number];
interface Unit {
  error: { message: string; line: number } | null;
  symbols: { name: string; qualified: string; kind: SymbolRecord["kind"]; parent: number | null; range: Location; signature: string; exported: boolean }[];
  links: { kind: "CALLS" | "IMPORTS" | "REFERENCES"; owner: number | null; range: Location; target: Target | null; reason: UnresolvedRecord["reason"] }[];
}
interface Output { version?: string; units?: Unit[]; unsupported?: boolean; budget?: boolean }
interface PythonGraph {
  version: string;
  files: SourceFileRecord[];
  symbols: SymbolRecord[];
  relations: RelationRecord[];
  unresolved: UnresolvedRecord[];
  evidence: EvidenceRecord[];
  diagnostics: AnalysisDiagnostic[];
}

/** Search absolute PATH entries only, never a launcher or executable from the analyzed project. */
export function interpreter(root: string, originalRoot: string): string | undefined {
  // Worker process.env keys are case-sensitive even on Windows, where PATH is often stored as Path.
  const environment = (name: string) => process.env[name] ?? (process.platform === "win32"
    ? Object.entries(process.env).find(([key]) => key.toUpperCase() === name)?.[1] : undefined);
  const command = environment("CODETRAIL_PYTHON");
  const names = process.platform === "win32" ? ["python.exe", "python3.exe"] : ["python3", "python"];
  const directories = (environment("PATH") ?? "").split(path.delimiter).map(value => value.replace(/^"|"$/g, "")).filter(value => path.isAbsolute(value));
  const candidates = command ? [command] : directories.flatMap(directory => names.map(name => path.join(directory, name)));
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate) || within(root, candidate) || within(originalRoot, candidate)) continue;
    if (process.platform === "win32" && !candidate.toLowerCase().endsWith(".exe")) continue;
    try {
      const resolved = realpathSync(candidate);
      if (within(root, resolved) || within(originalRoot, resolved) || !statSync(resolved).isFile()) continue;
      // Store aliases can launch a UI instead of returning a parser result.
      if (process.platform === "win32" && /(?:^|[\\/])WindowsApps[\\/]/i.test(candidate)) continue;
      return candidate;
    } catch { /* Try the next PATH candidate. */ }
  }
  return undefined;
}

function sourcePositions(text: string) {
  const lines = text.split(/\r\n|\r|\n/), offsets = [0];
  for (const newline of text.matchAll(/\r\n|\r|\n/g)) offsets.push(newline.index + newline[0].length);
  const bytes = new Map<number, Buffer>();
  function position(line: number, byte: number) {
    const original = lines[line - 1]!;
    const bom = line === 1 && original.startsWith("\uFEFF") ? 1 : 0;
    let data = bytes.get(line);
    if (!data) { data = Buffer.from(original.slice(bom)); bytes.set(line, data); }
    const column = (data.length === original.length - bom ? byte : data.subarray(0, byte).toString("utf8").length) + bom;
    return { line, column: column + 1, offset: offsets[line - 1]! + column };
  }
  function range([line, byte, endLine, endByte]: Location): SourceRange {
    const { offset: startOffset, ...start } = position(line, byte), { offset: endOffset, ...end } = position(endLine, endByte);
    return { start, end, startOffset, endOffset };
  }
  function firstLine(extent: SourceRange): SourceRange {
    const { line } = extent.start;
    const length = lines[line - 1]!.length;
    return { ...extent, end: { line, column: length + 1 }, endOffset: Math.min(extent.endOffset, offsets[line - 1]! + length),
      ...(extent.end.line === line ? { end: extent.end } : {}) };
  }
  return { lines, offsets, range, firstLine };
}

export function analyzePython(root: string, originals: ScannedFile[], originalRoot = root): PythonGraph {
  const inputs: ScannedFile[] = [];
  const graph: PythonGraph = { version: "unavailable", files: [], symbols: [], relations: [], unresolved: [], evidence: [], diagnostics: [] };
  const byPath = new Map<string, SourceFileRecord>();
  let bytes = 0, skipped = 0;
  for (const source of originals) {
    const file: SourceFileRecord = { id: id("file", source.path), path: source.path, language: "py", bytes: source.bytes, hash: source.hash,
      lineCount: source.text.split(/\r\n|\r|\n/).length, parseStatus: "skipped" };
    graph.files.push(file); byPath.set(file.path, file);
    if (bytes + source.bytes > PYTHON_INPUT_BYTES) { skipped++; continue; }
    bytes += source.bytes;
    inputs.push(source);
  }
  function warn(code: string, message: string): PythonGraph {
    graph.diagnostics.push({ code, message, severity: "warning" });
    return graph;
  }
  if (skipped) warn("PYTHON_INPUT_LIMIT", `${skipped} Python file(s) exceeded the 8 MiB parser input budget. Source remains available; relations may be incomplete.`);
  const command = interpreter(root, originalRoot);
  if (!command) return warn("PYTHON_UNAVAILABLE", "Python parsing requires Python 3.10+ on PATH or CODETRAIL_PYTHON set to an absolute interpreter path outside the project.");
  const result = spawnSync(command, ["-I", "-S", "-B", "-X", "utf8", "-c", PYTHON_PROGRAM], {
    cwd: path.dirname(process.execPath), input: JSON.stringify(inputs.map(file => [file.path, file.text])),
    encoding: "utf8", timeout: 12_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
  });
  if (result.error || result.status !== 0) return warn("PYTHON_PARSER_FAILED", "Python parsing did not finish within the supported environment or resource limits. Captured source remains available.");
  let output: Output;
  try { output = JSON.parse(result.stdout) as Output; }
  catch { return warn("PYTHON_PARSER_FAILED", "Python parser returned invalid output. Captured source remains available."); }
  if (output.unsupported) return warn("PYTHON_VERSION", "Python 3.10 or later is required for Python analysis.");
  if (output.budget) return warn("PYTHON_PARSE_LIMIT", "Python AST or graph extraction exceeded its budget. Choose a smaller project scope; captured source remains available.");
  if (!output.version || !output.units || output.units.length !== inputs.length) return warn("PYTHON_PARSER_FAILED", "Python parser returned an incomplete result.");
  graph.version = output.version;
  const files = inputs.map(source => byPath.get(source.path)!);
  const sources = inputs.map(source => sourcePositions(source.text));
  const symbols: SymbolRecord[][] = [];
  const evidence = new Map<string, EvidenceRecord>(), relations = new Map<string, RelationRecord>(), unresolved = new Map<string, UnresolvedRecord>();
  function proof(index: number, range: SourceRange): string {
    const file = files[index]!;
    const evidenceId = id("evidence", `${file.id}:${file.hash}:${range.startOffset}:${range.endOffset}`);
    if (!evidence.has(evidenceId)) evidence.set(evidenceId, { id: evidenceId, fileId: file.id, fileHash: file.hash,
      range, excerpt: inputs[index]!.text.slice(range.startOffset, range.endOffset), extractor: `python-ast@${graph.version}` });
    return evidenceId;
  }
  function edge(kind: RelationRecord["kind"], from: string, to: string, evidenceId: string) {
    const key = id("edge", `${kind}:${from}:${to}:${evidenceId}`);
    relations.set(key, { id: key, kind, from, to, evidenceId, origin: "static", resolution: kind === "CONTAINS" ? "syntax" : "python-binding",
      ...(kind === "CONTAINS" ? {} : { usage: "value" }) });
  }
  for (const [index, unit] of output.units.entries()) {
    const file = files[index]!, position = sources[index]!, list: SymbolRecord[] = [];
    symbols.push(list);
    file.parseStatus = unit.error ? "error" : "ok";
    if (unit.error) {
      const line = Math.max(1, Math.min(unit.error.line, file.lineCount)), startOffset = position.offsets[line - 1]!;
      const start = { line, column: 1 };
      graph.diagnostics.push({ code: "PYTHON_SYNTAX", severity: "error", path: file.path, message: unit.error.message,
        range: { start, end: start, startOffset, endOffset: startOffset } });
      continue;
    }
    for (const symbol of unit.symbols) {
      const range = position.range(symbol.range), symbolId = id("symbol", `${file.id}:${symbol.kind}:${symbol.qualified}:${range.startOffset}`);
      const parentId = symbol.parent === null ? file.id : list[symbol.parent]!.id;
      list.push({ id: symbolId, fileId: file.id, name: symbol.name, qualifiedName: symbol.qualified, kind: symbol.kind, parentId, range,
        signature: symbol.signature, exported: symbol.exported });
      edge("CONTAINS", parentId, symbolId, proof(index, position.firstLine(range)));
    }
  }
  for (const [index, unit] of output.units.entries()) for (const link of unit.links) {
    const from = link.owner === null ? files[index]!.id : symbols[index]![link.owner]!.id;
    const location = sources[index]!.range(link.range), evidenceId = proof(index, location);
    if (link.target) {
      const target = link.target[0] === "file" ? files[link.target[1]]! : symbols[link.target[1]]![link.target[2]]!;
      edge(link.kind, from, target.id, evidenceId);
    } else {
      const key = id("unresolved", `${link.kind}:${from}:${link.reason}:${evidenceId}`);
      unresolved.set(key, { id: key, from, kind: link.kind, reason: link.reason, evidenceId, candidateIds: [] });
    }
  }
  return { ...graph, symbols: symbols.flat(), relations: [...relations.values()], evidence: [...evidence.values()], unresolved: [...unresolved.values()] };
}
