import { useEffect, useRef, useState } from "react";
import {
  ApiRequestError,
  createContextComposerPreview,
  createTaskPack,
  createTaskPackDraft,
  updateTaskPackDraft,
  discardTaskPackDraft,
  getTaskPackDraft,
  materializeTaskPackDraft,
  getAgentsPreview,
  getAppSettings,
  getProjectContextFile,
  getProjectGitStatus,
  getDesktopGitWorktree,
  getWorkspaceProjects,
  getTaskPacks,
  rescanProject,
} from "../api/client";
import { getAverageReadinessScore } from "../lib/score";
import type {
  AgentsPreview,
  AppSettings,
  ContextComposerPreview,
  Project,
  ProjectContextFile,
  TargetTool,
  TaskPack,
  TaskPackDraft,
  TaskPackDraftSession,
  TaskPackPersistedDraftView,
  MaterializeTaskPackDraftResponse,
} from "../types";
import type { ProjectRegistrationState } from "../types/projectRegistrations";
import type { WorkspaceDataStatus } from "../types/workspaceData";
import i18n from "../i18n";
import { buildChangesDraftTask, buildDesktopChangesDraftTask } from "../utils/localChangesNote";
import { localTaskPackErrorKey } from "../utils/localTaskPackErrors";
import {
  applyTaskPackDraftOperationResult,
  canOrdinaryGenerateTaskPackDraft,
  captureTaskPackDraftOperation,
  createTransientTaskPackDraftSession,
  createRestoredTaskPackDraftSession,
  editTaskPackDraftSession,
  executeTaskPackDraftOperation,
  taskPackDraftPersistenceIssue,
  type TaskPackDraftOperation,
  type TaskPackDraftPersistenceIssue,
} from "../utils/taskPackDraftSession";
import { restorableDraftIssue } from "../utils/taskPackDraftDiscovery";
import {
  captureTaskPackDraftMaterialization, executeTaskPackDraftMaterialization,
  TaskPackDraftMaterializationError, taskPackDraftMaterializationIssue, upsertMaterializedTaskPack,
  ownsTaskPackDraftMaterialization,
  type TaskPackDraftMaterializationOperation, type TaskPackDraftMaterializationPhase,
  type TaskPackDraftMaterializationIssue,
} from "../utils/taskPackDraftMaterialization";

const draftPersistenceApi = {
  createTaskPackDraft, updateTaskPackDraft, discardTaskPackDraft, getTaskPackDraft,
};

function agentsReadMessage(error: unknown, fallback: "readFailed" | "generationFailed") {
  const code = error instanceof ApiRequestError ? error.code : undefined;
  if (code === "desktop_access_denied") return i18n.t("agentsPreview.accessRequired");
  if (code === "desktop_context_file_unavailable") return i18n.t("agentsPreview.fileUnavailable");
  return i18n.t(`agentsPreview.${fallback}`);
}

function workspaceLoadFailure(error: unknown): WorkspaceDataStatus {
  return error instanceof ApiRequestError &&
    (error.status === 401 || error.status === 403 || error.code === "desktop_disconnected")
    ? "unavailable"
    : "error";
}

interface DraftSessionCallbacks {
  isDraftBuilderActive?: (sessionId: string) => boolean;
  onSessionChange?: (session: TaskPackDraftSession) => void;
  onPersistenceResult?: (operation: TaskPackDraftOperation, view: TaskPackPersistedDraftView) => void;
  onMaterializationResult?: (operation: TaskPackDraftMaterializationOperation, result: MaterializeTaskPackDraftResponse) => void;
}

function parseMultilineRules(value?: string) {
  return Array.from(
    new Set(
      String(value ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  );
}

function getClarificationSignature(draft: Pick<TaskPackDraft, "clarifications">) {
  return JSON.stringify(
    (draft.clarifications ?? []).map((item) => ({
      question: item.question.trim(),
      answer: item.answer.trim(),
    })),
  );
}

function getBlockedContextMessage(error: ApiRequestError) {
  const data = error.data;

  if (!data || typeof data !== "object") {
    return error.message;
  }

  const selectionQuality = (
    data as {
      selectionQuality?: {
        blockingReasons?: unknown;
        warnings?: unknown;
        score?: unknown;
      };
    }
  ).selectionQuality;

  const reasons = Array.isArray(selectionQuality?.blockingReasons)
    ? selectionQuality.blockingReasons.map(String).filter(Boolean)
    : [];

  const warnings = Array.isArray(selectionQuality?.warnings)
    ? selectionQuality.warnings.map(String).filter(Boolean)
    : [];

  const firstReason = reasons[0] ?? warnings[0];
  const score = Number(selectionQuality?.score);
  const scorePart = Number.isFinite(score)
    ? ` ${i18n.t("common.statusContextScore", { score })}`
    : "";

  return firstReason
    ? `${i18n.t("common.statusContextNeedsManualReview", {
        reason: firstReason,
      })}${scorePart}`
    : error.message;
}

export function useDashboardController(draftCallbacks: DraftSessionCallbacks = {}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [taskPacks, setTaskPacks] = useState<TaskPack[]>([]);
  const [registrations, setRegistrations] = useState<ProjectRegistrationState>({ status: "loading" });
  const [projectsStatus, setProjectsStatus] = useState<WorkspaceDataStatus>("loading");
  const [taskPacksStatus, setTaskPacksStatus] = useState<WorkspaceDataStatus>("loading");
  const projectsRequest = useRef(0);
  const taskPacksRequest = useRef(0);
  const [startup, setStartup] = useState<{
    backend?: OwnedDesktopStatus;
    workspace: "pending" | "ready";
  }>({ workspace: "pending" });
  const selectionPending = useRef(false);
  const [expandedProjectId, setExpandedProjectId] = useState<number | null>(
    null,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [projectScanStage, setProjectScanStage] = useState<"select" | "scan" | "refresh" | "complete" | null>(null);
  const [isAgentsDocumentLoading, setIsAgentsDocumentLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  const [agentsPreview, setAgentsPreview] = useState<AgentsPreview | null>(
    null,
  );
  const [taskPackDraftSession, setTaskPackDraftSessionState] = useState<TaskPackDraftSession | null>(
    null,
  );
  // Synchronous mirror of the single session state, only written by commitDraftSession.
  const draftSessionRef = useRef<TaskPackDraftSession | null>(null);
  const taskPackDraft = taskPackDraftSession?.draft ?? null;
  const [draftPersistenceOperation, setDraftPersistenceOperation] = useState<TaskPackDraftOperation | null>(null);
  const draftOperationRef = useRef<TaskPackDraftOperation | null>(null);
  const [draftPersistenceIssue, setDraftPersistenceIssue] = useState<TaskPackDraftPersistenceIssue | null>(null);
  const materializationRef = useRef<TaskPackDraftMaterializationOperation | null>(null);
  const [draftMaterializationOperation, setDraftMaterializationOperation] = useState<{
    operation: TaskPackDraftMaterializationOperation;
    phase: TaskPackDraftMaterializationPhase;
  } | null>(null);
  const [draftMaterializationIssue, setDraftMaterializationIssue] = useState<TaskPackDraftMaterializationIssue | null>(null);
  const [generatedTaskPack, setGeneratedTaskPack] = useState<TaskPack | null>(
    null,
  );

  const [contextComposerPreview, setContextComposerPreview] =
    useState<ContextComposerPreview | null>(null);
  const [taskPackContextPreview, setTaskPackContextPreview] =
    useState<ContextComposerPreview | null>(null);

  const readinessScore = getAverageReadinessScore(
    projects.map((project) => project.readinessScore),
  );

  function commitDraftSession(next: TaskPackDraftSession | null) {
    if (next?.sessionId !== draftSessionRef.current?.sessionId) setDraftPersistenceIssue(null);
    if (next?.sessionId !== draftSessionRef.current?.sessionId) setDraftMaterializationIssue(null);
    draftSessionRef.current = next;
    setTaskPackDraftSessionState(next);
    if (next) draftCallbacks.onSessionChange?.(next);
  }

  function setTaskPackDraftSession(nextSession: TaskPackDraftSession | null) {
    const next = nextSession?.draft ?? null;
    const sameSession = nextSession?.sessionId === draftSessionRef.current?.sessionId;
    setTaskPackContextPreview((previousPreview) => {
      if (!sameSession || !next || !previousPreview) {
        return null;
      }

      const sameDraftContext =
        previousPreview.project.id === next.projectId &&
        previousPreview.task.originalRawTask === next.rawTask &&
        JSON.stringify(previousPreview.task.clarifications ?? []) ===
          getClarificationSignature(next) &&
        previousPreview.task.requestedTaskType === next.taskType &&
        previousPreview.task.targetTool === next.targetTool;

      return sameDraftContext ? previousPreview : null;
    });
    commitDraftSession(nextSession);
  }

  function setTaskPackDraft(nextDraft: TaskPackDraft | null, expectedSessionId?: string) {
    const current = draftSessionRef.current;
    if (expectedSessionId !== undefined && current?.sessionId !== expectedSessionId) return;
    if (!nextDraft) return setTaskPackDraftSession(null);
    if (!current) return;
    if (materializationRef.current?.sessionId === current.sessionId) return;
    if (current.persistence && current.persistence.lifecycle.state !== "active") return;
    const operation = draftOperationRef.current;
    if (operation?.sessionId === current.sessionId && operation.kind !== "saving") return;
    setTaskPackDraftSession(editTaskPackDraftSession(current, nextDraft));
  }

  function startTransientDraft(draft: TaskPackDraft) {
    const session = createTransientTaskPackDraftSession(crypto.randomUUID(), draft);
    setTaskPackDraftSession(session);
    return session;
  }

  function restorePersistedTaskPackDraft(view: TaskPackPersistedDraftView) {
    if (draftSessionRef.current !== taskPackDraftSession || isLoading || draftOperationRef.current || materializationRef.current ||
      restorableDraftIssue(view, view, projects.map(project => project.id))) return null;
    const session = createRestoredTaskPackDraftSession(crypto.randomUUID(), view);
    setDraftPersistenceIssue(null);
    setTaskPackContextPreview(null);
    setContextComposerPreview(null);
    setGeneratedTaskPack(null);
    commitDraftSession(session);
    setStatusMessage(i18n.t("taskPackDraftDiscovery.restored"));
    return session;
  }

  async function handleDraftPersistence(
    kind: TaskPackDraftOperation["kind"],
    expectedSessionId: string,
  ): Promise<boolean> {
    const current = draftSessionRef.current;
    if (!current || current.sessionId !== expectedSessionId || draftOperationRef.current || materializationRef.current || isLoading) return false;
    const operation = captureTaskPackDraftOperation(current, kind);
    if (!operation) return false;
    draftOperationRef.current = operation;
    setDraftPersistenceOperation(operation);
    setDraftPersistenceIssue(null);
    setDraftMaterializationIssue(null);
    try {
      const view = await executeTaskPackDraftOperation(operation, draftPersistenceApi);
      const active = draftSessionRef.current;
      const next = applyTaskPackDraftOperationResult(active, operation, view);
      // Also seal history if the originating session is no longer the active surface.
      draftCallbacks.onPersistenceResult?.(operation, view);
      if (active?.sessionId !== operation.sessionId) return false;
      if (kind === "saving") {
        commitDraftSession(next); // Persistence only: do not invalidate analysis or author text.
        setStatusMessage(i18n.t("taskPackDraftPersistence.saveSuccess"));
      } else {
        setTaskPackContextPreview(null);
        setContextComposerPreview(null);
        setGeneratedTaskPack(null);
        setTaskPackDraftSession(next);
        setStatusMessage(i18n.t(kind === "discarding"
          ? "taskPackDraftPersistence.discardSuccess" : "taskPackDraftPersistence.reloadSuccess"));
      }
      setDraftPersistenceIssue(null);
      return true;
    } catch (error) {
      if (draftSessionRef.current?.sessionId !== operation.sessionId) return false;
      setDraftPersistenceIssue(taskPackDraftPersistenceIssue(
        operation,
        error instanceof ApiRequestError ? error.code : undefined,
        error instanceof ApiRequestError ? error.data : undefined,
      ));
      return false;
    } finally {
      if (draftOperationRef.current === operation) {
        draftOperationRef.current = null;
        setDraftPersistenceOperation(null);
      }
    }
  }

  function dismissDraftPersistenceIssue(sessionId: string) {
    if (draftSessionRef.current?.sessionId === sessionId) {
      setDraftPersistenceIssue(null);
      setDraftMaterializationIssue(null);
    }
  }

  async function loadTaskPacks() {
    const request = ++taskPacksRequest.current;
    setTaskPacksStatus("loading");
    try {
      const data = await getTaskPacks();
      if (request !== taskPacksRequest.current) return;
      setTaskPacks(data);
      setTaskPacksStatus("ready");
    } catch (error) {
      if (request !== taskPacksRequest.current) return;
      setTaskPacksStatus(workspaceLoadFailure(error));
      throw error;
    }
  }

  async function loadProjects() {
    const request = ++projectsRequest.current;
    setProjectsStatus("loading");
    try {
      const workspace = await getWorkspaceProjects();
      if (request !== projectsRequest.current) return false;
      setProjects(workspace.projects);
      setRegistrations({ status: "ready", data: workspace.registrations });
      setProjectsStatus("ready");
      return true;
    } catch (error) {
      if (request !== projectsRequest.current) return false;
      setProjects([]);
      setRegistrations({ status: "error" });
      setProjectsStatus(workspaceLoadFailure(error));
      return false;
    }
  }

  function retryTaskPacks() {
    return loadTaskPacks().then(() => true, () => false);
  }

  async function retryProjectRegistrations() {
    setRegistrations({ status: "loading" });
    await loadProjects();
  }

  function desktopNotice(ru: string, en: string) {
    return i18n.resolvedLanguage?.startsWith("ru") ? ru : en;
  }

  useEffect(() => window.contextforge?.onProjectScanStarted?.(() => {
    if (selectionPending.current) setProjectScanStage("scan");
  }), []);

  async function selectProject(reference?: string) {
    if (selectionPending.current) return false;
    selectionPending.current = true;
    setIsLoading(true);
    setProjectScanStage("select");
    let completed = false;
    try {
      const bridge = window.contextforge;
      if (!bridge) throw new Error("desktop_disconnected");
      const language = i18n.resolvedLanguage?.startsWith("ru") ? "ru" : "en";
      let selected: Project | null;
      if (reference) {
        const result = await bridge.restoreProjectFolder(reference, language);
        if (result.status !== "restored") {
          const key = result.status === "cancelled" ? "selectionCancelled" :
            result.status === "wrong-root" ? "wrongRoot" : "projectUnavailable";
          setStatusMessage(i18n.t("projectRead." + key));
          return false;
        }
        selected = result.project;
      } else {
        selected = await bridge.selectProjectFolder(language);
      }
      if (!selected) {
        setStatusMessage(i18n.t("projectRead.selectionCancelled"));
        return false;
      }
      setProjectScanStage("refresh");
      completed = await loadProjects();
      if (completed) setExpandedProjectId(selected.id);
      setStatusMessage(i18n.t(!completed ? "projectRead.loadFailed" :
        reference ? "projectRead.restored" : "common.statusProjectAdded", { name: selected.name }));
      return completed;
    } catch {
      setStatusMessage(i18n.t("projectRead.projectUnavailable"));
      return false;
    } finally {
      selectionPending.current = false;
      setProjectScanStage(completed ? "complete" : null);
      setIsLoading(false);
    }
  }

  const handleSelectProject = () => selectProject();
  const handleRestoreProject = (reference: string) => selectProject(reference);

  async function handleRevokeProjectTrust(reference: string) {
    const bridge = window.contextforge;
    if (!bridge || selectionPending.current) return;
    selectionPending.current = true;
    setIsLoading(true);
    try {
      const language = i18n.resolvedLanguage?.startsWith("ru") ? "ru" : "en";
      if (await bridge.revokeProjectTrust(reference, language)) {
        setExpandedProjectId(null);
        await loadProjects();
        setStatusMessage(i18n.t("projectRead.trustRevoked"));
      }
    } catch {
      await loadProjects();
      setStatusMessage(i18n.t("projectRead.trustUpdateFailed"));
    } finally {
      selectionPending.current = false;
      setIsLoading(false);
    }
  }

  async function handleDropProjectFolder(_file: File) {
    setStatusMessage(desktopNotice("Для доступа на чтение выберите папку через «Добавить проект».", "Use Add project to grant folder READ access."));
    return false;
  }

  async function handleRescanProject(project: Project) {
    let completed = false;
    try {
      setIsLoading(true);
      setProjectScanStage("scan");
      setStatusMessage(
        i18n.t("common.statusRescanningProject", { name: project.name }),
      );

      await rescanProject(project.id);

      setProjectScanStage("refresh");
      completed = await loadProjects();
      if (completed) setExpandedProjectId(project.id);
      setStatusMessage(
        i18n.t(completed ? "common.statusProjectRescanned" : "projectRead.loadFailed", { name: project.name }),
      );
    } catch (error) {
      setStatusMessage(
        error instanceof Error ? error.message : i18n.t("common.unknownError"),
      );
    } finally {
      setProjectScanStage(completed ? "complete" : null);
      setIsLoading(false);
    }
  }

  async function handleGenerateAgentsPreview(project: Project) {
    try {
      setIsAgentsDocumentLoading(true);
      setStatusMessage(
        i18n.t("common.statusGeneratingAgents", { name: project.name }),
      );

      const preview = await getAgentsPreview(project.id);

      setAgentsPreview({
        projectId: project.id,
        projectName: project.name,
        markdown: preview.markdown,
        source: { kind: "generated" },
        projectMemories: preview.projectMemories,
        agentsFile: preview.agentsFile,
      });

      setStatusMessage(
        i18n.t("common.statusAgentsGenerated", { name: project.name }),
      );
    } catch (error) {
      setStatusMessage(agentsReadMessage(error, "generationFailed"));
    } finally {
      setIsAgentsDocumentLoading(false);
    }
  }

  async function handleOpenProjectContextFile(
    project: Pick<Project, "id" | "name">,
    fileName: ProjectContextFile["fileName"],
  ) {
    try {
      setIsAgentsDocumentLoading(true);
      setStatusMessage(
        i18n.t("common.statusLoadingContextFile", { name: fileName }),
      );

      const { markdown, agentsFile } = await getProjectContextFile(
        project.id,
        fileName,
      );

      setAgentsPreview({
        projectId: project.id,
        projectName: project.name,
        markdown,
        source: { kind: "disk", fileName },
        agentsFile,
      });

      setStatusMessage(
        i18n.t("common.statusContextFileLoaded", { name: fileName }),
      );
    } catch (error) {
      const message = agentsReadMessage(error, "readFailed");
      setStatusMessage(message);
      return message;
    } finally {
      setIsAgentsDocumentLoading(false);
    }
  }

  async function handleRegenerateAgentsPreview() {
    if (!agentsPreview) {
      return;
    }

    try {
      setIsAgentsDocumentLoading(true);
      setStatusMessage(
        i18n.t("common.statusRegeneratingAgents", { name: agentsPreview.projectName }),
      );

      const preview = await getAgentsPreview(agentsPreview.projectId);

      setAgentsPreview({
        projectId: agentsPreview.projectId,
        projectName: agentsPreview.projectName,
        markdown: preview.markdown,
        source: { kind: "generated" },
        projectMemories: preview.projectMemories,
        agentsFile: preview.agentsFile,
      });

      setStatusMessage(
        i18n.t("common.statusAgentsRegenerated", {
          name: agentsPreview.projectName,
        }),
      );
    } catch (error) {
      const message = agentsReadMessage(error, "generationFailed");
      setStatusMessage(message);
      return message;
    } finally {
      setIsAgentsDocumentLoading(false);
    }
  }

  function handleReloadAgentsFile() {
    if (!agentsPreview) return Promise.resolve(undefined);
    return handleOpenProjectContextFile(
      { id: agentsPreview.projectId, name: agentsPreview.projectName },
      "AGENTS.md",
    );
  }

  function handleAgentsSaved(markdown: string) {
    if (!agentsPreview) return;
    setAgentsPreview(current => current === agentsPreview ? {
      projectId: current.projectId,
      projectName: current.projectName,
      markdown,
      source: { kind: "disk", fileName: "AGENTS.md", saved: true },
      agentsFile: { path: "AGENTS.md", exists: true },
    } : current);
    setStatusMessage(i18n.t("common.statusAgentsSaved", { name: agentsPreview.projectName }));
    void loadProjects();
  }

  async function generateTaskPackFromDraft(
    selectedFilePaths?: string[],
    draftOverride?: TaskPackDraft,
    expectedSessionId = taskPackDraftSession?.sessionId,
  ) {
    const generationSession = draftSessionRef.current;
    if (generationSession?.sessionId !== expectedSessionId) return null;
    if (!canOrdinaryGenerateTaskPackDraft(generationSession) || draftOperationRef.current || materializationRef.current) {
      if (generationSession?.persistence) setStatusMessage(i18n.t("taskPackDraftPersistence.generationUnavailable"));
      return null;
    }
    const activeDraft = draftOverride ?? generationSession?.draft;

    if (!activeDraft) {
      return null;
    }

    try {
      setIsLoading(true);
      const settings = await getAppSettings();

      if (draftSessionRef.current?.sessionId !== generationSession?.sessionId ||
        !canOrdinaryGenerateTaskPackDraft(draftSessionRef.current) || draftOperationRef.current) return null;

      const selectedCount = selectedFilePaths?.length ?? 0;

      setStatusMessage(
        settings.generationMode === "ollama" && settings.defaultOllamaModel
          ? selectedCount > 0
            ? i18n.t("common.statusGeneratingTaskPackOllamaFiles", {
                count: selectedCount,
                model: settings.defaultOllamaModel,
              })
            : i18n.t("common.statusGeneratingTaskPackOllama", {
                model: settings.defaultOllamaModel,
              })
          : selectedCount > 0
            ? i18n.t("common.statusGeneratingTaskPackFiles", {
                count: selectedCount,
                name: activeDraft.projectName,
              })
            : i18n.t("common.statusGeneratingTaskPack", {
                name: activeDraft.projectName,
              }),
      );

      const taskPack = await createTaskPack({
        projectId: activeDraft.projectId,
        rawTask: activeDraft.rawTask,
        taskType: activeDraft.taskType,
        targetTool: activeDraft.targetTool,
        selectedFilePaths,
        clarifications: activeDraft.clarifications,
        performanceSessionId: activeDraft.performanceSessionId,
        understandingSnapshotId: activeDraft.understandingSnapshotId,
        reviewedUnderstandingSnapshotId:
          activeDraft.reviewedUnderstandingSnapshotId,

        templateId: activeDraft.templateId || undefined,
        ruleProfileId: activeDraft.ruleProfileId || undefined,
        enabledRuleIds: activeDraft.enabledRuleIds,
        customRules: parseMultilineRules(activeDraft.customRulesText),
        acceptanceCriteriaPresetId:
          activeDraft.acceptanceCriteriaPresetId || undefined,
        acceptanceCriteria: parseMultilineRules(
          activeDraft.acceptanceCriteriaText,
        ),
      });

      await loadTaskPacks();
      if (draftSessionRef.current?.sessionId !== generationSession?.sessionId) return null;
      setGeneratedTaskPack(taskPack);
      setTaskPackDraft(null);
      setContextComposerPreview(null);
      setStatusMessage(i18n.t("common.statusTaskPackGenerated"));
      return { kind: "generated" as const, taskPack };
    } catch (error) {
      if (draftSessionRef.current?.sessionId !== generationSession?.sessionId) return null;
      if (
        error instanceof ApiRequestError &&
        error.code === "CONTEXT_SELECTION_BLOCKED" &&
        !selectedFilePaths
      ) {
        try {
          const preview = await createContextComposerPreview({
            projectId: activeDraft.projectId,
            rawTask: activeDraft.rawTask,
            taskType: activeDraft.taskType,
            targetTool: activeDraft.targetTool,
            clarifications: activeDraft.clarifications,
            understandingSnapshotId: activeDraft.understandingSnapshotId,
            reviewedUnderstandingSnapshotId:
              activeDraft.reviewedUnderstandingSnapshotId,
          });

          if (draftSessionRef.current?.sessionId !== generationSession?.sessionId) return null;
          setContextComposerPreview(preview);
          setStatusMessage(getBlockedContextMessage(error));
          return { kind: "context-review" as const, preview, session: draftSessionRef.current! };
        } catch (previewError) {
          setStatusMessage(
            previewError instanceof Error
              ? `${getBlockedContextMessage(error)} ${previewError.message}`
              : getBlockedContextMessage(error),
          );
        }
      } else {
        setStatusMessage(
          error instanceof Error
            ? error.message
            : i18n.t("common.unknownError"),
        );
      }
    } finally {
      setIsLoading(false);
    }
  }

  async function handleCreateTaskPackDraft(project: Project, targetTool?: TargetTool) {
    const localAuthoring = Boolean(window.contextforge?.localTaskPacks);
    if (localAuthoring && !projects.some(active => active.id === project.id)) {
      setStatusMessage(i18n.t("localTaskPack.projectAccessRequired"));
      return;
    }
    if (!localAuthoring && window.contextforge?.readonlyBackend) {
      setStatusMessage(desktopNotice("Создание пакетов задач недоступно в сеансе чтения.", "Task Pack creation is unavailable in the READ session."));
      return;
    }
    try {
      setIsLoading(true);
      setStatusMessage(
        i18n.t("common.statusLoadingTaskDefaults", { name: project.name }),
      );

      const settings = await getAppSettings();
      const nextDraft: TaskPackDraft = {
        projectId: project.id,
        projectName: project.name,
        rawTask: "",
        taskType: settings.defaultTaskType,
        targetTool: targetTool ?? settings.defaultTargetTool,
        enabledRuleIds: [],
        customRulesText: "",
        acceptanceCriteriaText: "",
      };

      const session = startTransientDraft(nextDraft);
      setStatusMessage(
        i18n.t("common.statusTaskDraftOpened", { name: project.name }),
      );
      return session;
    } catch (error) {
      const nextDraft: TaskPackDraft = {
        projectId: project.id,
        projectName: project.name,
        rawTask: "",
        taskType: "general",
        targetTool: targetTool ?? "codex",
        enabledRuleIds: [],
        customRulesText: "",
        acceptanceCriteriaText: "",
      };

      const session = startTransientDraft(nextDraft);
      setStatusMessage(
        error instanceof Error
          ? `${i18n.t("common.statusSettingsUnavailable")} ${error.message}`
          : i18n.t("common.statusSettingsUnavailable"),
      );
      return session;
    } finally {
      setIsLoading(false);
    }
  }

  async function handleCreateTaskPackDraftFromChanges(project: Project) {
    if (window.contextforge?.readonlyBackend) {
      const authoring = window.contextforge.localTaskPacks;
      if (!authoring) {
        setStatusMessage(i18n.t("common.statusLocalChangesReadFailed"));
        return;
      }
      if (!projects.some(active => active.id === project.id)) {
        setStatusMessage(i18n.t("projectDetailsPage.gitStatus.readRequired"));
        return;
      }
      try {
        setIsLoading(true);
        setStatusMessage(i18n.t("common.statusReadingLocalChanges", { name: project.name }));
        const [settings, { diffSummary }] = await Promise.all([
          getAppSettings().catch(() => null),
          getDesktopGitWorktree(project.id),
        ]);
        if (!diffSummary.isGitRepo || !diffSummary.dirty) {
          setStatusMessage(i18n.t(diffSummary.isGitRepo
            ? "projectDetailsPage.localChanges.draftClean"
            : "projectDetailsPage.localChanges.draftNoGit"));
          return;
        }

        const readable = new Set((await authoring.candidates(project.id)).map(file => file.path));
        const paths = diffSummary.files
          .filter(file => file.status !== "deleted" && !file.binary && readable.has(file.path))
          .map(file => file.path);
        const session = startTransientDraft({
          projectId: project.id,
          projectName: project.name,
          rawTask: buildDesktopChangesDraftTask(diffSummary, i18n.t),
          taskType: settings?.defaultTaskType ?? "general",
          targetTool: settings?.defaultTargetTool ?? "codex",
          enabledRuleIds: [],
          customRulesText: "",
          acceptanceCriteriaText: "",
          ...(paths.length && { desktopSuggestedSourcePaths: paths }),
        });
        setStatusMessage(i18n.t("common.statusTaskDraftOpenedFromChanges", { name: project.name }));
        return session;
      } catch (error) {
        const localKey = localTaskPackErrorKey(error);
        setStatusMessage(localKey
          ? i18n.t(`localTaskPack.${localKey}`)
          : error instanceof ApiRequestError
            ? error.message
            : i18n.t("common.statusLocalChangesReadFailed"));
        return;
      } finally {
        setIsLoading(false);
      }
    }
    try {
      setIsLoading(true);
      setStatusMessage(
        i18n.t("common.statusReadingLocalChanges", { name: project.name }),
      );

      const [settings, gitStatus] = await Promise.all([
        getAppSettings().catch(() => null),
        getProjectGitStatus(project.id),
      ]);

      const rawTask = buildChangesDraftTask(gitStatus);
      const nextDraft: TaskPackDraft = {
        projectId: project.id,
        projectName: project.name,
        rawTask,
        taskType: settings?.defaultTaskType ?? "general",
        targetTool: settings?.defaultTargetTool ?? "codex",
        enabledRuleIds: [],
        customRulesText: "",
        acceptanceCriteriaText: "",
      };

      const session = startTransientDraft(nextDraft);
      setStatusMessage(
        rawTask
          ? i18n.t("common.statusTaskDraftOpenedFromChanges", {
              name: project.name,
            })
          : i18n.t("common.statusNoLocalChangesDraftOpened", {
              name: project.name,
            }),
      );
      return session;
    } catch (error) {
      const nextDraft: TaskPackDraft = {
        projectId: project.id,
        projectName: project.name,
        rawTask: "",
        taskType: "general",
        targetTool: "codex",
        enabledRuleIds: [],
        customRulesText: "",
        acceptanceCriteriaText: "",
      };

      const session = startTransientDraft(nextDraft);

      const fallbackMessage = i18n.t(
        "common.statusLocalChangesReadFailed",
      );
      setStatusMessage(
        error instanceof Error
          ? `${fallbackMessage} ${error.message}`
          : fallbackMessage,
      );
      return session;
    } finally {
      setIsLoading(false);
    }
  }

  function handleCreateTaskPackDraftFromIssue(project: Pick<Project, "id" | "name">, issue: NonNullable<TaskPackDraft["desktopGitHubIssue"]>,
    settings: Pick<AppSettings, "defaultTaskType" | "defaultTargetTool"> | null) {
    if (draftSessionRef.current || draftOperationRef.current || materializationRef.current || isLoading) return null;
    return startTransientDraft({
      projectId: project.id, projectName: project.name, desktopGitHubIssue: issue,
      rawTask: i18n.t("githubWorkspace.issues.draftStarter", { number: issue.source.number }),
      taskType: settings?.defaultTaskType ?? "general", targetTool: settings?.defaultTargetTool ?? "codex",
      enabledRuleIds: [], customRulesText: "", acceptanceCriteriaText: "",
    });
  }

  async function createTaskContextPreview(draftOverride?: TaskPackDraft) {
    const expectedSessionId = taskPackDraftSession?.sessionId;
    if (draftSessionRef.current?.sessionId !== expectedSessionId) return null;
    const activeDraft = draftOverride ?? taskPackDraft;

    if (!activeDraft) {
      return null;
    }

    const preview = await createContextComposerPreview({
      projectId: activeDraft.projectId,
      rawTask: activeDraft.rawTask,
      taskType: activeDraft.taskType,
      targetTool: activeDraft.targetTool,
      clarifications: activeDraft.clarifications,
      understandingSnapshotId: activeDraft.understandingSnapshotId,
      reviewedUnderstandingSnapshotId:
        activeDraft.reviewedUnderstandingSnapshotId,
    });

    if (draftSessionRef.current?.sessionId !== expectedSessionId) return null;
    setTaskPackContextPreview(preview);
    return preview;
  }

  async function handleAnalyzeTaskContext(draftOverride?: TaskPackDraft) {
    const activeDraft = draftOverride ?? taskPackDraft;

    if (!activeDraft) {
      return null;
    }

    try {
      setIsLoading(true);
      setStatusMessage(
        i18n.t("common.statusAnalyzingContext", {
          name: activeDraft.projectName,
        }),
      );

      const preview = await createTaskContextPreview(activeDraft);
      if (!preview) return null;

      setStatusMessage(
        i18n.t("common.statusContextReady", {
          name: activeDraft.projectName,
        }),
      );
      return preview;
    } catch (error) {
      const key = localTaskPackErrorKey(error);
      setStatusMessage(key
        ? i18n.t("localTaskPack." + key)
        : i18n.t("common.unknownError"));
      return null;
    } finally {
      setIsLoading(false);
    }
  }

  async function handleOpenTaskContextComposer() {
    if (!taskPackDraft || draftSessionRef.current?.sessionId !== taskPackDraftSession?.sessionId) {
      return;
    }

    try {
      setIsLoading(true);
      setStatusMessage(
        i18n.t("common.statusAnalyzingContext", {
          name: taskPackDraft.projectName,
        }),
      );

      const preview =
        taskPackContextPreview ?? (await createTaskContextPreview());

      if (preview && draftSessionRef.current?.sessionId === taskPackDraftSession?.sessionId) {
        setContextComposerPreview(preview);
        setStatusMessage(
          i18n.t("common.statusContextReady", {
            name: taskPackDraft.projectName,
          }),
        );
        return { preview, session: draftSessionRef.current! };
      }
    } catch (error) {
      const key = localTaskPackErrorKey(error);
      setStatusMessage(key
        ? i18n.t("localTaskPack." + key)
        : i18n.t("common.unknownError"));
    } finally {
      setIsLoading(false);
    }
  }

  async function materializePersistedDraft(finalDraft: TaskPackDraft, expectedSessionId: string) {
    if (materializationRef.current || draftOperationRef.current || isLoading) return null;
    const operation = captureTaskPackDraftMaterialization(draftSessionRef.current, expectedSessionId, finalDraft);
    if (!operation) return null;
    materializationRef.current = operation; // Synchronous duplicate-click and authoring guard.
    commitDraftSession(operation.session);
    setDraftPersistenceIssue(null);
    setDraftMaterializationIssue(null);
    setIsLoading(true);
    let phase: TaskPackDraftMaterializationPhase = operation.needSave ? "savingFinal" : "creating";
    let version = operation.expectedDraftVersion;
    try {
      const result = await executeTaskPackDraftMaterialization(operation, { updateTaskPackDraft, materializeTaskPackDraft }, {
        onPhase(next) {
          phase = next;
          setDraftMaterializationOperation({ operation, phase });
          if (ownsTaskPackDraftMaterialization(draftSessionRef.current, operation)) {
            setStatusMessage(i18n.t(`taskPackDraftMaterialization.${phase}`));
          }
        },
        onSaved(view) {
          version = view.draftVersion;
          const active = draftSessionRef.current;
          const next = applyTaskPackDraftOperationResult(active, operation.saveOperation, view);
          // Save is real, even if creation fails or the originating surface has been left.
          draftCallbacks.onPersistenceResult?.(operation.saveOperation, view);
          if (ownsTaskPackDraftMaterialization(active, operation)) commitDraftSession(next);
        },
      });
      setTaskPacks(current => upsertMaterializedTaskPack(current, result.taskPack));
      void retryTaskPacks();
      draftCallbacks.onMaterializationResult?.(operation, result);
      if (!ownsTaskPackDraftMaterialization(draftSessionRef.current, operation)) return null;
      setTaskPackDraftSession(null);
      setTaskPackContextPreview(null);
      setContextComposerPreview(null);
      if (draftCallbacks.isDraftBuilderActive?.(operation.sessionId) === false) {
        setGeneratedTaskPack(null);
        return null;
      }
      setGeneratedTaskPack(result.taskPack);
      setDraftMaterializationIssue(null);
      setDraftPersistenceIssue(null);
      setStatusMessage(i18n.t("taskPackDraftMaterialization.success"));
      return { kind: "generated" as const, taskPack: result.taskPack };
    } catch (error) {
      if (!ownsTaskPackDraftMaterialization(draftSessionRef.current, operation)) return null;
      const code = error instanceof ApiRequestError || error instanceof TaskPackDraftMaterializationError ? error.code : undefined;
      setDraftMaterializationIssue(taskPackDraftMaterializationIssue(
        operation, phase, version, code, error instanceof ApiRequestError ? error.data : undefined,
      ));
      setStatusMessage(i18n.t(code === "CONTEXT_SELECTION_BLOCKED"
        ? "taskPackDraftMaterialization.blocked" : "taskPackDraftMaterialization.failed"));
      if (code === "CONTEXT_SELECTION_BLOCKED") {
        try {
          const preview = await createContextComposerPreview({
            projectId: operation.projectId, rawTask: operation.session.draft.rawTask,
            taskType: operation.session.draft.taskType, targetTool: operation.session.draft.targetTool,
            clarifications: operation.session.draft.clarifications,
            understandingSnapshotId: operation.session.draft.understandingSnapshotId,
            reviewedUnderstandingSnapshotId: operation.session.draft.reviewedUnderstandingSnapshotId,
          });
          if (!ownsTaskPackDraftMaterialization(draftSessionRef.current, operation) ||
            draftCallbacks.isDraftBuilderActive?.(operation.sessionId) === false) return null;
          setContextComposerPreview(preview);
          return { kind: "context-review" as const, preview, session: draftSessionRef.current! };
        } catch {
          // Keep the localized blocked issue and successfully saved baseline. No raw errors.
        }
      }
      return null;
    } finally {
      if (materializationRef.current === operation) {
        materializationRef.current = null;
        setDraftMaterializationOperation(null);
        setIsLoading(false);
      }
    }
  }

  async function handleCreateTaskPack(draftOverride?: TaskPackDraft) {
    // This closure belongs to the Builder session that started understanding, not a later B.
    const expectedSessionId = taskPackDraftSession?.sessionId;
    const current = draftSessionRef.current;
    if (!current || current.sessionId !== expectedSessionId ||
      (draftOverride && draftOverride.projectId !== current.draft.projectId)) return null;
    if (window.contextforge?.readonlyBackend) {
      if (!window.contextforge.localTaskPacks?.preview) return null;
      const preview = await handleAnalyzeTaskContext(draftOverride);
      const active = draftSessionRef.current;
      if (!preview?.desktopPreviewId || !active || active.sessionId !== expectedSessionId) return null;
      setContextComposerPreview(preview);
      return { kind: "context-review" as const, preview, session: active };
    }
    if (current.persistence !== null) {
      return materializePersistedDraft(draftOverride ?? current.draft, current.sessionId);
    }
    return generateTaskPackFromDraft(undefined, draftOverride, expectedSessionId);
  }

  async function handleCreateTaskPackFromComposer(selectedFilePaths: string[]) {
    if (selectedFilePaths.length === 0) {
      setStatusMessage(i18n.t("common.statusSelectComposerFile"));
      return null;
    }

    return generateTaskPackFromDraft(selectedFilePaths);
  }

  function handleExternalTaskPackCreated(taskPack: TaskPack) {
    setTaskPacks((currentTaskPacks) => [
      taskPack,
      ...currentTaskPacks.filter((item) => item.id !== taskPack.id),
    ]);
    void retryTaskPacks();
    setGeneratedTaskPack(taskPack);
    setTaskPackDraft(null);
    setContextComposerPreview(null);
    setTaskPackContextPreview(null);
    setStatusMessage(i18n.t("common.statusTaskPackCreatedFromGitHubIssue"));
  }

  function handleExternalTaskPackUpdated(taskPack: TaskPack) {
    setTaskPacks((currentTaskPacks) =>
      currentTaskPacks.map((item) =>
        item.id === taskPack.id ? taskPack : item,
      ),
    );
    void retryTaskPacks();
    setGeneratedTaskPack((currentTaskPack) =>
      currentTaskPack?.id === taskPack.id ? taskPack : currentTaskPack,
    );
    setStatusMessage(i18n.t("common.statusTaskPackUpdated"));
  }

  function handleOpenTaskPackInBuilder(taskPack: TaskPack) {
    const recipe = taskPack.generationRecipe;
    const nextDraft: TaskPackDraft = {
      projectId: taskPack.projectId,
      projectName:
        taskPack.projectName ??
        i18n.t("labels.projectFallback", { id: taskPack.projectId }),
      rawTask: taskPack.rawTask,
      taskType: taskPack.taskType,
      targetTool: taskPack.targetTool,
      templateId: recipe?.template?.id,
      ruleProfileId: recipe?.ruleProfile?.id,
      enabledRuleIds: recipe?.enabledRules?.map((rule) => rule.id) ?? [],
      customRulesText: recipe?.customRules?.join("\n") ?? "",
      acceptanceCriteriaPresetId: recipe?.acceptanceCriteriaPreset?.id,
      acceptanceCriteriaText: recipe?.acceptanceCriteria?.join("\n") ?? "",
      clarifications: recipe?.taskClarifications,
    };

    setGeneratedTaskPack(null);
    setContextComposerPreview(null);
    setTaskPackContextPreview(null);
    const session = startTransientDraft(nextDraft);
    setStatusMessage(i18n.t("common.statusTaskPackReopened"));
    return session;
  }

  function handleToggleProject(projectId: number) {
    setExpandedProjectId((currentId) =>
      currentId === projectId ? null : projectId,
    );
  }

  useEffect(() => {
    const bridge = window.contextforge?.readonlyBackend;
    let revision = 0;
    let activeGeneration: number | undefined;
    let mounted = true;
    const apply = (status: OwnedDesktopStatus) => {
      if (!mounted) return;
      if (status.state === "ready" && status.generation === activeGeneration) {
        // READ was revoked within the same session. Saved Task Packs remain available.
        setProjects([]);
        setRegistrations({ status: "loading" });
        setExpandedProjectId(null);
        void loadProjects();
        return;
      }
      const current = ++revision;
      setStartup({ backend: status, workspace: "pending" });
      ++projectsRequest.current;
      ++taskPacksRequest.current;
      setProjects([]);
      setTaskPacks([]);
      setProjectsStatus(status.state === "starting" ? "loading" : "unavailable");
      setTaskPacksStatus(status.state === "starting" ? "loading" : "unavailable");
      setRegistrations({ status: status.state === "ready" || status.state === "starting" ? "loading" : "error" });
      if (status.state !== "ready") {
        activeGeneration = undefined;
        setExpandedProjectId(null);
        setStatusMessage(status.state === "starting"
          ? desktopNotice("Запуск локального backend…", "Starting the local backend…")
          : desktopNotice("Локальный backend недоступен.", "The local backend is unavailable."));
        return;
      }
      activeGeneration = status.generation;
      const projectsLoad = loadProjects();
      const taskPacksLoad = retryTaskPacks();
      const initialProjectsRequest = projectsRequest.current;
      const initialPacksRequest = taskPacksRequest.current;
      // A slow or failed feed must not trap the independent workspace UI behind the splash.
      void Promise.race([projectsLoad, taskPacksLoad]).then(() => {
        if (mounted && current === revision) {
          setStartup({ backend: status, workspace: "ready" });
        }
      });
      void Promise.all([projectsLoad, taskPacksLoad]).then(results => {
        if (mounted && current === revision && initialProjectsRequest === projectsRequest.current &&
            initialPacksRequest === taskPacksRequest.current) {
          setStatusMessage(i18n.t(results.every(Boolean) ? "common.statusReady" : "common.statusInitialLoadFailed"));
        }
      });
    };
    const detach = bridge?.onState(apply);
    if (bridge) {
      void bridge.status().then(status => { if (revision === 0) apply(status); }).catch(() => {
        if (revision === 0) apply({ state: "failed", generation: 0 });
      });
    } else apply({ state: "failed", generation: 0 });
    return () => {
      mounted = false;
      ++projectsRequest.current;
      ++taskPacksRequest.current;
      detach?.();
    };
  }, []);

  return {
    projects,
    taskPacks,
    projectsStatus,
    taskPacksStatus,
    expandedProjectId,
    isLoading: isLoading || isAgentsDocumentLoading,
    projectScanStage,
    isAgentsDocumentLoading,
    statusMessage,
    startup,
    readinessScore,
    agentsPreview,
    taskPackDraft,
    taskPackDraftSession,
    draftPersistenceOperation,
    draftPersistenceIssue,
    draftMaterializationOperation,
    draftMaterializationIssue,
    handleDraftPersistence,
    restorePersistedTaskPackDraft,
    dismissDraftPersistenceIssue,
    generatedTaskPack,
    contextComposerPreview,
    taskPackContextPreview,

    setAgentsPreview,
    setTaskPackDraft,
    setTaskPackDraftSession,
    setGeneratedTaskPack,
    setContextComposerPreview,

    refreshLocalPacks: loadTaskPacks,
    registrations,
    retryProjectRegistrations,
    retryReportTaskPacks: retryTaskPacks,
    handleSelectProject,
    handleRestoreProject,
    handleRevokeProjectTrust,
    handleDropProjectFolder,
    handleRescanProject,
    handleGenerateAgentsPreview,
    handleOpenProjectContextFile,
    handleRegenerateAgentsPreview,
    handleReloadAgentsFile,
    handleAgentsSaved,
    handleCreateTaskPackDraft,
    handleCreateTaskPackDraftFromChanges,
    handleCreateTaskPackDraftFromIssue,
    handleAnalyzeTaskContext,
    handleOpenTaskContextComposer,
    handleCreateTaskPackFromComposer,
    handleCreateTaskPack,
    handleExternalTaskPackCreated,
    handleExternalTaskPackUpdated,
    handleOpenTaskPackInBuilder,
    handleToggleProject,
  };
}
