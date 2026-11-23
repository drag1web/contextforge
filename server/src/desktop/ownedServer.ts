import express from "express";
import path from "node:path";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { allowedRequest } from "../../../packages/shared/src/desktopTransport.cjs";
import { scanAdmittedProject, type ProjectScanResult, type ScannedProject } from "../scanner/projectScanner.js";
import { registerLocalDrafts } from "./localDrafts.js";
import { TaskPackDraftApplicationError } from "../taskPacks/taskPackDraftApplicationService.js";
import { registerLocalCatalog } from "./localCatalog.js";
import { createSession } from "./session.js";
import { registerTaskPackWorkflowRoutes } from "../routes/taskPackWorkflowRoutes.js";
import { createTaskPackApplicationService, TaskPackWorkflowApplicationError } from "../taskPacks/taskPackApplicationService.js";
import { createTaskPackRevisionHistoryApplicationService } from "../taskPacks/taskPackRevisionHistoryApplicationService.js";
import { registerTaskPackRevisionHistoryRoutes } from "../routes/taskPackRevisionHistoryRoutes.js";
import { createLocalTaskPacks, isLocalTaskPack, isReviewedRevision } from "./localTaskPacks.js";
import { composeRulesAndTemplatesCatalog, createTemplate, updateTemplate, deleteTemplate, RulesServiceError } from "../rules/rulesService.js";
import { createDesktopTaskPackAnalysis } from "./taskPackAnalysis.js";
import type { AppSettings } from "../settings/settingsService.js";
import { SqliteStorageAdapter } from "../storage/SqliteStorageAdapter.js";
import { runSqliteOperation } from "../storage/sqliteOperationQueue.js";
import { SqliteStorageError } from "../storage/sqliteWriter.js";
import sourceFs, { createProjectAccess, snapshotFiles, sourceSnapshotIdentity } from "./projectAccess.js";

const denied = () => ({ ok: false, code: "desktop_access_denied", message: "Project READ access is unavailable" });
const unavailable = () => ({ ok: false, code: "desktop_operation_denied", message: "Operation unavailable in the READ development session" });
const id = z.number().int().positive().safe();
const relativePath = z.string().min(1).max(500).refine(value =>
  !/[\\:\x00-\x1f]/u.test(value) && value.split("/").every(p => p && p !== "." && p !== ".." && !/[. ]$/u.test(p)));
const searchBody = z.object({ projectId: id, query: z.string().trim().max(240).default(""), limit: z.number().int().min(5).max(80).default(30), excludePaths: z.array(relativePath).max(100).optional() }).strict();
const snippetBody = z.object({ projectId: id, filePath: relativePath }).strict();
const contextFileName = z.enum(["AGENTS.md", "AGENTS.generated.md"]);
const customTemplateId = z.string().regex(/^custom\.template\.[a-f0-9-]{36}$/u);
const templateBody = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional(),
  targetTool: z.enum(["codex", "cursor", "claude", "gemini", "generic"]),
  taskType: z.enum(["general", "ui", "backend", "fullstack", "build", "bugfix", "refactor", "docs", "tests"]),
  content: z.string().trim().min(20).max(20_000),
}).strict();
const templateUpdate = templateBody.partial().refine(value => Object.keys(value).length > 0);
const projectNote = z.object({
  title: z.string().trim().min(1).max(120),
  content: z.string().trim().min(1).max(1200),
  category: z.enum(["architecture", "do_not_change", "style", "verification", "workflow", "custom"]),
  isEnabled: z.boolean().optional(),
}).strict();
const projectNoteUpdate = projectNote.partial().refine(value => Object.keys(value).length > 0);

interface SessionProject extends ScannedProject {
  id: number;
  createdAt: string;
  updatedAt: string;
  lastScanAt: string;
}

// Defaults for the existing shell. Provider credentials and engine authority
// are never part of the writable preference document.
const preferencesKey = "desktop_shell_preferences";
const composerLimit = z.number().int().min(3).max(24);
const preferences = z.object({
  defaultTargetTool: z.enum(["codex", "cursor", "claude", "gemini", "generic"]).optional(),
  defaultTaskType: z.enum(["general", "ui", "backend", "fullstack", "build", "bugfix", "refactor", "docs", "tests"]).optional(),
  taskUnderstandingInteractionMode: z.enum(["automatic", "balanced", "confirm_all"]).optional(),
  contextQualityMode: z.enum(["advisory", "balanced", "strict"]).optional(),
  selectorPipelineMode: z.enum(["legacy", "shadow_compare", "shadow_primary"]).optional(),
  composerFileLimits: z.object({
    default: composerLimit, ui: composerLimit, backend: composerLimit, fullstack: composerLimit,
    build: composerLimit, bugfix: composerLimit, refactor: composerLimit, docs: composerLimit, tests: composerLimit,
  }).strict().optional(),
  language: z.enum(["system", "en", "ru"]).optional(),
  sidebarShowDescriptions: z.boolean().optional(),
  focusModeBehavior: z.enum(["manual", "automatic"]).optional(),
  workspaceDensity: z.enum(["adaptive", "comfortable", "compact"]).optional(),
  onboardingEnabled: z.boolean().optional(),
  onboardingShowEveryLaunch: z.boolean().optional(),
  onboardingCompleted: z.boolean().optional(),
  taskbarActivity: z.boolean().optional(),
}).strict();
type OwnedSettings = AppSettings & { taskbarActivity: boolean };
const shellSettings: OwnedSettings = Object.freeze({
  ollamaUrl: "", generationMode: "template", aiProvider: "ollama",
  defaultTargetTool: "codex", defaultTaskType: "general", defaultOllamaModel: null,
  openAiCompatibleBaseUrl: "", openAiCompatibleModel: null, openAiCompatibleApiKeyConfigured: false,
  anthropicBaseUrl: "", anthropicModel: null, anthropicApiKeyConfigured: false,
  geminiBaseUrl: "", geminiModel: null, geminiApiKeyConfigured: false,
  language: "system", theme: "dark", contextQualityMode: "balanced", selectorPipelineMode: "legacy",
  contextComposerEngineMode: "v2_primary", contextEnginePlannerMode: "deterministic",
  taskUnderstandingInteractionMode: "balanced",
  composerFileLimits: { default: 8, ui: 7, backend: 8, fullstack: 10, build: 7, bugfix: 7, refactor: 8, docs: 6, tests: 7 },
  sidebarShowDescriptions: false, focusModeBehavior: "manual", workspaceDensity: "adaptive",
  onboardingEnabled: true, onboardingShowEveryLaunch: true, onboardingCompleted: false, taskbarActivity: true,
});

function fileReference(relative: string, sizeBytes: number) {
  return { path: relative, kind: "source", usage: "manual", reason: "Explicit project READ", source: "manual", canReadText: true, sizeBytes };
}

export async function startOwnedServer(init: { credential: string; instance: string; databasePath: string; localProfile?: boolean }) {
  if (!process.send) throw new Error("desktop_parent_required");
  const session = createSession(init.credential, init.instance);
  if (!path.isAbsolute(init.databasePath) || path.basename(init.databasePath) !== "contextforge.sqlite") {
    throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
  }
  const storageDirectory = path.dirname(init.databasePath);
  const db = new SqliteStorageAdapter(init.databasePath, { migrationBackupDirectory: storageDirectory, localProfile: init.localProfile });
  const access = createProjectAccess();
  const projects = new Map<number, SessionProject>();
  const durableIds = new Map<number, number>();
  const taskAnalysis = createDesktopTaskPackAnalysis(access, projectOf, readSettings);
  const taskPacks = createLocalTaskPacks(db, access, key => {
    const project = projects.get(key), storageId = durableIds.get(key);
    return project && storageId !== undefined ? { name: project.name, localPath: project.localPath, storageId } : undefined;
  }, Date.now, taskAnalysis.selection);
  let generation = 0;
  function revoke() {
    generation++;
    access.revoke();
    projects.clear();
    durableIds.clear();
    taskPacks.clear();
    taskAnalysis.clear();
  }
  function projectOf(key: number) {
    const project = projects.get(id.parse(key));
    if (!project) throw new Error("desktop_project_denied");
    return project;
  }
  async function inspect(root: string, previous?: SessionProject, persistMetadata = false) {
    const epoch = generation;
    const { project } = await access.run<ProjectScanResult>(root, () => scanAdmittedProject(root, sourceFs));
    if (epoch !== generation) throw new Error("desktop_project_denied");
    let durableId: number | undefined;
    if (persistMetadata) {
      // Only the native host consent operation reaches this write. The renderer
      // still sees a session identifier, and reopening the DB restores no grant.
      durableId = (await db.upsertScannedProject(project)).id;
      if (epoch !== generation) throw new Error("desktop_project_denied");
    }
    const time = new Date().toISOString();
    let key = previous?.id;
    if (key === undefined) {
      do { key = randomInt(1, 2 ** 47); } while (projects.has(key));
    }
    const row = { ...project, id: key, createdAt: previous?.createdAt ?? time, updatedAt: time, lastScanAt: time };
    projects.set(row.id, row);
    if (durableId !== undefined) durableIds.set(key, durableId);
    return row;
  }
  async function approve(root: string) {
    const canonical = await access.approve(root);
    if (init.localProfile) {
      const storage = storageDirectory.toLowerCase() + path.sep;
      const project = canonical.toLowerCase().replace(/[\\/]+$/u, "") + path.sep;
      if (storage.startsWith(project) || project.startsWith(storage)) {
        access.remove(canonical);
        throw new Error("desktop_project_denied");
      }
    }
    const existing = [...projects.values()].find(p => p.localPath === canonical);
    if (!existing && projects.size >= 24) { revoke(); throw new Error("desktop_project_limit"); }
    try { return await inspect(canonical, existing, true); }
    catch (error) {
      access.remove(canonical);
      if (existing) { projects.delete(existing.id); durableIds.delete(existing.id); }
      throw error;
    }
  }

  const app = express();
  app.disable("x-powered-by");
  app.set("etag", false);
  app.use(session.authenticate);
  app.use(express.raw({ type: () => true, limit: "64kb", inflate: false }));
  app.use(session.verifyBody);
  app.get("/api/health", (_req, res) => res.json({ ok: true, instance: init.instance }));
  app.use((req, res, next) => {
    if (!req.originalUrl.startsWith("/api/") || !allowedRequest(req.method, req.originalUrl.slice(4))) {
      res.status(403).json(unavailable()); return;
    }
    next();
  });
  app.get("/api/projects", async (_req, res) => {
    const visible = await Promise.all([...projects.values()].map(async project =>
      await access.isApproved(project.localPath) && projects.get(project.id) === project ? project : null));
    res.json({ ok: true, projects: visible.filter(project => project !== null) });
  });
  app.get("/api/projects/registered", async (_req, res) => {
    if (!init.localProfile) return res.status(403).json(unavailable());
    res.json({ ok: true, projects: await db.listRegisteredProjectNames() });
  });

  async function readPreferences() {
    return preferences.parse(await db.getSettingValue<unknown>(preferencesKey, {}));
  }

  async function readSettings(): Promise<OwnedSettings> {
    return { ...shellSettings, ...await readPreferences() };
  }

  app.get("/api/settings", async (_req, res) =>
    res.json({ ok: true, settings: await readSettings() }));
  app.get("/api/settings/storage-status", async (_req, res) => {
    const { currentVersion, latestVersion, status, pendingCount } = await db.getSchemaInfo();
    res.json({ ok: true, storage: { driver: db.driver, currentVersion, latestVersion, status, pendingCount } });
  });
  app.patch("/api/settings/preferences", async (req, res) => {
    const input = preferences.safeParse(req.body);
    if (!input.success || Object.keys(input.data).length === 0) {
      return res.status(403).json(unavailable());
    }
    const stored = await runSqliteOperation(db, async () => {
      const next = { ...await readPreferences(), ...input.data };
      await db.setSettingValue(preferencesKey, next);
      return next;
    });
    return res.json({ ok: true, settings: { ...shellSettings, ...stored } });
  });
  app.get("/api/templates", async (_req, res) => {
    const { templates } = composeRulesAndTemplatesCatalog(await db.readRulesAndTemplatesCatalog());
    res.json({ ok: true, templates });
  });
  app.post("/api/catalog/templates", async (req, res) => {
    const input = templateBody.parse(req.body);
    const template = await runSqliteOperation(db, async () => {
      const catalog = await db.readRulesAndTemplatesCatalog();
      if (catalog.templates.length >= 128) throw new Error("desktop_catalog_limit");
      return createTemplate(input, db);
    });
    res.json({ ok: true, template });
  });
  app.put("/api/catalog/templates/:id", async (req, res) => {
    const key = customTemplateId.parse(req.params.id), input = templateUpdate.parse(req.body);
    const template = await runSqliteOperation(db, () => updateTemplate(key, input, db));
    res.json({ ok: true, template });
  });
  app.delete("/api/catalog/templates/:id", async (req, res) => {
    const key = customTemplateId.parse(req.params.id);
    await runSqliteOperation(db, () => deleteTemplate(key, db));
    res.json({ ok: true });
  });
  registerLocalCatalog(app, db);
  async function draftProject(sessionId: number) {
    const selected = projects.get(sessionId), storageId = durableIds.get(sessionId);
    if (!selected || storageId === undefined || !await access.isApproved(selected.localPath) || projects.get(sessionId) !== selected) return null;
    return { sessionId, storageId };
  }
  registerLocalDrafts(app, db, {
    bySessionId: draftProject,
    byStorageId: async storageId => {
      const pair = [...durableIds].find(([, id]) => id === storageId);
      return pair ? draftProject(pair[0]) : null;
    },
    active: async () => (await Promise.all([...projects.keys()].map(draftProject))).filter(value => value !== null),
  });
  app.get("/api/rule-profiles", async (_req, res) => {
    const { ruleProfiles, ruleItems, acceptanceCriteriaPresets } = composeRulesAndTemplatesCatalog(await db.readRulesAndTemplatesCatalog());
    res.json({ ok: true, ruleProfiles, ruleItems, acceptanceCriteriaPresets });
  });
  app.get("/api/task-packs", async (_req, res) => {
    const local = (await db.listTaskPackCurrentRecords()).filter(isLocalTaskPack);
    // Local provenance lives in the saved document. The library recipe field
    // describes automated generation and has no local equivalent.
    res.json({ ok: true, taskPacks: local.map(pack => ({ ...pack, generationRecipe: null })) });
  });
  const historyRouter = express.Router();
  registerTaskPackRevisionHistoryRoutes(historyRouter, createTaskPackRevisionHistoryApplicationService({
    getTaskPackRevisionHistorySnapshot: packId => runSqliteOperation(db, async () => {
      const pack = await db.getTaskPackCurrentRecordById(packId);
      if (!pack || !isLocalTaskPack(pack)) return null;
      const snapshot = await db.getTaskPackRevisionHistorySnapshot(packId);
      if (!snapshot || snapshot.revisions.length > 128 || !snapshot.revisions.every(item => isReviewedRevision(item.revision))) {
        throw new Error("desktop_revision_history_invalid");
      }
      return snapshot;
    }),
  }));
  const workflow = createTaskPackApplicationService(db);
  async function isReviewedPack(id: number) {
    const pack = await db.getTaskPackCurrentRecordById(id);
    return Boolean(pack && isLocalTaskPack(pack));
  }
  registerTaskPackWorkflowRoutes(historyRouter, {
    getCurrentTaskPackWorkflowState: packId => runSqliteOperation(db, async () =>
      await isReviewedPack(packId) ? workflow.getCurrentTaskPackWorkflowState(packId) : null),
    listCurrentTaskPackWorkflowSummaries: () => runSqliteOperation(db, async () => {
      const local = new Set((await db.listTaskPackCurrentRecords()).filter(isLocalTaskPack).map(pack => pack.id));
      return (await workflow.listCurrentTaskPackWorkflowSummaries()).filter(item => local.has(item.taskPackId));
    }),
    transitionTaskPackLifecycle: input => runSqliteOperation(db, async () => {
      if (input.action !== "archive" && input.action !== "unarchive") throw new TaskPackWorkflowApplicationError("TASK_PACK_WORKFLOW_INVALID");
      if (!await isReviewedPack(input.taskPackId)) throw new TaskPackWorkflowApplicationError("TASK_PACK_LIFECYCLE_NOT_FOUND");
      return workflow.transitionTaskPackLifecycle(input);
    }),
    transitionTaskPackRevisionReview: async () => { throw new Error("desktop_workflow_denied"); },
  });
  app.use("/api/task-packs", historyRouter);
  app.post("/api/projects/:id/rescan", async (req, res) => {
    z.object({}).strict().parse(req.body);
    const project = projectOf(Number(req.params.id));
    res.json({ ok: true, project: await inspect(project.localPath, project) });
  });

  const contextFile = async (root: string, fileName: string) => {
    const file = path.join(root, fileName);
    try {
      const stat = await sourceFs.stat(file);
      if (stat.isFile()) return { fileName, path: file, exists: true, sizeBytes: stat.size, updatedAt: stat.mtime.toISOString() };
    } catch { /* Absence is represented as a closed metadata result. */ }
    return { fileName, path: file, exists: false, sizeBytes: 0, updatedAt: null };
  };
  app.get("/api/projects/:id/git-head", async (req, res) => {
    const project = projectOf(Number(req.params.id));
    const head = await access.readGitHead(project.localPath);
    if (projects.get(project.id) !== project) throw new Error("desktop_project_denied");
    res.json({ ok: true, head });
  });
  async function withProjectNotes<T>(key: string, operation: (storageId: number) => Promise<T>) {
    const project = projectOf(Number(key));
    const storageId = durableIds.get(project.id);
    return runSqliteOperation(db, async () => {
      if (storageId === undefined || !await access.isApproved(project.localPath) || projects.get(project.id) !== project) {
        throw new Error("desktop_project_denied");
      }
      return operation(storageId);
    });
  }
  app.post("/api/projects/:id/notes", async (req, res) => {
    const input = projectNote.parse(req.body);
    const memory = await withProjectNotes(req.params.id, async projectId => {
      if ((await db.listProjectMemories(projectId)).length >= 256) throw new Error("desktop_note_limit");
      return db.createProjectMemory({ projectId, ...input });
    });
    res.json({ ok: true, memory: { ...memory, projectId: Number(req.params.id) } });
  });
  app.patch("/api/projects/:id/notes/:memoryId", async (req, res) => {
    const input = projectNoteUpdate.parse(req.body), memoryId = id.parse(Number(req.params.memoryId));
    const memory = await withProjectNotes(req.params.id, projectId => db.updateProjectMemory(projectId, memoryId, input));
    if (!memory) throw new Error("desktop_note_unavailable");
    res.json({ ok: true, memory: { ...memory, projectId: Number(req.params.id) } });
  });
  app.delete("/api/projects/:id/notes/:memoryId", async (req, res) => {
    const memoryId = id.parse(Number(req.params.memoryId));
    if (!await withProjectNotes(req.params.id, projectId => db.deleteProjectMemory(projectId, memoryId))) {
      throw new Error("desktop_note_unavailable");
    }
    res.json({ ok: true });
  });
  app.get("/api/projects/:id/memories", async (req, res) => {
    const project = projectOf(Number(req.params.id));
    const storageId = durableIds.get(project.id), epoch = generation;
    if (storageId === undefined || !await access.isApproved(project.localPath)) throw new Error("desktop_project_denied");
    const rows = await db.listProjectMemories(storageId);
    if (!await access.isApproved(project.localPath) || epoch !== generation || projects.get(project.id) !== project) {
      throw new Error("desktop_project_denied");
    }
    res.json({ ok: true, memories: rows.map(row => ({ ...row, projectId: project.id })) });
  });
  app.get("/api/projects/:id/context-files", async (req, res) => {
    const { localPath: root } = projectOf(Number(req.params.id));
    res.json(await access.run(root, async () => ({
      ok: true,
      files: await Promise.all(contextFileName.options.map(name => contextFile(root, name))),
      sourceScope: sourceSnapshotIdentity(),
    })));
  });
  app.get("/api/projects/:id/context-files/:fileName", async (req, res) => {
    const fileName = contextFileName.parse(req.params.fileName), { localPath: root } = projectOf(Number(req.params.id));
    res.json(await access.run(root, async () => {
      const details = await contextFile(root, fileName);
      if (!details.exists) throw new Error("desktop_context_file_unavailable");
      const markdown = (await sourceFs.readFile(details.path, "utf8")).slice(0, 180_000);
      return { ok: true, fileName, contextFile: details, markdown, sourceScope: sourceSnapshotIdentity() };
    }));
  });
  app.post("/api/context-composer/files", async (req, res) => {
    const query = searchBody.parse(req.body), project = projectOf(query.projectId);
    res.json(await access.run(project.localPath, async () => {
      const lower = query.query.toLowerCase();
      const files = snapshotFiles().filter(file => file.relative.toLowerCase().includes(lower))
        .sort((a, b) => a.relative.localeCompare(b.relative)).slice(0, query.limit);
      return { ok: true, project: { id: project.id, name: project.name, localPath: project.localPath }, query: query.query,
        results: files.map(file => ({ ...fileReference(file.relative, file.sizeBytes), score: 0, alreadySelected: query.excludePaths?.includes(file.relative) ?? false })),
        sourceScope: sourceSnapshotIdentity() };
    }));
  });
  app.post("/api/context-composer/snippet", async (req, res) => {
    const data = snippetBody.parse(req.body), project = projectOf(data.projectId);
    res.json(await access.run(project.localPath, async () => {
      const admitted = snapshotFiles().find(file => file.relative === data.filePath);
      if (!admitted) throw new Error("desktop_source_denied");
      const content = await sourceFs.readFile(path.join(project.localPath, data.filePath), "utf8");
      return { ok: true, file: fileReference(data.filePath, admitted.sizeBytes),
        snippet: { relativePath: data.filePath, language: path.extname(data.filePath).slice(1), content: content.slice(0, 16_384), truncated: content.length > 16_384 },
        sourceScope: sourceSnapshotIdentity() };
    }));
  });
  app.use((_req, res) => res.status(403).json(unavailable()));
  app.use((_error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (_error instanceof TaskPackDraftApplicationError) {
      const status = _error.code === "TASK_PACK_DRAFT_CONFLICT" ? 409 : _error.code === "TASK_PACK_DRAFT_NOT_FOUND" ? 404 : 403;
      res.status(status).json({ ok: false, code: _error.code });
      return;
    }
    if (_error instanceof RulesServiceError && _error.statusCode === 409) {
      res.status(409).json({ ok: false, code: "desktop_catalog_conflict" });
      return;
    }
    res.status(403).json(denied());
  });

  async function listen() {
    try {
      // No listener or signed readiness exists until lease and migration finish.
      await db.ensureSchema();
      return await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
        const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
        candidate.once("error", reject);
      });
    } catch (error) {
      await db.close().catch(() => undefined);
      throw error;
    }
  }
  const server = await listen();
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  const address = server.address();
  if (!address || typeof address === "string" || address.address !== "127.0.0.1") throw new Error("desktop_listen_invalid");
  async function close() {
    session.revoke(); revoke();
    server.closeAllConnections();
    try { await new Promise<void>(resolve => server.close(() => resolve())); }
    finally { await db.close(); }
  }
  return Object.freeze({ port: address.port, approve, revoke, close, taskPacks, taskAnalysis });
}

