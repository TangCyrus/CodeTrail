import type { ExplorerNode, ModuleAnalysis } from "./explorer.js";

export type GuideSource = ModuleAnalysis["sources"][number];

export interface ProjectGuide {
  snapshotId: string;
  triageMessages?: { text: string; path: string; line: number }[];
  firstRead: ExplorerNode | null;
  modules: {
    module: ExplorerNode;
    reasons: { label: string; source?: GuideSource }[];
    representative?: GuideSource;
  }[];
}
