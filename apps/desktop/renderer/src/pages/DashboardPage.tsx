import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import { getAppSettings, updateAppSettings,
  updateDesktopPreferences } from "../api/client";
import type {
  AppSettings,
  ContextComposerPreview,
  TargetTool,
  TaskPack,
  TaskPackDraft,
  TaskPackDraftSession,
} from "../types";
import type { QuickPeekTarget } from "../types/quickPeek";
import type { InspectorTarget } from "../types/inspector";

import { AppTitleBar } from "../components/layout/AppTitleBar";
import { PageTransition } from "../components/layout/PageTransition";
import { Sidebar, type AppPageId } from "../components/layout/Sidebar";
import { StartupSplash, STARTUP_STAGE_COUNT } from "../components/layout/StartupSplash";
import {
  resolveDiscordPresenceActivity,
  setDiscordPresenceActivity,
  type DiscordPresenceActivity,
} from "../lib/discordPresence";
import { setDesktopTaskbarProgress } from "../lib/desktopTaskbarProgress";
import { showDesktopNotification } from "../lib/desktopNotifications";
import {
  acknowledgeDesktopNavigationRequest,
  peekDesktopNavigationRequest,
  subscribeDesktopNavigationRequests,
  type DesktopNavigationPage,
  type DesktopNavigationRequest,
} from "../lib/desktopNavigation";

import { StatusBar } from "../components/ui/StatusBar";
import { ProjectsSection } from "../components/projects/ProjectsSection";
import { ProjectDetailsPage } from "./ProjectDetailsPage";

import { AgentsPreviewModal } from "../components/modals/AgentsPreviewModal";
import { TaskPackBuilderPage } from "./TaskPackBuilderPage";
import { TaskPackResultPage } from "./TaskPackResultPage";
import { TemplatesPage } from "./TemplatesPage";

import { DashboardHomePage } from "./DashboardHomePage";

import { useDashboardController } from "../hooks/useDashboardController";
import { useTaskPackWorkflowIndex } from "../hooks/useTaskPackWorkflowIndex";
import { pairTaskPacksWithWorkflowSummaries, type TaskPackWorkflowProjection } from "../utils/taskPackWorkflowIndex";
import { useTaskPackDraftDiscovery } from "../hooks/useTaskPackDraftDiscovery";
import { TaskPackDraftChooserModal } from "../components/modals/TaskPackDraftChooserModal";
import { getProjectActiveDraftCount, type createTaskPackDraftDiscovery } from "../utils/taskPackDraftDiscovery";

import { TaskPacksPage } from "./TaskPacksPage";
import { ContextBuilderPage } from "./ContextBuilderPage";
import { SettingsPage } from "./SettingsPage";
import { AccountSyncPage } from "./AccountSyncPage";
import { PlaceholderPage } from "./PlaceholderPage";
import { ReportsPage } from "./ReportsPage";
import { ScannersPage } from "./ScannersPage";
import { IntegrationsPage } from "./IntegrationsPage";
import { GitHubPage } from "./GitHubPage";
import { AgentsPage } from "./AgentsPage";

import { ContextComposerPage } from "./ContextComposerPage";

import { LoadingOverlay } from "../components/ui/LoadingOverlay";
import { FirstRunOnboardingOverlay } from "../components/onboarding/FirstRunOnboardingOverlay";

import { GlobalSearchModal } from "../components/modals/GlobalSearchModal";
import { CommandPaletteModal } from "../components/modals/CommandPaletteModal";
import { QuickPeekPanel } from "../components/workspace/QuickPeekPanel";
import { PersistentInspectorPanel } from "../components/workspace/PersistentInspectorPanel";
import { ExplainabilityLensPanel } from "../components/workspace/ExplainabilityLensPanel";
import { ContextMapPanel } from "../components/workspace/ContextMapPanel";
import { WorkspaceZoomHud } from "../components/workspace/WorkspaceZoomHud";
import {
  advanceContextDiffSession,
  type ContextDiffSessionState,
} from "../components/workspace/contextDiff";
import {
  buildContextComposerReviewedSelection,
  taskContextDraftsMatch,
} from "../utils/contextComposerReviewedDraft";
import { canOrdinaryGenerateTaskPackDraft, createTransientTaskPackDraftSession, taskPackDraftSessionKey } from "../utils/taskPackDraftSession";
import type { DesktopMcpContextReview } from "../types/desktopMcp";
import {
  getWorkspaceDensityPadding,
  resolveWorkspaceDensity,
} from "../utils/workspaceDensity";
import {
  buildTaskPackFreshnessIndex,
  deriveTaskPackFreshness,
} from "../utils/taskPackFreshness";
import { useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts";
import { useWorkspaceZoom } from "../hooks/useWorkspaceZoom";
import { useGlobalDropNavigationGuard } from "../hooks/useGlobalDropNavigationGuard";
import { buildCommandPaletteCommands } from "../utils/commandPalette";
import {
  useWorkspaceNavigationHistory,
  type WorkspaceNavigationLocation,
} from "../hooks/useWorkspaceNavigationHistory";
import i18n, { applyAppLanguage } from "../i18n";
import { restoreKeyboardShortcutOverrides } from "../lib/keyboardShortcutPreferences";

const PAGE_ORDER: AppPageId[] = [
  "dashboard",
  "projects",
  "scanners",
  "context",
  "taskPacks",
  "reports",
  "agents",
  "templates",
  "integrations",
  "github",
  "accountSync",
  "settings",
];

function getPageOrderIndex(page: AppPageId) {
  const index = PAGE_ORDER.indexOf(page);
  return index === -1 ? 0 : index;
}

export function DashboardPage() {
  const { t } = useTranslation();
  const navigation = useWorkspaceNavigationHistory("dashboard");
  const activeDraftSurfaceRef = useRef(navigation.activeLocation);
  activeDraftSurfaceRef.current = navigation.activeLocation;
  const contextDiffSessionOwner = useRef<string | null>(null);
  const discoveryOwnerRef = useRef<ReturnType<typeof createTaskPackDraftDiscovery> | null>(null);
  const specialStartupNavigation = useRef(false);
  const [desktopLaunchReady, setDesktopLaunchReady] = useState({ sync: false, navigation: false });
  const dashboard = useDashboardController({
    isDraftBuilderActive: (sessionId) => activeDraftSurfaceRef.current.surface === "task-pack-builder" &&
      activeDraftSurfaceRef.current.session.sessionId === sessionId,
    onSessionChange: navigation.synchronizeTaskPackDraftSession,
    onPersistenceResult: (operation, view) => {
      navigation.applyTaskPackDraftPersistenceResult(operation, view);
      discoveryOwnerRef.current?.reconcile(view);
      if (operation.kind !== "saving" && contextDiffSessionOwner.current === operation.sessionId) {
        contextDiffSessionOwner.current = null;
        setContextDiffSession(null);
      }
    },
    onMaterializationResult: (operation, result) => {
      navigation.invalidateTaskPackDraftSession(operation.sessionId, operation.projectId);
      discoveryOwnerRef.current?.reconcile(result.draft);
      if (contextDiffSessionOwner.current === operation.sessionId) {
        contextDiffSessionOwner.current = null;
        setContextDiffSession(null);
      }
    },
  });
  const workspaceZoom = useWorkspaceZoom();
  const workflowIndex = useTaskPackWorkflowIndex(dashboard.taskPacks);
  const taskPackWorkflowProjection = useMemo<TaskPackWorkflowProjection>(() => ({
    status: workflowIndex.status,
    byTaskPackId: pairTaskPacksWithWorkflowSummaries(dashboard.taskPacks, workflowIndex.byTaskPackId),
    retry: workflowIndex.retry,
  }), [dashboard.taskPacks, workflowIndex.status, workflowIndex.byTaskPackId, workflowIndex.retry]);
  const taskPackFreshnessById = useMemo(
    () =>
      buildTaskPackFreshnessIndex(dashboard.taskPacks, dashboard.projects),
    [dashboard.projects, dashboard.taskPacks],
  );
  const resolveTaskPackFreshness = useCallback(
    (taskPack: TaskPack) =>
      taskPackFreshnessById.get(taskPack.id) ??
      deriveTaskPackFreshness(
        taskPack,
        dashboard.projects.find((project) => project.id === taskPack.projectId),
      ),
    [dashboard.projects, taskPackFreshnessById],
  );

  const {
    activeLocation,
    activePage,
    backLocation,
    forwardLocation,
    canGoBack,
    canGoForward,
    navigate: navigatePage,
    navigateToLocation,
    replaceCurrentLocation,
    updateCurrentContextComposerState,
    discardForwardHistory,
    goBack,
    goForward,
  } = navigation;
  const [reportsPresenceActivity, setReportsPresenceActivity] =
    useState<"reports" | "validation_lab">("reports");
  const [operationPresenceActivity, setOperationPresenceActivity] =
    useState<DiscordPresenceActivity | null>(null);
  const [pageDirection, setPageDirection] = useState(1);
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] =
    useState(false);
  const [isUnsupportedDropVisible, setIsUnsupportedDropVisible] =
    useState(false);
  const [quickPeekTarget, setQuickPeekTarget] =
    useState<QuickPeekTarget | null>(null);
  const [splitViewTarget, setSplitViewTarget] =
    useState<QuickPeekTarget | null>(null);
  const [inspectorTarget, setInspectorTarget] =
    useState<InspectorTarget | null>(null);
  const [isExplainabilityOpen, setIsExplainabilityOpen] = useState(false);
  const [isContextMapOpen, setIsContextMapOpen] = useState(false);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<TargetTool | null>(null);
  const [isFocusModeEnabled, setIsFocusModeEnabled] = useState(false);
  const [isAutomaticFocusSuppressed, setIsAutomaticFocusSuppressed] =
    useState(false);
  const previousFocusModeSurfaceRef = useRef(false);
  const previousFocusModeBehaviorRef =
    useRef<AppSettings["focusModeBehavior"]>("manual");
  const isFocusModeSurface =
    activeLocation.surface === "task-pack-builder" ||
    activeLocation.surface === "context-composer" ||
    activeLocation.surface === "task-pack-result";
  const focusModeBehavior = appSettings?.focusModeBehavior ?? "manual";
  const isAutomaticFocusMode = focusModeBehavior === "automatic";
  const isFocusModeActive =
    isFocusModeSurface &&
    (isAutomaticFocusMode ? !isAutomaticFocusSuppressed : isFocusModeEnabled);
  const workspaceDensityPreference =
    appSettings?.workspaceDensity ?? "adaptive";
  const hasAuxiliaryWorkspace = Boolean(
    splitViewTarget ||
      inspectorTarget ||
      isExplainabilityOpen ||
      isContextMapOpen
  );
  const resolvedWorkspaceDensity = resolveWorkspaceDensity({
    preference: workspaceDensityPreference,
    isWorkflowSurface: isFocusModeSurface,
    isFocusModeActive,
    hasAuxiliaryWorkspace
  });
  const workspaceContentPadding = getWorkspaceDensityPadding(
    resolvedWorkspaceDensity,
    isFocusModeActive
  );
  const [contextDiffSession, setContextDiffSession] =
    useState<ContextDiffSessionState | null>(null);
  const updateContextDiffSession = useCallback((sessionId: string, preview: ContextComposerPreview) => {
    const sameSession = contextDiffSessionOwner.current === sessionId;
    contextDiffSessionOwner.current = sessionId;
    setContextDiffSession((current) => advanceContextDiffSession(sameSession ? current : null, preview));
  }, []);
  const [onboardingDismissedThisSession, setOnboardingDismissedThisSession] =
    useState(false);
  const selectedProjectDetailsId =
    activeLocation.surface === "project-details"
      ? activeLocation.projectId
      : null;

  const reportUnsupportedDrop = useCallback(() => {
    setIsUnsupportedDropVisible(true);
  }, []);

  useGlobalDropNavigationGuard(reportUnsupportedDrop);

  useEffect(() => {
    if (!isUnsupportedDropVisible) return;

    const timeout = window.setTimeout(
      () => setIsUnsupportedDropVisible(false),
      2600,
    );
    return () => window.clearTimeout(timeout);
  }, [isUnsupportedDropVisible]);

  useEffect(() => {
    setIsExplainabilityOpen(false);
    setIsContextMapOpen(false);
  }, [activeLocation.surface]);

  useEffect(() => {
    if (!dashboard.contextComposerPreview?.contextEngine) {
      setIsExplainabilityOpen(false);
      setIsContextMapOpen(false);
    }
  }, [dashboard.contextComposerPreview?.contextEngine]);

  const [startupHandoff, setStartupHandoff] = useState<"splash" | "exiting" | "workspace">("splash");
  const isWelcomeVisible = startupHandoff !== "workspace";
  const [startupPhase, setStartupPhase] = useState<"waiting" | "intro" | "progress">("waiting");
  const startupPresented = startupPhase !== "waiting";
  const handleStartupPresented = useCallback(() => {
    setStartupPhase(phase => phase === "waiting" ? "intro" : phase);
  }, []);
  const finishStartupPresentation = useCallback(() => setStartupHandoff("exiting"), []);
  const reducedMotion = useReducedMotion();
  const startupCover = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const revealStartupWorkspace = useCallback(() => {
    const cover = startupCover.current;
    if (!cover || reducedMotion) {
      setStartupHandoff("workspace");
      return;
    }

    const fade = cover.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 550,
      easing: "ease-in-out",
      fill: "forwards",
    });
    fade.onfinish = () => setStartupHandoff("workspace");
  }, [reducedMotion]);
  const [shellSettings, setShellSettings] = useState<{ generation: number; state: "ready" | "error" }>();
  const [startupAttempt, setStartupAttempt] = useState(0);
  const [retryingStartup, setRetryingStartup] = useState(false);
  const [startupRetryFailed, setStartupRetryFailed] = useState(false);

  const { backend, workspace } = dashboard.startup;
  const backendGeneration = backend?.state === "ready" ? backend.generation : null;
  const currentSettings = shellSettings?.generation === backendGeneration ? shellSettings.state : undefined;
  const shellSettingsReady = shellSettings?.state === "ready";
  const backendFailed = backend?.state === "failed" || backend?.state === "disconnected" || backend?.state === "stopped";
  const startupError = retryingStartup ? undefined
    : backendFailed && backend?.storageError === "SQLITE_OWNER_CONFLICT" ? "splash.storageBusy"
    : backendFailed && backend?.storageError ? "splash.storageFailed"
    : startupRetryFailed || backendFailed ? "splash.backendFailed"
    : currentSettings === "error" ? "splash.settingsFailed"
    : undefined;
  const launchReady = desktopLaunchReady.sync && desktopLaunchReady.navigation;
  const startupComplete = !retryingStartup && !startupError && backendGeneration !== null &&
    currentSettings === "ready" && workspace === "ready" && launchReady;
  // These are completed milestones, not an estimate of elapsed or remaining work.
  const startupSteps = startupComplete ? STARTUP_STAGE_COUNT
    : retryingStartup || backendGeneration === null ? 1
    : currentSettings !== "ready" ? 2
    : 3;
  const startupStage = !backend ? "splash.starting"
    : retryingStartup || backendGeneration === null ? "splash.startingBackend"
    : currentSettings !== "ready" ? "splash.loadingPrefs"
    : workspace !== "ready" ? "splash.loadingWorkspace"
    : "splash.restoringLayout";

  async function retryStartup() {
    const bridge = window.contextforge?.readonlyBackend;
    if (!bridge || retryingStartup) return;
    setStartupAttempt(attempt => attempt + 1);
    setStartupRetryFailed(false);
    setRetryingStartup(true);
    try {
      await bridge.restart();
    } catch {
      setStartupRetryFailed(true);
    } finally {
      setRetryingStartup(false);
    }
  }

    const pageDiscordPresenceActivity = resolveDiscordPresenceActivity({
    activePage,
    hasGeneratedTaskPack: Boolean(dashboard.generatedTaskPack),
    hasContextComposerPreview: Boolean(dashboard.contextComposerPreview),
    hasTaskPackDraft: Boolean(dashboard.taskPackDraft),
    hasSelectedProjectDetails: selectedProjectDetailsId !== null,
    reportsActivity: reportsPresenceActivity,
  });
  const discordPresenceActivity =
    operationPresenceActivity ?? pageDiscordPresenceActivity;

  useEffect(() => {
    void setDiscordPresenceActivity(discordPresenceActivity);
  }, [discordPresenceActivity]);

  useEffect(() => {
    void setDesktopTaskbarProgress(operationPresenceActivity !== null);
  }, [operationPresenceActivity]);

  useEffect(
    () => () => {
      void setDesktopTaskbarProgress(false);
    },
    [],
  );

  const openTaskPackBuilderLocation = useCallback(
    (session: TaskPackDraftSession) => {
      setPageDirection(1);
      navigateToLocation({
        page: activePage,
        surface: "task-pack-builder",
        session,
      });
    },
    [activePage, navigateToLocation],
  );

  const handleCreateTaskPackDraftWithNavigation = useCallback(
    async (...args: Parameters<typeof dashboard.handleCreateTaskPackDraft>) => {
      const draft = await dashboard.handleCreateTaskPackDraft(...args);
      if (draft) {
        openTaskPackBuilderLocation(draft);
      }
    },
    [dashboard.handleCreateTaskPackDraft, openTaskPackBuilderLocation],
  );

  const contextTargetTool = activeLocation.surface === "page" && activeLocation.page === "context"
    ? activeLocation.taskPackTargetTool
    : undefined;
  const handleCreateTaskPackFromContext = useCallback(
    async (project: Parameters<typeof dashboard.handleCreateTaskPackDraft>[0]) => {
      const location = activeDraftSurfaceRef.current;
      const session = await dashboard.handleCreateTaskPackDraft(project, contextTargetTool);
      if (!session || activeDraftSurfaceRef.current !== location) return;
      if (contextTargetTool) replaceCurrentLocation({ page: "context", surface: "page" });
      openTaskPackBuilderLocation(session);
    },
    [contextTargetTool, dashboard.handleCreateTaskPackDraft, openTaskPackBuilderLocation, replaceCurrentLocation],
  );

  const handleCreateTaskPackDraftFromChangesWithNavigation = useCallback(
    async (
      ...args: Parameters<typeof dashboard.handleCreateTaskPackDraftFromChanges>
    ) => {
      const draft =
        await dashboard.handleCreateTaskPackDraftFromChanges(...args);
      if (draft) {
        openTaskPackBuilderLocation(draft);
      }
    },
    [
      dashboard.handleCreateTaskPackDraftFromChanges,
      openTaskPackBuilderLocation,
    ],
  );

  const handleTaskPackDraftChange = useCallback(
    (draft: TaskPackDraft) => {
      const sessionId = dashboard.taskPackDraftSession?.sessionId;
      if (sessionId) dashboard.setTaskPackDraft(draft, sessionId);
    },
    [
      dashboard.setTaskPackDraft,
      dashboard.taskPackDraftSession?.sessionId,
    ],
  );

  const handleImportGitHubIssue = useCallback((project: Parameters<typeof dashboard.handleCreateTaskPackDraftFromIssue>[0],
    issue: NonNullable<TaskPackDraft["desktopGitHubIssue"]>) => {
    const draft = dashboard.handleCreateTaskPackDraftFromIssue(project, issue, appSettings);
    if (!draft) return false;
    openTaskPackBuilderLocation(draft);
    return true;
  }, [dashboard.handleCreateTaskPackDraftFromIssue, appSettings, openTaskPackBuilderLocation]);

  const handleOpenMcpContextReview = useCallback(({ draft, preview }: DesktopMcpContextReview) => {
    const session = createTransientTaskPackDraftSession(crypto.randomUUID(), draft);
    dashboard.setTaskPackDraftSession(session);
    dashboard.setContextComposerPreview(preview);
    updateContextDiffSession(session.sessionId, preview);
    setPageDirection(1);
    navigateToLocation({ page: "integrations", surface: "context-composer", session, preview });
  }, [dashboard.setTaskPackDraftSession, dashboard.setContextComposerPreview, navigateToLocation, updateContextDiffSession]);

  const handleOpenTaskContextComposerWithNavigation = useCallback(async () => {
    const session = dashboard.taskPackDraftSession;
    if (!session) return;
    const draft = session.draft;

    if (
      forwardLocation?.surface === "context-composer" &&
      forwardLocation.session.sessionId === session.sessionId &&
      taskContextDraftsMatch(draft, forwardLocation.session.draft)
    ) {
      dashboard.setTaskPackDraftSession(forwardLocation.session);
      dashboard.setContextComposerPreview(forwardLocation.preview);
      setPageDirection(1);
      goForward();
      return;
    }

    const result = await dashboard.handleOpenTaskContextComposer();
    if (!result) return;
    const { preview, session: currentSession } = result;

    updateContextDiffSession(currentSession.sessionId, preview);
    setPageDirection(1);
    navigateToLocation({
      page: activePage,
      surface: "context-composer",
      session: currentSession,
      preview,
    });
  }, [
    activePage,
    dashboard.handleOpenTaskContextComposer,
    dashboard.setContextComposerPreview,
    dashboard.setTaskPackDraftSession,
    dashboard.taskPackDraftSession,
    forwardLocation,
    goForward,
    navigateToLocation,
    updateContextDiffSession,
  ]);

  const handleOpenTaskPackResult = useCallback(
    (taskPack: TaskPack) => {
      setQuickPeekTarget(null);
      dashboard.setTaskPackDraft(null);
      dashboard.setContextComposerPreview(null);
      dashboard.setGeneratedTaskPack(taskPack);

      setPageDirection(1);
      navigateToLocation({
        page: activePage,
        surface: "task-pack-result",
        taskPack,
      });
    },
    [
      activePage,
      dashboard.setContextComposerPreview,
      dashboard.setGeneratedTaskPack,
      dashboard.setTaskPackDraft,
      navigateToLocation,
    ],
  );

  const handleExternalTaskPackCreatedWithNavigation = useCallback(
    (taskPack: TaskPack) => {
      dashboard.handleExternalTaskPackCreated(taskPack);
      setPageDirection(1);
      navigateToLocation({
        page: activePage,
        surface: "task-pack-result",
        taskPack,
      });
    },
    [
      activePage,
      dashboard.handleExternalTaskPackCreated,
      navigateToLocation,
    ],
  );

  const handleTaskPackUpdatedWithNavigation = useCallback(
    (taskPack: TaskPack) => {
      dashboard.handleExternalTaskPackUpdated(taskPack);

      if (activeLocation.surface === "task-pack-result") {
        replaceCurrentLocation({
          ...activeLocation,
          taskPack,
        });
      }
    },
    [
      activeLocation,
      dashboard.handleExternalTaskPackUpdated,
      replaceCurrentLocation,
    ],
  );

  const handleOpenTaskPackInBuilderWithNavigation = useCallback(
    (taskPack: TaskPack) => {
      const draft = dashboard.handleOpenTaskPackInBuilder(taskPack);
      openTaskPackBuilderLocation(draft);
    },
    [
      dashboard.handleOpenTaskPackInBuilder,
      openTaskPackBuilderLocation,
    ],
  );

  const handleAnalyzeTaskContextWithPresence = useCallback(
    async (...args: Parameters<typeof dashboard.handleAnalyzeTaskContext>) => {
      setOperationPresenceActivity("analyzing_task_context");

      try {
        const preview = await dashboard.handleAnalyzeTaskContext(...args);

        if (preview) {
          discardForwardHistory();
        }

        return preview;
      } finally {
        setOperationPresenceActivity(null);
      }
    },
    [dashboard.handleAnalyzeTaskContext, discardForwardHistory],
  );

  const handleCreateTaskPackWithPresence = useCallback(
    async (...args: Parameters<typeof dashboard.handleCreateTaskPack>) => {
      const session = dashboard.taskPackDraftSession;
      setOperationPresenceActivity("generating_task_pack");

      try {
        const outcome = await dashboard.handleCreateTaskPack(...args);

        if (!outcome) {
          return;
        }

        if (outcome.kind === "generated") {
          handleOpenTaskPackResult(outcome.taskPack);
          void showDesktopNotification("task_pack_generated");
          return;
        }

        if (outcome.kind === "context-review" && session) {
          updateContextDiffSession(outcome.session.sessionId, outcome.preview);
          setPageDirection(1);
          navigateToLocation({
            page: activePage,
            surface: "context-composer",
            session: outcome.session,
            preview: outcome.preview,
          });
        }
      } finally {
        setOperationPresenceActivity(null);
      }
    },
    [
      activePage,
      dashboard.handleCreateTaskPack,
      dashboard.taskPackDraftSession,
      handleOpenTaskPackResult,
      navigateToLocation,
      updateContextDiffSession,
    ],
  );

  const handleCreateTaskPackFromComposerWithPresence = useCallback(
    async (
      ...args: Parameters<typeof dashboard.handleCreateTaskPackFromComposer>
    ) => {
      setOperationPresenceActivity("generating_task_pack");

      try {
        const outcome =
          await dashboard.handleCreateTaskPackFromComposer(...args);

        if (outcome?.kind === "generated") {
          handleOpenTaskPackResult(outcome.taskPack);
          void showDesktopNotification("task_pack_generated");
        }
      } finally {
        setOperationPresenceActivity(null);
      }
    },
    [
      dashboard.handleCreateTaskPackFromComposer,
      handleOpenTaskPackResult,
    ],
  );

  const handleValidationRunStateChange = useCallback((running: boolean) => {
    setOperationPresenceActivity(running ? "running_validation" : null);
  }, []);

  const handleNavigate = useCallback(
    (nextPage: AppPageId, taskPackTargetTool?: TargetTool) => {
      const currentIndex = getPageOrderIndex(activePage);
      const nextIndex = getPageOrderIndex(nextPage);

      dashboard.setTaskPackDraft(null);
      dashboard.setContextComposerPreview(null);
      dashboard.setGeneratedTaskPack(null);
      setQuickPeekTarget(null);

      setPageDirection(nextIndex >= currentIndex ? 1 : -1);
      if (nextPage === "context" && taskPackTargetTool) {
        navigateToLocation({ page: "context", surface: "page", taskPackTargetTool });
      } else {
        navigatePage(nextPage);
      }
    },
    [activePage, dashboard, navigatePage, navigateToLocation],
  );

  const restoreNavigationLocation = useCallback(
    (location: WorkspaceNavigationLocation) => {
      if (location.surface === "task-pack-builder") {
        dashboard.setGeneratedTaskPack(null);
        dashboard.setContextComposerPreview(null);
        dashboard.setTaskPackDraftSession(location.session);
        return;
      }

      if (location.surface === "context-composer") {
        dashboard.setGeneratedTaskPack(null);
        dashboard.setTaskPackDraftSession(location.session);
        dashboard.setContextComposerPreview(location.preview);
        return;
      }

      dashboard.setTaskPackDraft(null);
      dashboard.setContextComposerPreview(null);

      if (location.surface === "task-pack-result") {
        dashboard.setGeneratedTaskPack(location.taskPack);
        return;
      }

      dashboard.setGeneratedTaskPack(null);
    },
    [
      dashboard.setContextComposerPreview,
      dashboard.setGeneratedTaskPack,
      dashboard.setTaskPackDraft,
      dashboard.setTaskPackDraftSession,
    ],
  );

  const handleNavigateBack = useCallback(() => {
    if (!backLocation) return;

    setQuickPeekTarget(null);
    restoreNavigationLocation(backLocation);
    setPageDirection(-1);
    goBack();
  }, [backLocation, goBack, restoreNavigationLocation]);

  const handleNavigateForward = useCallback(() => {
    if (!forwardLocation) return;

    setQuickPeekTarget(null);
    restoreNavigationLocation(forwardLocation);
    setPageDirection(1);
    goForward();
  }, [forwardLocation, goForward, restoreNavigationLocation]);

  const toggleFocusMode = useCallback(() => {
    if (!isFocusModeSurface) {
      return;
    }

    if (isAutomaticFocusMode) {
      setIsAutomaticFocusSuppressed((current) => !current);
      return;
    }

    setIsFocusModeEnabled((current) => !current);
  }, [isAutomaticFocusMode, isFocusModeSurface]);

  useEffect(() => {
    const previousBehavior = previousFocusModeBehaviorRef.current;

    if (previousBehavior === focusModeBehavior) {
      return;
    }

    if (focusModeBehavior === "automatic") {
      setIsAutomaticFocusSuppressed(false);
    } else {
      setIsFocusModeEnabled(false);
    }

    previousFocusModeBehaviorRef.current = focusModeBehavior;
  }, [focusModeBehavior]);

  useEffect(() => {
    const wasFocusSurface = previousFocusModeSurfaceRef.current;

    if (wasFocusSurface && !isFocusModeSurface && isAutomaticFocusMode) {
      setIsAutomaticFocusSuppressed(false);
    }

    previousFocusModeSurfaceRef.current = isFocusModeSurface;
  }, [isAutomaticFocusMode, isFocusModeSurface]);

  useEffect(() => {
    const bridge = window.contextforge?.desktopSync;
    if (!bridge) {
      setDesktopLaunchReady(current => current.sync ? current : { ...current, sync: true });
      return undefined;
    }

    let disposed = false;
    const openAccountSync = () => {
      if (!disposed) {
        specialStartupNavigation.current = true;
        if (discoveryOwnerRef.current?.getSnapshot().open) discoveryOwnerRef.current.close();
        handleNavigate("accountSync");
      }
    };
    const unsubscribe = bridge.onLaunchRequest(openAccountSync);

    void bridge.peekLaunchRequest().then((request) => {
      if (request) openAccountSync();
    }).catch(() => undefined).finally(() => {
      if (!disposed) setDesktopLaunchReady(current => current.sync ? current : { ...current, sync: true });
    });

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [handleNavigate]);

  const handleDesktopNavigationRequest = useCallback(
    (page: DesktopNavigationPage) => {
      specialStartupNavigation.current = true;
      if (discoveryOwnerRef.current?.getSnapshot().open) discoveryOwnerRef.current.close();
      handleNavigate(page);
    },
    [handleNavigate],
  );
  const navigateFromDesktop = useRef(handleDesktopNavigationRequest);
  const lastDesktopNavigationId = useRef(0);
  const committedDesktopNavigationId = useRef(0);
  const [desktopNavigationRequest, setDesktopNavigationRequest] = useState<DesktopNavigationRequest>();

  useLayoutEffect(() => {
    navigateFromDesktop.current = handleDesktopNavigationRequest;
  }, [handleDesktopNavigationRequest]);

  useEffect(() => {
    let disposed = false;

    const accept = (request: DesktopNavigationRequest) => {
      if (disposed || !Number.isSafeInteger(request.id) || request.id < lastDesktopNavigationId.current) return;
      if (request.id > lastDesktopNavigationId.current) {
        lastDesktopNavigationId.current = request.id;
        navigateFromDesktop.current(request.page);
      }
      setDesktopNavigationRequest(request);
    };

    const unsubscribe = subscribeDesktopNavigationRequests(accept);
    void peekDesktopNavigationRequest().then((request) => {
      if (request) accept(request);
    }).finally(() => {
      if (!disposed) setDesktopLaunchReady(current => current.navigation ? current : { ...current, navigation: true });
    });

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!desktopNavigationRequest) return;
    const { id, page } = desktopNavigationRequest;
    if (committedDesktopNavigationId.current !== id &&
        (activeLocation.surface !== "page" || activeLocation.page !== page)) return;

    committedDesktopNavigationId.current = id;
    void acknowledgeDesktopNavigationRequest(id).then((acknowledged) => {
      if (acknowledged) {
        setDesktopNavigationRequest((current) => current?.id === id ? undefined : current);
      }
    });
  }, [activeLocation, desktopNavigationRequest]);

  const handleCloseTaskPackSurface = useCallback(() => {
    if (backLocation) {
      handleNavigateBack();
      return;
    }

    handleNavigate("taskPacks");
  }, [backLocation, handleNavigate, handleNavigateBack]);

  const handleOpenProjectDetails = useCallback(
    (projectId: number) => {
      if (!dashboard.projects.some(project => project.id === projectId)) {
        handleNavigate("projects");
        return;
      }
      setQuickPeekTarget(null);
      const currentIndex = getPageOrderIndex(activePage);
      const nextIndex = getPageOrderIndex("projects");

      dashboard.setTaskPackDraft(null);
      dashboard.setContextComposerPreview(null);
      dashboard.setGeneratedTaskPack(null);

      setPageDirection(nextIndex >= currentIndex ? 1 : -1);
      navigateToLocation({
        page: "projects",
        surface: "project-details",
        projectId,
      });
    },
    [activePage, dashboard, handleNavigate, navigateToLocation],
  );

  const handleCloseProjectDetails = useCallback(() => {
    handleNavigate("projects");
  }, [handleNavigate]);

  const shouldShowFirstRunOnboarding = Boolean(
    (startupComplete || startupHandoff !== "splash") &&
    shellSettingsReady &&
    appSettings &&
    !onboardingDismissedThisSession &&
    appSettings.onboardingEnabled !== false &&
    (appSettings.onboardingShowEveryLaunch !== false ||
      !appSettings.onboardingCompleted),
  );

  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    workspace.inert = isWelcomeVisible;
    if (!isWelcomeVisible && shouldShowFirstRunOnboarding) {
      workspace.querySelector<HTMLElement>('[aria-modal="true"] button:not([disabled])')?.focus({ preventScroll: true });
    }
  }, [isWelcomeVisible, shouldShowFirstRunOnboarding]);

  const draftDiscovery = useTaskPackDraftDiscovery({
    startupReady: !isWelcomeVisible && shellSettingsReady &&
      desktopLaunchReady.sync && desktopLaunchReady.navigation &&
      !shouldShowFirstRunOnboarding && !dashboard.isLoading,
    canOffer: !isWelcomeVisible && !shouldShowFirstRunOnboarding && !specialStartupNavigation.current &&
      !dashboard.taskPackDraftSession && !dashboard.generatedTaskPack && !dashboard.contextComposerPreview &&
      !dashboard.isLoading && !dashboard.draftPersistenceOperation && !operationPresenceActivity &&
      !isGlobalSearchOpen && !isCommandPaletteOpen && !dashboard.agentsPreview &&
      (activeLocation.surface === "page" || activeLocation.surface === "project-details"),
    projectIds: dashboard.projects.map(project => project.id),
    session: dashboard.taskPackDraftSession,
    busy: dashboard.isLoading || dashboard.draftPersistenceOperation !== null || operationPresenceActivity !== null,
    restore: (view) => {
      const session = dashboard.restorePersistedTaskPackDraft(view);
      if (!session) return false;
      contextDiffSessionOwner.current = null;
      setContextDiffSession(null);
      setQuickPeekTarget(null);
      setSplitViewTarget(null);
      setInspectorTarget(null);
      setIsExplainabilityOpen(false);
      setIsContextMapOpen(false);
      openTaskPackBuilderLocation(session);
      return true;
    },
  });
  discoveryOwnerRef.current = draftDiscovery.owner;

  const currentCommandProjectId = useMemo(() => {
    if (activeLocation.surface === "project-details") {
      return activeLocation.projectId;
    }
    if (activeLocation.surface === "task-pack-builder") {
      return activeLocation.session.draft.projectId;
    }
    if (activeLocation.surface === "context-composer") {
      return activeLocation.preview.project.id;
    }
    if (activeLocation.surface === "task-pack-result") {
      return activeLocation.taskPack.projectId;
    }
    return null;
  }, [activeLocation]);

  const currentCommandProject = useMemo(
    () =>
      currentCommandProjectId === null
        ? null
        : dashboard.projects.find(
            (project) => project.id === currentCommandProjectId,
          ) ?? null,
    [currentCommandProjectId, dashboard.projects],
  );

  const openCommandPalette = useCallback(() => {
    if (
      isWelcomeVisible ||
      shouldShowFirstRunOnboarding ||
      isGlobalSearchOpen ||
      dashboard.agentsPreview ||
      document.querySelector('[role="dialog"][aria-modal="true"]')
    ) {
      return;
    }

    setIsCommandPaletteOpen(true);
  }, [
    dashboard.agentsPreview,
    isGlobalSearchOpen,
    isWelcomeVisible,
    shouldShowFirstRunOnboarding,
  ]);

  const openGlobalSearchFromShortcut = useCallback(() => {
    if (
      isWelcomeVisible ||
      shouldShowFirstRunOnboarding ||
      isCommandPaletteOpen ||
      dashboard.agentsPreview ||
      document.querySelector('[role="dialog"][aria-modal="true"]')
    ) {
      return;
    }

    setIsGlobalSearchOpen(true);
  }, [
    dashboard.agentsPreview,
    isCommandPaletteOpen,
    isWelcomeVisible,
    shouldShowFirstRunOnboarding,
  ]);

  const commandPaletteCommands = useMemo(
    () =>
      isCommandPaletteOpen
        ? buildCommandPaletteCommands({
            activePage,
            projects: dashboard.projects,
            taskPacks: dashboard.taskPacks,
            currentProject: currentCommandProject,
            taskPackFreshnessById,
            canGoBack,
            canGoForward,
            isWorkspaceBusy: dashboard.isLoading,
            isFocusModeAvailable: isFocusModeSurface,
            isFocusModeActive,
            t,
            onNavigate: handleNavigate,
            onOpenProject: handleOpenProjectDetails,
            onAddProject: () => void dashboard.handleSelectProject(),
            onRescanProject: (project) =>
              void dashboard.handleRescanProject(project),
            onCreateTaskPack: (project) =>
              void handleCreateTaskPackDraftWithNavigation(project),
            onOpenTaskPack: handleOpenTaskPackResult,
            onOpenGlobalSearch: () => setIsGlobalSearchOpen(true),
            onBack: handleNavigateBack,
            onForward: handleNavigateForward,
            onToggleFocusMode: toggleFocusMode,
            onZoomIn: workspaceZoom.zoomIn,
            onZoomOut: workspaceZoom.zoomOut,
            onZoomReset: workspaceZoom.resetZoom,
          })
        : [],
    [
      activePage,
      canGoBack,
      canGoForward,
      currentCommandProject,
      dashboard.handleRescanProject,
      dashboard.handleSelectProject,
      dashboard.isLoading,
      dashboard.projects,
      dashboard.taskPacks,
      handleCreateTaskPackDraftWithNavigation,
      handleNavigate,
      handleNavigateBack,
      handleNavigateForward,
      handleOpenProjectDetails,
      handleOpenTaskPackResult,
      isCommandPaletteOpen,
      isFocusModeActive,
      isFocusModeSurface,
      t,
      taskPackFreshnessById,
      toggleFocusMode,
      workspaceZoom.resetZoom,
      workspaceZoom.zoomIn,
      workspaceZoom.zoomOut,
    ],
  );

  useKeyboardShortcuts({
    navigationBack: handleNavigateBack,
    navigationForward: handleNavigateForward,
    toggleFocusMode,
    zoomIn: workspaceZoom.zoomIn,
    zoomOut: workspaceZoom.zoomOut,
    zoomReset: workspaceZoom.resetZoom,
    globalSearch: openGlobalSearchFromShortcut,
    navigationAssistant: openCommandPalette,
    addProject: () => {
      if (!dashboard.isLoading) {
        void dashboard.handleSelectProject();
      }
    },
    openTaskPacks: () => handleNavigate("taskPacks"),
    openSettings: () => handleNavigate("settings"),
  });

  const completeFirstRunOnboarding = useCallback(async () => {
    setOnboardingDismissedThisSession(true);

    setAppSettings((currentSettings) =>
      currentSettings
        ? {
          ...currentSettings,
          onboardingCompleted: true,
        }
        : currentSettings,
    );

    try {
      const update = window.contextforge?.readonlyBackend ? updateDesktopPreferences : updateAppSettings;
      const updatedSettings = await update({ onboardingCompleted: true });

      setAppSettings(updatedSettings);
      window.dispatchEvent(
        new CustomEvent("contextforge:settings-updated", {
          detail: updatedSettings,
        }),
      );
    } catch {
      // Keep the optimistic local close so onboarding never traps the user.
    }
  }, []);

  const handleStartFirstRunSetup = useCallback(() => {
    handleNavigate("dashboard");
    void completeFirstRunOnboarding();
  }, [completeFirstRunOnboarding, handleNavigate]);

  const handleCloseFirstRunThisSession = useCallback(() => {
    setOnboardingDismissedThisSession(true);
  }, []);

  useEffect(() => {
    if (!isWelcomeVisible || backendGeneration === null) return;
    const generation = backendGeneration;
    let active = true;

    async function loadShellSettings() {
      try {
        const settings = await getAppSettings();
        if (!active) return;
        await applyAppLanguage(settings.language ?? "system");
        if (!active) return;
        restoreKeyboardShortcutOverrides(settings.shortcutOverrides);
        setAppSettings(settings);
        setShellSettings({ generation, state: "ready" });
      } catch {
        if (active) setShellSettings({ generation, state: "error" });
      }
    }

    void loadShellSettings();
    return () => { active = false; };
  }, [backendGeneration, isWelcomeVisible]);

  useEffect(() => {
    function handleSettingsUpdated(event: Event) {
      const { detail } = event as CustomEvent<AppSettings>;
      if (detail) {
        setAppSettings(detail);
        void applyAppLanguage(detail.language ?? "system");
        void window.contextforge?.windowsIntegrations?.refreshLanguage().catch(() => undefined);
      }
    }
    window.addEventListener("contextforge:settings-updated", handleSettingsUpdated);
    return () => window.removeEventListener("contextforge:settings-updated", handleSettingsUpdated);
  }, []);

  useEffect(() => {
    if (!startupPresented) return;

    const progressTimer = window.setTimeout(() => setStartupPhase("progress"), 3000);
    return () => window.clearTimeout(progressTimer);
  }, [startupPresented]);

  const reviewedContextSelection = useMemo(() => {
    if (
      activeLocation.surface !== "task-pack-builder" ||
      forwardLocation?.surface !== "context-composer" ||
      activeLocation.session.sessionId !== forwardLocation.session.sessionId ||
      !taskContextDraftsMatch(activeLocation.session.draft, forwardLocation.session.draft)
    ) {
      return null;
    }

    return buildContextComposerReviewedSelection(
      forwardLocation.preview,
      forwardLocation.state ?? null,
    );
  }, [activeLocation, forwardLocation]);

  const content = useMemo(() => {
    if (dashboard.generatedTaskPack) {
      return (
        <TaskPackResultPage
          taskPack={dashboard.generatedTaskPack}
          freshness={resolveTaskPackFreshness(dashboard.generatedTaskPack)}
          onReviewProject={handleOpenProjectDetails}
          onClose={handleCloseTaskPackSurface}
          onOpenArchive={() => {
            dashboard.setGeneratedTaskPack(null);
            handleNavigate("taskPacks");
          }}
          onInspectTaskPack={(taskPack) => {
            setQuickPeekTarget(null);
            setSplitViewTarget(null);
            setInspectorTarget({
              kind: "task-pack",
              taskPack,
            });
          }}
          onTaskPackUpdated={handleTaskPackUpdatedWithNavigation}
          onWorkflowActivity={workflowIndex.refresh}
          onOpenInBuilder={handleOpenTaskPackInBuilderWithNavigation}
        />
      );
    }

    if (dashboard.contextComposerPreview) {
      return (
        <ContextComposerPage
          preview={dashboard.contextComposerPreview}
          generationDisabled={dashboard.contextComposerPreview.desktopPreviewId
            ? !["v2_ready", "v2_review_required"].includes(dashboard.contextComposerPreview.contextEngine?.status ?? "")
            : !canOrdinaryGenerateTaskPackDraft(dashboard.taskPackDraftSession) || dashboard.draftPersistenceOperation !== null}
          isLoading={dashboard.isLoading}
          navigationState={
            activeLocation.surface === "context-composer"
              ? activeLocation.state ?? null
              : null
          }
          onNavigationStateChange={updateCurrentContextComposerState}
          onQuickPeekFile={setQuickPeekTarget}
          onInspectTarget={(target) => {
            setQuickPeekTarget(null);
            setSplitViewTarget(null);
            setIsExplainabilityOpen(false);
            setIsContextMapOpen(false);
            setInspectorTarget(target);
          }}
          onExplainContext={() => {
            setQuickPeekTarget(null);
            setSplitViewTarget(null);
            setInspectorTarget(null);
            setIsContextMapOpen(false);
            setIsExplainabilityOpen(true);
          }}
          onOpenContextMap={() => {
            setQuickPeekTarget(null);
            setSplitViewTarget(null);
            setInspectorTarget(null);
            setIsExplainabilityOpen(false);
            setIsContextMapOpen(true);
          }}
          onClose={() => {
            setIsExplainabilityOpen(false);
            setIsContextMapOpen(false);
            handleCloseTaskPackSurface();
          }}
          onGenerate={(selectedFilePaths) => {
            setIsExplainabilityOpen(false);
            setIsContextMapOpen(false);
            const preview = dashboard.contextComposerPreview;
            const session = dashboard.taskPackDraftSession;
            if (window.contextforge?.localTaskPacks && preview?.desktopPreviewId && session) {
              const draft = { ...session.draft, desktopContextSelection: {
                previewId: preview.desktopPreviewId, paths: selectedFilePaths, engine: preview.contextEngine?.status ?? "unknown",
              } };
              dashboard.setTaskPackDraft(draft, session.sessionId);
              dashboard.setContextComposerPreview(null);
              openTaskPackBuilderLocation({ ...session, draft });
              return;
            }
            handleCreateTaskPackFromComposerWithPresence(selectedFilePaths);
          }}
        />
      );
    }

    if (dashboard.taskPackDraft) {
      return (
        <TaskPackBuilderPage
          generationDefaults={appSettings}
          key={dashboard.taskPackDraftSession?.sessionId}
          localTaskPackSaved={window.contextforge?.localTaskPacks ? dashboard.refreshLocalPacks : undefined}
          draft={dashboard.taskPackDraft}
          session={dashboard.taskPackDraftSession!}
          persistenceOperation={dashboard.draftPersistenceOperation}
          persistenceIssue={dashboard.draftPersistenceIssue}
          materializationOperation={dashboard.draftMaterializationOperation}
          materializationIssue={dashboard.draftMaterializationIssue}
          onPersistenceAction={dashboard.handleDraftPersistence}
          onDismissPersistenceIssue={dashboard.dismissDraftPersistenceIssue}
          isLoading={dashboard.isLoading}
          contextPreview={dashboard.taskPackContextPreview}
          reviewedContextSelection={reviewedContextSelection}
          onChange={handleTaskPackDraftChange}
          onClose={handleCloseTaskPackSurface}
          onAnalyzeContext={handleAnalyzeTaskContextWithPresence}
          onOpenContextComposer={handleOpenTaskContextComposerWithNavigation}
          onGenerate={handleCreateTaskPackWithPresence}
        />
      );
    }
    if (dashboard.generatedTaskPack) {
      return (
        <TaskPackResultPage
          taskPack={dashboard.generatedTaskPack}
          freshness={resolveTaskPackFreshness(dashboard.generatedTaskPack)}
          onReviewProject={handleOpenProjectDetails}
          onClose={handleCloseTaskPackSurface}
          onOpenArchive={() => {
            dashboard.setGeneratedTaskPack(null);
            handleNavigate("taskPacks");
          }}
          onInspectTaskPack={(taskPack) => {
            setQuickPeekTarget(null);
            setSplitViewTarget(null);
            setInspectorTarget({
              kind: "task-pack",
              taskPack,
            });
          }}
          onTaskPackUpdated={handleTaskPackUpdatedWithNavigation}
          onWorkflowActivity={workflowIndex.refresh}
          onOpenInBuilder={handleOpenTaskPackInBuilderWithNavigation}
        />
      );
    }

    if (dashboard.taskPackDraft) {
      return (
        <TaskPackBuilderPage
          generationDefaults={appSettings}
          key={dashboard.taskPackDraftSession?.sessionId}
          localTaskPackSaved={window.contextforge?.localTaskPacks ? dashboard.refreshLocalPacks : undefined}
          draft={dashboard.taskPackDraft}
          session={dashboard.taskPackDraftSession!}
          persistenceOperation={dashboard.draftPersistenceOperation}
          persistenceIssue={dashboard.draftPersistenceIssue}
          materializationOperation={dashboard.draftMaterializationOperation}
          materializationIssue={dashboard.draftMaterializationIssue}
          onPersistenceAction={dashboard.handleDraftPersistence}
          onDismissPersistenceIssue={dashboard.dismissDraftPersistenceIssue}
          isLoading={dashboard.isLoading}
          contextPreview={dashboard.taskPackContextPreview}
          reviewedContextSelection={reviewedContextSelection}
          onChange={handleTaskPackDraftChange}
          onClose={handleCloseTaskPackSurface}
          onAnalyzeContext={handleAnalyzeTaskContextWithPresence}
          onOpenContextComposer={handleOpenTaskContextComposerWithNavigation}
          onGenerate={handleCreateTaskPackWithPresence}
        />
      );
    }
    if (selectedProjectDetailsId !== null) {
      const selectedProject = dashboard.projects.find(
        (project) => project.id === selectedProjectDetailsId,
      );

      if (selectedProject) {
        return (
          <ProjectDetailsPage
            project={selectedProject}
            registration={dashboard.registrations.status === "ready"
              ? dashboard.registrations.data.projects.find(registration => registration.activeProjectId === selectedProject.id)
              : undefined}
            onReconnect={dashboard.handleRestoreProject}
            onRevokeProjectTrust={dashboard.handleRevokeProjectTrust}
            taskPacks={dashboard.taskPacks}
            freshnessByTaskPackId={taskPackFreshnessById}
            onOpenTaskPack={handleOpenTaskPackResult}
            isLoading={dashboard.isLoading}
            onBack={handleCloseProjectDetails}
            onRescan={dashboard.handleRescanProject}
            onGenerateAgents={dashboard.handleGenerateAgentsPreview}
            onCreateTaskPack={handleCreateTaskPackDraftWithNavigation}
            onOpenSavedDrafts={(projectId) => void draftDiscovery.owner.open(projectId)}
            savedDraftCount={getProjectActiveDraftCount(draftDiscovery.state, selectedProject.id)}
            onCreateTaskPackFromChanges={
              handleCreateTaskPackDraftFromChangesWithNavigation
            }
          />
        );
      }
    }

    if (activePage === "dashboard") {
      return (
        <DashboardHomePage
          projects={dashboard.projects}
          registrations={dashboard.registrations}
          onRetryRegistrations={dashboard.retryProjectRegistrations}
          onReconnectProject={dashboard.handleRestoreProject}
          taskPacks={dashboard.taskPacks}
          workflowProjection={taskPackWorkflowProjection}
          freshnessByTaskPackId={taskPackFreshnessById}
          readinessScore={dashboard.readinessScore}
          statusMessage={dashboard.statusMessage}
          isLoading={dashboard.isLoading}
          onAddProject={dashboard.handleSelectProject}
          onOpenProjects={() => handleNavigate("projects")}
          onOpenContextBuilder={() => handleNavigate("context")}
          onOpenTaskPacks={() => handleNavigate("taskPacks")}
          onOpenSettings={() => handleNavigate("settings")}
          onRescanProject={dashboard.handleRescanProject}
          onGenerateAgents={dashboard.handleGenerateAgentsPreview}
          onCreateTaskPack={handleCreateTaskPackDraftWithNavigation}
          onOpenTaskPack={handleOpenTaskPackResult}
          onOpenProjectDetails={(project) =>
            handleOpenProjectDetails(project.id)
          }
          onQuickPeekProject={(project) =>
            setQuickPeekTarget({ kind: "project", project })
          }
        />
      );
    }

    if (activePage === "projects") {
      return (
        <ProjectsSection
          projects={dashboard.projects}
          registrations={dashboard.registrations}
          onRestoreProject={dashboard.handleRestoreProject}
          onRevokeProjectTrust={dashboard.handleRevokeProjectTrust}
          onRetryRegistrations={dashboard.retryProjectRegistrations}
          isLoading={dashboard.isLoading}
          onAddProject={dashboard.handleSelectProject}
          onRescanProject={dashboard.handleRescanProject}
          onGenerateAgents={dashboard.handleGenerateAgentsPreview}
          onCreateTaskPack={handleCreateTaskPackDraftWithNavigation}
          onOpenProjectDetails={(project) =>
            handleOpenProjectDetails(project.id)
          }
          onQuickPeekProject={(project) =>
            setQuickPeekTarget({
              kind: "project",
              project,
            })
          }
        />
      );
    }

    if (activePage === "taskPacks") {
      return (
        <TaskPacksPage
          taskPacks={dashboard.taskPacks}
          workflowProjection={taskPackWorkflowProjection}
          freshnessByTaskPackId={taskPackFreshnessById}
          onReviewProject={handleOpenProjectDetails}
          onOpenTaskPack={handleOpenTaskPackResult}
          onQuickPeekTaskPack={(taskPack) =>
            setQuickPeekTarget({
              kind: "task-pack",
              taskPack,
            })
          }
          onInspectTaskPack={(taskPack) => {
            setQuickPeekTarget(null);
            setSplitViewTarget(null);
            setInspectorTarget({
              kind: "task-pack",
              taskPack,
            });
          }}
          onImportedTaskPack={handleExternalTaskPackCreatedWithNavigation}
        />
      );
    }

    if (activePage === "scanners") {
      return (
        <ScannersPage
          projects={dashboard.projects}
          registrations={dashboard.registrations}
          isLoading={dashboard.isLoading}
          onAddProject={dashboard.handleSelectProject}
          onRescanProject={dashboard.handleRescanProject}
          onReconnectProject={dashboard.handleRestoreProject}
          onRetryRegistrations={dashboard.retryProjectRegistrations}
          onCreateTaskPack={handleCreateTaskPackDraftWithNavigation}
        />
      );
    }

    if (activePage === "context") {
      return (
        <ContextBuilderPage
          projects={dashboard.projects}
          registrations={dashboard.registrations}
          isLoading={dashboard.isLoading}
          onAddProject={dashboard.handleSelectProject}
          onReconnectProject={dashboard.handleRestoreProject}
          onRetryRegistrations={dashboard.retryProjectRegistrations}
          onGenerateAgents={dashboard.handleGenerateAgentsPreview}
          onOpenContextFile={dashboard.handleOpenProjectContextFile}
          onCreateTaskPack={handleCreateTaskPackFromContext}
        />
      );
    }

    if (activePage === "reports") {
      return (
        <ReportsPage
          projects={dashboard.projects}
          taskPacks={dashboard.taskPacks}
          projectsStatus={dashboard.projectsStatus}
          taskPacksStatus={dashboard.taskPacksStatus}
          unavailableProjects={dashboard.registrations.status === "ready"
            ? Math.max(0, dashboard.registrations.data.total - dashboard.projects.length)
            : 0}
          onRetryProjects={() => void dashboard.retryProjectRegistrations()}
          onRetryTaskPacks={() => void dashboard.retryReportTaskPacks()}
          workflowProjection={taskPackWorkflowProjection}
          onOpenProjects={() => handleNavigate("projects")}
          onOpenProjectDetails={handleOpenProjectDetails}
          onOpenTaskPacks={() => handleNavigate("taskPacks")}
          onOpenTaskPack={handleOpenTaskPackResult}
          onPresenceActivityChange={setReportsPresenceActivity}
          onValidationRunStateChange={handleValidationRunStateChange}
        />
      );
    }

    if (activePage === "agents") {
      return (
        <AgentsPage
          selectedAgentId={selectedAgentId ?? appSettings?.defaultTargetTool ?? "codex"}
          onSelectAgent={setSelectedAgentId}
          onOpenContextBuilder={(targetTool) => handleNavigate("context", targetTool)}
          onOpenTemplates={() => handleNavigate("templates")}
        />
      );
    }

    if (activePage === "templates") {
      return <TemplatesPage />;
    }

    if (activePage === "integrations") {
      return (
        <IntegrationsPage
          onOpenGitHub={() => handleNavigate("github")}
          onOpenSettings={() => handleNavigate("settings")}
          onOpenAccountSync={() => handleNavigate("accountSync")}
          onMcpContextReview={handleOpenMcpContextReview}
          onMcpTaskPackSaved={() => void dashboard.refreshLocalPacks()}
        />
      );
    }

    if (activePage === "github") {
      return (
        <GitHubPage
          onImportIssue={handleImportGitHubIssue}
        />
      );
    }

    if (activePage === "accountSync") {
      return <AccountSyncPage />;
    }

    if (activePage === "settings") {
      return <SettingsPage />;
    }

    return <PlaceholderPage pageId={activePage} />;
  }, [
    activeLocation,
    activePage,
    appSettings?.defaultTargetTool,
    dashboard,
    handleCloseProjectDetails,
    draftDiscovery.state,
    draftDiscovery.owner,
    handleCloseTaskPackSurface,
    handleCreateTaskPackDraftFromChangesWithNavigation,
    handleCreateTaskPackDraftWithNavigation,
    handleCreateTaskPackFromContext,
    handleExternalTaskPackCreatedWithNavigation,
    handleImportGitHubIssue,
    handleOpenMcpContextReview,
    handleNavigate,
    handleOpenProjectDetails,
    handleOpenTaskContextComposerWithNavigation,
    handleOpenTaskPackInBuilderWithNavigation,
    handleOpenTaskPackResult,
    openTaskPackBuilderLocation,
    handleTaskPackDraftChange,
    handleTaskPackUpdatedWithNavigation,
    resolveTaskPackFreshness,
    reviewedContextSelection,
    selectedProjectDetailsId,
    selectedAgentId,
    taskPackFreshnessById,
    taskPackWorkflowProjection,
    workflowIndex.refresh,
    updateCurrentContextComposerState,
  ]);

  const contentTransitionKey = useMemo(() => {
    if (dashboard.generatedTaskPack) {
      return `task-pack-result-${dashboard.generatedTaskPack.id}`;
    }

    if (dashboard.contextComposerPreview) {
      return `context-composer-${dashboard.taskPackDraftSession?.sessionId}-${dashboard.contextComposerPreview.task.rawTask}`;
    }

    if (dashboard.taskPackDraftSession) {
      return taskPackDraftSessionKey(dashboard.taskPackDraftSession);
    }

    if (selectedProjectDetailsId !== null) {
      return `project-details-${selectedProjectDetailsId}`;
    }

    return activePage;
  }, [
    activePage,
    dashboard.contextComposerPreview,
    dashboard.generatedTaskPack,
    dashboard.taskPackDraftSession,
    selectedProjectDetailsId,
  ]);

  return (
    <main
      className="relative h-screen min-h-0 w-screen overflow-hidden bg-black text-neutral-100"
      data-workspace-density={resolvedWorkspaceDensity}
      data-workspace-density-preference={workspaceDensityPreference}
    >
      <div
        ref={workspaceRef}
        style={isWelcomeVisible ? { isolation: "isolate" } : undefined}
        className="flex h-full min-h-0 w-full flex-col"
      >
        <AppTitleBar
          activePage={activePage}
          isLoading={dashboard.isLoading}
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onAddProject={dashboard.handleSelectProject}
          onNavigate={handleNavigate}
          onNavigateBack={handleNavigateBack}
          onNavigateForward={handleNavigateForward}
          onOpenNavigationAssistant={openCommandPalette}
          isFocusModeAvailable={isFocusModeSurface}
          isFocusModeActive={isFocusModeActive}
          onToggleFocusMode={toggleFocusMode}
        />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <Sidebar
            activePage={activePage}
            showDescriptions={appSettings?.sidebarShowDescriptions ?? false}
            focusMode={isFocusModeActive}
            onNavigate={handleNavigate}
          />

          <div className="flex min-w-0 flex-1 overflow-hidden bg-black">
            <section className="flex min-w-0 flex-1 flex-col bg-black">
              <motion.div
                className="min-h-0 flex-1 overflow-auto"
                animate={{ padding: workspaceContentPadding }}
                transition={{
                  duration: 0.22,
                  ease: [0.16, 1, 0.3, 1],
                }}
              >
                <PageTransition
                  pageKey={contentTransitionKey}
                  direction={pageDirection}
                >
                  {content}
                </PageTransition>
              </motion.div>
            </section>

            <AnimatePresence initial={false} mode="wait">
              {splitViewTarget ? (
                <QuickPeekPanel
                  key={`split-${
                    splitViewTarget.kind === "project"
                      ? splitViewTarget.project.id
                      : splitViewTarget.kind === "task-pack"
                        ? splitViewTarget.taskPack.id
                        : splitViewTarget.displayPath
                  }`}
                  mode="split-view"
                  target={splitViewTarget}
                  workflowProjection={taskPackWorkflowProjection}
                  taskPackFreshness={
                    splitViewTarget.kind === "task-pack"
                      ? resolveTaskPackFreshness(splitViewTarget.taskPack)
                      : undefined
                  }
                  onClose={() => setSplitViewTarget(null)}
                  onOpenProject={(projectId) => {
                    setSplitViewTarget(null);
                    handleOpenProjectDetails(projectId);
                  }}
                  onOpenTaskPack={(taskPack) => {
                    setSplitViewTarget(null);
                    handleOpenTaskPackResult(taskPack);
                  }}
                />
              ) : inspectorTarget ? (
                <PersistentInspectorPanel
                  key={`inspector-${
                    inspectorTarget.kind === "file"
                      ? inspectorTarget.file.displayPath
                      : inspectorTarget.kind === "task-pack"
                        ? inspectorTarget.taskPack.id
                        : inspectorTarget.kind === "context"
                          ? inspectorTarget.preview.project.id
                          : inspectorTarget.evidence.evidenceId
                  }`}
                  target={inspectorTarget}
                  workflowProjection={taskPackWorkflowProjection}
                  onClose={() => setInspectorTarget(null)}
                  onOpenInSplitView={(target) => {
                    setInspectorTarget(null);
                    setSplitViewTarget(target);
                  }}
                  onOpenProject={(projectId) => {
                    setInspectorTarget(null);
                    handleOpenProjectDetails(projectId);
                  }}
                  onOpenTaskPack={(taskPack) => {
                    setInspectorTarget(null);
                    handleOpenTaskPackResult(taskPack);
                  }}
                />
              ) : isExplainabilityOpen &&
                dashboard.contextComposerPreview?.contextEngine ? (
                <ExplainabilityLensPanel
                  key="explainability-lens"
                  view={dashboard.contextComposerPreview.contextEngine}
                  projectName={dashboard.contextComposerPreview.project.name}
                  contextDiff={
                    contextDiffSession?.sourcePreview ===
                    dashboard.contextComposerPreview
                      ? {
                          previous: contextDiffSession.previous,
                          current: contextDiffSession.current,
                        }
                      : null
                  }
                  onClose={() => setIsExplainabilityOpen(false)}
                  onInspectFile={(file) => {
                    setIsExplainabilityOpen(false);
                    setInspectorTarget({
                      kind: "file",
                      file: {
                        kind: "file",
                        title:
                          file.path.split(/[\\/]/).filter(Boolean).pop() ??
                          file.path,
                        displayPath: file.path,
                        filePath: file.path,
                        projectId: dashboard.contextComposerPreview!.project.id,
                        projectName:
                          dashboard.contextComposerPreview!.project.name,
                      },
                      contextFile: file,
                    });
                  }}
                  onInspectEvidence={(contextFile, evidence) => {
                    setIsExplainabilityOpen(false);
                    setInspectorTarget({
                      kind: "evidence",
                      projectId: dashboard.contextComposerPreview!.project.id,
                      projectName:
                        dashboard.contextComposerPreview!.project.name,
                      evidence,
                      contextFile,
                    });
                  }}
                  onOpenSource={(path, line) => {
                    setIsExplainabilityOpen(false);
                    setSplitViewTarget({
                      kind: "file",
                      title:
                        path.split(/[\\/]/).filter(Boolean).pop() ?? path,
                      displayPath: path,
                      filePath: path,
                      projectId: dashboard.contextComposerPreview!.project.id,
                      projectName:
                        dashboard.contextComposerPreview!.project.name,
                      line,
                    });
                  }}
                />
              ) : isContextMapOpen &&
                dashboard.contextComposerPreview?.contextEngine ? (
                <ContextMapPanel
                  key="context-map"
                  view={dashboard.contextComposerPreview.contextEngine}
                  projectId={dashboard.contextComposerPreview.project.id}
                  projectName={dashboard.contextComposerPreview.project.name}
                  onClose={() => setIsContextMapOpen(false)}
                  onInspectFile={(file) => {
                    setIsContextMapOpen(false);
                    setInspectorTarget({
                      kind: "file",
                      file: {
                        kind: "file",
                        title:
                          file.path.split(/[\\/]/).filter(Boolean).pop() ??
                          file.path,
                        displayPath: file.path,
                        filePath: file.path,
                        projectId: dashboard.contextComposerPreview!.project.id,
                        projectName:
                          dashboard.contextComposerPreview!.project.name,
                      },
                      contextFile: file,
                    });
                  }}
                  onInspectEvidence={(contextFile, evidence) => {
                    setIsContextMapOpen(false);
                    setInspectorTarget({
                      kind: "evidence",
                      projectId: dashboard.contextComposerPreview!.project.id,
                      projectName:
                        dashboard.contextComposerPreview!.project.name,
                      evidence,
                      contextFile,
                    });
                  }}
                  onOpenSource={(path, line) => {
                    setIsContextMapOpen(false);
                    setSplitViewTarget({
                      kind: "file",
                      title:
                        path.split(/[\\/]/).filter(Boolean).pop() ?? path,
                      displayPath: path,
                      filePath: path,
                      projectId: dashboard.contextComposerPreview!.project.id,
                      projectName:
                        dashboard.contextComposerPreview!.project.name,
                      line,
                    });
                  }}
                />
              ) : null}
            </AnimatePresence>
          </div>
        </div>

        {draftDiscovery.state.open && (
          <TaskPackDraftChooserModal state={draftDiscovery.state} owner={draftDiscovery.owner}
            activeDraftId={dashboard.taskPackDraftSession?.persistence?.id ?? null}
            projectName={dashboard.projects.find(project => project.id === draftDiscovery.state.scope)?.name} />
        )}

        {dashboard.agentsPreview && (
          <AgentsPreviewModal
            preview={dashboard.agentsPreview}
            isLoading={dashboard.isLoading}
            onClose={() => dashboard.setAgentsPreview(null)}
            onRegenerate={dashboard.handleRegenerateAgentsPreview}
            onReload={dashboard.handleReloadAgentsFile}
            onSaved={dashboard.handleAgentsSaved}
          />
        )}

        {isCommandPaletteOpen && (
          <CommandPaletteModal
            commands={commandPaletteCommands}
            onClose={() => setIsCommandPaletteOpen(false)}
          />
        )}

        {isGlobalSearchOpen && (
          <GlobalSearchModal
            activePage={activePage}
            projects={dashboard.projects}
            taskPacks={dashboard.taskPacks}
            onNavigate={handleNavigate}
            onOpenTaskPack={handleOpenTaskPackResult}
            onQuickPeek={(target) => {
              setIsGlobalSearchOpen(false);
              setQuickPeekTarget(target);
            }}
            onAddProject={dashboard.handleSelectProject}
            onClose={() => setIsGlobalSearchOpen(false)}
          />
        )}

        <AnimatePresence>
          {quickPeekTarget && (quickPeekTarget.kind !== "project" ||
            dashboard.projects.some(project => project.id === quickPeekTarget.project.id)) ? (
            <QuickPeekPanel
              key={`${quickPeekTarget.kind}-${
                quickPeekTarget.kind === "project"
                  ? quickPeekTarget.project.id
                  : quickPeekTarget.kind === "task-pack"
                    ? quickPeekTarget.taskPack.id
                    : quickPeekTarget.displayPath
              }`}
              target={quickPeekTarget}
              workflowProjection={taskPackWorkflowProjection}
              taskPackFreshness={
                quickPeekTarget.kind === "task-pack"
                  ? resolveTaskPackFreshness(quickPeekTarget.taskPack)
                  : undefined
              }
              onClose={() => setQuickPeekTarget(null)}
              onInspect={(target) => {
                const nextInspectorTarget: InspectorTarget | null =
                  target.kind === "file"
                    ? {
                        kind: "file",
                        file: target,
                      }
                    : target.kind === "task-pack"
                      ? {
                          kind: "task-pack",
                          taskPack: target.taskPack,
                        }
                      : null;

                if (!nextInspectorTarget) {
                  return;
                }

                setSplitViewTarget(null);
                setInspectorTarget(nextInspectorTarget);
                setQuickPeekTarget(null);
              }}
              onOpenInSplitView={(target) => {
                setInspectorTarget(null);
                setSplitViewTarget(target);
                setQuickPeekTarget(null);
              }}
              onOpenProject={handleOpenProjectDetails}
              onOpenTaskPack={handleOpenTaskPackResult}
            />
          ) : null}
        </AnimatePresence>

        <AnimatePresence>
          {shouldShowFirstRunOnboarding && (
            <FirstRunOnboardingOverlay
              onStartSetup={handleStartFirstRunSetup}
              onCloseSession={handleCloseFirstRunThisSession}
            />
          )}
        </AnimatePresence>

        <LoadingOverlay
          isVisible={
            dashboard.isLoading &&
            dashboard.projectScanStage !== "select" &&
            !dashboard.isAgentsDocumentLoading &&
            !isWelcomeVisible &&
            !shouldShowFirstRunOnboarding
          }
          message={dashboard.statusMessage}
          scanStage={
            dashboard.projectScanStage === "scan" || dashboard.projectScanStage === "refresh"
              ? dashboard.projectScanStage : null
          }
          scanCompleted={dashboard.projectScanStage === "complete"}
        />

        <StatusBar
          message={
            isUnsupportedDropVisible
              ? t("dragAndDrop.unsupportedDrop")
              : draftDiscovery.state.notice && draftDiscovery.state.notice !== "restored"
              ? t(`taskPackDraftDiscovery.${draftDiscovery.state.notice}`)
              : dashboard.statusMessage === i18n.t("common.statusReady")
              ? ""
              : dashboard.statusMessage
          }
        />

        <WorkspaceZoomHud
          visible={workspaceZoom.isHudVisible}
          percent={workspaceZoom.percent}
        />
      </div>

      {isWelcomeVisible && (
        <div
          ref={startupCover}
          aria-hidden="true"
          data-startup-cover
          className="pointer-events-none absolute inset-0 z-[199]"
          // A nearly opaque cover lets the workspace paint under the exiting splash.
          style={{ backgroundColor: "rgb(0 0 0 / 99.9%)", willChange: "opacity" }}
        />
      )}

      <AnimatePresence onExitComplete={revealStartupWorkspace}>
        {startupHandoff === "splash" && (
          <StartupSplash
            attempt={startupAttempt}
            completed={startupSteps}
            stage={t(startupError ?? startupStage)}
            failed={Boolean(startupError)}
            presented={startupPresented}
            showProgress={startupPhase === "progress"}
            onPresented={handleStartupPresented}
            onReadyToExit={finishStartupPresentation}
            onRetry={window.contextforge?.readonlyBackend ? retryStartup : undefined}
            onClose={window.contextforge?.windowControls?.close}
          />
        )}
      </AnimatePresence>
    </main>
  );
}
