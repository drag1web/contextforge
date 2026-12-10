import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { desktopAdditionalRuleLimit, instructionKey } from "../../../packages/shared/src/desktopInstructions.mjs";
import { isTemplateCompatible } from "../../../packages/shared/src/templateCompatibility.mjs";
import { isSecretLikePath } from "../selection/safetyPolicy.js";
import { containsSensitiveTaskText, desktopGitHubIssueSource } from "../taskPacks/desktopGitHubIssueSource.js";
import type { CreateTaskPackWithInitialRevisionInput, ProjectMemoryRecord, ProjectRecord, StorageAdapter, TaskPackRecord } from "../storage/types.js";
import { buildTaskPackRulesTemplatePromptFromCatalog, composeRulesAndTemplatesCatalog } from "../rules/rulesService.js";
import type { DesktopIntelligentSelection } from "./taskPackAnalysis.js";
import sourceFs, { isProtectedProjectPath, ProjectAccessError, taskPackSnapshot, type createProjectAccess } from "./projectAccess.js";
import { validGitPath } from "./gitReadSnapshot.js";

const maxFiles = 6;
const maxFileBytes = 4096;
const maxTotalBytes = 16_384;
const maxMarkdownBytes = 24_576;
const maxAuthoredDescription = 6000;
const draftLifetime = 5 * 60_000;
const packFormat = "desktop-local-reviewed-v1";
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const hash = (bytes: string) => createHash("sha256").update(bytes, "utf8").digest("hex");
const hex = z.string().regex(/^[a-f0-9]{64}$/u);
const oneLine = z.string().trim().min(1).max(100).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const unsafeText = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|\p{Cf}/u;
const projectInput = z.object({ projectId: id }).strict();
const catalogId = z.string().min(1).max(180);
const authorText = z.string().trim().min(1).max(700).refine(text => !unsafeText.test(text));
const authoringInput = z.object({
  taskType: z.enum(["general", "ui", "backend", "fullstack", "build", "bugfix", "refactor", "docs", "tests"]),
  targetTool: z.enum(["codex", "cursor", "claude", "gemini", "generic"]),
  templateId: catalogId.optional(),
  ruleProfileId: catalogId.optional(),
  enabledRuleIds: z.array(catalogId).max(80),
  // The trusted Desktop bridge already bounds the authoring payload by bytes.
  customRules: z.array(authorText),
  acceptanceCriteriaPresetId: catalogId.optional(),
  acceptanceCriteria: z.array(authorText).max(30),
}).strict();
const prepareInput = projectInput.extend({
  authoring: authoringInput.optional(),
  previewId: z.string().uuid().optional(),
  projectMemoryIds: z.array(id).max(256).refine(ids => new Set(ids).size === ids.length).optional(),
  githubIssue: desktopGitHubIssueSource.optional(),
  title: oneLine,
  description: z.string().trim().max(maxAuthoredDescription).refine(text => !unsafeText.test(text)),
  paths: z.array(z.string().min(1).max(180)).min(1).max(12),
}).strict();
const discardInput = projectInput.extend({ discardDraftId: hex }).strict();
const draftInput = z.object({ draftId: hex }).strict();
const saveInput = draftInput.extend({ documentSha256: hex }).strict();
const savedInput = z.object({ packId: id, revisionId: id.optional() }).strict();
const revisedInput = z.object({ packId: id, baseRevisionId: id, markdown: z.string().min(3).max(maxMarkdownBytes) }).strict();
const storedIdentity = z.object({ format: z.literal(packFormat), documentSha256: hex });
const storedScope = z.object({
  sources: z.array(z.object({ path: z.string(), bytes: z.number().int().positive(), sha256: hex })).min(1).max(12),
});
const storedAuthoring = z.object({
  template: z.object({ name: z.string() }),
  ruleProfile: z.object({ name: z.string() }).nullable(),
  enabledRules: z.array(z.object({ title: z.string() })).max(80),
  customRules: z.array(z.string()).max(desktopAdditionalRuleLimit),
  acceptanceCriteria: z.array(z.string()).max(30),
});

type Failure = "task_pack_invalid" | "task_pack_source_unavailable" | "task_pack_source_sensitive" |
  "task_pack_stale" | "task_pack_busy" | "task_pack_timeout" | "task_pack_saved_unavailable" | "task_pack_save_failed" |
  "task_pack_memory_unavailable" | "task_pack_memory_changed" | "task_pack_memory_too_large" |
  "task_pack_template_incompatible" |
  `task_pack_additional_rules_limit:${number}` |
  "task_pack_project_access_required" | "task_pack_project_root_unavailable" | "task_pack_source_changed";
export class LocalTaskPackError extends Error {
  constructor(readonly code: Failure) { super(code); }
}
function unavailable(code: Failure): never { throw new LocalTaskPackError(code); }
export function taskPackSourceFailure(error: unknown): LocalTaskPackError {
  if (error instanceof LocalTaskPackError) return error;
  if (error instanceof ProjectAccessError) {
    switch (error.code) {
      case "project_access_grant_required": return new LocalTaskPackError("task_pack_project_access_required");
      case "project_access_root_unavailable": return new LocalTaskPackError("task_pack_project_root_unavailable");
      case "project_access_source_changed": return new LocalTaskPackError("task_pack_source_changed");
      case "project_access_timeout": return new LocalTaskPackError("task_pack_timeout");
    }
  }
  return new LocalTaskPackError("task_pack_source_unavailable");
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) unavailable("task_pack_invalid");
  return parsed.data;
}

function safeSource(file: string) {
  const parts = file.split("/");
  return file.length <= 180 && parts.length <= 6 &&
    parts.every(part => /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,63}$/u.test(part) &&
      !/[. ]$/u.test(part) &&
      !/(?:secret|credential|password|token|private|config|settings|keypair|passwd|environment)/iu.test(part) &&
      !/^(?:aux|nul|con|prn|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)) &&
    !isSecretLikePath(file) && /\.(?:md|txt|[cm]?[jt]sx?|css)$/iu.test(file);
}
export const sensitiveText = containsSensitiveTaskText;
const escapeLine = (text: string) => text.replace(/[\\\x60*_{}[\]<>()#+.!|&~-]/gu, "\\$&");
const textBlock = (text: string) => text.replace(/\r\n?/gu, "\n").split("\n").map(line => "    " + line).join("\n");
const storedIssue = z.object({ desktopGitHubIssue: desktopGitHubIssueSource });
const issueRecipe = (value: unknown) => storedIssue.safeParse(value).data ?? {};

type FileIdentity = { path: string; bytes: number; identity: string };
type PrivateSource = FileIdentity & { sha256: string; text: string; excerpt?: boolean };
type ActiveProject = Pick<ProjectRecord, "name" | "localPath"> & { storageId: number };
type MemorySnapshot = Pick<ProjectMemoryRecord, "id" | "title" | "content" | "category">;
type ReadProjectMemory = (projectId: number, storageId: number) => Promise<ProjectMemoryRecord[]>;
type Draft = {
  draftId: string; projectId: number; storageId: number; projectName: string; title: string; description: string;
  grant: string; root: string; expires: number; markdown: string; documentSha256: string;
  sources: PrivateSource[]; bytes: number;
  projectMemory: MemorySnapshot[];
  githubIssue?: z.infer<typeof desktopGitHubIssueSource>;
  authoring?: z.infer<typeof authoringInput>;
  authoringHash?: string;
  previewId?: string;
  contextSeal?: string;
  recipe?: Awaited<ReturnType<typeof renderAuthoredRecipe>>["recipe"];
};
const publicSources = (sources: readonly PrivateSource[]) =>
  sources.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }));
const summary = (draft: Draft) => ({
  draftId: draft.draftId, projectId: draft.projectId, projectName: draft.projectName, title: draft.title,
  documentSha256: draft.documentSha256, sources: publicSources(draft.sources), bytes: draft.bytes, expiresAt: draft.expires,
});

async function renderAuthoredRecipe(
  storage: StorageAdapter, authoring: z.infer<typeof authoringInput>, title: string, description: string, projectName: string,
) {
  if (!storage.readRulesAndTemplatesCatalog) unavailable("task_pack_invalid");
  const catalog = composeRulesAndTemplatesCatalog(await storage.readRulesAndTemplatesCatalog());
  const selectedTemplate = catalog.templates.find(template => template.id === authoring.templateId);
  if (selectedTemplate && !isTemplateCompatible(selectedTemplate.targetTool, authoring.targetTool)) {
    unavailable("task_pack_template_incompatible");
  }
  try {
    const result = buildTaskPackRulesTemplatePromptFromCatalog({
      ...authoring, rawTask: description || title, project: { name: projectName },
    }, catalog, { desktopInstructionIntegrity: true });
    const count = result.recipe.customRules.length;
    if (count > desktopAdditionalRuleLimit) unavailable(`task_pack_additional_rules_limit:${count}`);
    if (sensitiveText(result.prompt)) unavailable("task_pack_source_sensitive");
    const { id, name, taskType, targetTool, isBuiltin } = result.recipe.template;
    return { prompt: result.prompt, instructionKeys: result.instructionKeys, recipe: {
      template: { id, name, taskType, targetTool, isBuiltin },
      ruleProfile: result.recipe.profile ? {
        id: result.recipe.profile.id, name: result.recipe.profile.name, taskType: result.recipe.profile.taskType, isBuiltin: result.recipe.profile.isBuiltin,
      } : null,
      enabledRules: result.recipe.ruleItems.map(({ id, title, category, content }) => ({ id, title, category, content })),
      customRules: result.recipe.customRules,
      acceptanceCriteriaPreset: result.recipe.acceptanceCriteriaPreset ? {
        id: result.recipe.acceptanceCriteriaPreset.id, name: result.recipe.acceptanceCriteriaPreset.name,
        taskType: result.recipe.acceptanceCriteriaPreset.taskType, isBuiltin: result.recipe.acceptanceCriteriaPreset.isBuiltin,
      } : null,
      acceptanceCriteria: result.recipe.acceptanceCriteria,
      counts: {
        enabledRules: result.recipe.ruleItems.length,
        customRules: result.recipe.customRules.length,
        acceptanceCriteria: result.recipe.acceptanceCriteria.length,
      },
    } };
  } catch (error) {
    if (error instanceof LocalTaskPackError) throw error;
    unavailable("task_pack_invalid");
  }
}

function snapshotMemory(
  rows: ProjectMemoryRecord[],
  ids: number[],
  storageId: number,
  instructionKeys?: Set<string>,
): MemorySnapshot[] {
  const enabled = new Map(rows.filter(note => note.isEnabled && note.projectId === storageId).map(note => [note.id, note]));
  const seen = new Set(instructionKeys);
  const notes: MemorySnapshot[] = [];
  for (const id of ids) {
    const note = enabled.get(id);
    if (!note) unavailable("task_pack_memory_changed");
    const key = instructionKey(note.content);
    if (seen.has(key)) continue;
    if ([note.title, note.content].some(text => unsafeText.test(text) || sensitiveText(text))) {
      unavailable("task_pack_source_sensitive");
    }
    seen.add(key);
    notes.push({ id, title: note.title, content: note.content, category: note.category });
  }
  return notes;
}

export function isReviewedRevision(record: Pick<TaskPackRecord, "generationRecipe" | "generatedPrompt">) {
  const identity = storedIdentity.safeParse(record.generationRecipe);
  return identity.success && Buffer.byteLength(record.generatedPrompt) <= maxMarkdownBytes &&
    hash(record.generatedPrompt) === identity.data.documentSha256;
}

export function isLocalTaskPack(record: TaskPackRecord) { return isReviewedRevision(record); }

export function reviewedTaskPackSourcePaths(revision: Pick<TaskPackRecord, "generationRecipe" | "generatedPrompt">) {
  if (!isReviewedRevision(revision)) return null;
  const parsed = storedScope.safeParse(revision.generationRecipe);
  if (!parsed.success) return null;
  const paths = parsed.data.sources.map(source => source.path);
  if (paths.some(file => !validGitPath(file) || isProtectedProjectPath(file))) return null;
  return [...new Set(paths)];
}

export function createLocalTaskPacks(
  storage: StorageAdapter,
  access: ReturnType<typeof createProjectAccess>,
  activeProject: (id: number) => ActiveProject | undefined,
  publish: (input: CreateTaskPackWithInitialRevisionInput, authorize: () => void) => Promise<TaskPackRecord>,
  now = Date.now,
  intelligentSelection?: DesktopIntelligentSelection,
  readProjectMemory?: ReadProjectMemory,
) {
  const drafts = new Map<string, Draft>();
  const revisions = new Map<string, {
    packId: number; baseRevisionId: number; title: string; markdown: string; documentSha256: string; expiresAt: number;
  }>();
  const offered = new Map<number, { grant: string; files: FileIdentity[] }>();
  let busy = false;
  function expire() {
    for (const [key, draft] of drafts) if (now() >= draft.expires) drafts.delete(key);
    for (const [key, draft] of revisions) if (now() >= draft.expiresAt) revisions.delete(key);
  }
  async function exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (busy) unavailable("task_pack_busy");
    busy = true;
    try { return await action(); }
    finally { busy = false; }
  }
  function projectFor(projectId: number) {
    const project = activeProject(projectId);
    if (!project) unavailable("task_pack_project_access_required");
    return project;
  }
  function validDraft(draftId: string) {
    expire();
    const draft = drafts.get(draftId);
    if (!draft) unavailable("task_pack_stale");
    return draft;
  }
  async function capture(root: string, paths: readonly string[]) {
    try {
      return await access.run(root, async () => {
        const snapshot = taskPackSnapshot();
        if (!paths.length) return {
          grant: snapshot.grant, sources: [] as PrivateSource[],
          available: snapshot.files.filter(file => safeSource(file.path) && file.bytes > 0 && file.bytes <= maxFileBytes)
            .sort((a, b) => a.path.localeCompare(b.path)).slice(0, 120),
        };
        const sources: PrivateSource[] = [];
        for (const selected of paths) {
          const entry = snapshot.files.find(file => file.path === selected);
          if (!entry) unavailable("task_pack_source_unavailable");
          const text = await sourceFs.readFile(path.join(root, selected), "utf8");
          if (Buffer.byteLength(text) !== entry.bytes || unsafeText.test(text)) unavailable("task_pack_source_unavailable");
          if (sensitiveText(text)) unavailable("task_pack_source_sensitive");
          sources.push({ ...entry, sha256: hash(text), text });
        }
        return { grant: snapshot.grant, sources, available: [] };
      }, { paths, maxFileBytes, maxTotalBytes });
    } catch (error) {
      throw taskPackSourceFailure(error);
    }
  }
  async function candidates(raw: unknown) {
    const { projectId } = parse(projectInput, raw);
    return exclusive(async () => {
      const project = projectFor(projectId);
      const { grant, available } = await capture(project.localPath, []);
      offered.set(projectId, { grant, files: available });
      return available.map(({ path, bytes }) => ({ path, bytes }));
    });
  }

  async function prepare(raw: unknown) {
    const discard = discardInput.safeParse(raw);
    if (discard.success) {
      const { projectId, discardDraftId } = discard.data;
      if (drafts.get(discardDraftId)?.projectId === projectId) drafts.delete(discardDraftId);
      return null;
    }
    const input = parse(prepareInput, raw);
    if ((!input.previewId && (input.paths.length > maxFiles || input.paths.some(file => !safeSource(file)))) ||
        (input.previewId && (!input.authoring || !intelligentSelection)) ||
        new Set(input.paths.map(file => file.toLowerCase())).size !== input.paths.length) unavailable("task_pack_invalid");
    if (sensitiveText(input.title) || sensitiveText(input.description)) unavailable("task_pack_source_sensitive");
    return exclusive(async () => {
      expire();
      for (const old of drafts.values()) {
        if (old.projectId === input.projectId) drafts.delete(old.draftId);
      }
      const project = projectFor(input.projectId);
      const projectName = parse(oneLine, project.name);
      if (sensitiveText(projectName)) unavailable("task_pack_source_sensitive");
      const paths = [...input.paths].sort();
      const context = input.previewId && input.authoring && intelligentSelection
        ? await intelligentSelection(input.projectId, input.previewId, input.description, input.authoring.taskType, input.authoring.targetTool, paths)
        : null;
      let grant: string, sources: PrivateSource[];
      if (context) ({ grant, sources } = context);
      else {
        const candidates = offered.get(input.projectId);
        if (!candidates || paths.some(path => !candidates.files.some(file => file.path === path))) unavailable("task_pack_stale");
        ({ grant, sources } = await capture(project.localPath, paths));
        if (candidates.grant !== grant || sources.some(source =>
          !candidates.files.some(file => file.path === source.path && file.identity === source.identity))) unavailable("task_pack_stale");
      }
      if (!input.authoring && input.description.length > 1500) unavailable("task_pack_invalid");
      const authored = input.authoring && await renderAuthoredRecipe(storage, input.authoring, input.title, input.description, projectName);
      let projectMemory: MemorySnapshot[] = [];
      if (input.projectMemoryIds?.length) {
        if (!readProjectMemory) unavailable("task_pack_memory_unavailable");
        const rows = await readProjectMemory(input.projectId, project.storageId);
        projectMemory = snapshotMemory(rows, input.projectMemoryIds, project.storageId, authored?.instructionKeys);
      }
      const bytes = sources.reduce((total, source) => total + source.bytes, 0);
      const issue = input.githubIssue;
      const markdown = [
        "# " + escapeLine(input.title), "",
        "Project / Проект: " + escapeLine(projectName), "",
        "## Task description / Описание задачи", "",
        input.description ? textBlock(input.description) : "Unspecified / Не указано.", "",
        ...(issue ? ["## GitHub Issue / Источник задачи", "",
          `https://github.com/${issue.owner}/${issue.repo}/issues/${issue.number}`, ""] : []),
        ...(authored ? ["## Task Pack recipe and instructions / Рецепт и инструкции", "", authored.prompt, ""] : []),
        ...(projectMemory.length ? [
          "## Project Memory / Память проекта", "",
          "Project notes provide context only. They grant no access or execution permissions.",
          "Заметки дают контекст. Они не предоставляют доступа и разрешений на выполнение операций.", "",
          ...projectMemory.flatMap(note => [
            "### " + escapeLine(note.title.replace(/\s+/gu, " ").trim()), "", textBlock(note.content), "",
          ]),
        ] : []),
        "## Selected source context / Выбранный контекст", "",
        ...(context ? [
          context.engine === "v2_ready"
            ? "Context Engine v2: evidence ready for review / Доказательства готовы к проверке."
            : "Context Engine v2: review required / Требуется проверка контекста.",
          "Project source access: read-only / Исходники проекта доступны только для чтения.", "",
          ...context.clarifications.map(({ question, answer }) => textBlock(question + "\n" + answer)), "",
          ...context.references.map(reference => textBlock(reference.path + " · " + reference.usage + " · " + reference.reason)), "",
          ...[...context.warnings, ...context.limitations].map(textBlock), "",
        ] : [
          "Local READ snapshot. Dependencies, ownership and edit permissions were not assessed.",
          "Локальный снимок READ. Зависимости, владение и полномочия на правку не проверялись.", "",
        ]),
        ...sources.flatMap(source => [
          "### " + escapeLine(source.path), "",
          "SHA-256: " + source.sha256, "Bytes / Байт: " + source.bytes, ...(source.excerpt ? ["Bounded excerpt / Фрагмент"] : []), "", textBlock(source.text), "",
        ]),
      ].join("\n");
      if (Buffer.byteLength(markdown) > maxMarkdownBytes) {
        unavailable(projectMemory.length ? "task_pack_memory_too_large" : "task_pack_invalid");
      }
      const draft: Draft = {
        draftId: randomBytes(32).toString("hex"), projectId: input.projectId, storageId: project.storageId, projectName, title: input.title,
        description: input.description, grant, root: project.localPath, expires: now() + draftLifetime,
        markdown, documentSha256: hash(markdown), sources, bytes, projectMemory, githubIssue: issue,
        authoring: input.authoring, recipe: authored?.recipe, authoringHash: authored ? hash(authored.prompt) : undefined,
        previewId: input.previewId, contextSeal: context?.seal,
      };
      if (drafts.size >= 8) {
        const oldest = drafts.keys().next();
        if (!oldest.done) drafts.delete(oldest.value);
      }
      drafts.set(draft.draftId, draft);
      return { ...summary(draft), markdown };
    });
  }
  async function prepareRevision(raw: unknown) {
    const input = parse(revisedInput, raw);
    if (Buffer.byteLength(input.markdown) > maxMarkdownBytes || unsafeText.test(input.markdown) ||
        sensitiveText(input.markdown)) unavailable("task_pack_invalid");
    return exclusive(async () => {
      expire();
      const base = await saved({ packId: input.packId });
      const aggregate = await storage.getTaskPackAggregate(input.packId);
      if (base.revisionId !== input.baseRevisionId || base.markdown === input.markdown ||
          aggregate?.lifecycle.state !== "active" || aggregate.currentRevisionId !== input.baseRevisionId) unavailable("task_pack_stale");
      const history = await storage.listTaskPackRevisions(input.packId);
      if (history.length >= 128) unavailable("task_pack_invalid");
      for (const [key, draft] of revisions) if (draft.packId === input.packId) revisions.delete(key);
      if (revisions.size >= 8) unavailable("task_pack_busy");
      const draftId = randomBytes(32).toString("hex");
      const draft = { ...input, title: base.title, documentSha256: hash(input.markdown), expiresAt: now() + draftLifetime };
      revisions.set(draftId, draft);
      return { draftId, markdown: draft.markdown, documentSha256: draft.documentSha256, expiresAt: draft.expiresAt };
    });
  }
  function describe(raw: unknown) {
    const { draftId } = parse(draftInput, raw);
    expire();
    const revision = revisions.get(draftId);
    return revision ? {
      draftId, title: revision.title, documentSha256: revision.documentSha256,
      expiresAt: revision.expiresAt, projectName: "", sources: [], bytes: 0, revision: true,
    } : summary(validDraft(draftId));
  }
  async function save(raw: unknown, assertAuthorized?: () => void) {
    const input = parse(saveInput, raw);
    return exclusive(async () => {
      expire();
      const revision = revisions.get(input.draftId);
      if (revision) {
        if (assertAuthorized) unavailable("task_pack_invalid");
        if (revision.documentSha256 !== input.documentSha256) unavailable("task_pack_stale");
        const current = await saved({ packId: revision.packId });
        const base = await storage.getTaskPackRevisionById(revision.packId, revision.baseRevisionId);
        if (!base || current.revisionId !== base.id || revisions.get(input.draftId) !== revision ||
            now() >= revision.expiresAt) unavailable("task_pack_stale");
        revisions.delete(input.draftId);
        await storage.appendTaskPackRevision({
          taskPackId: revision.packId, baseRevisionId: base.id, sourceKind: "manual_edit",
          rawTask: base.rawTask, taskType: base.taskType, targetTool: base.targetTool,
          generatedPrompt: revision.markdown, generationMode: base.generationMode,
          generationModel: null, generationMessage: null, generationUsedFallback: false, generationDurationMs: null,
          generationRecipe: { format: packFormat, documentSha256: revision.documentSha256,
            ...issueRecipe(base.generationRecipe) },
          diagnostics: null, groundedContextSnapshot: null, freshnessBasis: null,
          createdAt: new Date(now()).toISOString(), generatedAt: null,
        }).catch(() => unavailable("task_pack_save_failed"));
        return { id: current.id, title: current.title, alreadySaved: false };
      }
      const draft = validDraft(input.draftId);
      if (draft.documentSha256 !== input.documentSha256) unavailable("task_pack_stale");
      const project = projectFor(draft.projectId);
      if (project.localPath !== draft.root || project.name !== draft.projectName || project.storageId !== draft.storageId) {
        unavailable("task_pack_stale");
      }
      // D3 excludes other database writers. Serialize this check with every D6 save.
      const existing = (await storage.listTaskPacks()).find(pack => {
        if (pack.projectId !== draft.storageId || pack.generatedPrompt !== draft.markdown) return false;
        const identity = storedIdentity.safeParse(pack.generationRecipe);
        return identity.success && identity.data.documentSha256 === draft.documentSha256;
      });
      if (draft.authoring) {
        const current = await renderAuthoredRecipe(storage, draft.authoring, draft.title, draft.description, draft.projectName);
        if (JSON.stringify(current.recipe) !== JSON.stringify(draft.recipe) || hash(current.prompt) !== draft.authoringHash) unavailable("task_pack_stale");
      }
      const paths = draft.sources.map(file => file.path);
      const snapshot = draft.previewId && draft.authoring && intelligentSelection
        ? await intelligentSelection(draft.projectId, draft.previewId, draft.description, draft.authoring.taskType, draft.authoring.targetTool, paths)
        : await capture(draft.root, paths);
      if (draft.previewId && (!("seal" in snapshot) || snapshot.seal !== draft.contextSeal)) unavailable("task_pack_stale");
      if (draft !== validDraft(input.draftId) || snapshot.grant !== draft.grant ||
          JSON.stringify(snapshot.sources) !== JSON.stringify(draft.sources)) unavailable("task_pack_stale");
      const authorize = () => {
        assertAuthorized?.();
        if ("assertCurrent" in snapshot) snapshot.assertCurrent();
      };
      authorize();
      drafts.delete(draft.draftId);
      if (existing) {
        if ("finishMcpReview" in snapshot) snapshot.finishMcpReview();
        return { id: existing.id, title: existing.title, alreadySaved: true };
      }
      const recipe = { ...draft.recipe, ...(draft.contextSeal ? { contextSeal: draft.contextSeal, contextMode: "intelligent" } : {}),
        format: packFormat, documentSha256: draft.documentSha256, sources: publicSources(draft.sources),
        ...issueRecipe({ desktopGitHubIssue: draft.githubIssue }),
        projectMemory: draft.projectMemory };
      const pack = await publish({
        projectId: draft.storageId, title: draft.title, generatedAt: new Date(now()).toISOString(),
        compatibilityGenerationRecipe: recipe,
        revisionContent: {
          sourceKind: "generated", rawTask: draft.description, generatedPrompt: draft.markdown,
          taskType: draft.authoring?.taskType ?? "local-review", targetTool: draft.authoring?.targetTool ?? "local", generationMode: "template", generationModel: null,
          generationMessage: null, generationUsedFallback: false, generationDurationMs: null,
          generationRecipe: recipe, diagnostics: null, groundedContextSnapshot: null, freshnessBasis: null,
        },
      }, authorize).catch(error => {
        authorize();
        if (error instanceof LocalTaskPackError) throw error;
        return unavailable("task_pack_save_failed");
      });
      if ("finishMcpReview" in snapshot) snapshot.finishMcpReview();
      return { id: pack.id, title: pack.title, alreadySaved: false };
    });
  }
  async function saved(raw: unknown) {
    const { packId, revisionId } = parse(savedInput, raw);
    const pack = await storage.getTaskPackCurrentRecordById(packId);
    if (!pack || !isLocalTaskPack(pack)) unavailable("task_pack_saved_unavailable");
    const revision = await storage.getTaskPackRevisionById(pack.id, revisionId ?? pack.currentRevisionId);
    if (!revision || !isReviewedRevision(revision) ||
        (revision.id === pack.currentRevisionId && revision.generatedPrompt !== pack.generatedPrompt)) unavailable("task_pack_saved_unavailable");
    const identity = storedIdentity.parse(revision.generationRecipe);
    const text = revision.generatedPrompt.replace(/^#{1,6} /gmu, "");
    return { id: pack.id, revisionId: revision.id, title: pack.title, markdown: revision.generatedPrompt, documentSha256: identity.documentSha256,
      text, textSha256: hash(text), authoring: storedAuthoring.safeParse(revision.generationRecipe).data ?? null,
      ...issueRecipe(revision.generationRecipe) };
  }
  async function exportInfo(raw: unknown) {
    const pack = await saved(raw);
    const roots = new Set([...(await storage.listProjects()).map(project => project.localPath), ...access.roots()]);
    return { ...pack, roots: [...roots] };
  }
  return { candidates, prepare, prepareRevision, describe, save, saved, exportInfo, clear: () => { drafts.clear(); revisions.clear(); offered.clear(); } };
}
