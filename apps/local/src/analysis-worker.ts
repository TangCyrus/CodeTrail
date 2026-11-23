import { parentPort, workerData } from "node:worker_threads";
import { analyzeProject } from "@codetrail/analyzer";
import type { AnalyzeRequest, CapturedSource } from "@codetrail/shared";

let sources: CapturedSource[] = [];
const { pythonProjectRoot, ...request } = workerData as AnalyzeRequest & { pythonProjectRoot?: string };
try {
  const snapshot = analyzeProject(request, {
    ...(pythonProjectRoot ? { pythonProjectRoot } : {}),
    onProgress: (phase) => parentPort!.postMessage({ type: "progress", phase }),
    onSources: (captured) => { sources = captured; },
  });
  parentPort!.postMessage({ type: "complete", snapshot, sources });
} catch (error) {
  parentPort!.postMessage({ type: "failed", error: error instanceof Error ? error.message : "代码分析失败" });
}
