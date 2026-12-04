type ReadinessBand = "weak" | "attention" | "stable" | "ready";
type PackMode = "assisted" | "fallback" | "template";
type ReportIssue = { key: string; label: string };
type Frequency = { key: string; count: number };
type ReportProject = {
  id: number;
  name: string;
  readinessScore: number;
  detectedStack?: readonly string[];
  readinessReport?: { checks?: readonly (ReportIssue & { passed: boolean })[] } | null;
};
type PackMetadata = { generationUsedFallback?: boolean; generationMode?: string };
type ReportPack = PackMetadata & { id: number; createdAt: string; targetTool: string; taskType: string };

export function reportReadinessBand(score: number): ReadinessBand;
export function reportReadinessBand(score: number | null): ReadinessBand | "empty";
export function reportPackMode(pack: PackMetadata): PackMode;
export function reportProjectIssues(project: ReportProject): ReportIssue[];
export function reportCategory(value: string | null | undefined): string;
export function summarizeWorkspaceReport<P extends ReportProject, T extends ReportPack>(
  projects: readonly P[],
  taskPacks: readonly T[],
): {
  averageReadiness: number | null;
  readinessCounts: Record<ReadinessBand, number>;
  inReadinessOrder: P[];
  attentionProjects: P[];
  priorityProject?: P;
  projectIssues: Map<number, ReportIssue[]>;
  topIssues: (ReportIssue & { count: number; projects: string[] })[];
  missingAgentsCount: number;
  topStack?: string;
  targets: Frequency[];
  taskTypes: Frequency[];
  modeCounts: Record<PackMode, number>;
  recentTaskPacks: T[];
};
