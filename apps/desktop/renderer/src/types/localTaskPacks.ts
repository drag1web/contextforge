import type { ContextComposerPreview, TaskClarification, TaskUnderstandingResponse } from "./index";
import type { DesktopGitHubIssueSource } from "../../../../../packages/shared/src/desktopGitHubIssues.js";

export interface LocalTaskPackSource {
  path: string;
  bytes: number;
}
export interface LocalTaskPackAuthoring {
  taskType: string;
  targetTool: string;
  templateId?: string;
  ruleProfileId?: string;
  enabledRuleIds: string[];
  customRules: string[];
  acceptanceCriteriaPresetId?: string;
  acceptanceCriteria: string[];
}

export interface LocalTaskPackPrepareInput {
  authoring?: LocalTaskPackAuthoring;
  previewId?: string;
  projectMemoryIds?: number[];
  githubIssue?: DesktopGitHubIssueSource;
  projectId: number;
  title: string;
  description: string;
  paths: string[];
}
export interface LocalTaskPackDocument {
  title: string;
  markdown: string;
  documentSha256: string;
}
export interface LocalTaskPackDraft extends LocalTaskPackDocument {
  draftId: string;
  projectId: number;
  projectName: string;
  sources: Array<LocalTaskPackSource & { sha256: string }>;
  bytes: number;
  expiresAt: number;
}
interface LocalTaskPackAnalysisInput {
  projectId: number;
  rawTask: string;
  taskType: string;
  targetTool: string;
  clarifications?: TaskClarification[];
  understandingSnapshotId?: string;
  reviewedUnderstandingSnapshotId?: string;
  performanceSessionId?: string;
}
export interface LocalSavedDocument extends LocalTaskPackDocument {
  desktopGitHubIssue?: DesktopGitHubIssueSource;
  id: number;
  revisionId: number;
  text: string;
  textSha256: string;
  authoring: {
    template: { name: string };
    ruleProfile: { name: string } | null;
    enabledRules: Array<{ title: string }>;
    customRules: string[];
    acceptanceCriteria: string[];
  } | null;
}
export type LocalTaskPackFormat = "md" | "txt";

export interface LocalTaskPackBridge {
  understand(input: LocalTaskPackAnalysisInput): Promise<TaskUnderstandingResponse>;
  preview(input: LocalTaskPackAnalysisInput): Promise<ContextComposerPreview>;
  candidates(projectId: number): Promise<LocalTaskPackSource[]>;
  prepare(input: LocalTaskPackPrepareInput): Promise<LocalTaskPackDraft>;
  prepare(input: { projectId: number; discardDraftId: string }): Promise<null>;
  prepareRevision(input: { packId: number; baseRevisionId: number; markdown: string }): Promise<LocalTaskPackDocument & { draftId: string; expiresAt: number }>;
  save(draftId: string, documentSha256: string, language: string): Promise<{ id: number; title: string; alreadySaved: boolean } | null>;
  open(packId: number, revisionId?: number): Promise<LocalSavedDocument>;
  copy(packId: number, revisionId?: number, format?: LocalTaskPackFormat): Promise<true>;
  export(packId: number, language: string, format?: LocalTaskPackFormat, revisionId?: number): Promise<boolean>;
}
