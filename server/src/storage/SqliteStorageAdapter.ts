import path from "node:path";
import { createRequire } from "node:module";
import initSqlJs from "sql.js";
import type { Database, SqlJsStatic, SqlValue } from "sql.js";
import { runSqliteOperation, sqliteOperation } from "./sqliteOperationQueue.js";
import { SqliteStorageError, SqliteWriter, type SqlitePublicationHook } from "./sqliteWriter.js";

import type { ProjectScanResult, ScannedProject } from "../scanner/projectScanner.js";
import { recordProjectAwareness } from "../projects/projectAwareness.js";
import type { RulesAndTemplatesStore } from "../rules/types.js";
import {
  assertTaskPackAggregateLifecycleEvent,
  assertTaskPackRevision,
  assertTaskPackRevisionReviewEvent,
  computeTaskPackRevisionContentHash,
  transitionTaskPackDraft,
  type TaskPackRevisionContent,
} from "../taskPacks/taskPackLifecycle.js";
import { parseJsonValue, stringifyJsonValue } from "./json.js";
import { TASK_PACK_CURRENT_WORKFLOW_SQL, mapTaskPackCurrentWorkflowRows } from "./taskPackWorkflowIndex.js";
import { taskPackRevisionHistorySql, mapTaskPackRevisionHistoryRows } from "./taskPackRevisionHistory.js";
import {
  assertTaskPackGitHubCreatedIssueLinkInput,
  projectTaskPackGenerationRecipeWithGitHubCreatedIssue,
  TaskPackCurrentStateStorageError,
  TaskPackGitHubCreatedIssueLinkStorageError,
  TaskPackDraftStorageError,
  TaskPackRevisionAppendStorageError,
  TaskPackLifecycleStorageError,
  TaskPackReviewStorageError,
} from "./types.js";
import {
  applySqliteMigrationTransaction,
  SQLITE_MIGRATIONS,
  SQLITE_SCHEMA_VERSION,
  TASK_PACK_LIFECYCLE_MIGRATION_ID,
  type SqliteMigrationTransactionHooks,
} from "./migrations.js";
import {
  createSqlitePreMigrationBackup,
  type SqlitePreMigrationBackupInput,
  type SqlitePreMigrationBackupResult,
} from "./storageBackupPaths.js";
import {
  buildCreatedTaskPackRevisionContent,
  assertTaskPackLifecycleTransitionInput,
  prepareTaskPackAggregateLifecycleTransition,
  validateTaskPackAggregateLifecycleTransitionResult,
  taskPackLifecycleStorageError,
  assertTaskPackReviewTransitionInput,
  assertTaskPackReviewLifecycleVersion,
  prepareTaskPackRevisionReviewTransition,
  assertTaskPackReviewAppendOrder,
  validateTaskPackRevisionReviewTransitionResult,
  taskPackReviewStorageError,
  mapTaskPackAggregatePersistenceRow,
  mapTaskPackLifecycleEventPersistenceRow,
  mapTaskPackReviewEventPersistenceRow,
  mapTaskPackRevisionPersistenceRow,
  type TaskPackAggregatePersistenceRow,
  type TaskPackLifecycleEventPersistenceRow,
  type TaskPackReviewEventPersistenceRow,
  type TaskPackRevisionPersistenceRow,
} from "./taskPackLifecyclePersistence.js";
import {
  assertTaskPackDraftRecordForStorage,
  assertTaskPackDraftVersionToken,
  mapTaskPackDraftPersistenceRow,
  nextTaskPackDraftUpdatedAt,
  serializeTaskPackDraftContent,
  taskPackDraftContentsEqual,
  type TaskPackDraftPersistenceRow,
} from "./taskPackDraftPersistence.js";
import type {
  AppendTaskPackRevisionInput,
  CreateTaskPackDraftInput,
  CreateTaskPackGitHubCreatedIssueLinkInput,
  CreateProjectMemoryInput,
  CreateTaskPackInput,
  CreateTaskPackWithInitialRevisionInput,
  DiscardTaskPackDraftInput,
  MaterializeTaskPackDraftInput,
  MaterializeTaskPackDraftResult,
  ProjectMemoryRecord,
  ProjectRecord,
  StorageAdapter,
  RulesAndTemplatesCatalogStats,
  StorageHealth,
  StorageSchemaInfo,
  TaskPackAggregateLifecycleEventRecord,
  TaskPackAggregateRecord,
  TaskPackCurrentRecord,
  TaskPackCurrentWorkflowSnapshot,
  TaskPackDraftRecord,
  TaskPackGitHubCreatedIssueLinkRecord,
  TaskPackRecord,
  TaskPackRevisionRecord,
  TaskPackRevisionHistorySnapshot,
  TaskPackRevisionReviewEventRecord,
  UpdateProjectMemoryInput,
  UpdateTaskPackDraftInput,
  UpdateTaskPackContentInput,
  TransitionTaskPackAggregateLifecycleInput,
  TransitionTaskPackAggregateLifecycleResult,
  TransitionTaskPackRevisionReviewInput,
  TransitionTaskPackRevisionReviewResult,
  WorkspaceBackupStorageSnapshot,
} from "./types.js";

type BindValue = SqlValue;

type ProjectRow = {
  id: number;
  name: string;
  local_path: string;
  package_manager: string | null;
  detected_stack: string;
  scripts: string;
  readiness_score: number;
  readiness_report: string;
  created_at: string;
  updated_at: string;
  last_scan_at: string | null;
};

type TaskPackRow = {
  id: number;
  project_id: number;
  project_name?: string;
  title: string;
  raw_task: string;
  task_type: string;
  target_tool: string;
  generated_prompt: string;
  generation_mode: "template" | "ollama" | null;
  generation_model: string | null;
  generation_message: string | null;
  generation_used_fallback: number | boolean | null;
  generation_duration_ms: number | null;
  generation_recipe: string | null;
  created_at: string;
  updated_at: string;
  github_link_task_pack_id?: number | null;
  github_link_owner?: string | null;
  github_link_repo?: string | null;
  github_link_full_name?: string | null;
  github_link_issue_number?: number | null;
  github_link_issue_title?: string | null;
  github_link_issue_url?: string | null;
  github_link_issue_state?: "open" | "closed" | null;
  github_link_labels?: string | null;
  github_link_repository_url?: string | null;
  github_link_created_at?: string | null;
};

type TaskPackCurrentRow = TaskPackRow & {
  current_revision_id: number | null;
  resolved_current_revision_id: number | null;
  current_revision_task_pack_id: number | null;
};


type ProjectMemoryRow = {
  id: number;
  project_id: number;
  title: string;
  content: string;
  category: ProjectMemoryRecord["category"];
  is_enabled: number | boolean;
  created_at: string;
  updated_at: string;
};

const defaultReadinessReport = { score: 0, checks: [], issues: [] };
const require = createRequire(import.meta.url);
const localProfileMetadataKey = "desktop_unified_profile_id";
const desktopOwnedMetadataKey = "desktop_owned_profile_v1";

export interface SqliteStorageAdapterOptions {
  readonly migrationBackupDirectory?: string;
  readonly localProfile?: boolean;
  readonly desktopProfile?: boolean;
  readonly createPreMigrationBackup?: (
    input: SqlitePreMigrationBackupInput,
  ) => SqlitePreMigrationBackupResult;
  /** Narrow failure-injection seam used by migration transaction smoke tests. */
  readonly migrationTransactionHooks?: SqliteMigrationTransactionHooks;
  /** Trusted test seam. Production entrypoints do not accept hooks. */
  readonly publicationHook?: SqlitePublicationHook;
}

function nowIso() {
  return new Date().toISOString();
}

const ISO_UTC_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;

function validateMaterializeTaskPackDraftInput(
  input: MaterializeTaskPackDraftInput,
): string {
  assertTaskPackDraftVersionToken(input.draftId, input.expectedDraftVersion);
  if (typeof input.title !== "string" || input.title.trim().length === 0) {
    throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_STATE_INVALID", input.draftId);
  }
  if (
    typeof input.generatedAt !== "string" ||
    !ISO_UTC_TIMESTAMP_PATTERN.test(input.generatedAt) ||
    Number.isNaN(Date.parse(input.generatedAt))
  ) {
    throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_STATE_INVALID", input.draftId);
  }
  const contentHash = computeTaskPackRevisionContentHash(input.revisionContent);
  if (input.revisionContent.sourceKind !== "generated") {
    throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_STATE_INVALID", input.draftId);
  }
  return contentHash;
}

function getSqlJsDistPath() {
  return path.dirname(require.resolve("sql.js/dist/sql-wasm.js"));
}

function mapProjectRow(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    localPath: row.local_path,
    packageManager: row.package_manager,
    detectedStack: parseJsonValue<string[]>(row.detected_stack, []),
    scripts: parseJsonValue<Record<string, string>>(row.scripts, {}),
    readinessScore: row.readiness_score,
    readinessReport: parseJsonValue(row.readiness_report, defaultReadinessReport),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastScanAt: row.last_scan_at
  };
}

function mapTaskPackGitHubCreatedIssueLinkRow(
  row: TaskPackRow,
): TaskPackGitHubCreatedIssueLinkRecord | null {
  if (row.github_link_task_pack_id === null || row.github_link_task_pack_id === undefined) {
    return null;
  }
  const link: TaskPackGitHubCreatedIssueLinkRecord = {
    taskPackId: Number(row.github_link_task_pack_id),
    owner: row.github_link_owner as string,
    repo: row.github_link_repo as string,
    fullName: row.github_link_full_name as string,
    issueNumber: Number(row.github_link_issue_number),
    issueTitle: row.github_link_issue_title as string,
    issueUrl: row.github_link_issue_url as string,
    issueState: row.github_link_issue_state as "open" | "closed",
    labels: parseJsonValue<unknown>(row.github_link_labels, null) as string[],
    repositoryUrl: row.github_link_repository_url as string,
    createdAt: row.github_link_created_at as string,
  };
  assertTaskPackGitHubCreatedIssueLinkInput(link);
  return link;
}

function mapTaskPackRow(row: TaskPackRow): TaskPackRecord {
  const storedRecipe = parseJsonValue(row.generation_recipe, null);
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    title: row.title,
    rawTask: row.raw_task,
    taskType: row.task_type,
    targetTool: row.target_tool,
    generatedPrompt: row.generated_prompt,
    generationMode: row.generation_mode ?? "template",
    generationModel: row.generation_model,
    generationMessage: row.generation_message,
    generationUsedFallback: Boolean(row.generation_used_fallback),
    generationDurationMs: row.generation_duration_ms,
    generationRecipe: projectTaskPackGenerationRecipeWithGitHubCreatedIssue(
      storedRecipe,
      mapTaskPackGitHubCreatedIssueLinkRow(row),
    ),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function revisionContentFromAppendInput(
  input: AppendTaskPackRevisionInput,
): TaskPackRevisionContent {
  return {
    sourceKind: input.sourceKind,
    rawTask: input.rawTask,
    taskType: input.taskType,
    targetTool: input.targetTool,
    generatedPrompt: input.generatedPrompt,
    generationMode: input.generationMode,
    generationModel: input.generationModel,
    generationMessage: input.generationMessage,
    generationUsedFallback: input.generationUsedFallback,
    generationDurationMs: input.generationDurationMs,
    generationRecipe: input.generationRecipe,
    diagnostics: input.diagnostics,
    groundedContextSnapshot: input.groundedContextSnapshot,
    freshnessBasis: input.freshnessBasis,
  };
}

function mapTaskPackCurrentRow(row: TaskPackCurrentRow): TaskPackCurrentRecord {
  const currentRevisionId = Number(row.current_revision_id);
  if (
    !Number.isSafeInteger(currentRevisionId) ||
    currentRevisionId <= 0 ||
    Number(row.resolved_current_revision_id) !== currentRevisionId ||
    Number(row.current_revision_task_pack_id) !== row.id
  ) {
    throw new TaskPackCurrentStateStorageError();
  }
  return {
    ...mapTaskPackRow(row),
    currentRevisionId,
  };
}

function mapProjectMemoryRow(row: ProjectMemoryRow): ProjectMemoryRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    content: row.content,
    category: row.category ?? "custom",
    isEnabled: Boolean(row.is_enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}


type RulesCatalogKind =
  | "template"
  | "rule_item"
  | "rule_profile"
  | "acceptance_criteria_preset";

type RulesCatalogRow = {
  id: string;
  kind: RulesCatalogKind;
  payload: string;
  created_at: string;
  updated_at: string;
};

const EMPTY_RULES_AND_TEMPLATES_STORE: RulesAndTemplatesStore = {
  version: 1,
  templates: [],
  ruleItems: [],
  ruleProfiles: [],
  acceptanceCriteriaPresets: []
};

function countRulesCatalog(store: RulesAndTemplatesStore): RulesAndTemplatesCatalogStats {
  const templates = store.templates.length;
  const ruleItems = store.ruleItems.length;
  const ruleProfiles = store.ruleProfiles.length;
  const acceptanceCriteriaPresets = store.acceptanceCriteriaPresets.length;

  return {
    source: "sqlite",
    importedFromJson: false,
    templates,
    ruleItems,
    ruleProfiles,
    acceptanceCriteriaPresets,
    total: templates + ruleItems + ruleProfiles + acceptanceCriteriaPresets
  };
}

function storeHasRulesCatalogData(store: RulesAndTemplatesStore) {
  return (
    store.templates.length +
      store.ruleItems.length +
      store.ruleProfiles.length +
      store.acceptanceCriteriaPresets.length >
    0
  );
}

export class SqliteStorageAdapter implements StorageAdapter {
  readonly driver = "sqlite" as const;

  private sqlJs: SqlJsStatic | null = null;
  private db: Database | null = null;
  private loadedPersistedDatabase = false;
  private lifecycleMigrationPreflightComplete = false;
  private writer: SqliteWriter | null = null;
  private poisoned = false;
  private schemaReady = false;
  private localProfileIdentity: string | null = null;

  constructor(
    private readonly databasePath: string,
    private readonly options: SqliteStorageAdapterOptions = {},
  ) {}

  /** Trusted lifecycle only. Disable this adapter before releasing the OS lease. */
  @sqliteOperation
  async close(): Promise<void> {
    this.poisoned = true;
    const db = this.db, writer = this.writer;
    this.db = null;
    this.writer = null;
    try { db?.close(); }
    finally { await writer?.release(); }
  }

  @sqliteOperation
  async ensureSchema() {
    if (this.poisoned) throw new SqliteStorageError("SQLITE_RESTART_REQUIRED");
    const db = await this.getDatabase();
    if (this.schemaReady) return;
    try {
      await this.initializeSchema(db);
      this.schemaReady = true;
    } catch (error) {
      this.poisoned = true;
      throw error;
    }
  }

  private async initializeSchema(db: Database) {
    this.ensureTaskPackLifecycleMigrationPreflight(db);

    db.run(`
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_storage_metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        local_path TEXT NOT NULL UNIQUE,
        package_manager TEXT,
        detected_stack TEXT NOT NULL DEFAULT '[]',
        scripts TEXT NOT NULL DEFAULT '{}',
        readiness_score INTEGER NOT NULL DEFAULT 0,
        readiness_report TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_scan_at TEXT
      );

      CREATE TABLE IF NOT EXISTS task_packs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        raw_task TEXT NOT NULL,
        task_type TEXT NOT NULL DEFAULT 'general',
        target_tool TEXT NOT NULL DEFAULT 'generic',
        generated_prompt TEXT NOT NULL,
        generation_mode TEXT NOT NULL DEFAULT 'template',
        generation_model TEXT,
        generation_message TEXT,
        generation_used_fallback INTEGER NOT NULL DEFAULT 0,
        generation_duration_ms INTEGER,
        generation_recipe TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS project_scans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        summary TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS prompt_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER,
        name TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS rule_profiles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER,
        name TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS rule_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_id INTEGER,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (profile_id) REFERENCES rule_profiles(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS acceptance_criteria_presets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER,
        name TEXT NOT NULL,
        criteria TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS project_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'custom',
        priority TEXT NOT NULL DEFAULT 'normal',
        is_enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS file_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        scan_id INTEGER,
        file_path TEXT NOT NULL,
        size INTEGER,
        modified_at TEXT,
        hash TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (scan_id) REFERENCES project_scans(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS sync_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_type TEXT NOT NULL,
        item_id TEXT NOT NULL,
        operation TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    if (this.localProfileIdentity && !this.loadedPersistedDatabase) {
      await this.setStorageMetadata(localProfileMetadataKey, this.localProfileIdentity);
    }
    await this.runMigrations();
    if (this.options.desktopProfile) await this.setStorageMetadata(desktopOwnedMetadataKey, true);

    this.insertDefaultSetting("ollama_url", "http://localhost:11434");
    this.insertDefaultSetting("generation_mode", "template");
    this.insertDefaultSetting("ai_provider", "ollama");
    this.insertDefaultSetting("default_target_tool", "codex");
    this.insertDefaultSetting("default_task_type", "general");
    this.insertDefaultSetting("default_ollama_model", null);
    this.insertDefaultSetting("openai_compatible_base_url", "http://localhost:1234/v1");
    this.insertDefaultSetting("openai_compatible_model", null);
    this.insertDefaultSetting("openai_compatible_api_key", null);
    this.insertDefaultSetting("gemini_base_url", "https://generativelanguage.googleapis.com/v1beta");
    this.insertDefaultSetting("gemini_model", "gemini-1.5-flash");
    this.insertDefaultSetting("gemini_api_key", null);
    this.insertDefaultSetting("language", "system");
    this.insertDefaultSetting("theme", "dark");
    this.insertDefaultSetting("composer_file_limits", {
      default: 8,
      ui: 7,
      backend: 8,
      fullstack: 10,
      build: 7,
      bugfix: 7,
      refactor: 8,
      docs: 6,
      tests: 7
    });
    this.insertDefaultSetting("sidebar_show_descriptions", false);
    this.persist();
  }

  @sqliteOperation
  async health(): Promise<StorageHealth> {
    const row = await this.getOne<Record<string, unknown>>("SELECT 1 AS ok;");

    return {
      ok: true,
      driver: this.driver,
      database: {
        ...(row ?? { ok: 1 }),
        path: this.databasePath
      }
    };
  }

  @sqliteOperation
  async getWorkspaceBackupSnapshot(): Promise<WorkspaceBackupStorageSnapshot> {
    const db = await this.getDatabase();
    // BEGIN is outside the catch: if it fails, we do not own the transaction.
    db.run("BEGIN DEFERRED;");
    try {
      // Synchronous sql.js reads only. No await/yield/public helper/persist
      // between the owned BEGIN and COMMIT (including row mapping).
      const read = <T extends Record<string, unknown>>(sql: string): T[] => {
        const statement = db.prepare(sql);
        try {
          const rows: T[] = [];
          while (statement.step()) rows.push(statement.getAsObject() as T);
          return rows;
        } finally { statement.free(); }
      };
      const projects = read<ProjectRow>("SELECT * FROM projects ORDER BY id ASC;").map(row => {
        // Do not let the compatibility mapper's malformed-JSON fallback hide
        // corruption. Valid content is still mapped by the existing mapper.
        for (const value of [row.detected_stack, row.scripts, row.readiness_report]) {
          if (typeof value !== "string") throw new Error("Workspace backup project row is invalid.");
          JSON.parse(value);
        }
        return mapProjectRow(row);
      });
      const memories = read<ProjectMemoryRow>("SELECT * FROM project_memories ORDER BY project_id ASC, id ASC;").map(row => {
        if ((row.is_enabled !== 0 && row.is_enabled !== 1) || row.category === null) {
          throw new Error("Workspace backup memory row is invalid.");
        }
        return mapProjectMemoryRow(row);
      });
      const taskPackAggregates = read<TaskPackAggregatePersistenceRow>("SELECT * FROM task_packs ORDER BY id ASC;").map(row => {
        const aggregate = mapTaskPackAggregatePersistenceRow(row);
        if (aggregate.lifecycle.archivedFromState !== row.archived_from_state) {
          throw new Error("Workspace backup aggregate row is invalid.");
        }
        return aggregate;
      });
      const taskPackRevisions = read<TaskPackRevisionPersistenceRow>(
        "SELECT * FROM task_pack_revisions ORDER BY task_pack_id ASC, revision_number ASC, id ASC;",
      ).map(row => {
        if (row.generation_used_fallback !== 0 && row.generation_used_fallback !== 1) {
          throw new Error("Workspace backup revision row is invalid.");
        }
        return mapTaskPackRevisionPersistenceRow(row);
      });
      const taskPackLifecycleEvents = read<TaskPackLifecycleEventPersistenceRow>(
        "SELECT * FROM task_pack_lifecycle_events ORDER BY task_pack_id ASC, created_at ASC, id ASC;",
      ).map(mapTaskPackLifecycleEventPersistenceRow);
      const taskPackReviewEvents = read<TaskPackReviewEventPersistenceRow>(
        "SELECT * FROM task_pack_revision_review_events ORDER BY task_pack_id ASC, revision_id ASC, created_at ASC, id ASC;",
      ).map(mapTaskPackReviewEventPersistenceRow);
      const grouped = new Map(projects.map(project => [project.id, [] as ProjectMemoryRecord[]]));
      for (const memory of memories) {
        const owned = grouped.get(memory.projectId);
        if (!owned) throw new Error("Workspace backup memory ownership is invalid.");
        owned.push(memory);
      }
      const snapshot = { projects, projectMemory: projects.map(project => ({ projectId: project.id, memories: grouped.get(project.id)! })),
        taskPackAggregates, taskPackRevisions, taskPackLifecycleEvents, taskPackReviewEvents };
      db.run("COMMIT;");
      return snapshot;
    } catch (error) {
      try { db.run("ROLLBACK;"); } catch { this.poisoned = true; }
      throw error;
    }
  }

  @sqliteOperation
  async listRegisteredProjects() {
    return this.getAll<{ id: number; name: string; updatedAt: string; localPath: string }>(
      "SELECT id, name, updated_at AS updatedAt, local_path AS localPath FROM projects ORDER BY updated_at DESC, id DESC;",
    );
  }

  @sqliteOperation
  async listProjects(): Promise<ProjectRecord[]> {
    const rows = await this.getAll<ProjectRow>(`
      SELECT *
      FROM projects
      ORDER BY updated_at DESC;
    `);

    return rows.map(mapProjectRow);
  }

  @sqliteOperation
  async getProjectById(projectId: number): Promise<ProjectRecord | null> {
    const row = await this.getOne<ProjectRow>(
      `
      SELECT *
      FROM projects
      WHERE id = ?;
      `,
      [projectId]
    );

    return row ? mapProjectRow(row) : null;
  }

  @sqliteOperation
  async upsertScannedProject(project: ScannedProject): Promise<ProjectRecord> {
    return this.upsertProjectScan(project, true);
  }

  private async upsertProjectScan(project: ScannedProject, persist: boolean): Promise<ProjectRecord> {
    const existing = await this.getOne<{ id: number }>(
      "SELECT id FROM projects WHERE local_path = ?;",
      [project.localPath]
    );

    if (existing) {
      return this.updateProjectScan(existing.id, project, persist);
    }

    const timestamp = nowIso();
    await this.run(
      `
      INSERT INTO projects (
        name,
        local_path,
        package_manager,
        detected_stack,
        scripts,
        readiness_score,
        readiness_report,
        created_at,
        updated_at,
        last_scan_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
      `,
      [
        project.name,
        project.localPath,
        project.packageManager,
        stringifyJsonValue(project.detectedStack),
        stringifyJsonValue(project.scripts),
        project.readinessScore,
        stringifyJsonValue(project.readinessReport),
        timestamp,
        timestamp,
        timestamp
      ],
      persist
    );

    const createdRow = await this.getOne<ProjectRow>(
      "SELECT * FROM projects WHERE local_path = ?;",
      [project.localPath]
    );

    if (!createdRow) {
      throw new Error("Failed to read created project from SQLite.");
    }

    return mapProjectRow(createdRow);
  }

  @sqliteOperation
  async updateScannedProject(projectId: number, project: ScannedProject): Promise<ProjectRecord> {
    return this.updateProjectScan(projectId, project, true);
  }

  private async updateProjectScan(projectId: number, project: ScannedProject, persist: boolean): Promise<ProjectRecord> {
    const existing = await this.getProjectById(projectId);
    if (!existing) throw new Error("Missing SQLite project registration.");

    const timestamp = nowIso();
    await this.run(
      `
      UPDATE projects
      SET
        name = ?,
        package_manager = ?,
        detected_stack = ?,
        scripts = ?,
        readiness_score = ?,
        readiness_report = ?,
        updated_at = ?,
        last_scan_at = ?
      WHERE id = ?;
      `,
      [
        project.name,
        project.packageManager,
        stringifyJsonValue(project.detectedStack),
        stringifyJsonValue(project.scripts),
        project.readinessScore,
        stringifyJsonValue(project.readinessReport),
        timestamp,
        timestamp,
        projectId
      ],
      persist
    );
    return {
      ...project, id: projectId, localPath: existing.localPath, createdAt: existing.createdAt,
      updatedAt: timestamp, lastScanAt: timestamp
    };
  }

  @sqliteOperation
  async publishProjectScan(
    registration: "new" | number,
    result: ProjectScanResult,
    assertCurrent: () => Promise<void>,
  ) {
    return this.withTransaction(async () => {
      await assertCurrent();
      const saved = registration === "new"
        ? await this.upsertProjectScan(result.project, false)
        : await this.updateProjectScan(registration, result.project, false);
      const awareness = await recordProjectAwareness({
        getSettingValue: (key, fallback) => this.getSettingValue(key, fallback),
        setSettingValue: (key, value) => this.writeSettingValue(key, value, false),
      }, saved, result.observation, "desktop-read");
      await assertCurrent();
      return { ...saved, awareness };
    });
  }

  @sqliteOperation
  async listActiveTaskPackDrafts(projectId?: number): Promise<TaskPackDraftRecord[]> {
    const rows = await this.getAll<TaskPackDraftPersistenceRow>(
      projectId === undefined
        ? `SELECT * FROM task_pack_drafts
           WHERE lifecycle_state = 'active'
           ORDER BY updated_at DESC, id ASC;`
        : `SELECT * FROM task_pack_drafts
           WHERE lifecycle_state = 'active' AND project_id = ?
           ORDER BY updated_at DESC, id ASC;`,
      projectId === undefined ? [] : [projectId],
    );
    return rows.map(mapTaskPackDraftPersistenceRow);
  }

  @sqliteOperation
  async getTaskPackDraftById(draftId: string): Promise<TaskPackDraftRecord | null> {
    const row = await this.getOne<TaskPackDraftPersistenceRow>(
      "SELECT * FROM task_pack_drafts WHERE id = ?;",
      [draftId],
    );
    return row ? mapTaskPackDraftPersistenceRow(row) : null;
  }

  @sqliteOperation
  async createTaskPackDraft(input: CreateTaskPackDraftInput): Promise<TaskPackDraftRecord> {
    const timestamp = nowIso();
    const candidate: TaskPackDraftRecord = {
      id: input.id,
      projectId: input.projectId,
      taskPackId: input.taskPackId,
      baseRevisionId: input.baseRevisionId,
      content: input.content,
      lifecycle: { state: "active", materializedRevisionId: null },
      draftVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      expiresAt: input.expiresAt,
    };
    assertTaskPackDraftRecordForStorage(candidate);

    return this.withTransaction(async () => {
      const project = await this.getOne<{ id: number }>(
        "SELECT id FROM projects WHERE id = ?;",
        [input.projectId],
      );
      if (!project) {
        throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_PROJECT_NOT_FOUND", input.id);
      }
      if (input.taskPackId !== null) {
        const taskPack = await this.getOne<{ id: number; project_id: number }>(
          "SELECT id, project_id FROM task_packs WHERE id = ?;",
          [input.taskPackId],
        );
        if (!taskPack) {
          throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_TASK_PACK_NOT_FOUND", input.id);
        }
        if (Number(taskPack.project_id) !== input.projectId) {
          throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_OWNERSHIP_INVALID", input.id);
        }
      }
      if (input.baseRevisionId !== null) {
        const revision = await this.getOne<{ id: number }>(
          "SELECT id FROM task_pack_revisions WHERE id = ? AND task_pack_id = ?;",
          [input.baseRevisionId, input.taskPackId],
        );
        if (!revision) {
          throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_BASE_REVISION_INVALID", input.id);
        }
      }
      if (await this.getOne<{ id: string }>("SELECT id FROM task_pack_drafts WHERE id = ?;", [input.id])) {
        throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_ALREADY_EXISTS", input.id);
      }

      try {
        await this.run(
          `INSERT INTO task_pack_drafts (
            id, project_id, task_pack_id, base_revision_id, content,
            lifecycle_state, materialized_revision_id, draft_version,
            created_at, updated_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, 'active', NULL, 1, ?, ?, ?);`,
          [
            candidate.id,
            candidate.projectId,
            candidate.taskPackId,
            candidate.baseRevisionId,
            serializeTaskPackDraftContent(candidate.content),
            candidate.createdAt,
            candidate.updatedAt,
            candidate.expiresAt,
          ],
        );
      } catch (error) {
        if (String(error).includes("UNIQUE constraint failed: task_pack_drafts.id")) {
          throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_ALREADY_EXISTS", input.id);
        }
        throw error;
      }
      const created = await this.getTaskPackDraftById(input.id);
      if (!created) throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_STATE_INVALID", input.id);
      return created;
    });
  }

  @sqliteOperation
  async updateTaskPackDraft(input: UpdateTaskPackDraftInput): Promise<TaskPackDraftRecord> {
    assertTaskPackDraftVersionToken(input.draftId, input.expectedDraftVersion);
    return this.withTransaction(async () => {
      const current = await this.getTaskPackDraftById(input.draftId);
      if (!current) {
        throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_NOT_FOUND", input.draftId);
      }
      if (current.draftVersion !== input.expectedDraftVersion) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_CONFLICT",
          input.draftId,
          input.expectedDraftVersion,
          current.draftVersion,
        );
      }
      if (current.lifecycle.state !== "active") {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_NOT_EDITABLE",
          input.draftId,
          input.expectedDraftVersion,
          current.draftVersion,
          current.lifecycle.state,
        );
      }
      const proposed: TaskPackDraftRecord = { ...current, content: input.content };
      assertTaskPackDraftRecordForStorage(proposed);
      if (taskPackDraftContentsEqual(current.content, proposed.content)) return current;
      if (current.draftVersion === Number.MAX_SAFE_INTEGER) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_VERSION_EXHAUSTED",
          input.draftId,
          input.expectedDraftVersion,
          current.draftVersion,
        );
      }
      const updatedAt = nextTaskPackDraftUpdatedAt(current.updatedAt);
      await this.run(
        `UPDATE task_pack_drafts
         SET content = ?, draft_version = draft_version + 1, updated_at = ?
         WHERE id = ? AND lifecycle_state = 'active' AND draft_version = ?;`,
        [
          serializeTaskPackDraftContent(proposed.content),
          updatedAt,
          input.draftId,
          input.expectedDraftVersion,
        ],
      );
      const changed = await this.getOne<{ changed: number }>("SELECT changes() AS changed;");
      if (Number(changed?.changed ?? 0) !== 1) {
        throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_STATE_INVALID", input.draftId);
      }
      const updated = await this.getTaskPackDraftById(input.draftId);
      if (!updated) throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_STATE_INVALID", input.draftId);
      return updated;
    });
  }

  @sqliteOperation
  async discardTaskPackDraft(input: DiscardTaskPackDraftInput): Promise<TaskPackDraftRecord> {
    assertTaskPackDraftVersionToken(input.draftId, input.expectedDraftVersion);
    return this.withTransaction(async () => {
      const current = await this.getTaskPackDraftById(input.draftId);
      if (!current) {
        throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_NOT_FOUND", input.draftId);
      }
      if (current.draftVersion !== input.expectedDraftVersion) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_CONFLICT",
          input.draftId,
          input.expectedDraftVersion,
          current.draftVersion,
        );
      }
      if (current.lifecycle.state !== "active") {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_NOT_EDITABLE",
          input.draftId,
          input.expectedDraftVersion,
          current.draftVersion,
          current.lifecycle.state,
        );
      }
      if (current.draftVersion === Number.MAX_SAFE_INTEGER) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_VERSION_EXHAUSTED",
          input.draftId,
          input.expectedDraftVersion,
          current.draftVersion,
        );
      }
      const proposed: TaskPackDraftRecord = {
        ...current,
        lifecycle: transitionTaskPackDraft(current.lifecycle, { type: "discard" }),
        draftVersion: current.draftVersion + 1,
        updatedAt: nextTaskPackDraftUpdatedAt(current.updatedAt),
      };
      assertTaskPackDraftRecordForStorage(proposed);
      await this.run(
        `UPDATE task_pack_drafts
         SET lifecycle_state = 'discarded', materialized_revision_id = NULL,
             draft_version = draft_version + 1, updated_at = ?
         WHERE id = ? AND lifecycle_state = 'active' AND draft_version = ?;`,
        [proposed.updatedAt, input.draftId, input.expectedDraftVersion],
      );
      const changed = await this.getOne<{ changed: number }>("SELECT changes() AS changed;");
      if (Number(changed?.changed ?? 0) !== 1) {
        throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_STATE_INVALID", input.draftId);
      }
      const discarded = await this.getTaskPackDraftById(input.draftId);
      if (!discarded) throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_STATE_INVALID", input.draftId);
      return discarded;
    });
  }

  @sqliteOperation
  async materializeTaskPackDraft(
    input: MaterializeTaskPackDraftInput,
  ): Promise<MaterializeTaskPackDraftResult> {
    const expectedContentHash = validateMaterializeTaskPackDraftInput(input);
    const content = input.revisionContent;

    return this.withTransaction(async () => {
      const current = await this.getTaskPackDraftById(input.draftId);
      if (!current) {
        throw new TaskPackDraftStorageError("TASK_PACK_DRAFT_NOT_FOUND", input.draftId);
      }
      if (current.draftVersion !== input.expectedDraftVersion) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_CONFLICT",
          input.draftId,
          input.expectedDraftVersion,
          current.draftVersion,
        );
      }
      if (current.lifecycle.state !== "active") {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_NOT_EDITABLE",
          input.draftId,
          input.expectedDraftVersion,
          current.draftVersion,
          current.lifecycle.state,
        );
      }
      if (current.draftVersion === Number.MAX_SAFE_INTEGER) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_VERSION_EXHAUSTED",
          input.draftId,
          input.expectedDraftVersion,
          current.draftVersion,
        );
      }
      if (current.taskPackId !== null || current.baseRevisionId !== null) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_ALREADY_BOUND",
          input.draftId,
        );
      }

      const project = await this.getOne<{ id: number }>(
        "SELECT id FROM projects WHERE id = ?;",
        [current.projectId],
      );
      if (!project) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_PROJECT_NOT_FOUND",
          input.draftId,
        );
      }

      const persistenceTimestamp = nowIso();
      await this.run(
        `INSERT INTO task_packs (
          project_id, title, raw_task, task_type, target_tool, generated_prompt,
          generation_mode, generation_model, generation_message,
          generation_used_fallback, generation_duration_ms, generation_recipe,
          lifecycle_state, lifecycle_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?);`,
        [
          current.projectId,
          input.title,
          content.rawTask,
          content.taskType,
          content.targetTool,
          content.generatedPrompt,
          content.generationMode,
          content.generationModel,
          content.generationMessage,
          content.generationUsedFallback ? 1 : 0,
          content.generationDurationMs,
          stringifyJsonValue(input.compatibilityGenerationRecipe),
          persistenceTimestamp,
          persistenceTimestamp,
        ],
      );
      const taskPackId = await this.getLastInsertRowId();

      await this.insertTaskPackRevision({
        taskPackId,
        revisionNumber: 1,
        baseRevisionId: null,
        content,
        createdAt: persistenceTimestamp,
        generatedAt: input.generatedAt,
      });
      const revisionId = await this.getLastInsertRowId();

      await this.run(
        `UPDATE task_packs
         SET current_revision_id = ?
         WHERE id = ? AND current_revision_id IS NULL;`,
        [revisionId, taskPackId],
      );
      const pointerChange = await this.getOne<{ changed: number }>(
        "SELECT changes() AS changed;",
      );
      if (Number(pointerChange?.changed ?? 0) !== 1) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_STATE_INVALID",
          input.draftId,
        );
      }

      const updatedAt = nextTaskPackDraftUpdatedAt(current.updatedAt);
      await this.run(
        `UPDATE task_pack_drafts
         SET task_pack_id = ?, lifecycle_state = 'materialized',
             materialized_revision_id = ?, draft_version = draft_version + 1,
             updated_at = ?
         WHERE id = ? AND lifecycle_state = 'active' AND draft_version = ?
           AND task_pack_id IS NULL AND base_revision_id IS NULL
           AND materialized_revision_id IS NULL;`,
        [taskPackId, revisionId, updatedAt, input.draftId, input.expectedDraftVersion],
      );
      const draftChange = await this.getOne<{ changed: number }>(
        "SELECT changes() AS changed;",
      );
      if (Number(draftChange?.changed ?? 0) !== 1) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_STATE_INVALID",
          input.draftId,
        );
      }

      const aggregate = await this.getTaskPackAggregate(taskPackId);
      const revision = await this.getTaskPackRevisionById(taskPackId, revisionId);
      const draft = await this.getTaskPackDraftById(input.draftId);
      const taskPackRow = await this.getOne<TaskPackRow>(
        `SELECT tp.*, p.name AS project_name
         FROM task_packs tp
         JOIN projects p ON p.id = tp.project_id
         WHERE tp.id = ?;`,
        [taskPackId],
      );
      if (!aggregate || !revision || !draft || !taskPackRow) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_STATE_INVALID",
          input.draftId,
        );
      }
      if (
        aggregate.id !== taskPackId ||
        aggregate.projectId !== current.projectId ||
        aggregate.lifecycle.state !== "active" ||
        aggregate.lifecycleVersion !== 1 ||
        aggregate.currentRevisionId !== revision.id ||
        aggregate.acceptedRevisionId !== null ||
        revision.id !== revisionId ||
        revision.taskPackId !== aggregate.id ||
        revision.revisionNumber !== 1 ||
        revision.baseRevisionId !== null ||
        revision.sourceKind !== "generated" ||
        revision.generatedAt !== input.generatedAt ||
        revision.contentHash !== expectedContentHash ||
        draft.taskPackId !== aggregate.id ||
        draft.baseRevisionId !== null ||
        draft.lifecycle.state !== "materialized" ||
        draft.lifecycle.materializedRevisionId !== revision.id ||
        draft.draftVersion !== current.draftVersion + 1 ||
        draft.createdAt !== current.createdAt ||
        draft.expiresAt !== current.expiresAt ||
        !taskPackDraftContentsEqual(draft.content, current.content)
      ) {
        throw new TaskPackDraftStorageError(
          "TASK_PACK_DRAFT_STATE_INVALID",
          input.draftId,
        );
      }
      assertTaskPackRevision(revision, {
        aggregate,
        verifyContentHash: true,
      });
      assertTaskPackDraftRecordForStorage(draft);

      return {
        taskPack: mapTaskPackRow(taskPackRow),
        revision,
        draft,
      };
    });
  }

  @sqliteOperation
  async listTaskPacks(): Promise<TaskPackRecord[]> {
    const rows = await this.getAll<TaskPackRow>(`
      SELECT
        tp.*,
        p.name AS project_name,
        github_link.task_pack_id AS github_link_task_pack_id,
        github_link.owner AS github_link_owner,
        github_link.repo AS github_link_repo,
        github_link.full_name AS github_link_full_name,
        github_link.issue_number AS github_link_issue_number,
        github_link.issue_title AS github_link_issue_title,
        github_link.issue_url AS github_link_issue_url,
        github_link.issue_state AS github_link_issue_state,
        github_link.labels AS github_link_labels,
        github_link.repository_url AS github_link_repository_url,
        github_link.created_at AS github_link_created_at
      FROM task_packs tp
      JOIN projects p ON p.id = tp.project_id
      LEFT JOIN task_pack_github_created_issue_links github_link
        ON github_link.task_pack_id = tp.id
      ORDER BY tp.created_at DESC;
    `);

    return rows.map(mapTaskPackRow);
  }


  @sqliteOperation
  async getTaskPackById(taskPackId: number): Promise<TaskPackRecord | null> {
    const row = await this.getOne<TaskPackRow>(
      `
      SELECT
        tp.*,
        p.name AS project_name,
        github_link.task_pack_id AS github_link_task_pack_id,
        github_link.owner AS github_link_owner,
        github_link.repo AS github_link_repo,
        github_link.full_name AS github_link_full_name,
        github_link.issue_number AS github_link_issue_number,
        github_link.issue_title AS github_link_issue_title,
        github_link.issue_url AS github_link_issue_url,
        github_link.issue_state AS github_link_issue_state,
        github_link.labels AS github_link_labels,
        github_link.repository_url AS github_link_repository_url,
        github_link.created_at AS github_link_created_at
      FROM task_packs tp
      JOIN projects p ON p.id = tp.project_id
      LEFT JOIN task_pack_github_created_issue_links github_link
        ON github_link.task_pack_id = tp.id
      WHERE tp.id = ?;
      `,
      [taskPackId]
    );

    return row ? mapTaskPackRow(row) : null;
  }

  @sqliteOperation
  async listTaskPackCurrentRecords(): Promise<TaskPackCurrentRecord[]> {
    const rows = await this.getAll<TaskPackCurrentRow>(`
      SELECT
        tp.*,
        p.name AS project_name,
        current_revision.id AS resolved_current_revision_id,
        current_revision.task_pack_id AS current_revision_task_pack_id,
        github_link.task_pack_id AS github_link_task_pack_id,
        github_link.owner AS github_link_owner,
        github_link.repo AS github_link_repo,
        github_link.full_name AS github_link_full_name,
        github_link.issue_number AS github_link_issue_number,
        github_link.issue_title AS github_link_issue_title,
        github_link.issue_url AS github_link_issue_url,
        github_link.issue_state AS github_link_issue_state,
        github_link.labels AS github_link_labels,
        github_link.repository_url AS github_link_repository_url,
        github_link.created_at AS github_link_created_at
      FROM task_packs tp
      JOIN projects p ON p.id = tp.project_id
      LEFT JOIN task_pack_revisions current_revision
        ON current_revision.id = tp.current_revision_id
      LEFT JOIN task_pack_github_created_issue_links github_link
        ON github_link.task_pack_id = tp.id
      ORDER BY tp.created_at DESC;
    `);

    return rows.map(mapTaskPackCurrentRow);
  }

  @sqliteOperation
  async getTaskPackCurrentRecordById(
    taskPackId: number,
  ): Promise<TaskPackCurrentRecord | null> {
    const row = await this.getOne<TaskPackCurrentRow>(
      `
      SELECT
        tp.*,
        p.name AS project_name,
        current_revision.id AS resolved_current_revision_id,
        current_revision.task_pack_id AS current_revision_task_pack_id,
        github_link.task_pack_id AS github_link_task_pack_id,
        github_link.owner AS github_link_owner,
        github_link.repo AS github_link_repo,
        github_link.full_name AS github_link_full_name,
        github_link.issue_number AS github_link_issue_number,
        github_link.issue_title AS github_link_issue_title,
        github_link.issue_url AS github_link_issue_url,
        github_link.issue_state AS github_link_issue_state,
        github_link.labels AS github_link_labels,
        github_link.repository_url AS github_link_repository_url,
        github_link.created_at AS github_link_created_at
      FROM task_packs tp
      JOIN projects p ON p.id = tp.project_id
      LEFT JOIN task_pack_revisions current_revision
        ON current_revision.id = tp.current_revision_id
      LEFT JOIN task_pack_github_created_issue_links github_link
        ON github_link.task_pack_id = tp.id
      WHERE tp.id = ?;
      `,
      [taskPackId],
    );

    return row ? mapTaskPackCurrentRow(row) : null;
  }

  @sqliteOperation
  async createTaskPack(input: CreateTaskPackInput): Promise<TaskPackRecord> {
    const timestamp = nowIso();
    const content = buildCreatedTaskPackRevisionContent(input);
    const createdTaskPackId = await this.withTransaction(async () => {
      await this.run(
        `
        INSERT INTO task_packs (
          project_id, title, raw_task, task_type, target_tool, generated_prompt,
          generation_mode, generation_model, generation_message,
          generation_used_fallback, generation_duration_ms, generation_recipe,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
        `,
        [
          input.projectId,
          input.title,
          input.rawTask,
          input.taskType,
          input.targetTool,
          input.generatedPrompt,
          input.generationMode,
          input.generationModel,
          input.generationMessage,
          input.generationUsedFallback ? 1 : 0,
          input.generationDurationMs ?? null,
          stringifyJsonValue(input.generationRecipe ?? null),
          timestamp,
          timestamp,
        ],
      );

      const taskPackId = await this.getLastInsertRowId();
      await this.insertTaskPackRevision({
        taskPackId,
        revisionNumber: 1,
        baseRevisionId: null,
        content,
        createdAt: timestamp,
        generatedAt: content.sourceKind === "generated" ? timestamp : null,
      });
      const revisionId = await this.getLastInsertRowId();
      await this.run(
        `UPDATE task_packs
         SET current_revision_id = ?, lifecycle_state = 'active', lifecycle_version = 1
         WHERE id = ?;`,
        [revisionId, taskPackId],
      );
      return taskPackId;
    });

    const row = await this.getOne<TaskPackRow>(
      `
      SELECT
        tp.*,
        p.name AS project_name
      FROM task_packs tp
      JOIN projects p ON p.id = tp.project_id
      WHERE tp.id = ?;
      `,
      [createdTaskPackId]
    );

    if (!row) {
      throw new Error("Failed to read created task pack from SQLite.");
    }

    return mapTaskPackRow(row);
  }

  @sqliteOperation
  async createTaskPackWithInitialRevision(
    input: CreateTaskPackWithInitialRevisionInput,
    authorize?: () => void,
  ): Promise<TaskPackRecord> {
    const timestamp = nowIso();
    const content = input.revisionContent;
    const createdTaskPackId = await this.withTransaction(async () => {
      authorize?.();
      await this.run(
        `INSERT INTO task_packs (
          project_id, title, raw_task, task_type, target_tool, generated_prompt,
          generation_mode, generation_model, generation_message,
          generation_used_fallback, generation_duration_ms, generation_recipe,
          lifecycle_state, lifecycle_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?);`,
        [
          input.projectId,
          input.title,
          content.rawTask,
          content.taskType,
          content.targetTool,
          content.generatedPrompt,
          content.generationMode,
          content.generationModel,
          content.generationMessage,
          content.generationUsedFallback ? 1 : 0,
          content.generationDurationMs,
          stringifyJsonValue(input.compatibilityGenerationRecipe),
          timestamp,
          timestamp,
        ],
      );

      const taskPackId = await this.getLastInsertRowId();
      await this.insertTaskPackRevision({
        taskPackId,
        revisionNumber: 1,
        baseRevisionId: null,
        content,
        createdAt: timestamp,
        generatedAt: input.generatedAt,
      });
      const revisionId = await this.getLastInsertRowId();
      await this.run(
        `UPDATE task_packs
         SET current_revision_id = ?
         WHERE id = ? AND current_revision_id IS NULL;`,
        [revisionId, taskPackId],
      );

      const aggregate = await this.getTaskPackAggregate(taskPackId);
      const revision = await this.getCurrentTaskPackRevision(taskPackId);
      if (!aggregate || !revision) {
        throw new Error("Failed to validate the initial Task Pack revision.");
      }
      assertTaskPackRevision(revision, {
        aggregate,
        verifyContentHash: true,
      });
      return taskPackId;
    }, authorize);

    const row = await this.getOne<TaskPackRow>(
      `SELECT tp.*, p.name AS project_name
       FROM task_packs tp
       JOIN projects p ON p.id = tp.project_id
       WHERE tp.id = ?;`,
      [createdTaskPackId],
    );
    if (!row) {
      throw new Error("Failed to read the created Task Pack.");
    }
    return mapTaskPackRow(row);
  }

  @sqliteOperation
  async getTaskPackGitHubCreatedIssueLink(
    taskPackId: number,
  ): Promise<TaskPackGitHubCreatedIssueLinkRecord | null> {
    const row = await this.getOne<{
      task_pack_id: number;
      owner: string;
      repo: string;
      full_name: string;
      issue_number: number;
      issue_title: string;
      issue_url: string;
      issue_state: "open" | "closed";
      labels: string;
      repository_url: string;
      created_at: string;
    }>(
      `SELECT task_pack_id, owner, repo, full_name, issue_number, issue_title,
              issue_url, issue_state, labels, repository_url, created_at
       FROM task_pack_github_created_issue_links
       WHERE task_pack_id = ?;`,
      [taskPackId],
    );
    if (!row) return null;
    const link: TaskPackGitHubCreatedIssueLinkRecord = {
      taskPackId: Number(row.task_pack_id),
      owner: row.owner,
      repo: row.repo,
      fullName: row.full_name,
      issueNumber: Number(row.issue_number),
      issueTitle: row.issue_title,
      issueUrl: row.issue_url,
      issueState: row.issue_state,
      labels: parseJsonValue<unknown>(row.labels, null) as string[],
      repositoryUrl: row.repository_url,
      createdAt: row.created_at,
    };
    assertTaskPackGitHubCreatedIssueLinkInput(link);
    return link;
  }

  @sqliteOperation
  async createTaskPackGitHubCreatedIssueLink(
    input: CreateTaskPackGitHubCreatedIssueLinkInput,
  ): Promise<TaskPackGitHubCreatedIssueLinkRecord> {
    assertTaskPackGitHubCreatedIssueLinkInput(input);
    await this.withTransaction(async () => {
      const taskPack = await this.getOne<{ id: number }>(
        "SELECT id FROM task_packs WHERE id = ?;",
        [input.taskPackId],
      );
      if (!taskPack) {
        throw new TaskPackGitHubCreatedIssueLinkStorageError(
          "TASK_PACK_NOT_FOUND",
        );
      }
      const existing = await this.getOne<{ task_pack_id: number }>(
        "SELECT task_pack_id FROM task_pack_github_created_issue_links WHERE task_pack_id = ?;",
        [input.taskPackId],
      );
      if (existing) {
        throw new TaskPackGitHubCreatedIssueLinkStorageError(
          "TASK_PACK_GITHUB_CREATED_ISSUE_LINK_EXISTS",
        );
      }
      try {
        await this.run(
          `INSERT INTO task_pack_github_created_issue_links (
            task_pack_id, owner, repo, full_name, issue_number, issue_title,
            issue_url, issue_state, labels, repository_url, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          [
            input.taskPackId,
            input.owner,
            input.repo,
            input.fullName,
            input.issueNumber,
            input.issueTitle,
            input.issueUrl,
            input.issueState,
            stringifyJsonValue(input.labels),
            input.repositoryUrl,
            input.createdAt,
          ],
        );
      } catch (error) {
        if (String(error).includes("UNIQUE constraint failed")) {
          throw new TaskPackGitHubCreatedIssueLinkStorageError(
            "TASK_PACK_GITHUB_CREATED_ISSUE_LINK_EXISTS",
          );
        }
        throw error;
      }
    });
    const created = await this.getTaskPackGitHubCreatedIssueLink(input.taskPackId);
    if (!created) {
      throw new Error("Failed to read created Task Pack GitHub issue linkage.");
    }
    return created;
  }


  @sqliteOperation
  async updateTaskPackGenerationRecipe(
    taskPackId: number,
    generationRecipe: unknown | null
  ): Promise<TaskPackRecord | null> {
    const timestamp = nowIso();

    await this.run(
      `
      UPDATE task_packs
      SET generation_recipe = ?, updated_at = ?
      WHERE id = ?;
      `,
      [stringifyJsonValue(generationRecipe ?? null), timestamp, taskPackId],
      false
    );

    this.persist();

    return this.getTaskPackById(taskPackId);
  }


  @sqliteOperation
  async updateTaskPackContent(
    taskPackId: number,
    input: UpdateTaskPackContentInput
  ): Promise<TaskPackRecord | null> {
    const current = await this.getTaskPackById(taskPackId);

    if (!current) {
      return null;
    }

    const timestamp = nowIso();
    const rawTask = input.rawTask ?? current.rawTask;
    const generatedPrompt = input.generatedPrompt ?? current.generatedPrompt;

    await this.run(
      `
      UPDATE task_packs
      SET raw_task = ?, generated_prompt = ?, updated_at = ?
      WHERE id = ?;
      `,
      [rawTask, generatedPrompt, timestamp, taskPackId],
      false
    );

    this.persist();

    return this.getTaskPackById(taskPackId);
  }

  @sqliteOperation
  async listTaskPackCurrentWorkflowSnapshots(): Promise<TaskPackCurrentWorkflowSnapshot[]> {
    const rows = await this.getAll<Record<string, unknown>>(TASK_PACK_CURRENT_WORKFLOW_SQL);
    return mapTaskPackCurrentWorkflowRows(rows);
  }

  @sqliteOperation
  async getTaskPackAggregate(taskPackId: number): Promise<TaskPackAggregateRecord | null> {
    const row = await this.getOne<TaskPackAggregatePersistenceRow>(
      `SELECT id, project_id, title, lifecycle_state, archived_from_state,
              current_revision_id, accepted_revision_id, lifecycle_version,
              created_at, updated_at, completed_at, archived_at
       FROM task_packs
       WHERE id = ? AND current_revision_id IS NOT NULL;`,
      [taskPackId],
    );
    return row ? mapTaskPackAggregatePersistenceRow(row) : null;
  }

  @sqliteOperation
  async getCurrentTaskPackRevision(taskPackId: number): Promise<TaskPackRevisionRecord | null> {
    const row = await this.getOne<TaskPackRevisionPersistenceRow>(
      `SELECT r.*
       FROM task_packs tp
       JOIN task_pack_revisions r ON r.id = tp.current_revision_id
       WHERE tp.id = ? AND r.task_pack_id = tp.id;`,
      [taskPackId],
    );
    return row ? mapTaskPackRevisionPersistenceRow(row) : null;
  }

  @sqliteOperation
  async getTaskPackRevisionById(
    taskPackId: number,
    revisionId: number,
  ): Promise<TaskPackRevisionRecord | null> {
    const row = await this.getOne<TaskPackRevisionPersistenceRow>(
      `SELECT * FROM task_pack_revisions WHERE task_pack_id = ? AND id = ?;`,
      [taskPackId, revisionId],
    );
    return row ? mapTaskPackRevisionPersistenceRow(row) : null;
  }

  @sqliteOperation
  async listTaskPackRevisions(taskPackId: number): Promise<TaskPackRevisionRecord[]> {
    const rows = await this.getAll<TaskPackRevisionPersistenceRow>(
      `SELECT * FROM task_pack_revisions
       WHERE task_pack_id = ?
       ORDER BY revision_number ASC;`,
      [taskPackId],
    );
    return rows.map(mapTaskPackRevisionPersistenceRow);
  }

  @sqliteOperation
  async getTaskPackRevisionHistorySnapshot(taskPackId: number): Promise<TaskPackRevisionHistorySnapshot | null> {
    // One statement reads all history coherently, without write locks or sql.js persist.
    const rows = await this.getAll<Record<string, unknown>>(taskPackRevisionHistorySql("?"), [taskPackId]);
    return mapTaskPackRevisionHistoryRows(taskPackId, rows);
  }

  @sqliteOperation
  async appendTaskPackRevision(
    input: AppendTaskPackRevisionInput,
  ): Promise<TaskPackRevisionRecord> {
    return this.withTransaction(async () => {
      const aggregate = await this.getTaskPackAggregate(input.taskPackId);
      if (!aggregate) {
        throw new TaskPackRevisionAppendStorageError(
          "TASK_PACK_NOT_FOUND",
          input.taskPackId,
        );
      }
      if (aggregate.lifecycle.state !== "active") {
        throw new TaskPackRevisionAppendStorageError(
          "TASK_PACK_NOT_ACTIVE",
          input.taskPackId,
        );
      }
      if (aggregate.currentRevisionId !== input.baseRevisionId) {
        throw new TaskPackRevisionAppendStorageError(
          "TASK_PACK_REVISION_CONFLICT",
          input.taskPackId,
          input.baseRevisionId,
          aggregate.currentRevisionId,
        );
      }
      const base = await this.getTaskPackRevisionById(input.taskPackId, input.baseRevisionId);
      if (!base) {
        throw new TaskPackRevisionAppendStorageError(
          "TASK_PACK_BASE_REVISION_INVALID",
          input.taskPackId,
          input.baseRevisionId,
          aggregate.currentRevisionId,
        );
      }

      const content = revisionContentFromAppendInput(input);
      const nextRevisionRow = await this.getOne<{ revision_number: number }>(
        `SELECT COALESCE(MAX(revision_number), 0) + 1 AS revision_number
         FROM task_pack_revisions WHERE task_pack_id = ?;`,
        [input.taskPackId],
      );
      const nextRevisionNumber = Number(nextRevisionRow?.revision_number ?? 0);
      await this.insertTaskPackRevision({
        taskPackId: input.taskPackId,
        revisionNumber: nextRevisionNumber,
        baseRevisionId: input.baseRevisionId,
        content,
        createdAt: input.createdAt,
        generatedAt: input.generatedAt,
      });
      const revisionId = await this.getLastInsertRowId();
      const revision = await this.getTaskPackRevisionById(input.taskPackId, revisionId);
      if (!revision) throw new Error("Failed to read appended Task Pack revision.");
      assertTaskPackRevision(revision, { aggregate, baseRevision: base });

      await this.run(
        `UPDATE task_packs
         SET current_revision_id = ?, lifecycle_version = lifecycle_version + 1,
             raw_task = ?, task_type = ?, target_tool = ?, generated_prompt = ?,
             generation_mode = ?, generation_model = ?, generation_message = ?,
             generation_used_fallback = ?, generation_duration_ms = ?,
             generation_recipe = ?, updated_at = ?
         WHERE id = ? AND current_revision_id = ?;`,
        [
          revision.id,
          content.rawTask,
          content.taskType,
          content.targetTool,
          content.generatedPrompt,
          content.generationMode,
          content.generationModel,
          content.generationMessage,
          content.generationUsedFallback ? 1 : 0,
          content.generationDurationMs,
          content.generationRecipe === null ? null : stringifyJsonValue(content.generationRecipe),
          input.createdAt,
          input.taskPackId,
          input.baseRevisionId,
        ],
      );
      const changed = await this.getOne<{ changed: number }>(
        "SELECT changes() AS changed;",
      );
      if (Number(changed?.changed ?? 0) !== 1) {
        throw new TaskPackCurrentStateStorageError();
      }
      return revision;
    });
  }

  @sqliteOperation
  async transitionTaskPackAggregateLifecycle(
    input: TransitionTaskPackAggregateLifecycleInput,
  ): Promise<TransitionTaskPackAggregateLifecycleResult> {
    try {
      assertTaskPackLifecycleTransitionInput(input);
      return await this.withTransaction(async () => {
        // Do not filter out broken current pointers and mistake them for missing rows.
        const row = await this.getOne<TaskPackAggregatePersistenceRow>(
          "SELECT * FROM task_packs WHERE id = ?;", [input.taskPackId],
        );
        if (!row) throw new TaskPackLifecycleStorageError("TASK_PACK_LIFECYCLE_NOT_FOUND", input.taskPackId);
        if (row.lifecycle_state !== "archived" && row.archived_from_state !== null) {
          throw new TaskPackLifecycleStorageError("TASK_PACK_LIFECYCLE_STATE_INVALID", input.taskPackId);
        }
        const current = mapTaskPackAggregatePersistenceRow(row);
        const expected = prepareTaskPackAggregateLifecycleTransition(current, input);
        const { aggregate: next, event } = expected;
        await this.run(
          `UPDATE task_packs
           SET lifecycle_state = ?, archived_from_state = ?,
               lifecycle_version = lifecycle_version + 1, updated_at = ?,
               completed_at = ?, archived_at = ?
           WHERE id = ? AND lifecycle_version = ?;`,
          [next.lifecycle.state, next.lifecycle.archivedFromState, next.updatedAt,
            next.completedAt, next.archivedAt, current.id, input.expectedLifecycleVersion],
        );
        const changed = await this.getOne<{ changed: number }>("SELECT changes() AS changed;");
        if (changed?.changed !== 1) {
          const actual = await this.getOne<{ lifecycle_version: number }>(
            "SELECT lifecycle_version FROM task_packs WHERE id = ?;", [current.id],
          );
          throw new TaskPackLifecycleStorageError("TASK_PACK_LIFECYCLE_CONFLICT", current.id,
            input.expectedLifecycleVersion,
            actual && Number.isSafeInteger(actual.lifecycle_version) && actual.lifecycle_version > 0
              ? actual.lifecycle_version : undefined);
        }
        try {
          await this.run(
            `INSERT INTO task_pack_lifecycle_events (
              id, task_pack_id, revision_id, event_type, from_state, to_state,
              source, actor_id, created_at, metadata
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            [event.id, event.taskPackId, event.revisionId, event.eventType, event.fromState, event.toState,
              event.source, event.actorId, event.createdAt,
              event.metadata === null ? null : stringifyJsonValue(event.metadata)],
          );
        } catch (error) {
          if (error instanceof Error && error.message === "UNIQUE constraint failed: task_pack_lifecycle_events.id") {
            throw new TaskPackLifecycleStorageError("TASK_PACK_LIFECYCLE_EVENT_EXISTS", current.id);
          }
          throw error;
        }
        const finalRow = await this.getOne<TaskPackAggregatePersistenceRow>(
          "SELECT * FROM task_packs WHERE id = ?;", [current.id],
        );
        const eventRow = await this.getOne<TaskPackLifecycleEventPersistenceRow>(
          "SELECT * FROM task_pack_lifecycle_events WHERE id = ?;", [event.id],
        );
        if (!finalRow || !eventRow || finalRow.archived_from_state !== next.lifecycle.archivedFromState) {
          throw new TaskPackLifecycleStorageError("TASK_PACK_LIFECYCLE_STATE_INVALID", current.id);
        }
        return validateTaskPackAggregateLifecycleTransitionResult(current, expected,
          mapTaskPackAggregatePersistenceRow(finalRow), mapTaskPackLifecycleEventPersistenceRow(eventRow));
      });
    } catch (error) {
      throw taskPackLifecycleStorageError(error, input?.taskPackId);
    }
  }

  @sqliteOperation
  async appendTaskPackAggregateLifecycleEvent(
    event: TaskPackAggregateLifecycleEventRecord,
  ): Promise<void> {
    const aggregate = await this.getTaskPackAggregate(event.taskPackId);
    if (!aggregate) throw new Error("Task Pack aggregate not found.");
    const revision =
      event.revisionId === null
        ? undefined
        : (await this.getTaskPackRevisionById(event.taskPackId, event.revisionId)) ?? undefined;
    if (event.revisionId !== null && revision === undefined) {
      throw new Error("Task Pack lifecycle event revision ownership is invalid.");
    }
    assertTaskPackAggregateLifecycleEvent(event, { aggregate, revision });
    await this.run(
      `INSERT INTO task_pack_lifecycle_events (
        id, task_pack_id, revision_id, event_type, from_state, to_state,
        source, actor_id, created_at, metadata
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        event.id,
        event.taskPackId,
        event.revisionId,
        event.eventType,
        event.fromState,
        event.toState,
        event.source,
        event.actorId,
        event.createdAt,
        event.metadata === null ? null : stringifyJsonValue(event.metadata),
      ],
      true,
    );
  }

  @sqliteOperation
  async listTaskPackAggregateLifecycleEvents(
    taskPackId: number,
  ): Promise<TaskPackAggregateLifecycleEventRecord[]> {
    const rows = await this.getAll<TaskPackLifecycleEventPersistenceRow>(
      `SELECT * FROM task_pack_lifecycle_events
       WHERE task_pack_id = ?
       ORDER BY created_at ASC, id ASC;`,
      [taskPackId],
    );
    return rows.map(mapTaskPackLifecycleEventPersistenceRow);
  }

  @sqliteOperation
  async transitionTaskPackRevisionReview(
    input: TransitionTaskPackRevisionReviewInput,
  ): Promise<TransitionTaskPackRevisionReviewResult> {
    try {
      assertTaskPackReviewTransitionInput(input);
      return await this.withTransaction(async () => {
        const evidence = { taskPackId: input.taskPackId, revisionId: input.revisionId };
        const row = await this.getOne<TaskPackAggregatePersistenceRow>(
          "SELECT * FROM task_packs WHERE id = ?;", [input.taskPackId]);
        if (!row) throw new TaskPackReviewStorageError("TASK_PACK_REVIEW_NOT_FOUND", evidence);
        if (row.lifecycle_state !== "archived" && row.archived_from_state !== null) {
          throw new TaskPackReviewStorageError("TASK_PACK_REVIEW_STATE_INVALID", evidence);
        }
        const aggregate = mapTaskPackAggregatePersistenceRow(row);
        assertTaskPackReviewLifecycleVersion(aggregate, input);
        const revisionRow = await this.getOne<TaskPackRevisionPersistenceRow>(
          "SELECT * FROM task_pack_revisions WHERE task_pack_id = ? AND id = ?;", [input.taskPackId, input.revisionId]);
        if (!revisionRow) throw new TaskPackReviewStorageError("TASK_PACK_REVIEW_REVISION_NOT_FOUND", evidence);
        const revision = mapTaskPackRevisionPersistenceRow(revisionRow);
        const historySql = `SELECT * FROM task_pack_revision_review_events
          WHERE task_pack_id = ? AND revision_id = ? ORDER BY created_at ASC, id ASC;`;
        const history = (await this.getAll<TaskPackReviewEventPersistenceRow>(historySql,
          [input.taskPackId, input.revisionId])).map(mapTaskPackReviewEventPersistenceRow);
        const expected = prepareTaskPackRevisionReviewTransition(aggregate, revision, history, input);
        const { event } = expected;
        const tail = history.at(-1);
        if (tail) {
          const ordering = await this.getOne<{ append_order: number; id_after: number }>(
            `SELECT (created_at < ? OR (created_at = ? AND id < ?)) AS append_order,
                    id < ? AS id_after
             FROM task_pack_revision_review_events WHERE id = ?;`,
            [event.createdAt, event.createdAt, event.id, event.id, tail.id]);
          assertTaskPackReviewAppendOrder(expected, tail, ordering);
        }
        if (input.transition.type === "accept") {
          await this.run(`UPDATE task_packs SET accepted_revision_id = ?,
            lifecycle_version = lifecycle_version + 1, updated_at = ?
            WHERE id = ? AND lifecycle_version = ?;`,
          [revision.id, event.createdAt, aggregate.id, input.expectedLifecycleVersion]);
          const changed = await this.getOne<{ changed: number }>("SELECT changes() AS changed;");
          if (changed?.changed !== 1) {
            const actual = await this.getOne<{ lifecycle_version: number }>(
              "SELECT lifecycle_version FROM task_packs WHERE id = ?;", [aggregate.id]);
            throw new TaskPackReviewStorageError("TASK_PACK_REVIEW_CONFLICT", { ...evidence,
              expectedLifecycleVersion: input.expectedLifecycleVersion,
              actualLifecycleVersion: actual && Number.isSafeInteger(actual.lifecycle_version) && actual.lifecycle_version > 0
                ? actual.lifecycle_version : undefined });
          }
        }
        try {
          await this.run(`INSERT INTO task_pack_revision_review_events (
            id, task_pack_id, revision_id, event_type, from_state, to_state, source, actor_id, created_at, metadata
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          [event.id, event.taskPackId, event.revisionId, event.eventType, event.fromState, event.toState,
            event.source, event.actorId, event.createdAt, event.metadata === null ? null : stringifyJsonValue(event.metadata)]);
        } catch (error) {
          if (error instanceof Error && error.message === "UNIQUE constraint failed: task_pack_revision_review_events.id") {
            throw new TaskPackReviewStorageError("TASK_PACK_REVIEW_EVENT_EXISTS", evidence);
          }
          throw error;
        }
        const finalAggregate = await this.getOne<TaskPackAggregatePersistenceRow>(
          "SELECT * FROM task_packs WHERE id = ?;", [aggregate.id]);
        const finalRevision = await this.getOne<TaskPackRevisionPersistenceRow>(
          "SELECT * FROM task_pack_revisions WHERE task_pack_id = ? AND id = ?;", [aggregate.id, revision.id]);
        const finalHistory = await this.getAll<TaskPackReviewEventPersistenceRow>(historySql, [aggregate.id, revision.id]);
        if (!finalAggregate || !finalRevision || finalAggregate.archived_from_state !== aggregate.lifecycle.archivedFromState) {
          throw new TaskPackReviewStorageError("TASK_PACK_REVIEW_STATE_INVALID", evidence);
        }
        return validateTaskPackRevisionReviewTransitionResult(expected, history,
          mapTaskPackAggregatePersistenceRow(finalAggregate), mapTaskPackRevisionPersistenceRow(finalRevision),
          finalHistory.map(mapTaskPackReviewEventPersistenceRow));
      });
    } catch (error) { throw taskPackReviewStorageError(error); }
  }

  @sqliteOperation
  async appendTaskPackRevisionReviewEvent(
    event: TaskPackRevisionReviewEventRecord,
  ): Promise<void> {
    const aggregate = await this.getTaskPackAggregate(event.taskPackId);
    const revision = await this.getTaskPackRevisionById(event.taskPackId, event.revisionId);
    if (!aggregate || !revision) throw new Error("Task Pack revision ownership is invalid.");
    assertTaskPackRevisionReviewEvent(event, { aggregate, revision });
    await this.run(
      `INSERT INTO task_pack_revision_review_events (
        id, task_pack_id, revision_id, event_type, from_state, to_state,
        source, actor_id, created_at, metadata
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        event.id,
        event.taskPackId,
        event.revisionId,
        event.eventType,
        event.fromState,
        event.toState,
        event.source,
        event.actorId,
        event.createdAt,
        event.metadata === null ? null : stringifyJsonValue(event.metadata),
      ],
      true,
    );
  }

  @sqliteOperation
  async listTaskPackRevisionReviewEvents(
    taskPackId: number,
    revisionId?: number,
  ): Promise<TaskPackRevisionReviewEventRecord[]> {
    const rows = await this.getAll<TaskPackReviewEventPersistenceRow>(
      revisionId === undefined
        ? `SELECT * FROM task_pack_revision_review_events
           WHERE task_pack_id = ? ORDER BY created_at ASC, id ASC;`
        : `SELECT * FROM task_pack_revision_review_events
           WHERE task_pack_id = ? AND revision_id = ? ORDER BY created_at ASC, id ASC;`,
      revisionId === undefined ? [taskPackId] : [taskPackId, revisionId],
    );
    return rows.map(mapTaskPackReviewEventPersistenceRow);
  }

  @sqliteOperation
  async listProjectMemories(projectId: number): Promise<ProjectMemoryRecord[]> {
    const rows = await this.getAll<ProjectMemoryRow>(
      `
      SELECT *
      FROM project_memories
      WHERE project_id = ?
      ORDER BY is_enabled DESC, updated_at DESC, id DESC;
      `,
      [projectId]
    );

    return rows.map(mapProjectMemoryRow);
  }

  @sqliteOperation
  async createProjectMemory(input: CreateProjectMemoryInput): Promise<ProjectMemoryRecord> {
    const timestamp = nowIso();

    await this.run(
      `
      INSERT INTO project_memories (
        project_id,
        title,
        content,
        category,
        is_enabled,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?);
      `,
      [
        input.projectId,
        input.title,
        input.content,
        input.category,
        input.isEnabled === false ? 0 : 1,
        timestamp,
        timestamp
      ],
      false
    );

    const memoryId = await this.getLastInsertRowId();
    this.persist();

    const row = await this.getOne<ProjectMemoryRow>(
      `
      SELECT *
      FROM project_memories
      WHERE id = ? AND project_id = ?;
      `,
      [memoryId, input.projectId]
    );

    if (!row) {
      throw new Error("Failed to read created project memory from SQLite.");
    }

    return mapProjectMemoryRow(row);
  }

  @sqliteOperation
  async updateProjectMemory(
    projectId: number,
    memoryId: number,
    input: UpdateProjectMemoryInput
  ): Promise<ProjectMemoryRecord | null> {
    const existing = await this.getOne<ProjectMemoryRow>(
      `
      SELECT *
      FROM project_memories
      WHERE id = ? AND project_id = ?;
      `,
      [memoryId, projectId]
    );

    if (!existing) {
      return null;
    }

    await this.run(
      `
      UPDATE project_memories
      SET
        title = ?,
        content = ?,
        category = ?,
        is_enabled = ?,
        updated_at = ?
      WHERE id = ? AND project_id = ?;
      `,
      [
        input.title ?? existing.title,
        input.content ?? existing.content,
        input.category ?? existing.category,
        typeof input.isEnabled === "boolean"
          ? input.isEnabled ? 1 : 0
          : existing.is_enabled ? 1 : 0,
        nowIso(),
        memoryId,
        projectId
      ],
      true
    );

    const updated = await this.getOne<ProjectMemoryRow>(
      `
      SELECT *
      FROM project_memories
      WHERE id = ? AND project_id = ?;
      `,
      [memoryId, projectId]
    );

    return updated ? mapProjectMemoryRow(updated) : null;
  }

  @sqliteOperation
  async deleteProjectMemory(projectId: number, memoryId: number): Promise<boolean> {
    const existing = await this.getOne<{ id: number }>(
      `
      SELECT id
      FROM project_memories
      WHERE id = ? AND project_id = ?;
      `,
      [memoryId, projectId]
    );

    if (!existing) {
      return false;
    }

    await this.run(
      `
      DELETE FROM project_memories
      WHERE id = ? AND project_id = ?;
      `,
      [memoryId, projectId],
      true
    );

    return true;
  }

  async getSettingValue<T>(key: string, fallback: T): Promise<T> {
    return runSqliteOperation(this, async () => {
      const row = await this.getOne<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = ?;",
        [key],
      );
      return row ? parseJsonValue(row.value, fallback) : fallback;
    });
  }

  @sqliteOperation
  async setSettingValue(key: string, value: unknown): Promise<void> {
    return this.writeSettingValue(key, value, true);
  }

  @sqliteOperation
  async saveDesktopGitHubRepositoryLink(key: string, value: unknown, assertCurrent: () => Promise<void>): Promise<void> {
    await this.withTransaction(async () => {
      await assertCurrent();
      await this.writeSettingValue(key, value, false);
      await assertCurrent();
    });
  }

  @sqliteOperation
  async retireLegacyGitHubCredential(): Promise<void> {
    const keys = ["github_access_token", "github_user_login", "github_user_avatar_url", "github_user_html_url",
      "github_token_scope", "github_connected_at", "github_last_checked_at"];
    const where = `WHERE key IN (${keys.map(() => "?").join(", ")})`;
    if (await this.getOne(`SELECT 1 FROM app_settings ${where} LIMIT 1;`, keys)) {
      const db = await this.getDatabase();
      const previous = Number(db.exec("PRAGMA secure_delete;")[0]?.values[0]?.[0]);
      db.run("PRAGMA secure_delete = ON;");
      try { await this.run(`DELETE FROM app_settings ${where};`, keys, true); }
      finally { db.run(`PRAGMA secure_delete = ${previous === 1 ? "ON" : previous === 2 ? "FAST" : "OFF"};`); }
    }
  }

  private async writeSettingValue(key: string, value: unknown, persist: boolean): Promise<void> {
    await this.run(
      `
      INSERT INTO app_settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key)
      DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at;
      `,
      [key, stringifyJsonValue(value), nowIso()],
      persist
    );
  }


  @sqliteOperation
  async readRulesAndTemplatesCatalog(): Promise<RulesAndTemplatesStore> {
    await this.ensureSchema();

    const rows = await this.getAll<RulesCatalogRow>(`
      SELECT id, kind, payload, created_at, updated_at
      FROM rules_templates_catalog_items
      ORDER BY kind ASC, updated_at DESC, id ASC;
    `);

    const store: RulesAndTemplatesStore = {
      ...EMPTY_RULES_AND_TEMPLATES_STORE,
      templates: [],
      ruleItems: [],
      ruleProfiles: [],
      acceptanceCriteriaPresets: []
    };

    for (const row of rows) {
      const payload = parseJsonValue<Record<string, unknown> | null>(row.payload, null);

      if (!payload || typeof payload.id !== "string") {
        continue;
      }

      if (row.kind === "template") {
        store.templates.push(payload as unknown as RulesAndTemplatesStore["templates"][number]);
      }

      if (row.kind === "rule_item") {
        store.ruleItems.push(payload as unknown as RulesAndTemplatesStore["ruleItems"][number]);
      }

      if (row.kind === "rule_profile") {
        store.ruleProfiles.push(payload as unknown as RulesAndTemplatesStore["ruleProfiles"][number]);
      }

      if (row.kind === "acceptance_criteria_preset") {
        store.acceptanceCriteriaPresets.push(
          payload as unknown as RulesAndTemplatesStore["acceptanceCriteriaPresets"][number]
        );
      }
    }

    return store;
  }

  @sqliteOperation
  async writeRulesAndTemplatesCatalog(store: RulesAndTemplatesStore): Promise<void> {
    await this.ensureSchema();
    await this.withTransaction(() => this.replaceRulesAndTemplatesCatalog(store));
  }

  private async replaceRulesAndTemplatesCatalog(store: RulesAndTemplatesStore): Promise<void> {
    await this.run("DELETE FROM rules_templates_catalog_items;", [], false);

    const writeItem = async (
      kind: RulesCatalogKind,
      item: { id: string; createdAt?: string; updatedAt?: string }
    ) => {
      const timestamp = nowIso();

      await this.run(
        `
        INSERT INTO rules_templates_catalog_items (
          id,
          kind,
          payload,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?);
        `,
        [
          item.id,
          kind,
          stringifyJsonValue(item),
          item.createdAt ?? timestamp,
          item.updatedAt ?? item.createdAt ?? timestamp
        ],
        false
      );
    };

    for (const template of store.templates) {
      await writeItem("template", template);
    }

    for (const ruleItem of store.ruleItems) {
      await writeItem("rule_item", ruleItem);
    }

    for (const ruleProfile of store.ruleProfiles) {
      await writeItem("rule_profile", ruleProfile);
    }

    for (const preset of store.acceptanceCriteriaPresets) {
      await writeItem("acceptance_criteria_preset", preset);
    }

    await this.setStorageMetadata("rules_templates_catalog_source", "sqlite");
    await this.setStorageMetadata("rules_templates_catalog_updated_at", nowIso());
  }

  @sqliteOperation
  async importRulesAndTemplatesCatalog(
    store: RulesAndTemplatesStore
  ): Promise<{ imported: boolean; count: number }> {
    await this.ensureSchema();

    const existing = await this.getRulesAndTemplatesCatalogStats();

    if (existing.total > 0 || !storeHasRulesCatalogData(store)) {
      return {
        imported: false,
        count: existing.total
      };
    }

    await this.withTransaction(async () => {
      await this.replaceRulesAndTemplatesCatalog(store);
      await this.setStorageMetadata("rules_templates_imported_from", "json");
      await this.setStorageMetadata("rules_templates_imported_at", nowIso());
    });

    return {
      imported: true,
      count: countRulesCatalog(store).total
    };
  }

  @sqliteOperation
  async getRulesAndTemplatesCatalogStats(): Promise<RulesAndTemplatesCatalogStats> {
    await this.ensureSchema();

    const rows = await this.getAll<{ kind: RulesCatalogKind; count: number }>(`
      SELECT kind, COUNT(*) AS count
      FROM rules_templates_catalog_items
      GROUP BY kind;
    `);
    const imported = await this.getOne<{ value: string }>(
      "SELECT value FROM app_storage_metadata WHERE key = ?;",
      ["rules_templates_imported_from"]
    );
    const counts: Record<RulesCatalogKind, number> = {
      template: 0,
      rule_item: 0,
      rule_profile: 0,
      acceptance_criteria_preset: 0
    };

    for (const row of rows) {
      counts[row.kind] = Number(row.count) || 0;
    }

    const templates = counts.template;
    const ruleItems = counts.rule_item;
    const ruleProfiles = counts.rule_profile;
    const acceptanceCriteriaPresets = counts.acceptance_criteria_preset;

    return {
      source: "sqlite",
      importedFromJson: Boolean(imported),
      templates,
      ruleItems,
      ruleProfiles,
      acceptanceCriteriaPresets,
      total: templates + ruleItems + ruleProfiles + acceptanceCriteriaPresets
    };
  }


  @sqliteOperation
  async getSchemaInfo(): Promise<StorageSchemaInfo> {
    await this.ensureSchema();

    const appliedRows = await this.getAll<{
      id: string;
      version: number;
      name: string;
      description: string | null;
      checksum: string;
      applied_at: string;
    }>(`
      SELECT id, version, name, description, checksum, applied_at
      FROM schema_migrations
      ORDER BY version ASC, applied_at ASC;
    `);

    const appliedIds = new Set(appliedRows.map((row) => row.id));
    const pendingMigrations = SQLITE_MIGRATIONS
      .filter((migration) => !appliedIds.has(migration.id))
      .map((migration) => ({
        id: migration.id,
        version: migration.version,
        name: migration.name,
        description: migration.description
      }));
    const currentVersion = appliedRows.reduce(
      (maxVersion, row) => Math.max(maxVersion, Number(row.version) || 0),
      0
    );

    return {
      currentVersion,
      latestVersion: SQLITE_SCHEMA_VERSION,
      status: pendingMigrations.length > 0 ? "needs_migration" : "ready",
      pendingCount: pendingMigrations.length,
      appliedMigrations: appliedRows.map((row) => ({
        id: row.id,
        version: Number(row.version) || 0,
        name: row.name,
        description: row.description,
        checksum: row.checksum,
        appliedAt: row.applied_at
      })),
      pendingMigrations
    };
  }

  private async runMigrations() {
    const appliedRows = await this.getAll<{ id: string }>(
      "SELECT id FROM schema_migrations;"
    );
    const appliedIds = new Set(appliedRows.map((row) => row.id));

    for (const migration of SQLITE_MIGRATIONS) {
      if (appliedIds.has(migration.id)) {
        continue;
      }

      const appliedAt = nowIso();
      const db = await this.getDatabase();

      applySqliteMigrationTransaction(
        db,
        migration,
        appliedAt,
        this.options.migrationTransactionHooks,
      );

    }

    await this.setStorageMetadata("schema_version", SQLITE_SCHEMA_VERSION);
    await this.setStorageMetadata("schema_latest_version", SQLITE_SCHEMA_VERSION);
    await this.setStorageMetadata("schema_checked_at", nowIso());
    await this.setStorageMetadata("storage_mode", "sqlite-first");

  }

  private async setStorageMetadata(key: string, value: unknown) {
    await this.run(
      `
      INSERT INTO app_storage_metadata (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key)
      DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at;
      `,
      [key, stringifyJsonValue(value), nowIso()],
      false
    );
  }

  private async getDatabase() {
    if (this.poisoned) throw new SqliteStorageError("SQLITE_RESTART_REQUIRED");
    if (this.db) {
      try {
        if (!this.writer) throw new SqliteStorageError("SQLITE_RESTART_REQUIRED");
        this.writer.assertLease();
        return this.db;
      } catch (error) {
        this.poisoned = true;
        throw error;
      }
    }

    try {
      this.writer = await SqliteWriter.open(this.databasePath);
      this.localProfileIdentity = this.writer.profileIdentity(this.options.localProfile === true);
      const sqlJsDistPath = getSqlJsDistPath();

      this.sqlJs = await initSqlJs({
        locateFile: (file: string) => path.join(sqlJsDistPath, file)
      });
      const bytes = this.writer.load();
      if (bytes !== null) this.validateImage(bytes, true);
      const db = new this.sqlJs.Database(bytes);
      try {
        if (bytes !== null && !this.options.desktopProfile && !this.options.localProfile &&
            db.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'app_storage_metadata'").length &&
            db.exec("SELECT 1 FROM app_storage_metadata WHERE key IN (?, ?)", [desktopOwnedMetadataKey, localProfileMetadataKey]).length) {
          throw new SqliteStorageError("SQLITE_PROFILE_MISMATCH");
        }
        if (bytes !== null && this.localProfileIdentity) {
          const profileValue = JSON.stringify(this.localProfileIdentity);
          try {
            const statement = db.prepare("SELECT value FROM app_storage_metadata WHERE key = ?");
            try {
              statement.bind([localProfileMetadataKey]);
              if (!statement.step() || statement.get()[0] !== profileValue) throw new Error();
            } finally { statement.free(); }
          } catch { throw new SqliteStorageError("SQLITE_PROFILE_MISMATCH"); }
        }
        this.writer.recover(this.options.publicationHook);
        db.run("PRAGMA foreign_keys = ON;");
      } catch (error) {
        db.close();
        throw error;
      }
      this.loadedPersistedDatabase = bytes !== null;
      this.db = db;
      return db;
    } catch (error) {
      this.poisoned = true;
      throw error;
    }
  }

  private ensureTaskPackLifecycleMigrationPreflight(db: Database): void {
    if (
      this.lifecycleMigrationPreflightComplete ||
      !this.loadedPersistedDatabase ||
      this.isMigrationApplied(db, TASK_PACK_LIFECYCLE_MIGRATION_ID)
    ) {
      this.lifecycleMigrationPreflightComplete = true;
      return;
    }

    const createBackup =
      this.options.createPreMigrationBackup ?? createSqlitePreMigrationBackup;
    if (!this.writer) throw new SqliteStorageError("SQLITE_RESTART_REQUIRED");
    this.writer.assertPrimary();
    createBackup({
      databasePath: this.writer.primary,
      migrationId: TASK_PACK_LIFECYCLE_MIGRATION_ID,
      backupDirectory: this.options.migrationBackupDirectory,
    });
    this.writer.assertPrimary();
    this.lifecycleMigrationPreflightComplete = true;
  }

  private isMigrationApplied(db: Database, migrationId: string): boolean {
    const ledger = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations' LIMIT 1;",
    );
    try {
      if (!ledger.step()) {
        return false;
      }
    } finally {
      ledger.free();
    }

    const migration = db.prepare(
      "SELECT 1 FROM schema_migrations WHERE id = ? LIMIT 1;",
    );
    try {
      migration.bind([migrationId]);
      return migration.step();
    } finally {
      migration.free();
    }
  }

  private async getAll<T extends Record<string, unknown>>(
    sql: string,
    params: BindValue[] = []
  ): Promise<T[]> {
    const db = await this.getDatabase();
    const statement = db.prepare(sql);

    try {
      statement.bind(params);

      const rows: T[] = [];

      while (statement.step()) {
        rows.push(statement.getAsObject() as T);
      }

      return rows;
    } finally {
      statement.free();
    }
  }

  private async getOne<T extends Record<string, unknown>>(
    sql: string,
    params: BindValue[] = []
  ): Promise<T | null> {
    const rows = await this.getAll<T>(sql, params);
    return rows[0] ?? null;
  }

  private async run(sql: string, params: BindValue[] = [], shouldPersist = false) {
    const db = await this.getDatabase();
    db.run(sql, params);

    if (shouldPersist) {
      this.persist();
    }
  }

  private async getLastInsertRowId() {
    const row = await this.getOne<{ id: number }>("SELECT last_insert_rowid() AS id;");
    return Number(row?.id ?? 0);
  }

  private async insertTaskPackRevision(input: {
    taskPackId: number;
    revisionNumber: number;
    baseRevisionId: number | null;
    content: TaskPackRevisionContent;
    createdAt: string;
    generatedAt: string | null;
  }): Promise<void> {
    const contentHash = computeTaskPackRevisionContentHash(input.content);
    await this.run(
      `INSERT INTO task_pack_revisions (
        task_pack_id, revision_number, base_revision_id, source_kind,
        raw_task, task_type, target_tool, generated_prompt,
        generation_mode, generation_model, generation_message,
        generation_used_fallback, generation_duration_ms, generation_recipe,
        diagnostics, grounded_context_snapshot, freshness_basis,
        content_hash, created_at, generated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        input.taskPackId,
        input.revisionNumber,
        input.baseRevisionId,
        input.content.sourceKind,
        input.content.rawTask,
        input.content.taskType,
        input.content.targetTool,
        input.content.generatedPrompt,
        input.content.generationMode,
        input.content.generationModel,
        input.content.generationMessage,
        input.content.generationUsedFallback ? 1 : 0,
        input.content.generationDurationMs,
        input.content.generationRecipe === null
          ? null
          : stringifyJsonValue(input.content.generationRecipe),
        input.content.diagnostics === null
          ? null
          : stringifyJsonValue(input.content.diagnostics),
        input.content.groundedContextSnapshot === null
          ? null
          : stringifyJsonValue(input.content.groundedContextSnapshot),
        input.content.freshnessBasis === null
          ? null
          : stringifyJsonValue(input.content.freshnessBasis),
        contentHash,
        input.createdAt,
        input.generatedAt,
      ],
    );
  }

  private async withTransaction<T>(work: () => Promise<T>, beforeCommit?: () => void): Promise<T> {
    const db = await this.getDatabase();
    db.run("BEGIN IMMEDIATE;");
    let result: T;
    try {
      result = await work();
      // The guard and COMMIT run in the same turn, before publishing the image.
      beforeCommit?.();
      db.run("COMMIT;");
    } catch (error) {
      try {
        db.run("ROLLBACK;");
      } catch {
        this.poisoned = true;
      }
      throw error;
    }
    this.persist();
    return result;
  }

  private insertDefaultSetting(key: string, value: unknown) {
    if (!this.db) {
      throw new Error("SQLite database is not initialized.");
    }

    this.db.run(
      `
      INSERT OR IGNORE INTO app_settings (key, value, updated_at)
      VALUES (?, ?, ?);
      `,
      [key, stringifyJsonValue(value), nowIso()]
    );
  }

  private validateImage(bytes: Buffer, opening: boolean) {
    if (!this.sqlJs || bytes.length < 100 || !bytes.subarray(0, 16).equals(Buffer.from("SQLite format 3\0"))) {
      throw new SqliteStorageError("SQLITE_PRIMARY_INVALID");
    }
    let candidate: Database | undefined;
    try {
      candidate = new this.sqlJs.Database(bytes);
      const result = candidate.exec(opening ? "PRAGMA integrity_check;" : "PRAGMA quick_check;");
      if (result.length !== 1 || result[0].values.length !== 1 || result[0].values[0][0] !== "ok") {
        throw new SqliteStorageError("SQLITE_PRIMARY_INVALID");
      }
      // A legacy database is checked for foreign keys after migration.
      if (!opening && candidate.exec("PRAGMA foreign_key_check;").some(row => row.values.length > 0)) {
        throw new SqliteStorageError("SQLITE_PRIMARY_INVALID");
      }
    } catch (cause) {
      throw new SqliteStorageError("SQLITE_PRIMARY_INVALID", cause);
    } finally { candidate?.close(); }
  }

  private persist() {
    if (this.poisoned || !this.db || !this.writer) throw new SqliteStorageError("SQLITE_RESTART_REQUIRED");
    try {
      const exported = Buffer.from(this.db.export());
      this.db.run("PRAGMA foreign_keys = ON;");
      this.writer.publish(exported, bytes => this.validateImage(bytes, false), this.options.publicationHook);
    } catch (error) {
      this.poisoned = true;
      throw error;
    }
  }
}
