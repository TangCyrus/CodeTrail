import type { AnalysisDiagnostic, ExplorerNode } from "./index.js";

export const TRIAGE_SYMPTOM_LIMIT = 6_000;

export interface TriageLocation {
  fileId: string;
  path: string;
  line?: number;
  evidenceId?: string;
  node?: ExplorerNode;
}

export interface InvestigationStep {
  title: string;
  reason: string;
  check: string;
  location: { fileId: string; path: string; line: number; evidenceId?: string };
  nodeId?: string;
  returnTarget?: string;
}

export interface InvestigationPlan {
  kind: "stack" | "dependency" | "message" | "symbol" | "symptom" | "unknown";
  candidates: { name: string; steps: InvestigationStep[] }[];
  hiddenCandidates: number;
  messageScanLimited: boolean;
  prompt: string;
}

export interface TriageReport {
  snapshotId: string;
  diagnosis: "unconfirmed";
  investigation?: InvestigationPlan;
  leads: {
    kind: "reported-location" | "name-match" | "none";
    locations: TriageLocation[];
    hiddenLocations: number;
  };
  stack: { supplied: number; ignored: number };
  analysisDiagnostics: {
    code: string;
    severity: AnalysisDiagnostic["severity"];
    message: string;
    path?: string | undefined;
    location?: TriageLocation;
  }[];
  hiddenAnalysisDiagnostics: number;
  nextSteps: string[];
}
