import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { ComposerFailure } from "../contextEngineV2/composer/contextComposerEngine.js";
import { admittedTaskIntent, prioritizeAdmittedSource, requireAdmittedClarification } from "../contextComposer/admittedTaskIntent.js";
import { buildContextComposerPreview } from "../contextComposer/contextComposerService.js";
import { buildDeterministicTaskIntentFallback } from "../ollama/taskIntentAnalyzer.js";
import { enrichAdmittedInventoryFile, scanProjectInventory } from "../scanner/projectInventoryScanner.js";
import { discoverProgressiveDependencies } from "../contextEngineV2/application/progressiveDependencies.js";
import { deriveContextComposerNegativeConstraints } from "../contextEngineV2/composer/composerCanonicalInput.js";
import { pathMatchesNegativeConstraints } from "../contextEngineV2/domain/negativeConstraintMatcher.js";
import type { AppSettings } from "../settings/settingsService.js";
import { getSelectionLimit } from "../selection/selectorPipelineOrchestrator.js";
import { applyTaskClarificationsToUnderstanding, buildSelectionTaskText, normalizeTaskClarifications, taskClarificationsSchema } from "../taskPacks/taskClarifications.js";
import { groundTaskCurrentState } from "../taskPacks/taskCurrentStateGrounding.js";
import { resolveTaskUnderstandingInteraction } from "../taskPacks/taskUnderstandingInteraction.js";
import { buildTaskUnderstandingAnalysisSignature, createTaskUnderstandingSnapshot } from "../taskPacks/taskUnderstandingSnapshot.js";
import type { ScannedProject } from "../scanner/projectScanner.js";
import sourceFs, { acquiredSourceDigests, desktopAnalysisSnapshotSeal, ProjectAccessError, sourceAcquisitionReceipts, sourceCoverage, taskPackSnapshot, verifyAcquiredSourceDigests, type createProjectAccess } from "./projectAccess.js";
import { LocalTaskPackError, sensitiveText, taskPackSourceFailure } from "./localTaskPacks.js";
import { detectHardTaskSafetyIssue, isSecretLikePath } from "../selection/safetyPolicy.js";

const analysisInput = z.object({
  projectId: z.number().int().positive().safe(),
  rawTask: z.string().trim().min(3).max(6000),
  taskType: z.enum(["general", "ui", "backend", "fullstack", "build", "bugfix", "refactor", "docs", "tests"]),
  targetTool: z.enum(["codex", "cursor", "claude", "gemini", "generic"]),
  clarifications: taskClarificationsSchema,
  understandingSnapshotId: z.string().uuid().optional(),
  reviewedUnderstandingSnapshotId: z.string().uuid().optional(),
  performanceSessionId: z.string().max(120).optional(),
}).strict();
const deny = (): never => { throw new LocalTaskPackError("task_pack_stale"); };
const fiveMinutes = 300_000;

function preferenceIdentity(settings: AppSettings) {
  return JSON.stringify([
    settings.taskUnderstandingInteractionMode, settings.contextQualityMode, settings.selectorPipelineMode, settings.composerFileLimits,
  ]);
}

export function createDesktopTaskPackAnalysis(
  access: ReturnType<typeof createProjectAccess>, projectOf: (id: number) => ScannedProject & { id: number }, readSettings: () => Promise<AppSettings>,
) {
  const receipts = new Map<number, { id: string; seal: string; expires: number; preferences: string }>();
  const previews = new Map<number, {
    id: string; seal: string; expires: number; description: string; taskType: string; targetTool: string; preferences: string;
    preview: Awaited<ReturnType<typeof buildContextComposerPreview>>; digests: ReturnType<typeof acquiredSourceDigests>;
    authorize?: () => void;
  }>();
  let pending = false;
  function project(projectId: number) {
    try { return projectOf(projectId); }
    catch { throw new LocalTaskPackError("task_pack_project_access_required"); }
  }
  async function readText(file: string) {
    const text = await sourceFs.readFile(file, "utf8");
    if (sensitiveText(text)) throw new LocalTaskPackError("task_pack_source_sensitive");
    return text;
  }
  async function analyze(raw: unknown, composer: boolean, signal?: AbortSignal) {
    const parsed = analysisInput.safeParse(raw);
    if (!parsed.success) throw new LocalTaskPackError("task_pack_invalid");
    const input = parsed.data;
    const clarifications = normalizeTaskClarifications(input.clarifications);
    if ([input.rawTask, ...clarifications.flatMap(x => [x.question, x.answer])].some(sensitiveText)) throw new LocalTaskPackError("task_pack_source_sensitive");
    const selectionTask = buildSelectionTaskText(input.rawTask, clarifications);
    if (detectHardTaskSafetyIssue(selectionTask).blocked) throw new LocalTaskPackError("task_pack_invalid");
    if (pending) throw new LocalTaskPackError("task_pack_busy");
    const active = project(input.projectId);
    pending = true;
    try {
      const settings = await readSettings();
      const preferences = preferenceIdentity(settings);
      const completed = await access.run(active.localPath, async () => {
        const seal = desktopAnalysisSnapshotSeal();
        const prioritize = prioritizeAdmittedSource(selectionTask);
        const progressive = composer && settings.contextComposerEngineMode === "v2_primary";
        const inventory = await scanProjectInventory(active.localPath, undefined, { ...sourceFs, readFile: readText }, {
          prioritize, maxFiles: progressive ? 0 : 32, maxBytes: 1_600_000, maxFileBytes: 384_000, checkActive: sourceCoverage,
        });
        const coverage = sourceCoverage();
        inventory.truncated ||= coverage.traversalBound;
        if (coverage.protected || coverage.oversized || coverage.unsupported || coverage.traversalBound) {
          inventory.notes.push(
            "Desktop omitted " + coverage.protected + " protected entries, " + coverage.oversized + " oversized files and " + coverage.unsupported + " unsupported entries.",
          );
        }
        if (composer) {
          const prior = receipts.get(input.projectId);
          for (const id of [input.understandingSnapshotId, input.reviewedUnderstandingSnapshotId]) {
            if (id && (!prior || prior.id !== id || prior.seal !== seal || prior.preferences !== preferences || prior.expires <= Date.now())) deny();
          }
          const initialIntent = progressive ? buildDeterministicTaskIntentFallback({
            rawTask: selectionTask, taskType: input.taskType, projectTree: inventory.files.map(file=>file.path),
          }) : undefined;
          const admittedIntent = initialIntent && admittedTaskIntent(selectionTask,initialIntent.taskUnderstanding,inventory);
          const constraints = deriveContextComposerNegativeConstraints(initialIntent?.structuredIntent?.protectedScopes ?? []);
          const needsClarification=admittedIntent?.ambiguous||
            input.taskType==="bugfix"&&admittedIntent?.missingReproduction;
          const dependencyDiscovery = progressive && !needsClarification && !constraints.some(item=>item.kind==="semantic")
            ? await discoverProgressiveDependencies({
                task: selectionTask,
                taskType: input.taskType,
                explicitPaths: admittedIntent?.paths??[],
                files: inventory.files.filter(file=>!pathMatchesNegativeConstraints(file.path,constraints)),
                prioritize,
                checkActive: sourceCoverage,
                async acquire(file) {
                  // Names come from the admitted catalogue. sourceFs binds the
                  // open and bytes to its grant, identity and request deadline.
                  let text: string;
                  try { text=await sourceFs.readFile(path.join(active.localPath,file.path),"utf8"); }
                  catch (error) {
                    if (error instanceof TypeError) return {status:"invalid_encoding"};
                    throw error;
                  }
                  if (sensitiveText(text)) return {status:"credential_like",text};
                  await enrichAdmittedInventoryFile(file,text);
                  return text;
                },
              })
            : undefined;
          let analysisFailure: ComposerFailure | undefined;
          const preview = await buildContextComposerPreview(input, {
            project: active, settings, inventory, signal, dependencyDiscovery, observeFailure: failure => { analysisFailure = failure; },
            readSnapshotFile: async relative => Buffer.from(await readText(path.resolve(active.localPath, relative))),
          });
          if (preferenceIdentity(await readSettings()) !== preferences) deny();
          const id = randomUUID();
          return { kind: "preview" as const, receipt: { id, seal, expires: Date.now() + fiveMinutes, description: input.rawTask,
            taskType: input.taskType, targetTool: input.targetTool, preferences, preview, digests: acquiredSourceDigests() },
            value: { ...preview, desktopPreviewId: id, sourceCoverage: sourceCoverage(), acquisitionReceipts:sourceAcquisitionReceipts(), analysisFailure } };
        }
        const taskIntent = buildDeterministicTaskIntentFallback({
          rawTask: selectionTask, taskType: input.taskType, projectTree: inventory.files.map(file => file.path),
        });
        const grounded = groundTaskCurrentState({
          rawTask: selectionTask, inventory,
          taskIntent: { ...taskIntent, taskUnderstanding: applyTaskClarificationsToUnderstanding(taskIntent.taskUnderstanding, clarifications) },
        });
        const intent = admittedTaskIntent(selectionTask, grounded.taskUnderstanding, inventory, grounded.structuredIntent?.primaryTargets);
        grounded.taskUnderstanding = requireAdmittedClarification(grounded.taskUnderstanding, intent.ambiguous);
        const interaction = resolveTaskUnderstandingInteraction(grounded.taskUnderstanding, settings.taskUnderstandingInteractionMode);
        const id = createTaskUnderstandingSnapshot({
          ...input, analysisSignature: buildTaskUnderstandingAnalysisSignature(settings), clarifications, inventory, taskIntent: grounded,
        });
        if (preferenceIdentity(await readSettings()) !== preferences) deny();
        const { source, taskArea, riskLevel, confidence, structuredIntent } = grounded;
        return { kind: "understanding" as const, receipt: { id, seal, preferences, expires: Date.now() + fiveMinutes },
          value: { understandingSnapshotId: id, understandingSnapshotReused: false, taskUnderstanding: grounded.taskUnderstanding,
            interaction, clarifications, taskIntent: { source, taskArea, riskLevel, confidence, structuredIntent },
            sourceCoverage: sourceCoverage(), acquisitionReceipts:sourceAcquisitionReceipts(),
            inventorySummary: { totalFiles: inventory.totalFiles, scannedFiles: inventory.scannedFiles, truncated: inventory.truncated } } };
      }, undefined, true, signal);
      if (signal?.aborted) throw new LocalTaskPackError("task_pack_timeout");
      if (completed.kind === "preview") {
        if (previews.size >= 24) previews.clear();
        previews.set(input.projectId, completed.receipt);
      } else {
        if (receipts.size >= 24) receipts.clear();
        receipts.set(input.projectId, completed.receipt);
      }
      return completed.value;
    } catch (error) {
      if (error instanceof LocalTaskPackError) throw error;
      if (signal?.aborted || (error instanceof ProjectAccessError && error.code === "project_access_timeout")) {
        throw new LocalTaskPackError("task_pack_timeout");
      }
      throw taskPackSourceFailure(error);
    } finally {
      pending = false;
    }
  }
  async function selection(projectId: number, previewId: string, description: string, taskType: string, targetTool: string, paths: readonly string[]) {
    const active = project(projectId);
    const receipt = previews.get(projectId);
    if (!receipt || receipt.id !== previewId || receipt.expires <= Date.now() || receipt.description !== description ||
        receipt.taskType !== taskType || receipt.targetTool !== targetTool ||
        !["v2_ready", "v2_review_required"].includes(receipt.preview.contextEngine?.status ?? "")) return deny();
    const assertCurrent = () => {
      if (previews.get(projectId) !== receipt || receipt.expires <= Date.now()) deny();
      try { receipt.authorize?.(); }
      catch { deny(); }
    };
    assertCurrent();
    const settings = await readSettings();
    if (receipt.preferences !== preferenceIdentity(settings) ||
        paths.length > getSelectionLimit(settings, receipt.preview.task.effectiveTaskArea)) return deny();
    return access.run(active.localPath, async () => {
      if (receipt.seal !== desktopAnalysisSnapshotSeal() || previews.get(projectId) !== receipt) deny();
      await verifyAcquiredSourceDigests(receipt.digests);
      const snapshot = taskPackSnapshot();
      const sources = [];
      let remaining = 12_000;
      const requested = new Set(paths);
      const ordered = receipt.preview.selectedFiles.map(file=>file.path).filter(file=>requested.delete(file));
      for (const relative of [...ordered, ...requested]) {
        const file = snapshot.files.find(item => item.path === relative);
        if (!file || isSecretLikePath(relative)) return deny();
        const text = await readText(path.resolve(active.localPath, relative));
        const sha256 = createHash("sha256").update(text).digest("hex");
        const excerpt = Array.from(text).slice(0, Math.min(1_200, Math.floor(remaining / 4))).join("");
        remaining -= Buffer.byteLength(excerpt);
        sources.push({ ...file, sha256, text: excerpt, excerpt: excerpt !== text });
      }
      if (receipt.preferences !== preferenceIdentity(await readSettings())) return deny();
      assertCurrent();
      const references = receipt.preview.selectedFiles.filter(file => paths.includes(file.path)).map(({ path, reason, usage }) => ({ path, reason, usage }));
      return { grant: snapshot.grant, sources, references, warnings: receipt.preview.selectionQuality.warnings,
        limitations: [...receipt.preview.selectionQuality.blockingReasons, ...(receipt.preview.contextEngine?.limitations ?? [])],
        clarifications: receipt.preview.task.clarifications,
        engine: receipt.preview.contextEngine!.status, seal: receipt.seal, assertCurrent,
        finishMcpReview: () => { if (receipt.authorize && previews.get(projectId) === receipt) previews.delete(projectId); } };
    }, undefined, true);
  }
  return { understand: (raw: unknown, signal?: AbortSignal) => analyze(raw, false, signal),
    composer: (raw: unknown, signal?: AbortSignal) => analyze(raw, true, signal), selection,
    bindMcpReview(projectId: number, previewId: string, authorize: () => void) {
      const receipt = previews.get(projectId);
      if (!receipt || receipt.id !== previewId || receipt.authorize) return deny();
      receipt.authorize = authorize;
    },
    clear: () => { receipts.clear(); previews.clear(); } };
}

export type DesktopIntelligentSelection = ReturnType<typeof createDesktopTaskPackAnalysis>["selection"];
