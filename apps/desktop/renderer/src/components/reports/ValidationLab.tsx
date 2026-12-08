import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { showDesktopNotification } from "../../lib/desktopNotifications";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileJson2,
  FolderOpen,
  LoaderCircle,
  Play,
  ShieldCheck,
  Square,
  TestTube2,
  Upload,
  XCircle,
} from "lucide-react";

import {
  createContextComposerPreview,
  understandTaskPack,
} from "../../api/client";
import type {
  ContextComposerPreview,
  Project,
  TaskUnderstandingResponse,
} from "../../types";
import {
  buildValidationActualSummary,
  evaluateValidationExpectation,
  MAX_VALIDATION_MANIFEST_BYTES,
  ValidationManifestError,
  parseValidationManifest,
  summarizeValidationResults,
  type ValidationCaseResult,
  type ValidationManifest,
  type ValidationRunResult,
} from "../../validation/validationManifest";
import {
  buildValidationArchiveInput,
  reportsExportErrorKey,
  saveReportsExport,
  type ReportsExportRequest,
} from "../../utils/reportsExport";
import { localTaskPackErrorKey } from "../../utils/localTaskPackErrors";
import { Button } from "../ui/Button";
import { CustomSelect, type SelectOption } from "../ui/CustomSelect";

interface ValidationLabProps {
  projects: Project[];
  projectsReady: boolean;
  projectsPlaceholder?: string;
  visible: boolean;
  onRunningChange?: (running: boolean) => void;
}

type CompletedRun = { manifest: ValidationManifest; run: ValidationRunResult };

interface RunProgress {
  completed: number;
  total: number;
  currentId: string | null;
}

function createRunId() {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  return `validation-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function getStatusStyle(status: ValidationCaseResult["status"]) {
  if (status === "passed") {
    return {
      icon: <CheckCircle2 size={14} />,
      className:
        "border-emerald-400/20 bg-emerald-400/10 text-emerald-200",
    };
  }

  if (status === "failed" || status === "error") {
    return {
      icon: <XCircle size={14} />,
      className: "border-rose-400/20 bg-rose-400/10 text-rose-200",
    };
  }

  return {
    icon: <AlertTriangle size={14} />,
    className: "border-amber-300/20 bg-amber-300/10 text-amber-100",
  };
}

function skippedResult(input: {
  test: ValidationManifest["tests"][number];
  reason: string;
}): ValidationCaseResult {
  return {
    id: input.test.id,
    title: input.test.title ?? input.test.id,
    status: "skipped",
    durationMs: 0,
    checks: [],
    actual: null,
    error: input.reason,
  };
}

function resolvedCaseSettings(
  manifest: ValidationManifest,
  test: ValidationManifest["tests"][number],
) {
  return {
    taskType: test.taskType ?? manifest.defaults.taskType ?? "general",
    targetTool: test.targetTool ?? manifest.defaults.targetTool ?? "codex",
    acceptReview: test.acceptReview ?? manifest.defaults.acceptReview ?? true,
  };
}

export function ValidationLab({
  projects,
  projectsReady,
  projectsPlaceholder,
  visible,
  onRunningChange,
}: ValidationLabProps) {
  const { t, i18n } = useTranslation();
  const [manifest, setManifest] = useState<ValidationManifest | null>(null);
  const [sourceFileName, setSourceFileName] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [runningProjectId, setRunningProjectId] = useState<number | null>(null);
  const isRunning = runningProjectId !== null;
  const [exporting, setExporting] = useState(false);
  const [loadingManifest, setLoadingManifest] = useState(false);

  // Validation Lab operation presence follows the component run lifecycle.
  useEffect(() => {
    onRunningChange?.(isRunning);
  }, [isRunning, onRunningChange]);

  useEffect(
    () => () => {
      onRunningChange?.(false);
    },
    [onRunningChange],
  );

  const [progress, setProgress] = useState<RunProgress>({
    completed: 0,
    total: 0,
    currentId: null,
  });
  const [liveResults, setLiveResults] = useState<ValidationCaseResult[]>([]);
  const [runs, setRuns] = useState(() => new Map<number, CompletedRun>());
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancelRequested = useRef(false);
  const mounted = useRef(false);
  const manifestRequest = useRef(0);
  const readableProjects = useRef(new Set<number>());
  const labVisible = useRef(visible);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++manifestRequest.current;
      cancelRequested.current = true;
    };
  }, []);

  useLayoutEffect(() => {
    readableProjects.current = new Set(projects.map(project => project.id));
    labVisible.current = visible;
  }, [projects, visible]);

  useEffect(() => {
    if (!projectsReady) return;
    const activeIds = new Set(projects.map(project => project.id));
    setRuns(current => [...current.keys()].some(id => !activeIds.has(id))
      ? new Map([...current].filter(([id]) => activeIds.has(id)))
      : current);
    if (selectedProjectId !== null && !activeIds.has(selectedProjectId)) {
      setSelectedProjectId(null);
      setMessage(null);
    }
  }, [projects, projectsReady, selectedProjectId]);

  const selectedProject = projects.find(project => project.id === selectedProjectId) ?? projects[0] ?? null;
  const completedRun = selectedProject ? runs.get(selectedProject.id) : undefined;
  const lastRun = completedRun?.manifest === manifest ? completedRun?.run : undefined;
  const enabledCaseCount =
    manifest?.tests.filter((test) => !test.disabled).length ?? 0;
  const displayedResults = isRunning
    ? selectedProject?.id === runningProjectId ? liveResults : []
    : lastRun?.results ?? [];
  const projectOptions = useMemo<SelectOption<string>[]>(
    () =>
      projects.map((project) => ({
        value: String(project.id),
        label: project.name,
        description: project.localPath,
        icon: <FolderOpen size={15} />,
      })),
    [projects],
  );

  async function handleManifestFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file) {
      return;
    }

    const request = ++manifestRequest.current;
    setLoadingManifest(true);
    setManifest(null);
    setSourceFileName("");
    setRuns(new Map());
    setError(null);
    setMessage(null);

    try {
      if (file.size > MAX_VALIDATION_MANIFEST_BYTES) {
        setError(t("reportsWorkspace.validation.errors.tooLarge"));
        return;
      }

      const nextManifest = parseValidationManifest(await file.text());
      if (request !== manifestRequest.current) return;
      setManifest(nextManifest);
      setSourceFileName(file.name);
      setMessage(
        t("reportsWorkspace.validation.messages.loaded", {
          caseCount: nextManifest.tests.length,
          fileName: file.name,
        }),
      );
    } catch (loadError) {
      if (request !== manifestRequest.current) return;
      setError(
        loadError instanceof ValidationManifestError
          ? t(`reportsWorkspace.validation.errors.${loadError.code}`, loadError.values)
          : t("reportsWorkspace.validation.errors.read"),
      );
    } finally {
      if (request === manifestRequest.current) setLoadingManifest(false);
    }
  }

  async function saveExport(request: ReportsExportRequest, runMessage = "", projectId?: number) {
    const canExport = () => mounted.current && (projectId === undefined || readableProjects.current.has(projectId));
    if (!canExport() || exporting) return;
    setExporting(true);
    setError(null);
    setMessage(runMessage || null);
    try {
      const saved = await saveReportsExport(request, i18n.resolvedLanguage);
      if (!canExport()) return;
      const message = saved
        ? t(request.kind === "manifest" ? "reportsWorkspace.validation.messages.templateSaved" : "reportsWorkspace.validation.messages.archiveSaved", {
            fileName: saved.fileName,
          })
        : t("reportsWorkspace.export.cancelled");
      setMessage([runMessage, message].filter(Boolean).join(" "));
    } catch (error) {
      if (canExport()) setError(t(`reportsWorkspace.export.${reportsExportErrorKey(error)}`));
    } finally {
      if (mounted.current) setExporting(false);
    }
  }

  function handleDownloadLastRun() {
    if (lastRun && selectedProject) {
      void saveExport({ kind: "validation", run: buildValidationArchiveInput(lastRun) }, "", selectedProject.id);
    }
  }

  async function handleRun() {
    if (!manifest || !selectedProject || loadingManifest || isRunning || exporting) {
      return;
    }

    const projectId = selectedProject.id;
    const hasRead = () => mounted.current && readableProjects.current.has(projectId);
    if (!hasRead()) return;
    const discardRun = () => {
      if (!mounted.current) return;
      setRunningProjectId(null);
      setLiveResults([]);
      setRuns(current => {
        const remaining = new Map(current);
        remaining.delete(projectId);
        return remaining;
      });
      setMessage(null);
      setError(t("reportsWorkspace.validation.errors.readChanged"));
    };
    const runId = createRunId();
    const startedAtDate = new Date();
    const results: ValidationCaseResult[] = [];
    cancelRequested.current = false;
    setSelectedProjectId(projectId);
    setRunningProjectId(projectId);
    setError(null);
    setMessage(null);
    setLiveResults([]);
    setProgress({
      completed: 0,
      total: manifest.tests.length,
      currentId: null,
    });

    for (let index = 0; index < manifest.tests.length; index += 1) {
      if (!hasRead()) return discardRun();
      const test = manifest.tests[index]!;
      const resolved = resolvedCaseSettings(manifest, test);

      if (test.disabled || cancelRequested.current) {
        results.push(
          skippedResult({
            test,
            reason: test.disabled
              ? t("reportsWorkspace.validation.messages.disabled")
              : t("reportsWorkspace.validation.messages.cancelledCase"),
          }),
        );
        setLiveResults([...results]);
        setProgress({
          completed: index + 1,
          total: manifest.tests.length,
          currentId: null,
        });
        continue;
      }

      setProgress({
        completed: index,
        total: manifest.tests.length,
        currentId: test.id,
      });
      const caseStartedAt = performance.now();
      let understanding: TaskUnderstandingResponse | null = null;
      let preview: ContextComposerPreview | null = null;

      try {
        understanding = await understandTaskPack({
          projectId,
          rawTask: test.task,
          taskType: resolved.taskType,
          targetTool: resolved.targetTool,
          clarifications: test.clarifications,
        });
        if (!hasRead()) return discardRun();

        const clarificationStillRequired =
          understanding.interaction.action === "clarify";
        const reviewNotAccepted =
          understanding.interaction.action === "review" &&
          !resolved.acceptReview;
        const shouldBuildPreview =
          !test.stopAfterUnderstanding &&
          !clarificationStillRequired &&
          !reviewNotAccepted;

        if (shouldBuildPreview) {
          preview = await createContextComposerPreview({
            projectId,
            rawTask: test.task,
            taskType: resolved.taskType,
            targetTool: resolved.targetTool,
            clarifications: test.clarifications,
            understandingSnapshotId: understanding.understandingSnapshotId,
            reviewedUnderstandingSnapshotId:
              understanding.interaction.action === "review" &&
              resolved.acceptReview
                ? understanding.understandingSnapshotId
                : undefined,
          });
          if (!hasRead()) return discardRun();
        }

        const durationMs = Math.round(performance.now() - caseStartedAt);
        const actual = buildValidationActualSummary({
          understanding,
          preview,
          durationMs,
        });
        const evaluation = evaluateValidationExpectation(test.expect, actual);
        const result: ValidationCaseResult = {
          id: test.id,
          title: test.title ?? test.id,
          status: evaluation.status,
          durationMs,
          checks: evaluation.checks,
          actual,
          error: null,
        };
        results.push(result);
      } catch (caseError) {
        const code = caseError instanceof Error ? caseError.message : "";
        if (!hasRead() || code === "task_pack_stale" || code === "task_pack_project_access_required" ||
            code === "task_pack_project_root_unavailable") return discardRun();
        const errorKey = localTaskPackErrorKey(caseError);
        const durationMs = Math.round(performance.now() - caseStartedAt);
        results.push({
          id: test.id,
          title: test.title ?? test.id,
          status: "error",
          durationMs,
          checks: [],
          actual: null,
          error: errorKey ? t(`localTaskPack.${errorKey}`) : t("reportsWorkspace.validation.errors.unexpected"),
        });
      }

      setLiveResults([...results]);
      setProgress({
        completed: index + 1,
        total: manifest.tests.length,
        currentId: null,
      });
    }

    const finishedAtDate = new Date();
    const run: ValidationRunResult = {
      format: "contextforge.validation-run",
      version: 1,
      runId,
      startedAt: startedAtDate.toISOString(),
      finishedAt: finishedAtDate.toISOString(),
      durationMs: finishedAtDate.getTime() - startedAtDate.getTime(),
      cancelled: cancelRequested.current,
      results,
      summary: summarizeValidationResults(results),
    };

    if (!hasRead()) return discardRun();
    setRuns(current => new Map(current).set(projectId, { manifest, run }));
    setLiveResults([]);
    setRunningProjectId(null);
    setProgress({
      completed: results.length,
      total: manifest.tests.length,
      currentId: null,
    });

    const resultMessage = t(run.cancelled ? "reportsWorkspace.validation.messages.partialComplete" : "reportsWorkspace.validation.messages.complete");
    setMessage(resultMessage);
    if (!run.cancelled) void showDesktopNotification("validation_finished");
    if (labVisible.current) {
      await saveExport({ kind: "validation", run: buildValidationArchiveInput(run) }, resultMessage, projectId);
    }
  }

  const progressPercent =
    progress.total === 0
      ? 0
      : Math.round((progress.completed / progress.total) * 100);

  return (
    <article className="cf-card overflow-hidden">
      <div className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-400">
              <TestTube2 size={17} />
            </span>
            <div>
              <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                {t("reportsWorkspace.validation.eyebrow")}
              </p>
              <h3 className="mt-1 text-lg font-semibold text-white">
                {t("reportsWorkspace.validation.title")}
              </h3>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-neutral-500">
                {t("reportsWorkspace.validation.description")}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className="cf-badge">
              {t("reportsWorkspace.validation.readOnly")}
            </span>
            <span className="cf-badge">
              {t("reportsWorkspace.validation.sequential")}
            </span>
          </div>
        </div>

        <div className="mt-5 grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="rounded-[1.4rem] border border-neutral-900 bg-black/30 p-5">
            <div className="flex flex-wrap gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-black transition hover:bg-neutral-200">
                <Upload size={15} />
                {t("reportsWorkspace.validation.upload")}
                <input
                  type="file"
                  accept=".json,.txt,application/json,text/plain"
                  className="hidden"
                  disabled={isRunning || exporting}
                  onChange={handleManifestFile}
                />
              </label>
              <Button
                variant="secondary"
                onClick={() => void saveExport({ kind: "manifest" })}
                disabled={isRunning || exporting}
              >
                <FileJson2 size={15} />
                {t("reportsWorkspace.validation.template")}
              </Button>
              {lastRun ? (
                <Button variant="secondary" onClick={handleDownloadLastRun} disabled={isRunning || exporting}>
                  <Download size={15} />
                  {t("reportsWorkspace.validation.downloadLast")}
                </Button>
              ) : null}
            </div>

            {manifest ? (
              <div className="mt-5 grid gap-3 sm:grid-cols-3">
                <div className="rounded-2xl border border-neutral-900 bg-black/35 p-4">
                  <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                    {t("reportsWorkspace.validation.suite")}
                  </p>
                  <p className="mt-2 truncate text-sm font-medium text-white">
                    {manifest.name}
                  </p>
                  <p className="mt-1 truncate text-xs text-neutral-600">
                    {sourceFileName}
                  </p>
                </div>
                <div className="rounded-2xl border border-neutral-900 bg-black/35 p-4">
                  <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                    {t("reportsWorkspace.validation.cases")}
                  </p>
                  <p className="mt-2 text-sm font-medium text-white">
                    {t("reportsWorkspace.validation.enabled", {
                      caseCount: enabledCaseCount,
                    })}
                  </p>
                  <p className="mt-1 text-xs text-neutral-600">
                    {t("reportsWorkspace.validation.total", {
                      caseCount: manifest.tests.length,
                    })}
                  </p>
                </div>
                <div className="rounded-2xl border border-neutral-900 bg-black/35 p-4">
                  <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                    {t("reportsWorkspace.validation.mode")}
                  </p>
                  <p className="mt-2 text-sm font-medium text-white">
                    {t("reportsWorkspace.validation.analyzeOnly")}
                  </p>
                  <p className="mt-1 text-xs text-neutral-600">
                    {t("reportsWorkspace.validation.noGeneration")}
                  </p>
                </div>
              </div>
            ) : (
              <div className="mt-5 rounded-2xl border border-dashed border-neutral-800 bg-black/25 p-5 text-sm leading-6 text-neutral-600">
                {t("reportsWorkspace.validation.emptyManifest")}
              </div>
            )}
          </div>

          <aside className="rounded-[1.4rem] border border-neutral-900 bg-black/30 p-5">
            <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
              {t("reportsWorkspace.validation.project")}
            </p>
            <div className="mt-2">
              <CustomSelect
                value={
                  selectedProject ? String(selectedProject.id) : ""
                }
                options={projectOptions}
                onChange={(value) => {
                  setSelectedProjectId(Number(value));
                  setMessage(null);
                  setError(null);
                }}
                placeholder={projectsPlaceholder ?? t("reportsWorkspace.validation.noProjects")}
                disabled={isRunning || exporting || projects.length === 0}
              />
            </div>

            <div className="mt-4 rounded-2xl border border-neutral-900 bg-black/35 p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                    {t("reportsWorkspace.validation.runSummary")}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-white">
                    {manifest
                      ? t("reportsWorkspace.validation.readyToRun")
                      : t("reportsWorkspace.validation.waitingManifest")}
                  </p>
                </div>
                <span className="grid size-9 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-400">
                  <TestTube2 size={16} />
                </span>
              </div>

              <div className="mt-4 grid gap-2">
                <div className="flex items-center justify-between gap-4 rounded-xl border border-neutral-900 bg-black/30 px-3 py-2.5">
                  <span className="text-xs text-neutral-600">
                    {t("reportsWorkspace.validation.summaryProject")}
                  </span>
                  <span className="max-w-[180px] truncate text-xs font-medium text-neutral-300">
                    {selectedProject?.name ?? "—"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4 rounded-xl border border-neutral-900 bg-black/30 px-3 py-2.5">
                  <span className="text-xs text-neutral-600">
                    {t("reportsWorkspace.validation.summaryCases")}
                  </span>
                  <span className="text-xs font-medium text-neutral-300">
                    {manifest ? enabledCaseCount : "—"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4 rounded-xl border border-neutral-900 bg-black/30 px-3 py-2.5">
                  <span className="text-xs text-neutral-600">
                    {t("reportsWorkspace.validation.summaryMode")}
                  </span>
                  <span className="text-xs font-medium text-neutral-300">
                    {t("reportsWorkspace.validation.sequential")}
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-4 rounded-2xl border border-emerald-400/10 bg-emerald-400/[0.045] p-4">
              <div className="flex items-center gap-2 text-sm font-medium text-emerald-100">
                <ShieldCheck size={15} />
                {t("reportsWorkspace.validation.safeTitle")}
              </div>
              <p className="mt-2 text-xs leading-5 text-neutral-500">
                {t("reportsWorkspace.validation.safeDescription")}
              </p>
            </div>

            {isRunning ? (
              <Button
                variant="secondary"
                className="mt-4 w-full"
                onClick={() => {
                  cancelRequested.current = true;
                  setMessage(
                    t("reportsWorkspace.validation.messages.cancelRequested"),
                  );
                }}
              >
                <Square size={14} />
                {t("reportsWorkspace.validation.stop")}
              </Button>
            ) : (
              <Button
                variant="primary"
                className="mt-4 w-full"
                disabled={!manifest || !selectedProject || loadingManifest || exporting}
                onClick={handleRun}
              >
                <Play size={15} />
                {manifest
                  ? t("reportsWorkspace.validation.runCases", {
                      count: enabledCaseCount,
                    })
                  : t("reportsWorkspace.validation.runSuite")}
              </Button>
            )}
          </aside>
        </div>
      </div>

      {isRunning || displayedResults.length > 0 || message || error ? (
        <div className="border-t border-neutral-900 bg-black/25 p-5">
          {isRunning ? (
            <div className="mb-4">
              <div className="flex items-center justify-between gap-4 text-xs text-neutral-500">
                <span className="inline-flex items-center gap-2">
                  <LoaderCircle size={14} className="animate-spin" />
                  {progress.currentId
                    ? t("reportsWorkspace.validation.running", {
                        id: progress.currentId,
                      })
                    : t("reportsWorkspace.validation.preparing")}
                </span>
                <span>
                  {progress.completed}/{progress.total} · {progressPercent}%
                </span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-neutral-900">
                <div
                  className="h-full rounded-full bg-white transition-[width] duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          ) : null}

          {message ? (
            <p role="status" className="mb-3 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-neutral-200">
              {message}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="mb-3 rounded-2xl border border-rose-400/20 bg-rose-400/[0.07] px-4 py-3 text-sm text-rose-100">
              {error}
            </p>
          ) : null}

          {displayedResults.length > 0 && selectedProject && manifest ? (
            <div>
              <p className="mb-3 text-xs text-neutral-400">
                {t("reportsWorkspace.validation.resultScope", { project: selectedProject.name, manifest: manifest.name })}
              </p>
              <div className="grid gap-2 lg:grid-cols-2 2xl:grid-cols-3">
              {displayedResults.map((result) => {
                const style = getStatusStyle(result.status);
                const failedChecks = result.checks.filter(
                  (check) => !check.passed,
                ).length;

                return (
                  <div
                    key={result.id}
                    className="rounded-2xl border border-neutral-900 bg-black/35 p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-white">
                          {result.id}
                        </p>
                        <p className="mt-1 line-clamp-1 text-xs text-neutral-600">
                          {result.title}
                        </p>
                      </div>
                      <span
                        className={[
                          "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] uppercase tracking-[0.12em]",
                          style.className,
                        ].join(" ")}
                      >
                        {style.icon}
                        {t(
                          `reportsWorkspace.validation.status.${result.status}`,
                        )}
                      </span>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-600">
                      <span>{result.durationMs} ms</span>
                      <span>
                        {t("reportsWorkspace.validation.files", {
                          fileCount: result.actual?.selectedPaths.length ?? 0,
                        })}
                      </span>
                      {failedChecks > 0 ? (
                        <span className="text-rose-300">
                          {t("reportsWorkspace.validation.failedChecks", {
                            checkCount: failedChecks,
                          })}
                        </span>
                      ) : null}
                      {result.error ? (
                        <span className="line-clamp-1 text-rose-300">
                          {result.error}
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
