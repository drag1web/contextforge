import express from "express";
import path from "node:path";
import fs from "node:fs/promises";
import { createHash, createHmac, randomInt, randomBytes } from "node:crypto";
import { z } from "zod";
import { catalogLimits } from "../../../packages/shared/src/catalogLimits.mjs";
import { isShortcutOverrides, type ShortcutOverrides } from "../../../packages/shared/src/keyboardShortcuts.mjs";
import { allowedRequest } from "../../../packages/shared/src/desktopTransport.cjs";
import { scanAdmittedProject, type ProjectScanResult, type ScannedProject } from "../scanner/projectScanner.js";
import { readProjectAwareness, type ProjectAwarenessView } from "../projects/projectAwareness.js";
import { buildAgentsMarkdown } from "../context/agentsBuilder.js";
import { createLocalAgentsDocument } from "./localAgentsDocument.js";
import { registerLocalDrafts } from "./localDrafts.js";
import { TaskPackDraftApplicationError } from "../taskPacks/taskPackDraftApplicationService.js";
import { registerLocalCatalog } from "./localCatalog.js";
import { createSession } from "./session.js";
import { registerTaskPackWorkflowRoutes } from "../routes/taskPackWorkflowRoutes.js";
import { createTaskPackApplicationService, TaskPackWorkflowApplicationError } from "../taskPacks/taskPackApplicationService.js";
import { createTaskPackRevisionHistoryApplicationService } from "../taskPacks/taskPackRevisionHistoryApplicationService.js";
import { registerTaskPackRevisionHistoryRoutes } from "../routes/taskPackRevisionHistoryRoutes.js";
import { createLocalTaskPacks, isLocalTaskPack, isReviewedRevision, LocalTaskPackError, reviewedTaskPackSourcePaths } from "./localTaskPacks.js";
import { composeRulesAndTemplatesCatalog, createTemplate, updateTemplate, deleteTemplate, RulesServiceError } from "../rules/rulesService.js";
import { createDesktopTaskPackAnalysis } from "./taskPackAnalysis.js";
import type { AppSettings } from "../settings/settingsService.js";
import { SqliteStorageAdapter } from "../storage/SqliteStorageAdapter.js";
import { runSqliteOperation } from "../storage/sqliteOperationQueue.js";
import { SqliteStorageError } from "../storage/sqliteWriter.js";
import sourceFs, { createProjectAccess, ProjectAccessError, snapshotFiles, sourceSnapshotIdentity, type ProjectRootIdentity } from "./projectAccess.js";
import type { DesktopGitResult } from "./gitReadService.js";
import { createDesktopGitHubRepositories } from "./githubRepositories.js";
import { createDesktopGitHubIssues } from "./githubIssues.js";
import { createDesktopMcp } from "./desktopMcp.js";
import { createDesktopMcpTaskPacks } from "./desktopMcpTaskPacks.js";
import { ContextForgeMcpError } from "../mcp/mcpErrors.js";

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
  name: z.string().trim().min(2).max(catalogLimits.name),
  description: z.string().trim().max(catalogLimits.description).optional(),
  targetTool: z.enum(["codex", "cursor", "claude", "gemini", "generic"]),
  taskType: z.enum(["general", "ui", "backend", "fullstack", "build", "bugfix", "refactor", "docs", "tests"]),
  content: z.string().trim().min(20).max(catalogLimits.templateContent),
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
  lastScanAt: string | null;
  awareness: ProjectAwarenessView | null;
}

const projectLimit = 24;
const trustSettingsKey = "desktop_project_trust_v1";
const savedTrustRoots = z.array(z.tuple([id, z.object({
  root: z.string().min(1).max(32_767),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict()])).max(projectLimit);
const storedTrust = z.object({
  profile: z.string().regex(/^[a-f0-9]{64}$/u),
  roots: savedTrustRoots,
}).strict();
// Registration keys merge legacy spellings for display and reuse only. READ still
// requires native consent or a saved decision with a matching physical fingerprint.
function registrationRootKey(localPath: string) {
  if (!path.isAbsolute(localPath) || localPath.includes("\0") ||
      localPath.split(/[\\/]/u).includes("..")) return null;
  const root = path.resolve(localPath);
  return process.platform === "win32" ? root.toLowerCase() : root;
}

type RegisteredProject = Awaited<ReturnType<SqliteStorageAdapter["listRegisteredProjects"]>>[number];
function groupRegistrations(registrations: RegisteredProject[]) {
  const groups = new Map<string, RegisteredProject[]>();
  for (const row of registrations) {
    const key = registrationRootKey(row.localPath) ?? "registration:" + row.id;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

type PendingProject = {
  ticket: string;
  identity: ProjectRootIdentity;
  storageId?: number;
  registrationIds: number[];
  expiresAt: number;
  generation: number;
};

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
  shortcutOverrides: z.custom<ShortcutOverrides>(isShortcutOverrides).optional(),
}).strict();
type OwnedSettings = AppSettings & { taskbarActivity: boolean; shortcutOverrides: ShortcutOverrides };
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
  onboardingEnabled: true, onboardingShowEveryLaunch: true, onboardingCompleted: false, taskbarActivity: true, shortcutOverrides: {},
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
  const db = new SqliteStorageAdapter(init.databasePath, {
    migrationBackupDirectory: storageDirectory, localProfile: init.localProfile, desktopProfile: true,
  });
  const access = createProjectAccess();
  const projects = new Map<number, SessionProject>();
  const durableIds = new Map<number, number>();
  const rescans = new Map<number, AbortController>();
  const taskAnalysis = createDesktopTaskPackAnalysis(access, projectOf, readSettings);
  const taskPacks = createLocalTaskPacks(db, access, key => {
    const project = projects.get(key), storageId = durableIds.get(key);
    return project && storageId !== undefined ? { name: project.name, localPath: project.localPath, storageId } : undefined;
  }, (input, authorize) => db.createTaskPackWithInitialRevision(input, authorize),
  Date.now, taskAnalysis.selection, readProjectMemory);
  const agentsDocument = createLocalAgentsDocument(access, key => {
    const project = projects.get(key), storageId = durableIds.get(key);
    return project && storageId !== undefined ? { name: project.name, localPath: project.localPath, storageId } : undefined;
  });
  let generation = 0;
  let profileIdentity: string;
  let trusted = new Map<number, ProjectRootIdentity>();
  let pendingProject: PendingProject | undefined;
  let changingTrust = false;
  const githubRepositories = createDesktopGitHubRepositories(db, access, sessionId => {
    const project = projects.get(sessionId), storageId = durableIds.get(sessionId), epoch = generation;
    if (!project || storageId === undefined) throw new ProjectAccessError();
    return { localPath: project.localPath, storageId, assertCurrent: async () => {
      if (!await access.isApproved(project.localPath) || epoch !== generation ||
          projects.get(sessionId) !== project || durableIds.get(sessionId) !== storageId) throw new ProjectAccessError();
    } };
  });
  // Registration references are scoped to this backend, and carry no READ authority.
  const registrationReference = (storageId: number) => createHmac("sha256", init.credential)
    .update("project-registration:" + storageId).digest("hex");
  function revoke() {
    generation++;
    githubRepositories.revoke();
    pendingProject = undefined;
    access.revoke();
    for (const scan of rescans.values()) scan.abort();
    rescans.clear();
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
  async function inspect(root: string, previous: SessionProject | undefined, registration: "new" | number, rescanSignal?: AbortSignal) {
    const epoch = generation;
    const result = await access.run<ProjectScanResult>(
      root, () => scanAdmittedProject(root, sourceFs), undefined, false, rescanSignal,
    );
    return runSqliteOperation(db, async () => {
      if (registration !== "new") {
        const stored = await db.getProjectById(registration);
        if (!stored || registrationRootKey(stored.localPath) !== registrationRootKey(root)) {
          throw new Error("desktop_project_denied");
        }
      }
      // Only native host consent can create a registration. Rescans update
      // the existing row by stable ID, regardless of its stored path spelling.
      const saved = await db.publishProjectScan(registration, result, async () => {
        // Check at the writer and again before commit. Both records roll back
        // when access, the request or the current scan is no longer valid.
        if (!await access.isApproved(root) || epoch !== generation ||
            (rescanSignal && (rescanSignal.aborted || changingTrust)) ||
            (previous && projects.get(previous.id) !== previous)) {
          throw new Error("desktop_project_denied");
        }
      });
      const key = previous?.id ?? newSessionId();
      const row = { ...saved, id: key, localPath: root };
      projects.set(key, row);
      durableIds.set(key, saved.id);
      return row;
    });
  }
  function newSessionId() {
    let key: number;
    do { key = randomInt(1, 2 ** 47); } while (projects.has(key));
    return key;
  }

  function checkStorageOverlap(root: string) {
    const contains = (parent: string, child: string) => {
      const relative = path.relative(parent, child);
      return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
    };
    if (contains(root, storageDirectory) || contains(storageDirectory, root)) {
      throw new Error("desktop_project_denied");
    }
  }

  function registrationOf(reference: string, registrations: RegisteredProject[]) {
    const registration = registrations.find(({ id }) => registrationReference(id) === reference);
    if (!registration) throw new Error("desktop_project_unavailable");
    return registration;
  }

  async function prepareProject(root: string, reference?: string) {
    pendingProject = undefined;
    const epoch = generation;
    const registrations = await db.listRegisteredProjects();
    const requested = reference ? registrationOf(reference, registrations) : undefined;
    if (requested && path.relative(requested.localPath, root) !== "") {
      throw new Error("desktop_project_wrong_root");
    }
    checkStorageOverlap(root);
    const identity = await access.identifyRoot(root);
    const key = registrationRootKey(identity.root);
    const sameRoot = key ? groupRegistrations(registrations).get(key) ?? [] : [];
    const existing = [...projects.values()].find(project => path.relative(project.localPath, identity.root) === "");
    const activeId = existing && durableIds.get(existing.id);
    const storageId = activeId ?? requested?.id ?? sameRoot.find(row => trusted.has(row.id))?.id ?? sameRoot[0]?.id;
    if (epoch !== generation) throw new Error("desktop_project_denied");
    pendingProject = { ticket: randomBytes(32).toString("hex"), identity, storageId,
      registrationIds: sameRoot.map(row => row.id), expiresAt: Date.now() + 5 * 60_000, generation: epoch };
    return pendingProject.ticket;
  }

  async function changeTrust(next: Map<number, ProjectRootIdentity>) {
    if (next.size === trusted.size && [...next].every(([id, identity]) => trusted.get(id) === identity)) return;
    await db.setSettingValue(trustSettingsKey, { profile: profileIdentity, roots: [...next] });
    trusted = next;
  }

  async function completeProject(ticket: string, remember: boolean) {
    const pending = pendingProject;
    pendingProject = undefined;
    if (changingTrust || !pending || pending.ticket !== ticket || pending.generation !== generation ||
        Date.now() >= pending.expiresAt) throw new Error("desktop_project_denied");
    changingTrust = true;
    const { identity } = pending;
    const existing = [...projects.values()].find(project => path.relative(project.localPath, identity.root) === "");
    if (existing) rescans.get(existing.id)?.abort();
    let published: SessionProject | undefined;
    try {
      if (!existing && projects.size >= projectLimit) throw new Error("desktop_project_limit");
      const nextTrust = new Map(trusted);
      for (const id of pending.registrationIds) nextTrust.delete(id);
      if (remember && nextTrust.size >= projectLimit) {
        throw new Error("desktop_project_limit");
      }
      const root = await access.approve(identity.root, identity);
      published = await inspect(root, existing, pending.storageId ?? "new");
      const storageId = durableIds.get(published.id);
      if (storageId === undefined || pending.generation !== generation) throw new Error("desktop_project_denied");
      if (remember) nextTrust.set(storageId, identity);
      await changeTrust(nextTrust);
      if (pending.generation !== generation) throw new Error("desktop_project_denied");
      return published;
    } catch (error) {
      access.remove(identity.root);
      const key = published?.id ?? existing?.id;
      if (key !== undefined) { projects.delete(key); durableIds.delete(key); }
      throw error;
    } finally { changingTrust = false; }
  }

  async function revokeProjectTrust(reference: string) {
    if (changingTrust) throw new Error("desktop_project_unavailable");
    changingTrust = true;
    try {
      const registrations = await db.listRegisteredProjects();
      const registration = registrationOf(reference, registrations);
      const key = registrationRootKey(registration.localPath);
      const siblings = key ? groupRegistrations(registrations).get(key) ?? [] : [registration];
      const siblingIds = new Set(siblings.map(row => row.id));
      const nextTrust = new Map(trusted);
      for (const row of siblings) nextTrust.delete(row.id);
      if (nextTrust.size === trusted.size) throw new Error("desktop_project_unavailable");

      generation++;
      pendingProject = undefined;
      githubRepositories.revoke();
      for (const storageId of siblingIds) {
        const decision = trusted.get(storageId);
        if (decision) access.remove(decision.root);
      }
      for (const [sessionId, storageId] of durableIds) {
        if (!siblingIds.has(storageId)) continue;
        const project = projects.get(sessionId);
        if (project) access.remove(project.localPath);
        rescans.get(sessionId)?.abort();
        projects.delete(sessionId);
        durableIds.delete(sessionId);
      }
      taskPacks.clear();
      taskAnalysis.clear();
      await changeTrust(nextTrust);
    } finally { changingTrust = false; }
  }

  async function restoreTrustedProjects() {
    const stat = await fs.lstat(storageDirectory, { bigint: true });
    const directory = process.platform === "win32" ? storageDirectory.toLowerCase() : storageDirectory;
    profileIdentity = createHash("sha256")
      .update(JSON.stringify([directory, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)])).digest("hex");
    const saved = storedTrust.safeParse(await db.getSettingValue<unknown>(trustSettingsKey, null));
    if (!saved.success || saved.data.profile !== profileIdentity) return;
    trusted = new Map(saved.data.roots);
    // Bounded Windows path checks. Saved scan data supplies the card at startup.
    // No source inventory or file acquisition occurs until a project operation.
    const groups = [...groupRegistrations(await db.listRegisteredProjects()).values()]
      .map(rows => rows.filter(row => trusted.has(row.id))).filter(rows => rows.length > 0);
    async function restoreGroup(rows: RegisteredProject[]) {
      for (const row of rows) {
        const identity = trusted.get(row.id);
        if (!identity || path.relative(row.localPath, identity.root) !== "") continue;
        let root: string;
        try {
          checkStorageOverlap(identity.root);
          root = await access.approve(identity.root, identity);
        } catch { continue; }
        const registration = await runSqliteOperation(db, async () => {
          const project = await db.getProjectById(row.id);
          if (!project) return null;
          const awareness = await readProjectAwareness(db, row.id, "desktop-read");
          return { ...project, awareness: awareness?.lastObservedAt === project.lastScanAt ? awareness : null };
        });
        if (!registration) { access.remove(root); continue; }
        const sessionId = newSessionId();
        projects.set(sessionId, { ...registration, id: sessionId, localPath: root });
        durableIds.set(sessionId, row.id);
        return;
      }
    }
    for (let offset = 0; offset < groups.length; offset += 4) {
      await Promise.allSettled(groups.slice(offset, offset + 4).map(restoreGroup));
    }
  }

  async function activeProjects() {
    const active = await Promise.all([...projects.values()].map(async project =>
      await access.isApproved(project.localPath) && projects.get(project.id) === project ? project : null));
    return active.filter(project => project !== null);
  }

  async function workspaceProjects() {
    const projects = await activeProjects();
    const groups = groupRegistrations(await db.listRegisteredProjects());
    const sessionIds = new Map(projects.map(project => [durableIds.get(project.id), project.id]));
    const registrations = [...groups.values()].slice(0, 100).map(rows => {
      const { id, name, updatedAt } = rows.find(row => sessionIds.has(row.id)) ??
        rows.find(row => trusted.has(row.id)) ?? rows[0]!;
      return {
        reference: registrationReference(id), name: name.slice(0, 128), updatedAt,
        activeProjectId: sessionIds.get(id) ?? null, trusted: rows.some(row => trusted.has(row.id)),
      };
    });
    return { projects, registrations: { total: groups.size, projects: registrations } };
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
    res.json({ ok: true, ...await workspaceProjects() });
  });
  app.get("/api/projects/registered", async (_req, res) => {
    const { registrations } = await workspaceProjects();
    res.json({ ok: true, ...registrations });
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
      if (catalog.templates.length >= 128) throw new RulesServiceError("Catalog entry limit reached.", 409);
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
  const reviewedHistory = (packId: number) => runSqliteOperation(db, async () => {
    const pack = await db.getTaskPackCurrentRecordById(packId);
    if (!pack || !isLocalTaskPack(pack)) return null;
    const snapshot = await db.getTaskPackRevisionHistorySnapshot(packId);
    if (!snapshot || snapshot.revisions.length > 128 || !snapshot.revisions.every(item => isReviewedRevision(item.revision))) {
      throw new Error("desktop_revision_history_invalid");
    }
    return snapshot;
  });
  registerTaskPackRevisionHistoryRoutes(historyRouter, createTaskPackRevisionHistoryApplicationService({
    getTaskPackRevisionHistorySnapshot: reviewedHistory,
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
    const registration = durableIds.get(project.id);
    if (registration === undefined || changingTrust || res.destroyed) throw new Error("desktop_project_denied");
    const scan = new AbortController();
    rescans.get(project.id)?.abort();
    rescans.set(project.id, scan);
    const cancel = () => scan.abort();
    res.once("close", cancel);
    try {
      const updated = await inspect(project.localPath, project, registration, scan.signal);
      res.json({ ok: true, project: updated });
    } finally {
      res.off("close", cancel);
      if (rescans.get(project.id) === scan) rescans.delete(project.id);
    }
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
  const gitReads = new Map<number, Promise<DesktopGitResult>>();
  app.get("/api/projects/:id/git-worktree", async (req, res) => {
    const project = projectOf(Number(req.params.id));
    if (!await access.isApproved(project.localPath)) throw new Error("desktop_project_denied");
    let active = gitReads.get(project.id);
    if (!active && gitReads.size < 2) {
      active = access.readProjectGit(project.localPath).finally(() => gitReads.delete(project.id));
      gitReads.set(project.id, active);
    }
    const result = active ? await active : { kind: "limited" };
    if (projects.get(project.id) !== project || !await access.isApproved(project.localPath)) throw new Error("desktop_project_denied");
    res.json({ ok: true, result });
  });
  app.get("/api/projects/:id/git-task-pack-scope", async (req, res) => {
    const project = projectOf(Number(req.params.id));
    const epoch = generation;
    const registration = await draftProject(project.id);
    if (!registration) throw new Error("desktop_project_denied");
    const scope = await runSqliteOperation(db, async () => {
      const pack = (await db.listTaskPackCurrentRecords())
        .filter(row => row.projectId === registration.storageId && isLocalTaskPack(row))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)[0];
      if (!pack) return { kind: "missing" };
      const revision = await db.getTaskPackRevisionById(pack.id, pack.currentRevisionId);
      const paths = revision?.generatedPrompt === pack.generatedPrompt
        ? reviewedTaskPackSourcePaths(revision)
        : null;
      return paths ? { kind: "known", title: pack.title, paths } : { kind: "unknown", title: pack.title };
    });
    if (!await access.isApproved(project.localPath) || epoch !== generation || projects.get(project.id) !== project) {
      throw new Error("desktop_project_denied");
    }
    res.json({ ok: true, scope });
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
  async function readProjectMemory(projectId: number, expectedStorageId?: number) {
    const project = projects.get(projectId);
    const storageId = durableIds.get(projectId), epoch = generation;
    if (!project || storageId === undefined || (expectedStorageId !== undefined && expectedStorageId !== storageId) ||
        !await access.isApproved(project.localPath)) {
      throw new LocalTaskPackError("task_pack_project_access_required");
    }
    const rows = await db.listProjectMemories(storageId)
      .catch(() => { throw new LocalTaskPackError("task_pack_memory_unavailable"); });
    if (!await access.isApproved(project.localPath) || epoch !== generation ||
        projects.get(projectId) !== project || durableIds.get(projectId) !== storageId) {
      throw new LocalTaskPackError("task_pack_project_access_required");
    }
    return rows;
  }
  app.get("/api/projects/:id/memories", async (req, res) => {
    const projectId = id.parse(Number(req.params.id));
    const rows = await readProjectMemory(projectId);
    res.json({ ok: true, memories: rows.map(row => ({ ...row, projectId })) });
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
    const result = await access.run(root, async () => {
      const details = await contextFile(root, fileName);
      if (!details.exists) return null;
      const markdown = await sourceFs.readFile(details.path, "utf8");
      const { exists } = fileName === "AGENTS.md" ? details : await contextFile(root, "AGENTS.md");
      return {
        ok: true, fileName, contextFile: details, markdown, sourceScope: sourceSnapshotIdentity(),
        agentsFile: { path: "AGENTS.md", exists },
      };
    });
    if (!result) {
      res.status(404).json({ ok: false, code: "desktop_context_file_unavailable" });
      return;
    }
    res.json(result);
  });
  app.get("/api/projects/:id/agents-document/preview", async (req, res) => {
    const project = projectOf(Number(req.params.id));
    const storageId = durableIds.get(project.id);
    if (storageId === undefined) throw new Error("desktop_project_denied");
    const result = await access.run(project.localPath, async () => {
      const { project: scanned } = await scanAdmittedProject(project.localPath, sourceFs);
      const projectMemories = (await db.listProjectMemories(storageId))
        .filter(memory => memory.isEnabled)
        .map(memory => ({ ...memory, projectId: project.id }));
      const { exists } = await contextFile(project.localPath, "AGENTS.md");
      return {
        ok: true,
        markdown: buildAgentsMarkdown({ ...scanned, localPath: ".", projectMemories }),
        projectMemories,
        agentsFile: { path: "AGENTS.md", exists },
      };
    });
    if (projects.get(project.id) !== project) throw new Error("desktop_project_denied");
    res.json(result);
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
  app.use((_error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (_error instanceof TaskPackDraftApplicationError) {
      const status = _error.code === "TASK_PACK_DRAFT_CONFLICT" ? 409 : _error.code === "TASK_PACK_DRAFT_NOT_FOUND" ? 404 : 403;
      res.status(status).json({ ok: false, code: _error.code });
      return;
    }
    if (_error instanceof RulesServiceError && _error.statusCode === 409) {
      res.status(409).json({ ok: false, code: "desktop_catalog_conflict" });
      return;
    }
    // Only matched catalog routes get catalog error responses. Transport and READ
    // checks keep their existing responses.
    const route = req.route?.path;
    if (typeof route === "string" && /^\/api\/(?:templates|rule-profiles|catalog\/(?:templates|profiles|rules|criteria)(?:\/:id)?)$/u.test(route)) {
      if (_error instanceof z.ZodError || (_error instanceof RulesServiceError && _error.statusCode === 400)) {
        res.status(400).json({ ok: false, code: "desktop_catalog_invalid" });
      } else if (_error instanceof RulesServiceError && _error.statusCode === 404) {
        res.status(404).json({ ok: false, code: "desktop_catalog_not_found" });
      } else if (_error instanceof RulesServiceError && _error.statusCode === 403) {
        res.status(403).json(unavailable());
      } else {
        res.status(500).json({ ok: false, code: "desktop_catalog_failed" });
      }
      return;
    }
    res.status(403).json(denied());
  });

  async function listen() {
    try {
      // No listener or signed readiness exists until lease and migration finish.
      await db.ensureSchema();
      await restoreTrustedProjects();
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
  async function mcpActiveProject(storageId: number) {
    for (const [sessionId, persistedId] of durableIds) {
      if (persistedId !== storageId) continue;
      const selected = projects.get(sessionId);
      if (selected && await access.isApproved(selected.localPath) && projects.get(sessionId) === selected &&
          durableIds.get(sessionId) === storageId) return selected;
    }
    return null;
  }
  async function mcpProject(storageId: number) {
    const project = await mcpActiveProject(storageId);
    return project && { ...project, id: storageId };
  }
  const mcp = await createDesktopMcp({
    server, directory: storageDirectory, port: address.port,
    accessEpoch: () => changingTrust ? null : generation,
    taskPacks: createDesktopMcpTaskPacks(taskPacks, taskAnalysis, async storageId => {
      const project = await mcpActiveProject(storageId);
      return project && { id: project.id, name: project.name, localPath: project.localPath };
    }, readProjectMemory),
    storage: {
      async listProjects() {
        const active = await activeProjects();
        return active.flatMap(project => {
          const storageId = durableIds.get(project.id);
          return storageId === undefined ? [] : [{ ...project, id: storageId }];
        });
      },
      getProjectById: mcpProject,
      async listProjectMemories(storageId) {
        const before = generation;
        if (await mcpProject(storageId)) {
          const notes = await db.listProjectMemories(storageId);
          if (before === generation && await mcpProject(storageId)) return notes;
        }
        throw new ContextForgeMcpError("MCP_PROJECT_NOT_FOUND", "Desktop project READ is unavailable.");
      },
      listTaskPacks: async () => (await db.listTaskPackCurrentRecords()).filter(isLocalTaskPack),
      async getTaskPackById(packId) {
        const pack = await db.getTaskPackCurrentRecordById(packId);
        return pack && isLocalTaskPack(pack) ? pack : null;
      },
      getTaskPackRevisionHistorySnapshot: reviewedHistory,
    },
  });
  async function close() {
    session.revoke(); revoke();
    await mcp.close();
    server.closeAllConnections();
    try { await new Promise<void>(resolve => server.close(() => resolve())); }
    finally { await db.close(); }
  }
  return Object.freeze({ port: address.port, prepareProject, completeProject, revokeProjectTrust,
    retireLegacyGitHubCredential: () => db.retireLegacyGitHubCredential(),
    githubRepository: githubRepositories.run,
    githubIssues: createDesktopGitHubIssues(githubRepositories),
    projectName: async (reference: string) => registrationOf(reference, await db.listRegisteredProjects()).name.slice(0, 128),
    projectExportRoots: async () => [...new Set([...(await db.listRegisteredProjects()).map(row => row.localPath), ...access.roots()])],
    revoke, close, taskPacks, taskAnalysis, agentsDocument, mcp });
}

