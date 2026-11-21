import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { buildContextComposerPreview } from "../contextComposer/contextComposerService.js";
import { buildDeterministicTaskIntentFallback } from "../ollama/taskIntentAnalyzer.js";
import { scanProjectInventory } from "../scanner/projectInventoryScanner.js";
import type { AppSettings } from "../settings/settingsService.js";
import { applyTaskClarificationsToUnderstanding, buildSelectionTaskText, normalizeTaskClarifications, taskClarificationsSchema } from "../taskPacks/taskClarifications.js";
import { groundTaskCurrentState } from "../taskPacks/taskCurrentStateGrounding.js";
import { resolveTaskUnderstandingInteraction } from "../taskPacks/taskUnderstandingInteraction.js";
import { buildTaskUnderstandingAnalysisSignature, createTaskUnderstandingSnapshot } from "../taskPacks/taskUnderstandingSnapshot.js";
import type { ScannedProject } from "../scanner/projectScanner.js";
import sourceFs, { desktopAnalysisSnapshotSeal, taskPackSnapshot, type createProjectAccess } from "./projectAccess.js";
import { LocalTaskPackError, sensitiveText } from "./localTaskPacks.js";
import { isSecretLikePath } from "../selection/safetyPolicy.js";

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

export function createDesktopTaskPackAnalysis(
  access: ReturnType<typeof createProjectAccess>, projectOf: (id: number) => ScannedProject & { id: number }, shellSettings: AppSettings,
) {
  const settings: AppSettings = { ...shellSettings, contextComposerEngineMode: "v2_primary", contextEnginePlannerMode: "deterministic" };
  const receipts = new Map<number, { id: string; seal: string; expires: number }>();
  const previews = new Map<number, {
    id: string; seal: string; expires: number; description: string; taskType: string; targetTool: string;
    preview: Awaited<ReturnType<typeof buildContextComposerPreview>>;
  }>();
  let pending = false;
  function project(projectId: number) {
    try { return projectOf(projectId); }
    catch { throw new LocalTaskPackError("task_pack_source_unavailable"); }
  }
  async function readText(file: string) {
    const text = await sourceFs.readFile(file, "utf8");
    if (sensitiveText(text)) throw new LocalTaskPackError("task_pack_source_sensitive");
    return text;
  }
  async function analyze(raw: unknown, composer: boolean) {
    const parsed = analysisInput.safeParse(raw);
    if (!parsed.success) throw new LocalTaskPackError("task_pack_invalid");
    const input = parsed.data;
    const clarifications = normalizeTaskClarifications(input.clarifications);
    if ([input.rawTask, ...clarifications.flatMap(x => [x.question, x.answer])].some(sensitiveText)) throw new LocalTaskPackError("task_pack_source_sensitive");
    if (pending) throw new LocalTaskPackError("task_pack_busy");
    const active = project(input.projectId);
    pending = true;
    try {
      return await access.run(active.localPath, async () => {
        const seal = desktopAnalysisSnapshotSeal();
        const inventory = await scanProjectInventory(active.localPath, undefined, { ...sourceFs, readFile: readText });
        if (composer) {
          const prior = receipts.get(input.projectId);
          for (const id of [input.understandingSnapshotId, input.reviewedUnderstandingSnapshotId]) {
            if (id && (!prior || prior.id !== id || prior.seal !== seal || prior.expires <= Date.now())) deny();
          }
          const preview = await buildContextComposerPreview(input, {
            project: active, settings, inventory,
            readSnapshotFile: async relative => Buffer.from(await readText(path.resolve(active.localPath, relative))),
          });
          const id = randomUUID();
          if (previews.size >= 24) previews.clear();
          previews.set(input.projectId, { id, seal, expires: Date.now() + fiveMinutes, description: input.rawTask,
            taskType: input.taskType, targetTool: input.targetTool, preview });
          return { ...preview, desktopPreviewId: id };
        }
        const selectionTask = buildSelectionTaskText(input.rawTask, clarifications);
        const taskIntent = buildDeterministicTaskIntentFallback({
          rawTask: selectionTask, taskType: input.taskType, projectTree: inventory.files.map(file => file.path),
        });
        const grounded = groundTaskCurrentState({
          rawTask: selectionTask, inventory,
          taskIntent: { ...taskIntent, taskUnderstanding: applyTaskClarificationsToUnderstanding(taskIntent.taskUnderstanding, clarifications) },
        });
        const interaction = resolveTaskUnderstandingInteraction(grounded.taskUnderstanding, settings.taskUnderstandingInteractionMode);
        const id = createTaskUnderstandingSnapshot({
          ...input, analysisSignature: buildTaskUnderstandingAnalysisSignature(settings), clarifications, inventory, taskIntent: grounded,
        });
        if (receipts.size >= 24) receipts.clear();
        receipts.set(input.projectId, { id, seal, expires: Date.now() + fiveMinutes });
        const { source, taskArea, riskLevel, confidence, structuredIntent } = grounded;
        return { understandingSnapshotId: id, understandingSnapshotReused: false, taskUnderstanding: grounded.taskUnderstanding,
          interaction, clarifications, taskIntent: { source, taskArea, riskLevel, confidence, structuredIntent },
          inventorySummary: { totalFiles: inventory.totalFiles, scannedFiles: inventory.scannedFiles, truncated: inventory.truncated } };
      }, undefined, true);
    } catch (error) {
      if (error instanceof LocalTaskPackError) throw error;
      throw new LocalTaskPackError("task_pack_source_unavailable");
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
    return access.run(active.localPath, async () => {
      if (receipt.seal !== desktopAnalysisSnapshotSeal() || previews.get(projectId) !== receipt) deny();
      const snapshot = taskPackSnapshot();
      const sources = [];
      let remaining = 12_000;
      for (const relative of paths) {
        const file = snapshot.files.find(item => item.path === relative);
        if (!file || isSecretLikePath(relative)) return deny();
        const text = await readText(path.resolve(active.localPath, relative));
        const sha256 = createHash("sha256").update(text).digest("hex");
        const excerpt = Array.from(text).slice(0, Math.min(1_200, Math.floor(remaining / 4))).join("");
        remaining -= Buffer.byteLength(excerpt);
        sources.push({ ...file, sha256, text: excerpt, excerpt: excerpt !== text });
      }
      const references = receipt.preview.selectedFiles.filter(file => paths.includes(file.path)).map(({ path, reason, usage }) => ({ path, reason, usage }));
      return { grant: snapshot.grant, sources, references, warnings: receipt.preview.selectionQuality.warnings,
        limitations: [...receipt.preview.selectionQuality.blockingReasons, ...(receipt.preview.contextEngine?.limitations ?? [])],
        clarifications: receipt.preview.task.clarifications,
        engine: receipt.preview.contextEngine!.status, seal: receipt.seal };
    }, undefined, true);
  }
  return { understand: (raw: unknown) => analyze(raw, false),
    composer: (raw: unknown) => analyze(raw, true), selection,
    clear: () => { receipts.clear(); previews.clear(); } };
}

export type DesktopIntelligentSelection = ReturnType<typeof createDesktopTaskPackAnalysis>["selection"];
