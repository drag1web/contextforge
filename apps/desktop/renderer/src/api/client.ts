import type {
  AcceptanceCriteriaPreset,
  AppSettings,
  GitDiffSummaryResult,
  GitHubAuthPollResult,
  GitHubCreatedIssueLink,
  GitHubDeviceAuthStart,
  GitHubIntegrationStatus,
  GitHubIssueReference,
  GitHubIssuesListResult,
  GitHubIssueTaskPackSource,
  GitHubRepositoryLink,
  GitHubRepositoryLinkCandidate,
  GitStatusResult,
  AiProviderModel,
  AiProviderStatus,
  ContextForgeMcpStatus,
  ContextForgeMcpTestResult,
  OllamaModel,
  OllamaStatus,
  Project,
  ProjectContextFile,
  ProjectMemory,
  ProjectMemoryInput,
  PromptTemplate,
  RuleItem,
  RuleProfile,
  RuleProfilesCatalog,
  StorageAuditResult,
  WorkspaceBackupExportResult,
  TaskPack,
  TaskPackRevisionHistory,
  TaskPackRevisionDetail,
  TaskPackWorkflowState,
  TaskPackLifecycleRequest,
  TaskPackReviewRequest,
  CreateTaskPackDraftRequest,
  UpdateTaskPackDraftRequest,
  DiscardTaskPackDraftRequest,
  MaterializeTaskPackDraftRequest,
  MaterializeTaskPackDraftResponse,
  TaskPackPersistedDraftSummary,
  TaskPackPersistedDraftView,
  WorkspaceSearchResponse,
  ContextComposerPreview,
  ContextComposerFileSearchResponse,
  ContextComposerFileSnippetResponse,
  TaskUnderstandingResponse,
  UpdateAppSettingsInput,
} from "../types";
import type { ProjectRegistrations } from "../types/projectRegistrations";
import i18n from "../i18n";
import { parseTaskPackWorkflowIndex } from "../utils/taskPackWorkflowIndex";
import { assertTaskPackRevisionReadId, parseTaskPackRevisionHistoryResponse,
  parseTaskPackRevisionDetailResponse } from "../utils/taskPackRevisionHistory";


export class ApiRequestError extends Error {
  status: number;
  code?: string;
  data: unknown;

  constructor(message: string, status: number, data: unknown) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.data = data;
    this.code =
      data && typeof data === "object" && "code" in data
        ? String((data as { code?: unknown }).code ?? "")
        : undefined;
  }
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const error = (code: string, status: number) => {
    const ru = window.document.documentElement.lang.toLowerCase().startsWith("ru");
    const message = code === "desktop_access_denied" && (url.endsWith("/git-worktree") || url.endsWith("/git-task-pack-scope"))
      ? i18n.t("projectDetailsPage.gitStatus.readRequired")
      : code === "desktop_catalog_conflict"
      ? (ru ? "Элемент используется в каталоге или достигнут лимит." : "The entry is in use or the catalog limit has been reached.")
      : status === 403
      ? (ru ? "Операция недоступна в сеансе чтения." : "Operation unavailable in the READ session.")
      : (ru ? "Локальный backend недоступен." : "The local backend is unavailable.");
    return new ApiRequestError(message, status, { code });
  };
  const bridge = window.contextforge?.readonlyBackend;
  if (!bridge) throw error("desktop_disconnected", 503);
  let result: Awaited<ReturnType<typeof bridge.request>>;
  try {
    const body = typeof options?.body === "string" ? JSON.parse(options.body) : undefined;
    result = await bridge.request({ method: options?.method ?? "GET", path: url, ...(body === undefined ? {} : { body }) });
  } catch {
    throw error("desktop_transport_failed", 503);
  }
  const data = result.data;
  if (typeof data !== "object" || data === null || !("ok" in data) || data.ok !== true || result.status !== 200) {
    const code = typeof data === "object" && data !== null && "code" in data && typeof data.code === "string" ? data.code : "desktop_request_failed";
    throw error(code, result.status);
  }
  return data as T;
}

export async function getGitHubIntegrationStatus(): Promise<GitHubIntegrationStatus> {
  const data = await request<{ ok: true; status: GitHubIntegrationStatus }>(
    "/integrations/github/status",
  );

  return data.status;
}

export async function startGitHubDeviceAuth(): Promise<GitHubDeviceAuthStart> {
  const data = await request<{ ok: true; auth: GitHubDeviceAuthStart }>(
    "/integrations/github/auth/start",
    { method: "POST" },
  );

  return data.auth;
}

export async function pollGitHubDeviceAuth(
  sessionId: string,
): Promise<GitHubAuthPollResult> {
  const data = await request<{ ok: true; result: GitHubAuthPollResult }>(
    "/integrations/github/auth/poll",
    {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    },
  );

  return data.result;
}

export async function signOutGitHub(): Promise<GitHubIntegrationStatus> {
  const data = await request<{ ok: true; status: GitHubIntegrationStatus }>(
    "/integrations/github/sign-out",
    { method: "POST" },
  );

  return data.status;
}

export async function getContextForgeMcpStatus(): Promise<ContextForgeMcpStatus> {
  const data = await request<{ ok: true; status: ContextForgeMcpStatus }>(
    "/integrations/mcp/status",
  );
  return data.status;
}

export async function updateContextForgeMcpSettings(input: {
  enabled?: boolean;
  allowCreateTaskPacks?: boolean;
}): Promise<ContextForgeMcpStatus> {
  const data = await request<{ ok: true; status: ContextForgeMcpStatus }>(
    "/integrations/mcp/settings",
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
  return data.status;
}

export async function testContextForgeMcpConnection(): Promise<ContextForgeMcpTestResult> {
  const data = await request<{ ok: true; result: ContextForgeMcpTestResult }>(
    "/integrations/mcp/test",
    { method: "POST" },
  );
  return data.result;
}

export async function getProjects(): Promise<Project[]> {
  const data = await request<{ ok: true; projects: Project[] }>("/projects");
  return data.projects;
}

export async function getWorkspaceProjects(): Promise<{ projects: Project[]; registrations: ProjectRegistrations }> {
  const { projects, registrations } = await request<{ ok: true; projects: Project[]; registrations: ProjectRegistrations }>("/projects");
  return { projects, registrations };
}

export async function addProject(localPath: string): Promise<Project> {
  const data = await request<{ ok: true; project: Project }>("/projects", {
    method: "POST",
    body: JSON.stringify({ localPath }),
  });

  return data.project;
}

export async function rescanProject(projectId: number): Promise<Project> {
  const data = await request<{ ok: true; project: Project }>(
    `/projects/${projectId}/rescan`,
    {
      method: "POST",
    },
  );

  return data.project;
}

export async function getProjectGitHubRepositoryLink(
  projectId: number,
  options: { refresh?: boolean } = {},
): Promise<GitHubRepositoryLinkCandidate> {
  const searchParams = new URLSearchParams();

  if (options.refresh) {
    searchParams.set("refresh", "true");
  }

  const query = searchParams.toString();
  const data = await request<{
    ok: true;
    candidate: GitHubRepositoryLinkCandidate;
  }>(`/projects/${projectId}/github/link${query ? `?${query}` : ""}`);

  return data.candidate;
}

export async function initializeProjectGitRepository(
  projectId: number,
): Promise<GitHubRepositoryLinkCandidate> {
  const data = await request<{
    ok: true;
    candidate: GitHubRepositoryLinkCandidate;
  }>(`/projects/${projectId}/git/init`, { method: "POST" });

  return data.candidate;
}

export async function setProjectGitHubOriginRemote(
  projectId: number,
  input: {
    owner: string;
    repo: string;
    overwrite?: boolean;
    initIfMissing?: boolean;
  },
): Promise<GitHubRepositoryLinkCandidate> {
  const data = await request<{
    ok: true;
    candidate: GitHubRepositoryLinkCandidate;
  }>(`/projects/${projectId}/github/remote`, {
    method: "POST",
    body: JSON.stringify(input),
  });

  return data.candidate;
}

export async function linkProjectGitHubRepository(
  projectId: number,
  input: {
    owner?: string;
    repo?: string;
    source?: "remote-origin" | "manual";
  } = {},
): Promise<{
  link: GitHubRepositoryLink;
  candidate: GitHubRepositoryLinkCandidate;
}> {
  const data = await request<{
    ok: true;
    link: GitHubRepositoryLink;
    candidate: GitHubRepositoryLinkCandidate;
  }>(`/projects/${projectId}/github/link`, {
    method: "POST",
    body: JSON.stringify(input),
  });

  return {
    link: data.link,
    candidate: data.candidate,
  };
}

export async function unlinkProjectGitHubRepository(
  projectId: number,
): Promise<GitHubRepositoryLinkCandidate> {
  const data = await request<{
    ok: true;
    candidate: GitHubRepositoryLinkCandidate;
  }>(`/projects/${projectId}/github/link`, { method: "DELETE" });

  return data.candidate;
}

export async function getProjectGitHubIssues(
  projectId: number,
  options: {
    state?: "open" | "closed" | "all";
    search?: string;
    labels?: string;
    perPage?: number;
  } = {},
): Promise<GitHubIssuesListResult> {
  const searchParams = new URLSearchParams();

  if (options.state) {
    searchParams.set("state", options.state);
  }

  if (options.search?.trim()) {
    searchParams.set("search", options.search.trim());
  }

  if (options.labels?.trim()) {
    searchParams.set("labels", options.labels.trim());
  }

  if (options.perPage) {
    searchParams.set("perPage", String(options.perPage));
  }

  const query = searchParams.toString();
  const data = await request<{ ok: true; result: GitHubIssuesListResult }>(
    `/projects/${projectId}/github/issues${query ? `?${query}` : ""}`,
  );

  return data.result;
}

export async function getProjectGitHubIssue(
  projectId: number,
  issueNumber: number,
): Promise<{ repository: GitHubRepositoryLink; issue: GitHubIssueReference }> {
  const data = await request<{
    ok: true;
    repository: GitHubRepositoryLink;
    issue: GitHubIssueReference;
  }>(`/projects/${projectId}/github/issues/${issueNumber}`);

  return {
    repository: data.repository,
    issue: data.issue,
  };
}

export type ProjectGitHead =
  | { state: "branch"; branch: string }
  | { state: "detached"; oid: string }
  | { state: "missing" | "unsupported" };

export async function getProjectGitHead(projectId: number): Promise<ProjectGitHead> {
  const data = await request<{ ok: true; head: ProjectGitHead }>(`/projects/${projectId}/git-head`);
  return data.head;
}

export async function getProjectGitStatus(
  projectId: number,
): Promise<GitStatusResult> {
  const data = await request<{ ok: true; status: GitStatusResult }>(
    `/projects/${projectId}/git/status`,
  );

  return data.status;
}

export async function getProjectGitDiffSummary(
  projectId: number,
): Promise<GitDiffSummaryResult> {
  return (await getDesktopGitWorktree(projectId)).diffSummary;
}

export async function getDesktopProjectGitStatus(projectId: number): Promise<GitStatusResult> {
  return (await getDesktopGitWorktree(projectId)).status;
}

export type SavedTaskPackScope =
  | { kind: "missing" }
  | { kind: "unknown"; title: string }
  | { kind: "known"; title: string; paths: string[] };

export async function getDesktopTaskPackScope(projectId: number): Promise<SavedTaskPackScope> {
  const { scope } = await request<{ ok: true; scope: SavedTaskPackScope }>(`/projects/${projectId}/git-task-pack-scope`);
  return scope;
}

export async function getDesktopGitWorktree(projectId: number) {
  type Result = { kind: "ready"; status: GitStatusResult; diffSummary: GitDiffSummaryResult }
    | { kind: "missing" | "unsupported" | "unavailable" | "read_error" | "limited" };
  const { result } = await request<{ ok: true; result: Result }>(`/projects/${projectId}/git-worktree`);
  if (result.kind === "ready") return result;
  if (result.kind !== "missing") {
    throw new ApiRequestError(i18n.t(`projectDetailsPage.gitStatus.failure.${result.kind}`), 503, { code: "git_" + result.kind });
  }
  const common = { isGitRepo: false, projectRoot: ".", repositoryRoot: null, branch: null, dirty: false, warnings: [] };
  return {
    status: {
      ...common, staged: [], unstaged: [], untracked: [], latestCommit: null, isDetachedHead: false,
      summary: { stagedCount: 0, unstagedCount: 0, untrackedCount: 0, totalChanged: 0, isTruncated: false },
    },
    diffSummary: {
      ...common, files: [], generatedAt: new Date().toISOString(),
      totals: { filesChanged: 0, additions: 0, deletions: 0, stagedFiles: 0, unstagedFiles: 0, untrackedFiles: 0, binaryFiles: 0, isTruncated: false },
    },
  };
}

export async function getProjectContextFiles(
  projectId: number,
): Promise<ProjectContextFile[]> {
  const data = await request<{
    ok: true;
    files: ProjectContextFile[];
  }>(`/projects/${projectId}/context-files`);

  return data.files;
}

export async function getProjectContextFile(
  projectId: number,
  fileName: ProjectContextFile["fileName"],
) {
  return request<{
    ok: true;
    markdown: string;
    contextFile: ProjectContextFile;
    agentsFile: { path: string; exists: boolean };
  }>(`/projects/${projectId}/context-files/${encodeURIComponent(fileName)}`);
}

export async function getProjectMemories(
  projectId: number,
): Promise<ProjectMemory[]> {
  const data = await request<{ ok: true; memories: ProjectMemory[] }>(
    `/projects/${projectId}/memories`,
  );

  return data.memories;
}

function projectNotePath(projectId: number, memoryId?: number) {
  const path = "/projects/" + projectId + (window.contextforge?.readonlyBackend ? "/notes" : "/memories");
  return memoryId === undefined ? path : path + "/" + memoryId;
}

export async function createProjectMemory(
  projectId: number,
  input: ProjectMemoryInput,
): Promise<ProjectMemory> {
  const data = await request<{ ok: true; memory: ProjectMemory }>(
    projectNotePath(projectId),
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );

  return data.memory;
}

export async function updateProjectMemory(
  projectId: number,
  memoryId: number,
  input: Partial<ProjectMemoryInput>,
): Promise<ProjectMemory> {
  const data = await request<{ ok: true; memory: ProjectMemory }>(
    projectNotePath(projectId, memoryId),
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );

  return data.memory;
}

export async function deleteProjectMemory(
  projectId: number,
  memoryId: number,
): Promise<void> {
  await request<{ ok: true }>(projectNotePath(projectId, memoryId), {
    method: "DELETE",
  });
}

export async function getAgentsPreview(
  projectId: number,
) {
  return request<{
    ok: true;
    markdown: string;
    projectMemories: ProjectMemory[];
    agentsFile: { path: string; exists: boolean };
  }>(`/projects/${projectId}/agents-document/preview`);
}

export async function getStorageAudit(): Promise<StorageAuditResult> {
  const data = await request<{ ok: true; audit: StorageAuditResult }>(
    "/storage/audit",
  );

  return data.audit;
}

export async function exportWorkspaceBackup(): Promise<WorkspaceBackupExportResult> {
  const data = await request<{ ok: true; backup: WorkspaceBackupExportResult }>(
    "/storage/backups/export",
    { method: "POST" },
  );

  return data.backup;
}

export async function getTaskPacks(): Promise<TaskPack[]> {
  const data = await request<{ ok: true; taskPacks: TaskPack[] }>(
    "/task-packs",
  );
  return data.taskPacks;
}

export async function getTaskPack(taskPackId: number): Promise<TaskPack> {
  const data = await request<{ ok: true; taskPack: TaskPack }>(
    `/task-packs/${taskPackId}`,
  );
  return data.taskPack;
}

export async function getTaskPackWorkflow(taskPackId: number): Promise<TaskPackWorkflowState> {
  const data = await request<{ ok: true; workflow: TaskPackWorkflowState }>(`/task-packs/${taskPackId}/workflow`);
  return data.workflow;
}

export async function getTaskPackRevisionHistory(taskPackId: number): Promise<TaskPackRevisionHistory> {
  assertTaskPackRevisionReadId(taskPackId);
  return parseTaskPackRevisionHistoryResponse(await request<unknown>(`/task-packs/${taskPackId}/revisions`), taskPackId);
}

export async function getTaskPackRevisionDetail(taskPackId: number, revisionId: number): Promise<TaskPackRevisionDetail> {
  assertTaskPackRevisionReadId(taskPackId);
  assertTaskPackRevisionReadId(revisionId);
  return parseTaskPackRevisionDetailResponse(
    await request<unknown>(`/task-packs/${taskPackId}/revisions/${revisionId}`), taskPackId, revisionId);
}

export async function getCurrentTaskPackWorkflowSummaries() {
  return parseTaskPackWorkflowIndex(await request<unknown>("/task-packs/workflows/current"));
}

export async function transitionTaskPackLifecycle(taskPackId: number, input: TaskPackLifecycleRequest): Promise<void> {
  await request<{ ok: true }>(`/task-packs/${taskPackId}/transitions`, {
    method: "POST",
    body: JSON.stringify({ expectedLifecycleVersion: input.expectedLifecycleVersion, action: input.action }),
  });
}

export async function transitionTaskPackRevisionReview(
  taskPackId: number, revisionId: number, input: TaskPackReviewRequest,
): Promise<void> {
  await request<{ ok: true }>(`/task-packs/${taskPackId}/revisions/${revisionId}/review-events`, {
    method: "POST",
    body: JSON.stringify({ expectedLifecycleVersion: input.expectedLifecycleVersion,
      expectedReviewState: input.expectedReviewState, action: input.action }),
  });
}

function desktopDraftPath(id?: string) {
  const root = window.contextforge?.readonlyBackend ? "/desktop-drafts" : "/task-pack-drafts";
  return id ? root + "/" + encodeURIComponent(id) : root;
}

export async function listActiveTaskPackDrafts(
  projectId?: number,
): Promise<TaskPackPersistedDraftSummary[]> {
  const query = new URLSearchParams({ state: "active" });
  if (projectId !== undefined) query.set("projectId", String(projectId));
  const data = await request<{ ok: true; drafts: TaskPackPersistedDraftSummary[] }>(
    window.contextforge?.readonlyBackend
      ? (projectId === undefined ? desktopDraftPath() : desktopDraftPath() + "/project/" + projectId)
      : `/task-pack-drafts?${query.toString()}`,
  );
  return data.drafts;
}

export async function getTaskPackDraft(draftId: string): Promise<TaskPackPersistedDraftView> {
  const data = await request<{ ok: true; draft: TaskPackPersistedDraftView }>(
    desktopDraftPath(draftId),
  );
  return data.draft;
}

export async function createTaskPackDraft(
  input: CreateTaskPackDraftRequest,
): Promise<TaskPackPersistedDraftView> {
  const body: CreateTaskPackDraftRequest = {
    projectId: input.projectId,
    taskPackId: input.taskPackId,
    baseRevisionId: input.baseRevisionId,
    content: input.content,
  };
  const data = await request<{ ok: true; draft: TaskPackPersistedDraftView }>(
    desktopDraftPath(),
    { method: "POST", body: JSON.stringify(body) },
  );
  return data.draft;
}

export async function updateTaskPackDraft(
  draftId: string,
  input: UpdateTaskPackDraftRequest,
): Promise<TaskPackPersistedDraftView> {
  const body: UpdateTaskPackDraftRequest = {
    expectedDraftVersion: input.expectedDraftVersion,
    content: input.content,
  };
  const data = await request<{ ok: true; draft: TaskPackPersistedDraftView }>(
    desktopDraftPath(draftId),
    { method: "PATCH", body: JSON.stringify(body) },
  );
  return data.draft;
}

export async function discardTaskPackDraft(
  draftId: string,
  expectedDraftVersion: number,
): Promise<TaskPackPersistedDraftView> {
  const body: DiscardTaskPackDraftRequest = { expectedDraftVersion };
  const data = await request<{ ok: true; draft: TaskPackPersistedDraftView }>(
    desktopDraftPath(draftId) + "/discard",
    { method: "POST", body: JSON.stringify(body) },
  );
  return data.draft;
}

export async function materializeTaskPackDraft(
  draftId: string,
  expectedDraftVersion: number,
): Promise<MaterializeTaskPackDraftResponse> {
  const body: MaterializeTaskPackDraftRequest = { expectedDraftVersion };
  return request<MaterializeTaskPackDraftResponse>(
    `/task-pack-drafts/${encodeURIComponent(draftId)}/materialize`,
    { method: "POST", body: JSON.stringify(body) },
  );
}

export async function importCloudTaskPack(input: {
  projectId: number;
  deliveryId: string;
  source: {
    taskPackId: string;
    originInstallationId: string;
    originTaskPackId?: number;
    originRevisionId?: number;
    projectName?: string;
  };
  taskPack: {
    title: string;
    rawTask: string;
    taskType: string;
    targetTool: string;
    generatedPrompt: string;
  };
}): Promise<{ taskPack: TaskPack; imported: boolean }> {
  const data = await request<{
    ok: true;
    taskPack: TaskPack;
    imported: boolean;
  }>("/task-packs/import", {
    method: "POST",
    body: JSON.stringify(input),
  });

  return { taskPack: data.taskPack, imported: data.imported };
}

export async function getSelectorDiagnosticsHistory() {
  const data = await request<{ ok: true; history: import("../types").SelectorPipelineDiagnostics[] }>(
    "/settings/selector-diagnostics",
  );
  return data.history;
}

export async function clearSelectorDiagnosticsHistory() {
  await request<{ ok: true }>("/settings/selector-diagnostics", { method: "DELETE" });
}

export async function understandTaskPack(input: {
  projectId: number;
  rawTask: string;
  taskType: string;
  targetTool: string;
  clarifications?: import("../types").TaskClarification[];
  performanceSessionId?: string;
  understandingSnapshotId?: string;
}): Promise<TaskUnderstandingResponse> {
  const local = window.contextforge?.localTaskPacks?.understand;
  if (local) return local(input);
  const data = await request<{ ok: true } & TaskUnderstandingResponse>(
    "/task-packs/understand",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );

  return {
    understandingSnapshotId: data.understandingSnapshotId,
    understandingSnapshotReused: Boolean(data.understandingSnapshotReused),
    taskUnderstanding: data.taskUnderstanding,
    interaction: data.interaction,
    clarifications: data.clarifications ?? [],
    taskIntent: data.taskIntent,
    inventorySummary: data.inventorySummary,
    performanceDiagnostics: data.performanceDiagnostics,
  };
}

export async function createTaskPack(input: {
  projectId: number;
  rawTask: string;
  taskType: string;
  targetTool: string;
  selectedFilePaths?: string[];
  clarifications?: import("../types").TaskClarification[];
  performanceSessionId?: string;
  understandingSnapshotId?: string;
  reviewedUnderstandingSnapshotId?: string;

  templateId?: string;
  ruleProfileId?: string;
  enabledRuleIds?: string[];
  customRules?: string[];
  acceptanceCriteriaPresetId?: string;
  acceptanceCriteria?: string[];
  githubIssueSource?: GitHubIssueTaskPackSource;
}): Promise<TaskPack> {
  const data = await request<{ ok: true; taskPack: TaskPack }>("/task-packs", {
    method: "POST",
    body: JSON.stringify(input),
  });

  return data.taskPack;
}

export async function updateTaskPackContent(
  taskPackId: number,
  input: {
    expectedCurrentRevisionId: number;
    rawTask?: string;
    generatedPrompt?: string;
  },
): Promise<TaskPack> {
  const data = await request<{ ok: true; taskPack: TaskPack }>(
    `/task-packs/${taskPackId}/content`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );

  return data.taskPack;
}

export async function createGitHubIssueFromTaskPack(
  taskPackId: number,
  input: {
    title: string;
    body: string;
    labels?: string[];
  },
): Promise<{
  taskPack: TaskPack;
  issue: GitHubIssueReference;
  githubCreatedIssue: GitHubCreatedIssueLink;
}> {
  const data = await request<{
    ok: true;
    taskPack: TaskPack;
    issue: GitHubIssueReference;
    githubCreatedIssue: GitHubCreatedIssueLink;
  }>(`/task-packs/${taskPackId}/github/issue`, {
    method: "POST",
    body: JSON.stringify(input),
  });

  return {
    taskPack: data.taskPack,
    issue: data.issue,
    githubCreatedIssue: data.githubCreatedIssue,
  };
}

export async function getOllamaStatus(): Promise<OllamaStatus> {
  const data = await request<{ ok: true; ollama: OllamaStatus }>(
    "/ollama/health",
  );
  return data.ollama;
}

export async function getOllamaModels(): Promise<OllamaModel[]> {
  const data = await request<{ ok: true; models: OllamaModel[] }>(
    "/ollama/models",
  );
  return data.models;
}

export async function getAppSettings(): Promise<AppSettings> {
  const data = await request<{ ok: true; settings: AppSettings }>("/settings");
  return data.settings;
}

export interface DesktopStorageStatus {
  driver: "sqlite";
  currentVersion: number;
  latestVersion: number;
  status: "ready" | "needs_migration";
  pendingCount: number;
}

export async function getDesktopStorageStatus(): Promise<DesktopStorageStatus> {
  const data = await request<{ ok: true; storage: DesktopStorageStatus }>("/settings/storage-status");
  return data.storage;
}

type DesktopPreferences = Partial<Pick<AppSettings,
  "defaultTaskType" | "defaultTargetTool" | "taskUnderstandingInteractionMode" |
  "contextQualityMode" | "selectorPipelineMode" | "composerFileLimits" | "taskbarActivity" |
  "language" | "sidebarShowDescriptions" | "focusModeBehavior" | "workspaceDensity" |
  "onboardingEnabled" | "onboardingShowEveryLaunch" | "onboardingCompleted" | "shortcutOverrides"
>>;

export async function updateDesktopPreferences(input: DesktopPreferences): Promise<AppSettings> {
  const data = await request<{ ok: true; settings: AppSettings }>("/settings/preferences", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  return data.settings;
}

export async function updateAppSettings(
  input: UpdateAppSettingsInput,
): Promise<AppSettings> {
  const data = await request<{ ok: true; settings: AppSettings }>("/settings", {
    method: "PATCH",
    body: JSON.stringify(input),
  });

  return data.settings;
}

export async function getAiIntegrationStatus(): Promise<AiProviderStatus> {
  const data = await request<{ ok: true; status: AiProviderStatus }>(
    "/integrations/ai/status",
  );
  return data.status;
}

export async function getAiIntegrationModels(): Promise<AiProviderModel[]> {
  const data = await request<{ ok: true; models: AiProviderModel[] }>(
    "/integrations/ai/models",
  );
  return data.models;
}

export async function searchWorkspace(
  query: string,
): Promise<WorkspaceSearchResponse> {
  const searchParams = new URLSearchParams();

  searchParams.set("q", query);

  const data = await request<{
    ok: true;
    query: string;
    results: WorkspaceSearchResponse["results"];
  }>(`/search?${searchParams.toString()}`);

  return {
    query: data.query,
    results: data.results,
  };
}

export async function createContextComposerPreview(input: {
  projectId: number;
  rawTask: string;
  taskType: string;
  targetTool: string;
  clarifications?: import("../types").TaskClarification[];
  understandingSnapshotId?: string;
  reviewedUnderstandingSnapshotId?: string;
}): Promise<ContextComposerPreview> {
  const local = window.contextforge?.localTaskPacks?.preview;
  if (local) return local(input);
  const data = await request<{
    ok: true;
    preview: ContextComposerPreview;
  }>("/context-composer/preview", {
    method: "POST",
    body: JSON.stringify(input),
  });

  return data.preview;
}

export async function searchContextComposerFiles(input: {
  projectId: number;
  query: string;
  limit?: number;
  excludePaths?: string[];
}): Promise<ContextComposerFileSearchResponse> {
  const data = await request<
    {
      ok: true;
    } & ContextComposerFileSearchResponse
  >("/context-composer/files", {
    method: "POST",
    body: JSON.stringify(input),
  });

  return {
    project: data.project,
    query: data.query,
    results: data.results,
  };
}

export async function readContextComposerFileSnippet(input: {
  projectId: number;
  filePath: string;
}): Promise<ContextComposerFileSnippetResponse> {
  const data = await request<
    {
      ok: true;
    } & ContextComposerFileSnippetResponse
  >("/context-composer/snippet", {
    method: "POST",
    body: JSON.stringify(input),
  });

  return {
    file: data.file,
    snippet: data.snippet,
  };
}

export async function getTemplates(): Promise<PromptTemplate[]> {
  const data = await request<{ ok: true; templates: PromptTemplate[] }>(
    "/templates",
  );
  return data.templates;
}

function templateWritePath(id?: string) {
  const root = window.contextforge?.readonlyBackend ? "/catalog/templates" : "/templates";
  return id ? root + "/" + id : root;
}

export async function createTemplate(input: {
  name: string;
  description?: string;
  targetTool: string;
  taskType: string;
  content: string;
}): Promise<PromptTemplate> {
  const data = await request<{ ok: true; template: PromptTemplate }>(
    templateWritePath(),
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );

  return data.template;
}

export async function updateTemplate(
  id: string,
  input: Partial<
    Pick<
      PromptTemplate,
      "name" | "description" | "targetTool" | "taskType" | "content"
    >
  >,
): Promise<PromptTemplate> {
  const data = await request<{ ok: true; template: PromptTemplate }>(
    templateWritePath(id),
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );

  return data.template;
}

export async function deleteTemplate(id: string): Promise<void> {
  await request<{ ok: true }>(templateWritePath(id), {
    method: "DELETE",
  });
}

export async function getRuleProfilesCatalog(): Promise<RuleProfilesCatalog> {
  const data = await request<{
    ok: true;
    ruleProfiles: RuleProfile[];
    ruleItems: RuleItem[];
    acceptanceCriteriaPresets: AcceptanceCriteriaPreset[];
  }>("/rule-profiles");

  return {
    ruleProfiles: data.ruleProfiles,
    ruleItems: data.ruleItems,
    acceptanceCriteriaPresets: data.acceptanceCriteriaPresets,
  };
}

function catalogWritePath(kind: "profiles" | "rules" | "criteria", id?: string) {
  const root = window.contextforge?.readonlyBackend
    ? "/catalog/" + kind
    : "/rule-profiles" + (kind === "profiles" ? "" : "/" + kind);
  return id ? root + "/" + id : root;
}

export async function createRuleProfile(input: {
  name: string;
  description?: string;
  taskType: string;
  enabledRuleIds?: string[];
  customRules?: string[];
  acceptanceCriteriaPresetId?: string | null;
}): Promise<RuleProfile> {
  const data = await request<{ ok: true; ruleProfile: RuleProfile }>(
    catalogWritePath("profiles"),
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );

  return data.ruleProfile;
}

export async function updateRuleProfile(
  id: string,
  input: Partial<
    Pick<
      RuleProfile,
      | "name"
      | "description"
      | "taskType"
      | "enabledRuleIds"
      | "customRules"
      | "acceptanceCriteriaPresetId"
    >
  >,
): Promise<RuleProfile> {
  const data = await request<{ ok: true; ruleProfile: RuleProfile }>(
    catalogWritePath("profiles", id),
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );

  return data.ruleProfile;
}

export async function deleteRuleProfile(id: string): Promise<void> {
  await request<{ ok: true }>(catalogWritePath("profiles", id), {
    method: "DELETE",
  });
}

export async function createRuleItem(input: {
  title: string;
  description?: string;
  category: string;
  content: string;
}): Promise<RuleItem> {
  const data = await request<{ ok: true; ruleItem: RuleItem }>(
    catalogWritePath("rules"),
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );

  return data.ruleItem;
}

export async function updateRuleItem(
  id: string,
  input: Partial<Pick<RuleItem, "title" | "description" | "category" | "content">>,
): Promise<RuleItem> {
  const data = await request<{ ok: true; ruleItem: RuleItem }>(
    catalogWritePath("rules", id),
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );

  return data.ruleItem;
}

export async function deleteRuleItem(id: string): Promise<void> {
  await request<{ ok: true }>(catalogWritePath("rules", id), {
    method: "DELETE",
  });
}

export async function createAcceptanceCriteriaPreset(input: {
  name: string;
  description?: string;
  taskType: string;
  criteria: string[];
}): Promise<AcceptanceCriteriaPreset> {
  const data = await request<{
    ok: true;
    acceptanceCriteriaPreset: AcceptanceCriteriaPreset;
  }>(catalogWritePath("criteria"), {
    method: "POST",
    body: JSON.stringify(input),
  });

  return data.acceptanceCriteriaPreset;
}

export async function updateAcceptanceCriteriaPreset(
  id: string,
  input: Partial<
    Pick<AcceptanceCriteriaPreset, "name" | "description" | "taskType" | "criteria">
  >,
): Promise<AcceptanceCriteriaPreset> {
  const data = await request<{
    ok: true;
    acceptanceCriteriaPreset: AcceptanceCriteriaPreset;
  }>(catalogWritePath("criteria", id), {
    method: "PUT",
    body: JSON.stringify(input),
  });

  return data.acceptanceCriteriaPreset;
}

export async function deleteAcceptanceCriteriaPreset(id: string): Promise<void> {
  await request<{ ok: true }>(catalogWritePath("criteria", id), {
    method: "DELETE",
  });
}
