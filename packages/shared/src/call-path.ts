import type { ExplorerNode } from "./explorer.js";

export interface CallPathBranch {
  target: ExplorerNode;
  kind: "CALLS" | "RENDERS";
  sites: number;
  fileId: string;
  evidenceId: string;
  path: string;
  line: number;
  column: number;
}

export interface CallPathStep {
  snapshotId: string;
  focusId: string;
  focus: ExplorerNode;
  offset: number;
  branches: CallPathBranch[];
  totalBranches: number;
  unresolvedCalls: number;
  externalCalls: number;
  /** More branch groups follow this page. */
  truncated: boolean;
}
