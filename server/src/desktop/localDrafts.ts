import type { Router } from "express";
import { z } from "zod";
import type { SqliteStorageAdapter } from "../storage/SqliteStorageAdapter.js";
import { runSqliteOperation } from "../storage/sqliteOperationQueue.js";
import { createTaskPackDraftApplicationService, TaskPackDraftApplicationError } from "../taskPacks/taskPackDraftApplicationService.js";
import { isSecretLikeSemanticLiteral } from "../contextEngineV2/domain/semanticLiteralSafety.js";
import type { TaskPackDraftContent } from "../taskPacks/taskPackLifecycle.js";
import { desktopGitHubIssueDraft } from "../taskPacks/desktopGitHubIssueSource.js";
import { taskPackDraftContentSchema } from "../routes/taskPackDrafts.js";
import { validGitPath } from "./gitReadSnapshot.js";
import { isProtectedProjectPath } from "./projectAccess.js";

type ProjectIdentity = { sessionId: number; storageId: number };
type DraftProjects = {
  bySessionId: (id: number) => Promise<ProjectIdentity | null>;
  byStorageId: (id: number) => Promise<ProjectIdentity | null>;
  active: () => Promise<ProjectIdentity[]>;
};

const positive = z.number().int().positive().safe();
const uniqueId = z.string().uuid();
const text = z.string().max(6_000);
const catalogId = z.string().max(180);
const boundedContent = taskPackDraftContentSchema.extend({
  rawTask: text.refine(value => Boolean(value.trim())),
  taskType: z.enum(["general", "ui", "backend", "fullstack", "build", "bugfix", "refactor", "docs", "tests"]),
  targetTool: z.enum(["codex", "cursor", "claude", "gemini", "generic"]),
  templateId: catalogId.nullable(),
  ruleProfileId: catalogId.nullable(),
  enabledRuleIds: z.array(catalogId).max(80),
  customRulesText: text.nullable(),
  acceptanceCriteriaPresetId: catalogId.nullable(),
  acceptanceCriteriaText: text.nullable(),
  clarifications: z.array(z.object({ question: z.string().max(700), answer: z.string().max(1500) }).strict()).max(12),
  performanceSessionId: z.string().max(180).nullable(),
  understandingSnapshotId: z.string().max(180).nullable(),
  reviewedUnderstandingSnapshotId: z.string().max(180).nullable(),
  desktopSuggestedSourcePaths: z.array(z.string().max(180).refine(file =>
    validGitPath(file) && !isProtectedProjectPath(file))).min(1).max(120).optional(),
  desktopExcludedMemoryIds: z.array(positive).min(1).max(256).refine(ids => new Set(ids).size === ids.length).optional(),
  desktopGitHubIssue: desktopGitHubIssueDraft.optional(),
}).strict().refine(value => ![
  value.rawTask, value.customRulesText, value.acceptanceCriteriaText,
  ...value.clarifications.flatMap(({ question, answer }) => [question, answer]),
].some(value => value && isSecretLikeSemanticLiteral(value)));

const normalize = (content: TaskPackDraftContent) => ({
  ...content, performanceSessionId: null, understandingSnapshotId: null, reviewedUnderstandingSnapshotId: null,
});
const createInput = z.object({ projectId: positive, taskPackId: z.null(), baseRevisionId: z.null(), content: boundedContent }).strict();
const updateInput = z.object({ expectedDraftVersion: positive, content: boundedContent }).strict();
const discardInput = z.object({ expectedDraftVersion: positive }).strict();
const missing = () => new TaskPackDraftApplicationError("TASK_PACK_DRAFT_NOT_FOUND");

export function registerLocalDrafts(app: Router, db: SqliteStorageAdapter, projects: DraftProjects) {
  const service = createTaskPackDraftApplicationService(db);
  const prefix = "/api/desktop-drafts";
  function forProject<T extends { projectId: number }>(draft: T, project: ProjectIdentity) {
    return { ...draft, projectId: project.sessionId };
  }
  async function resolveDraft(id: unknown) {
    const draft = await service.getDraft(uniqueId.parse(id));
    if (!draft || draft.baseRevisionId !== null || draft.taskPackId !== null || !boundedContent.safeParse(draft.content).success) throw missing();
    const project = await projects.byStorageId(draft.projectId);
    if (!project) throw missing();
    return { draft, project };
  }
  app.get([prefix, prefix + "/project/:projectId"], async (req, res) => {
    const target = req.params.projectId !== undefined ? await projects.bySessionId(Number(req.params.projectId)) : null;
    if (req.params.projectId !== undefined && !target) throw missing();
    const active = target ? [target] : await projects.active();
    const drafts = (await Promise.all(active.map(async project =>
      (await service.listActiveDrafts(project.storageId)).filter(row => row.taskPackId === null && row.baseRevisionId === null)
        .map(row => forProject(row, project))))).flat();
    res.json({ ok: true, drafts });
  });
  app.get(prefix + "/:id", async (req, res) => {
    const { draft, project } = await resolveDraft(req.params.id);
    res.json({ ok: true, draft: forProject({ ...draft, content: normalize(draft.content) }, project) });
  });
  app.post(prefix, async (req, res) => {
    const input = createInput.parse(req.body);
    const draft = await runSqliteOperation(db, async () => {
      const project = await projects.bySessionId(input.projectId);
      if (!project) throw missing();
      if ((await service.listActiveDrafts(project.storageId)).length >= 32) throw new Error("desktop_draft_limit");
      return forProject(await service.createDraft({ ...input, projectId: project.storageId, content: normalize(input.content) }), project);
    });
    res.json({ ok: true, draft });
  });
  app.patch(prefix + "/:id", async (req, res) => {
    const input = updateInput.parse(req.body);
    const draft = await runSqliteOperation(db, async () => {
      const { draft, project } = await resolveDraft(req.params.id);
      if (JSON.stringify(input.content.desktopGitHubIssue) !== JSON.stringify(draft.content.desktopGitHubIssue)) throw missing();
      return forProject(await service.updateDraft({ ...input, draftId: draft.id, content: normalize(input.content) }), project);
    });
    res.json({ ok: true, draft });
  });
  app.post(prefix + "/:id/discard", async (req, res) => {
    const input = discardInput.parse(req.body);
    const draft = await runSqliteOperation(db, async () => {
      const { draft, project } = await resolveDraft(req.params.id);
      const discarded = await service.discardDraft({ ...input, draftId: draft.id });
      return forProject({ ...discarded, content: normalize(discarded.content) }, project);
    });
    res.json({ ok: true, draft });
  });
}
