import { z } from "zod";
import { createMcpSuccess } from "../mcp/mcpContracts.js";
import { ContextForgeMcpError } from "../mcp/mcpErrors.js";
import type { DesktopMcpCreateInput } from "../mcp/registerTools.js";
import { detectHardTaskSafetyIssue } from "../selection/safetyPolicy.js";
import type { ProjectMemoryRecord } from "../storage/types.js";
import { buildSelectionTaskText } from "../taskPacks/taskClarifications.js";
import { LocalTaskPackError, sensitiveText, type createLocalTaskPacks } from "./localTaskPacks.js";
import { validGitPath } from "./gitReadSnapshot.js";
import { isProtectedProjectPath } from "./projectAccess.js";
import type { createDesktopTaskPackAnalysis } from "./taskPackAnalysis.js";

const taskType = z.enum(["general", "ui", "backend", "fullstack", "build", "bugfix", "refactor", "docs", "tests"]);
const targetTool = z.enum(["codex", "cursor", "claude", "gemini", "generic"]);
const invalidTaskText = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|\p{Cf}/u;
const instructionLines = (values: string[] = []) => values.flatMap(value =>
  value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean));

export function desktopMcpTaskInput(input: DesktopMcpCreateInput) {
  const { projectId, rawTask, selectedFilePaths, clarifications = [] } = input;
  const kind = taskType.safeParse(input.taskType), tool = targetTool.safeParse(input.targetTool);
  const selectionTask = buildSelectionTaskText(rawTask, clarifications);
  const taskFields = [selectionTask, ...clarifications.flatMap(item => [item.question, item.answer]),
    ...(input.customRules ?? []), ...(input.acceptanceCriteria ?? []),
    ...(input.enabledRuleIds ?? []), input.templateId, input.ruleProfileId, input.acceptanceCriteriaPresetId];
  const invalidPaths = selectedFilePaths && (
    !selectedFilePaths.length || selectedFilePaths.length > 6 ||
    selectedFilePaths.some(file => !validGitPath(file) || isProtectedProjectPath(file))
  );
  if (!Number.isSafeInteger(projectId) || !kind.success || !tool.success ||
      invalidPaths || Buffer.byteLength(JSON.stringify(input)) > 32_000 ||
      selectionTask.length > 6000 || taskFields.some(field => field && (invalidTaskText.test(field) || sensitiveText(field))) ||
      detectHardTaskSafetyIssue(selectionTask).blocked) {
    throw new ContextForgeMcpError("MCP_INVALID_INPUT", "The task, agent, or context selection is invalid for Desktop.");
  }
  const authoring = {
    taskType: kind.data, targetTool: tool.data,
    templateId: input.templateId, ruleProfileId: input.ruleProfileId,
    enabledRuleIds: input.enabledRuleIds ?? [], customRules: instructionLines(input.customRules),
    acceptanceCriteriaPresetId: input.acceptanceCriteriaPresetId, acceptanceCriteria: instructionLines(input.acceptanceCriteria),
  };
  const title = rawTask.replace(/\s+/gu, " ").slice(0, 100).replace(/[\uD800-\uDBFF]$/u, "");
  return { projectId, rawTask, title, authoring, selectedFilePaths, clarifications };
}

type TaskInput = ReturnType<typeof desktopMcpTaskInput>;
export type DesktopMcpProject = { id: number; name: string; localPath: string };
type Analysis = ReturnType<typeof createDesktopTaskPackAnalysis>;

export function createDesktopMcpTaskPacks(
  packs: ReturnType<typeof createLocalTaskPacks>,
  analysis: Analysis,
  activeProject: (registrationId: number) => Promise<DesktopMcpProject | null>,
  readMemory: (sessionId: number, registrationId: number) => Promise<ProjectMemoryRecord[]>,
) {
  return {
    activeProject,
    async run(input: TaskInput, project: DesktopMcpProject, assertAuthorized: () => void, authorizeReview: () => void, signal: AbortSignal) {
      const { projectId, rawTask, title, authoring, clarifications, selectedFilePaths } = input;
      const active = await activeProject(projectId);
      assertAuthorized();
      if (active?.id !== project.id || active.name !== project.name || active.localPath !== project.localPath) {
        throw new ContextForgeMcpError("MCP_PROJECT_NOT_FOUND", "Desktop project READ is unavailable.");
      }

      try {
        let paths: string[];
        let previewId: string | undefined;
        if (selectedFilePaths) {
          await packs.candidates({ projectId: project.id });
          paths = selectedFilePaths;
        } else {
          const preview = await analysis.composer({
            projectId: project.id, rawTask, taskType: authoring.taskType, targetTool: authoring.targetTool, clarifications,
          }, AbortSignal.any([signal, AbortSignal.timeout(6200)]));
          assertAuthorized();
          if (!("desktopPreviewId" in preview)) throw new Error("desktop_mcp_preview_unavailable");
          previewId = preview.desktopPreviewId;
          switch (preview.contextEngine?.status) {
            case "v2_review_required":
              analysis.bindMcpReview(project.id, previewId, authorizeReview);
              return { review: { preview, draft: {
                projectId: project.id, projectName: project.name, rawTask, desktopTitle: title, clarifications,
                taskType: authoring.taskType, targetTool: authoring.targetTool, templateId: authoring.templateId,
                ruleProfileId: authoring.ruleProfileId, enabledRuleIds: authoring.enabledRuleIds,
                customRulesText: authoring.customRules.join("\n"), acceptanceCriteriaText: authoring.acceptanceCriteria.join("\n"),
                acceptanceCriteriaPresetId: authoring.acceptanceCriteriaPresetId,
              } } };
            case "v2_ready":
              paths = preview.selectedFiles.map(file => file.path);
              break;
            default:
              throw new ContextForgeMcpError("MCP_CONTEXT_SELECTION_BLOCKED",
                "Desktop could not prepare context for this task. Open Task Pack Builder to review its requirements.");
          }
        }
        assertAuthorized();
        const memory = await readMemory(project.id, projectId);
        assertAuthorized();
        const draft = await packs.prepare({
          projectId: project.id, title, authoring, previewId, paths,
          description: selectedFilePaths ? buildSelectionTaskText(rawTask, clarifications) : rawTask,
          projectMemoryIds: memory.filter(entry => entry.isEnabled).map(entry => entry.id),
        });
        if (!draft) throw new Error("desktop_mcp_draft_unavailable");
        try {
          assertAuthorized();
          const saved = await packs.save({ draftId: draft.draftId, documentSha256: draft.documentSha256 }, assertAuthorized);
          return { result: createMcpSuccess({
            operation: "contextforge_create_task_pack",
            projectId, taskPackId: saved.id, data: { taskPackId: saved.id, alreadySaved: saved.alreadySaved },
          }) };
        } finally {
          await packs.prepare({ projectId: project.id, discardDraftId: draft.draftId });
        }
      } catch (error) {
        assertAuthorized();
        if (!(error instanceof LocalTaskPackError)) throw error;
        const codes = {
          task_pack_project_access_required: "MCP_PROJECT_NOT_FOUND",
          task_pack_busy: "MCP_DESKTOP_BUSY",
          task_pack_invalid: "MCP_INVALID_INPUT",
          task_pack_save_failed: "MCP_STORAGE_UNAVAILABLE",
          task_pack_memory_unavailable: "MCP_STORAGE_UNAVAILABLE",
        } as const;
        if (error.code === "task_pack_template_incompatible") {
          throw new ContextForgeMcpError("MCP_INVALID_INPUT", "The selected template is incompatible with the agent.");
        }
        if (error.code.startsWith("task_pack_additional_rules_limit:")) {
          throw new ContextForgeMcpError("MCP_INVALID_INPUT", "The task exceeds Desktop's additional rule limit.");
        }
        const code = error.code in codes ? codes[error.code as keyof typeof codes] : "MCP_CONTEXT_SELECTION_BLOCKED";
        throw new ContextForgeMcpError(code, "Desktop could not prepare or save a complete Task Pack.");
      }
    },
  };
}
