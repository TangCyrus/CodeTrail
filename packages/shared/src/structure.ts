import type { ExplorerEdge, ExplorerNode } from "./explorer.js";

export interface ModuleMetric {
  module: ExplorerNode;
  fanIn: number;
  fanOut: number;
  cycle: number | null;
}
export interface StructureReport {
  snapshotId: string;
  modules: ModuleMetric[];
  edges: ExplorerEdge[];
  cycles: string[][];
  gaps: number;
  external: number;
}

/** Inputs feed a single expression occurrence. Two identical names in different statements stay separate. */
export interface FlowValue {
  label: string;
  line: number;
  role: "value" | "operation" | "call" | "sink";
  inputs: { via: string; value: FlowValue }[];
  calleeColumn?: number;
  declaration?: { fileId: string; symbol: string; path: string };
}
export interface FlowReport {
  snapshotId: string;
  fileId: string;
  statements: FlowValue[];
  offset: number;
  total: number;
  note?: string;
}

export interface ModuleTransfer {
  edge: ExplorerEdge;
  kind: "argument" | "return";
  example: string;
  fileId: string;
  path: string;
  line: number;
}
export interface TransferReport {
  snapshotId: string;
  transfers: ModuleTransfer[];
  examined: number;
  matched: number;
}
