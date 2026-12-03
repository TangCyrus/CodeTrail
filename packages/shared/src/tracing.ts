import type { ExplorerNode, RelationKind } from "./index.js";

export interface TraceLocation { fileId: string; path: string; line: number; evidenceId?: string }
export interface ConnectionPath {
  snapshotId: string; from: ExplorerNode; to: ExplorerNode; found: boolean; limited: boolean;
  steps: { from: ExplorerNode; to: ExplorerNode; kind: RelationKind; source: TraceLocation }[];
}
export interface OriginStep {
  text: string; location: TraceLocation; boundary?: string; inputs: OriginStep[];
}
export interface ValueOrigin {
  snapshotId: string; root: OriginStep; limited: boolean;
}
