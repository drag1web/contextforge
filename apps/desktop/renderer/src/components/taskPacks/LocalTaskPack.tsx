import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { Button } from "../ui/Button";
import { TaskPackWorkspaceHeader, type TaskPackWorkspaceView } from "./TaskPackWorkspaceHeader";
import { TaskPackDocumentView, type PromptViewMode } from "./TaskPackDocumentView";
import type { TaskPack } from "../../types";
import type { TaskPackFreshness } from "../../utils/taskPackFreshness";
import type { LocalSavedDocument, LocalTaskPackAuthoring, LocalTaskPackDocument, LocalTaskPackDraft, LocalTaskPackSource } from "../../types/localTaskPacks";

const maxFiles = 6;
const maxBytes = 16_384;
const noCandidates: LocalTaskPackSource[] = [];
const errorKeys: Record<string, string> = {
  task_pack_invalid: "invalid",
  task_pack_source_unavailable: "readUnavailable",
  task_pack_source_sensitive: "sensitive",
  task_pack_stale: "stale",
  task_pack_busy: "busy",
  task_pack_save_failed: "saveFailed",
  task_pack_saved_unavailable: "openFailed",
  task_pack_export_destination: "exportDestination",
  task_pack_export_failed: "exportFailed",
};
const errorKey = (error: unknown, fallback: string) =>
  error instanceof Error ? errorKeys[error.message] ?? fallback : fallback;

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

export function LocalTaskPackContext({ projectId, title, description, authoring, selectedContext, formVersion, active, onSaved, onPending }: {
  projectId: number;
  title: string;
  description: string;
  authoring: LocalTaskPackAuthoring;
  selectedContext?: { previewId: string; paths: string[]; engine: string };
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
  const revision = useRef(0);
  const pending = useRef(false);
  const attempted = useRef(false);
  const selectedBytes = (files ?? noCandidates).reduce((bytes, file) => paths.includes(file.path) ? bytes + file.bytes : bytes, 0);
  const prepared = review?.formVersion === formVersion ? review.draft : null;

  useEffect(() => {
    const detach = window.contextforge?.readonlyBackend?.onState(() => {
      revision.current++;
      pending.current = false;
      attempted.current = false;
      setFiles(null);
      setPaths([]);
      setReview(null);
      setBusy(null);
      onPending(false);
      setNotice({ key: "readUnavailable", error: true });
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
    try { await action(current); }
    catch (error) {
      if (current()) {
        if (kind === "save") setReview(null);
        setNotice({ key: errorKey(error, fallback), error: true });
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
      const result = await bridge.candidates(projectId);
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
    if (!bridge) return;
    setReview(null);
    void execute("prepare", async current => {
      const draft = await bridge.prepare({
        projectId, title, description, authoring,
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
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" disabled={busy !== null} onClick={load}>{t("localTaskPack.reload")}</Button>
          <span className="text-xs text-neutral-400">{t("localTaskPack.selected", { count: paths.length, bytes: selectedBytes })}</span>
        </div>
        {files?.length === 0 && <p className="text-sm text-neutral-400">{t("localTaskPack.noSources")}</p>}
        {files && files.length > 0 && (
          <fieldset disabled={busy !== null} className="max-h-64 space-y-1 overflow-auto rounded-xl border border-white/10 p-2">
            <legend className="sr-only">{t("localTaskPack.sourcesTitle")}</legend>
            {files.map(file => {
              const checked = paths.includes(file.path);
              return (
                <label key={file.path} className="flex items-center gap-3 rounded-lg px-2 py-2 text-sm hover:bg-white/5">
                  <input type="checkbox" checked={checked} onChange={() => toggle(file.path)}
                    disabled={!checked && (paths.length >= maxFiles || selectedBytes + file.bytes > maxBytes)}
                    className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2" />
                  <span className="min-w-0 flex-1 break-all">{file.path}</span>
                  <span className="shrink-0 text-xs text-neutral-400">{t("localTaskPack.bytes", { count: file.bytes })}</span>
                </label>
              );
            })}
          </fieldset>
        )}
        </>}
        <Button type="button" variant="primary" onClick={prepare}
          disabled={busy !== null || !title.trim() || !(selectedContext?.paths.length ?? paths.length)}>
          {t("localTaskPack.prepare")}
        </Button>
        {busy && <p role="status" className="text-sm text-neutral-300">{t("localTaskPack." + busy + "Pending")}</p>}
        {notice && <p role={notice.error ? "alert" : "status"} className="text-sm text-neutral-200">{t("localTaskPack." + notice.key)}</p>}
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

export function LocalSavedTaskPack({ taskPack, freshness, onClose }: { taskPack: TaskPack; freshness: TaskPackFreshness; onClose: () => void }) {
  const packId = taskPack.id;
  const { t, i18n } = useTranslation();
  const bridge = window.contextforge?.localTaskPacks;
  const [document, setDocument] = useState<LocalSavedDocument | null>(null);
  const [workspaceView, setWorkspaceView] = useState<TaskPackWorkspaceView>("document");
  const [viewMode, setViewMode] = useState<PromptViewMode>("raw");
  const [format, setFormat] = useState<"md" | "txt">("md");
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<{ key: string; error?: boolean } | null>(null);
  const [exporting, setExporting] = useState(false);
  const requestGeneration = useRef(0);
  useEffect(() => {
    const current = ++requestGeneration.current;
    setDocument(null);
    setNotice(null);
    setExporting(false);
    void bridge?.open(packId).then(result => {
      if (current === requestGeneration.current) setDocument(result);
    }).catch(error => {
      if (current === requestGeneration.current) setNotice({ key: errorKey(error, "openFailed"), error: true });
    });
    return () => { requestGeneration.current++; };
  }, [bridge, packId]);
  async function exportDocument() {
    if (!bridge || !document || exporting) return;
    const current = requestGeneration.current;
    setExporting(true);
    setNotice(null);
    try {
      const saved = await bridge.export(packId, i18n.resolvedLanguage ?? "en", format);
      if (current === requestGeneration.current) setNotice({ key: saved ? "exported" : "exportCancelled" });
    } catch (error) {
      if (current === requestGeneration.current) setNotice({ key: errorKey(error, "exportFailed"), error: true });
    } finally {
      if (current === requestGeneration.current) setExporting(false);
    }
  }
  async function copyPrompt() {
    if (!bridge || !document) return;
    try { setCopied(await bridge.copy(packId)); }
    catch { setNotice({ key: "openFailed", error: true }); }
  }
  const actions = document ? <div className="flex flex-wrap items-center gap-2">
    <Button type="button" aria-pressed={format === "md"} onClick={() => setFormat("md")}>Markdown</Button>
    <Button type="button" aria-pressed={format === "txt"} onClick={() => { setFormat("txt"); setViewMode("raw"); }}>TXT</Button>
    <Button type="button" variant="primary" disabled={exporting} onClick={() => void exportDocument()}>
      <Download size={15} />{format === "md" ? t("localTaskPack.export") : t("localTaskPack.exportText")}
    </Button>
  </div> : null;
  return (
    <section className="grid h-[calc(100vh-96px)] min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-4 overflow-hidden pr-1">
      <TaskPackWorkspaceHeader taskPack={taskPack} workflow={null} view={workspaceView} onViewChange={setWorkspaceView}
        views={["document", "details"]} onBack={onClose} onCopy={() => void copyPrompt()} isCopied={copied}
        actions={[]} editorOpenError="" />
      <div>
        <p className="text-xs leading-5 text-neutral-400">{t("localTaskPack.savedHelp")}</p>
        {notice && <p role={notice.error ? "alert" : "status"} className="text-sm text-neutral-200">{t("localTaskPack." + notice.key)}</p>}
        {exporting && <p role="status" className="text-sm text-neutral-300">{t("localTaskPack.exportPending")}</p>}
      </div>
      {document && workspaceView === "document" && <TaskPackDocumentView
        taskPack={{ ...taskPack, generatedPrompt: format === "md" ? document.markdown : document.text }}
        freshness={freshness} onReviewProject={() => {}} viewMode={format === "txt" ? "raw" : viewMode}
        onViewModeChange={setViewMode} onEdit={() => {}} canEdit={false}
        editExplanation={t("localTaskPack.savedLabel")} managedActions={actions} />}
      {document && workspaceView === "details" && <section className="space-y-2 p-4 text-sm">
        <h2>{t("taskPackWorkspace.details")}</h2>
        <p>{taskPack.taskType} · {taskPack.targetTool}</p>
        <p>{taskPack.createdAt} · {t("localTaskPack.revision", { id: taskPack.currentRevisionId })}</p>
        {document.authoring && <>
          <p>{t("taskPackBuilder.workspace.sections.recipe")} · {document.authoring.template.name}</p>
          <p>{t("taskPackBuilder.workspace.sections.rules")} · {document.authoring.ruleProfile?.name ?? "—"}</p>
          <ul className="list-disc pl-4">
            {[...document.authoring.enabledRules.map(rule => rule.title), ...document.authoring.customRules]
              .map((rule, index) => <li key={index}>{rule}</li>)}
          </ul>
          <p>{t("taskPackBuilder.workspace.sections.acceptance")}</p>
          <ul className="list-disc pl-4">
            {document.authoring.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}
          </ul>
        </>}
        <p className="font-mono break-all">SHA-256 Markdown {document.documentSha256}</p>
        <p className="font-mono break-all">SHA-256 TXT {document.textSha256}</p>
      </section>}
      {!document && !notice && <p role="status">{t("localTaskPack.openPending")}</p>}
    </section>
  );
}
