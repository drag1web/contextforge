import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Archive, ArchiveRestore, Download } from "lucide-react";
import { localTaskPackErrorKey, localTaskPackRuleLimit } from "../../utils/localTaskPackErrors";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { TaskPackWorkspaceHeader, type TaskPackWorkspaceView } from "./TaskPackWorkspaceHeader";
import { TaskPackRevisionHistoryPanel } from "./TaskPackRevisionHistoryPanel";
import { getTaskPackWorkflow, transitionTaskPackLifecycle } from "../../api/client";
import { useTaskPackRevisionHistory } from "../../hooks/useTaskPackRevisionHistory";
import { createTaskPackEditorSession, type TaskPackEditorSession } from "../../utils/taskPackEditorSession";
import { TaskPackDocumentView, type PromptViewMode } from "./TaskPackDocumentView";
import { TaskPackDetailsView } from "./TaskPackDetailsView";
import type { TaskPack, TaskPackWorkflowState } from "../../types";
import type { TaskPackFreshness } from "../../utils/taskPackFreshness";
import type { LocalSavedDocument, LocalTaskPackAuthoring, LocalTaskPackDocument, LocalTaskPackDraft, LocalTaskPackFormat, LocalTaskPackSource } from "../../types/localTaskPacks";

const maxFiles = 6;
const maxBytes = 16_384;
const noCandidates: LocalTaskPackSource[] = [];
const errorKey = (error: unknown, fallback: string) => localTaskPackErrorKey(error) ?? fallback;

function ReviewedDocument({ document }: { document: LocalTaskPackDocument }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      <p className="break-all font-mono text-xs text-neutral-400">SHA-256 {document.documentSha256}</p>
      <pre aria-label={t("localTaskPack.exactDocument")} className="max-h-[45vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-neutral-800 bg-black/45 p-4 text-xs leading-5 text-neutral-200" tabIndex={0}>
        {document.markdown}
      </pre>
    </div>
  );
}

export function LocalTaskPackContext({ projectId, title, description, authoring, selectedContext, suggestedPaths, projectMemoryIds, githubIssue, additionalRulesOverLimit, templateIncompatible, onReloadMemory, formVersion, active, onSaved, onPending }: {
  projectId: number;
  title: string;
  description: string;
  authoring: LocalTaskPackAuthoring;
  githubIssue?: import("../../../../../../packages/shared/src/desktopGitHubIssues.js").DesktopGitHubIssueSource;
  selectedContext?: { previewId: string; paths: string[]; engine: string };
  suggestedPaths?: readonly string[];
  projectMemoryIds: number[] | null;
  additionalRulesOverLimit: boolean;
  templateIncompatible: boolean;
  onReloadMemory: () => void;
  formVersion: string;
  active: boolean;
  onSaved: () => Promise<void>;
  onPending: (pending: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const bridge = window.contextforge?.localTaskPacks;
  const [files, setFiles] = useState<LocalTaskPackSource[] | null>(null);
  const [paths, setPaths] = useState<string[]>([]);
  const [review, setReview] = useState<{ formVersion: string; draft: LocalTaskPackDraft } | null>(null);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState<"files" | "prepare" | "save" | null>(null);
  const [notice, setNotice] = useState<{ key: string; error?: boolean } | null>(null);
  const [ruleLimit, setRuleLimit] = useState<{ count: number; limit: number; formVersion: string } | null>(null);
  const revision = useRef(0);
  const pending = useRef(false);
  const attempted = useRef(false);
  const pendingSources = useRef<{ projectId: number; request: Promise<LocalTaskPackSource[]> } | null>(null);
  const selectedBytes = (files ?? noCandidates).reduce((bytes, file) => paths.includes(file.path) ? bytes + file.bytes : bytes, 0);
  const suggestions = new Set(suggestedPaths);
  const offeredSuggestions = files?.filter(file => suggestions.has(file.path)) ?? [];
  const orderedFiles = [...offeredSuggestions, ...(files ?? noCandidates).filter(file => !suggestions.has(file.path))];
  const prepared = review?.formVersion === formVersion ? review.draft : null;

  useEffect(() => {
    const detach = window.contextforge?.readonlyBackend?.onState(() => {
      revision.current++;
      pending.current = false;
      attempted.current = false;
      pendingSources.current = null;
      setFiles(null);
      setPaths([]);
      setReview(null);
      setBusy(null);
      onPending(false);
      setNotice({ key: "projectAccessRequired", error: true });
    });
    return () => { revision.current++; pending.current = false; attempted.current = false; detach?.(); };
  }, [onPending]);

  useEffect(() => {
    setExpired(false);
    if (!prepared) return;
    const timeout = window.setTimeout(() => setExpired(true), Math.max(0, prepared.expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [prepared]);

  function discardReview() {
    if (!review) return;
    setReview(null);
    void bridge?.prepare({ projectId, discardDraftId: review.draft.draftId }).catch(() => {
      // This document stays unavailable locally. The host owns any save consent.
    });
  }

  useEffect(() => {
    if (review && review.formVersion !== formVersion) discardReview();
  }, [review, formVersion]);

  async function execute(kind: NonNullable<typeof busy>, action: (current: () => boolean) => Promise<void>, fallback: string) {
    if (pending.current) return;
    pending.current = true;
    const epoch = revision.current;
    const current = () => revision.current === epoch;
    setBusy(kind);
    onPending(true);
    setNotice(null);
    setRuleLimit(null);
    try { await action(current); }
    catch (error) {
      if (current()) {
        if (kind === "save") setReview(null);
        const limit = localTaskPackRuleLimit(error);
        if (limit) setRuleLimit({ ...limit, formVersion });
        else setNotice({ key: errorKey(error, fallback), error: true });
      }
    } finally {
      if (current()) {
        pending.current = false;
        setBusy(null);
        onPending(false);
      }
    }
  }

  function load() {
    if (!bridge) return;
    discardReview();
    void execute("files", async current => {
      // StrictMode can restart this effect while the first IPC call is in flight.
      // The backend serializes source discovery with document operations.
      let request = pendingSources.current?.projectId === projectId ? pendingSources.current.request : null;
      if (!request) {
        request = bridge.candidates(projectId);
        pendingSources.current = { projectId, request };
      }
      let result: LocalTaskPackSource[];
      try {
        result = await request;
      } finally {
        if (pendingSources.current?.request === request) pendingSources.current = null;
      }
      if (current()) {
        setFiles(result);
        setPaths([]);
        setReview(null);
      }
    }, "readUnavailable");
  }

  useEffect(() => {
    if (!active || selectedContext || attempted.current) return;
    attempted.current = true;
    load();
  }, [active, selectedContext]);

  function toggle(path: string) {
    discardReview();
    setNotice(null);
    setPaths(selected => selected.includes(path) ? selected.filter(file => file !== path) : [...selected, path]);
  }

  function prepare() {
    if (!bridge || projectMemoryIds === null || additionalRulesOverLimit || templateIncompatible) return;
    setReview(null);
    void execute("prepare", async current => {
      const draft = await bridge.prepare({
        projectId, title, description, authoring, projectMemoryIds,
        ...(githubIssue && { githubIssue }),
        paths: selectedContext?.paths ?? paths,
        ...(selectedContext && { previewId: selectedContext.previewId }),
      });
      if (current()) setReview({ formVersion, draft });
    }, "invalid");
  }

  function save() {
    if (!bridge || !prepared || expired || Date.now() >= prepared.expiresAt) return;
    void execute("save", async current => {
      const result = await bridge.save(prepared.draftId, prepared.documentSha256, i18n.resolvedLanguage ?? "en");
      if (!current()) return;
      if (!result) {
        setNotice({ key: "cancelled" });
        return;
      }
      setReview(null);
      try {
        await onSaved();
        if (current()) setNotice({ key: result.alreadySaved ? "alreadySaved" : "saved" });
      } catch {
        if (current()) setNotice({ key: "savedRefreshFailed" });
      }
    }, "saveUncertain");
  }

  return (
    <section hidden={!active} className="min-h-0 flex-1 overflow-y-auto p-4">
      <div className="space-y-4 rounded-[1.5rem] border border-neutral-900 bg-black/35 p-5">
        <h2 className="text-xl font-semibold text-white">{t(selectedContext ? "localTaskPack.composerSelection" : "localTaskPack.sourcesTitle")}</h2>
        {selectedContext ? (
          <div className="space-y-2">
            <p className="text-sm text-neutral-400">{t(selectedContext.engine === "v2_ready" ? "localTaskPack.grounded" : "localTaskPack.analysisNeedsReview")}</p>
            <ul className="space-y-1 text-sm">{selectedContext.paths.map(file => <li key={file}>{file}</li>)}</ul>
          </div>
        ) : <>
        <p className="text-sm text-neutral-400">{t("localTaskPack.sourcesHelp")}</p>
        {offeredSuggestions.length > 0 && (
          <p className="text-sm text-neutral-300">{t("localTaskPack.changesSuggestions")}</p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" disabled={busy !== null} onClick={load}>{t("localTaskPack.reload")}</Button>
          <span className="text-xs text-neutral-400">{t("localTaskPack.selected", { count: paths.length, bytes: selectedBytes })}</span>
        </div>
        {files?.length === 0 && <p className="text-sm text-neutral-400">{t("localTaskPack.noSources")}</p>}
        {files && files.length > 0 && (
          <fieldset disabled={busy !== null} className="max-h-64 space-y-1 overflow-auto rounded-xl border border-white/10 p-2">
            <legend className="sr-only">{t("localTaskPack.sourcesTitle")}</legend>
            {orderedFiles.map(file => {
              const checked = paths.includes(file.path);
              return (
                <label key={file.path} className="flex items-center gap-3 rounded-lg px-2 py-2 text-sm hover:bg-white/5">
                  <input type="checkbox" checked={checked} onChange={() => toggle(file.path)}
                    disabled={!checked && (paths.length >= maxFiles || selectedBytes + file.bytes > maxBytes)}
                    className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2" />
                  <span className="min-w-0 flex-1 break-all">{file.path}</span>
                  {suggestions.has(file.path) && (
                    <span className="shrink-0 text-xs text-neutral-400">{t("localTaskPack.changesSuggestion")}</span>
                  )}
                  <span className="shrink-0 text-xs text-neutral-400">{t("localTaskPack.bytes", { count: file.bytes })}</span>
                </label>
              );
            })}
          </fieldset>
        )}
        </>}
        <Button type="button" variant="primary" onClick={prepare}
          disabled={busy !== null || projectMemoryIds === null || additionalRulesOverLimit || templateIncompatible || !title.trim() || !(selectedContext?.paths.length ?? paths.length)}>
          {t("localTaskPack.prepare")}
        </Button>
        {busy && <p role="status" className="text-sm text-neutral-300">{t("localTaskPack." + busy + "Pending")}</p>}
        {notice && <p role={notice.error ? "alert" : "status"} className="text-sm text-neutral-200">{t("localTaskPack." + notice.key)}</p>}
        {ruleLimit?.formVersion === formVersion && !additionalRulesOverLimit && (
          <p role="alert" className="text-sm text-neutral-200">
            {t("localTaskPack.additionalRulesOverLimit", { count: ruleLimit.count, limit: ruleLimit.limit })}
          </p>
        )}
        {(notice?.key === "memoryChanged" || notice?.key === "memoryUnavailable") && (
          <Button type="button" disabled={busy !== null} onClick={() => { setNotice(null); onReloadMemory(); }}>
            {t("localTaskPack.memoryReload")}
          </Button>
        )}
        {prepared && (
          <div className="space-y-3 rounded-xl border border-white/10 p-4">
            <h3 className="font-semibold text-white">{t("localTaskPack.reviewTitle")}</h3>
            <p className="text-sm text-neutral-400">{t("localTaskPack.reviewHelp")}</p>
            <ReviewedDocument document={prepared} />
            {expired && <p role="status" className="text-sm text-neutral-200">{t("localTaskPack.expired")}</p>}
            <Button type="button" variant="primary" disabled={busy !== null || expired} onClick={save}>
              {t("localTaskPack.confirm")}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

export function LocalSavedTaskPack({ taskPack, freshness, onClose, onTaskPackUpdated, onWorkflowActivity, renderEditor }: {
  taskPack: TaskPack;
  freshness: TaskPackFreshness;
  onClose: () => void;
  onTaskPackUpdated?: (pack: TaskPack) => void;
  onWorkflowActivity?: () => void;
  renderEditor: (session: TaskPackEditorSession, save: (input: {
    expectedCurrentRevisionId: number; generatedPrompt?: string; rawTask?: string;
  }) => Promise<TaskPack>, close: () => void) => ReactNode;
}) {
  const packId = taskPack.id;
  const { t, i18n } = useTranslation();
  const bridge = window.contextforge?.localTaskPacks;
  const revisionHistory = useTaskPackRevisionHistory(packId);
  const [workflow, setWorkflow] = useState<TaskPackWorkflowState | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [archiveConfirmation, setArchiveConfirmation] = useState<number | null>(null);
  const [editor, setEditor] = useState<TaskPackEditorSession | null>(null);
  const [document, setDocument] = useState<LocalSavedDocument | null>(null);
  const [workspaceView, setWorkspaceView] = useState<TaskPackWorkspaceView>("document");
  const [viewMode, setViewMode] = useState<PromptViewMode>("preview");
  const [format, setFormat] = useState<LocalTaskPackFormat>("md");
  const [copied, setCopied] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ key: string; error?: boolean } | null>(null);
  const [exporting, setExporting] = useState(false);
  const requestGeneration = useRef(0);
  useEffect(() => {
    const current = ++requestGeneration.current;
    setDocument(null);
    setEditor(null);
    setWorkflow(null);
    setLifecycleBusy(false);
    setArchiveConfirmation(null);
    void getTaskPackWorkflow(packId).then(result => { if (current === requestGeneration.current) setWorkflow(result); }).catch(() => undefined);
    setNotice(null);
    setExporting(false);
    void bridge?.open(packId).then(result => {
      if (current === requestGeneration.current) setDocument(result);
    }).catch(error => {
      if (current === requestGeneration.current) setNotice({ key: errorKey(error, "openFailed"), error: true });
    });
    return () => { requestGeneration.current++; };
  }, [bridge, packId]);
  async function exportDocument(revisionId?: number) {
    if (!bridge || !document || exporting) return;
    const current = requestGeneration.current;
    setExporting(true);
    setNotice(null);
    try {
      const saved = await bridge.export(packId, i18n.resolvedLanguage ?? "en", format, revisionId ?? document.revisionId);
      if (current === requestGeneration.current) setNotice({ key: saved ? "exported" : "exportCancelled" });
    } catch (error) {
      if (current === requestGeneration.current) setNotice({ key: errorKey(error, "exportFailed"), error: true });
    } finally {
      if (current === requestGeneration.current) setExporting(false);
    }
  }
  async function copyPrompt(revisionId: number) {
    if (!bridge || !document) return;
    const current = requestGeneration.current;
    try {
      if (await bridge.copy(packId, revisionId, format) && current === requestGeneration.current) {
        setCopied(`${packId}:${revisionId}:${format}`);
      }
    } catch (error) {
      if (current === requestGeneration.current) setNotice({ key: errorKey(error, "openFailed"), error: true });
    }
  }
  async function saveRevision(input: { expectedCurrentRevisionId: number; generatedPrompt?: string }) {
    const current = requestGeneration.current;
    if (!bridge || !input.generatedPrompt || input.expectedCurrentRevisionId !== document?.revisionId) {
      throw new Error(t("localTaskPack.stale"));
    }
    let saved;
    try {
      const approval = await bridge.prepareRevision({
        packId, baseRevisionId: input.expectedCurrentRevisionId, markdown: input.generatedPrompt,
      });
      if (approval.markdown !== input.generatedPrompt || current !== requestGeneration.current) throw new Error("task_pack_stale");
      saved = await bridge.save(approval.draftId, approval.documentSha256, i18n.resolvedLanguage ?? "en");
    } catch (error) {
      throw new Error(t("localTaskPack." + errorKey(error, "saveUncertain")));
    }
    if (!saved) throw new Error(t("localTaskPack.cancelled"));
    const latest = await bridge.open(packId).catch(() => null);
    if (!latest || current !== requestGeneration.current) throw new Error(t("localTaskPack.savedRefreshFailed"));
    setDocument(latest);
    setNotice({ key: "saved" });
    const updated = { ...taskPack, currentRevisionId: latest.revisionId, generatedPrompt: latest.markdown };
    onTaskPackUpdated?.(updated);
    void revisionHistory.invalidateAndRefresh();
    void getTaskPackWorkflow(packId).then(next => { if (current === requestGeneration.current) setWorkflow(next); }).catch(() => undefined);
    onWorkflowActivity?.();
    return updated;
  }
  async function changeArchiveState(action: "archive" | "unarchive", expectedLifecycleVersion: number) {
    if (!workflow || lifecycleBusy || editor) return;
    const current = requestGeneration.current;
    setArchiveConfirmation(null);
    setLifecycleBusy(true);
    setNotice(null);
    try {
      await transitionTaskPackLifecycle(packId, { action, expectedLifecycleVersion });
      onWorkflowActivity?.();
      const next = await getTaskPackWorkflow(packId);
      if (current === requestGeneration.current) setWorkflow(next);
    } catch {
      if (current === requestGeneration.current) setNotice({ key: "lifecycleFailed", error: true });
    } finally {
      if (current === requestGeneration.current) setLifecycleBusy(false);
    }
  }
  const archiveActions = workflow && !lifecycleBusy && !editor ? [{
    id: "archive",
    label: t(workflow.lifecycle.state === "archived" ? "taskPackWorkflow.actions.unarchive" : "taskPackWorkflow.actions.archive"),
    icon: workflow.lifecycle.state === "archived" ? <ArchiveRestore size={15} /> : <Archive size={15} />,
    onClick: () => workflow.lifecycle.state === "archived"
      ? void changeArchiveState("unarchive", workflow.lifecycleVersion)
      : setArchiveConfirmation(workflow.lifecycleVersion),
  }] : [];
  const historicalRevision = revisionHistory.detail?.revision;
  const copyRevisionId = workspaceView === "review" && revisionHistory.comparison.active
    ? undefined
    : workspaceView === "review" && revisionHistory.selectedRevisionId !== null
      ? historicalRevision?.id
      : document?.revisionId;
  const isCopied = copyRevisionId !== undefined && copied === `${packId}:${copyRevisionId}:${format}`;
  const copyFormatLabel = format === "md" ? "Markdown" : "TXT";
  const formatButtons = <div role="group" aria-label={t("localTaskPack.outputFormat")} className="flex flex-wrap items-center gap-2">
    <span className="mr-1 text-xs text-neutral-400" aria-hidden="true">{t("localTaskPack.outputFormat")}</span>
    <Button type="button" variant={format === "md" ? "primary" : "secondary"} aria-pressed={format === "md"} onClick={() => setFormat("md")}>.md</Button>
    <Button type="button" variant={format === "txt" ? "primary" : "secondary"} aria-pressed={format === "txt"} onClick={() => setFormat("txt")}>.txt</Button>
  </div>;
  const actions = document ? <div className="flex flex-wrap items-center gap-2">
    {formatButtons}
    <Button type="button" disabled={exporting} onClick={() => void exportDocument()}>
      <Download size={15} />{format === "md" ? t("localTaskPack.export") : t("localTaskPack.exportText")}
    </Button>
  </div> : null;
  return (
    <section className="grid h-[calc(100vh-96px)] min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-4 overflow-hidden pr-1">
      <TaskPackWorkspaceHeader taskPack={taskPack} workflow={workflow} view={workspaceView} onViewChange={setWorkspaceView}
        views={["document", "review", "details"]} onBack={onClose}
        onCopy={copyRevisionId === undefined ? undefined : () => void copyPrompt(copyRevisionId)}
        copyFormatLabel={copyRevisionId === undefined ? undefined : copyFormatLabel} isCopied={isCopied}
        actions={archiveActions} editorOpenError="" />
      {archiveConfirmation !== null && <Modal maxWidth="max-w-md" title={t("taskPackWorkflow.confirm.archive.title")}
        onClose={() => setArchiveConfirmation(null)} footer={<div className="flex justify-end gap-2">
          <Button onClick={() => setArchiveConfirmation(null)}>{t("common.cancel")}</Button>
          <Button variant="primary" onClick={() => void changeArchiveState("archive", archiveConfirmation)}>{t("taskPackWorkflow.actions.archive")}</Button>
        </div>}>
        <p className="text-sm text-neutral-300">{t("taskPackWorkflow.confirm.archive.description")}</p>
      </Modal>}
      <div>
        <p className="text-xs leading-5 text-neutral-400">{t("localTaskPack.savedHelp")}</p>
        {notice && <p role={notice.error ? "alert" : "status"} className="text-sm text-neutral-200">{t("localTaskPack." + notice.key)}</p>}
        {exporting && <p role="status" className="text-sm text-neutral-300">{t("localTaskPack.exportPending")}</p>}
      </div>
      {document && <>
        <div hidden={workspaceView !== "document"} className="h-full min-h-0 min-w-0">
          <TaskPackDocumentView taskPack={{ ...taskPack, generatedPrompt: document.markdown }} localDocument plainText={document.text}
            freshness={freshness} viewMode={viewMode}
            onViewModeChange={setViewMode} onEdit={() => setEditor(createTaskPackEditorSession({
              ...taskPack, currentRevisionId: document.revisionId, generatedPrompt: document.markdown,
            }, "prompt"))} canEdit={Boolean(bridge?.prepareRevision) && workflow?.lifecycle.state === "active"}
            editExplanation={t("localTaskPack.savedLabel")} managedActions={actions} />
        </div>
        <div hidden={workspaceView !== "review"} className="h-full min-h-0 min-w-0 overflow-y-auto pr-1"
          data-task-pack-view="review" aria-label={t("taskPackWorkspace.review")}>
          <div className="mx-auto max-w-6xl px-2 pb-6 sm:px-4">
            <TaskPackRevisionHistoryPanel {...revisionHistory} onRefresh={revisionHistory.refresh}
              onRetryHistory={revisionHistory.retryHistory} onSelectRevision={revisionHistory.selectRevision}
              onRetryDetail={revisionHistory.retryDetail} onStartComparison={revisionHistory.startComparison}
              onChooseComparisonRevision={revisionHistory.chooseComparisonRevision}
              onCompareSelectedRevisions={revisionHistory.compareSelectedRevisions}
              onSwapComparisonSides={revisionHistory.swapComparisonSides} onClearComparison={revisionHistory.clearComparison}
              onRetryComparison={revisionHistory.retryComparison}
              revisionActions={historicalRevision && <div className="flex flex-wrap gap-2">
                {formatButtons}
                <Button type="button" onClick={() => void copyPrompt(historicalRevision.id)}>
                  {t(isCopied ? "taskPacksPage.copied" : "taskPacksPage.copyPrompt")} · {copyFormatLabel}
                </Button>
                <Button type="button" disabled={exporting} onClick={() => void exportDocument(historicalRevision.id)}>
                  {t(format === "md" ? "localTaskPack.export" : "localTaskPack.exportText")}
                </Button>
              </div>} />
          </div>
        </div>
        <div hidden={workspaceView !== "details"} className="h-full min-h-0 min-w-0">
          <TaskPackDetailsView taskPack={taskPack} freshness={freshness} savedDocument={document} />
        </div>
      </>}
      {editor && renderEditor(editor, saveRevision, () => setEditor(null))}
      {!document && !notice && <p role="status">{t("localTaskPack.openPending")}</p>}
    </section>
  );
}
