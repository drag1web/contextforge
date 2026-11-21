import express from "express";
import cors from "cors";
import { config } from "./config/index.js";
import { ensureDatabaseSchema } from "./db/schema.js";
import { closeSqliteStorage, storage } from "./storage/index.js";
import { SqliteStorageError } from "./storage/sqliteWriter.js";
import { projectsRouter } from "./routes/projects.js";
import {
  createTaskPackSchema,
  prepareTaskPackWithPipeline,
  taskPacksRouter,
} from "./routes/taskPacks.js";
import {
  registerTaskPackDraftRoutes,
  taskPackDraftsRouter,
} from "./routes/taskPackDrafts.js";
import {
  createTaskPackDraftApplicationService,
} from "./taskPacks/taskPackDraftApplicationService.js";
import { ollamaRouter } from "./routes/ollama.js";
import { settingsRouter } from "./routes/settings.js";
import { searchRouter } from "./routes/search.js";
import { contextComposerRouter } from "./routes/contextComposer.js";
import { templatesRouter } from "./routes/templates.js";
import { ruleProfilesRouter } from "./routes/ruleProfiles.js";
import { integrationsRouter } from "./routes/integrations.js";
import { storageRouter } from "./routes/storage.js";
import {
  closeContextComposerEngineRuntime,
  closeContextEngineShadowRuntime,
  closeContextEngineTaskPackCanaryRuntime,
  closeContextEngineTaskPackPrimaryRuntime,
} from "./settings/settingsService.js";

const app = express();

app.use(cors({
  origin: ["http://localhost:5173", "http://127.0.0.1:5173"]
}));

app.use(express.json());

const taskPackDraftApplicationService =
  createTaskPackDraftApplicationService(storage);
registerTaskPackDraftRoutes(
  taskPackDraftsRouter,
  taskPackDraftApplicationService,
  prepareTaskPackWithPipeline,
  (input) => createTaskPackSchema.safeParse(input),
);

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "contextforge-server",
    version: config.appVersion
  });
});

app.get("/api/db/health", async (_req, res) => {
  try {
    const health = await storage.health();

    res.json({
      ok: true,
      driver: health.driver,
      database: health.database
    });
  } catch (error) {
    console.error("Storage connection failed:", error);

    res.status(500).json({
      ok: false,
      message: "Storage connection failed",
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

app.use("/api/projects", projectsRouter);
app.use("/api/task-packs", taskPacksRouter);
app.use("/api/task-pack-drafts", taskPackDraftsRouter);
app.use("/api/ollama", ollamaRouter);
app.use("/api/settings", settingsRouter);
app.use("/api/search", searchRouter);
app.use("/api/context-composer", contextComposerRouter);
app.use("/api/templates", templatesRouter);
app.use("/api/rule-profiles", ruleProfilesRouter);
app.use("/api/integrations", integrationsRouter);
app.use("/api/storage", storageRouter);

async function bootstrap() {
  await ensureDatabaseSchema();

  const server = app.listen(config.port, () => {
    console.log(`ContextForge server started on http://localhost:${config.port}`);
  });
  let shutdownPromise: Promise<void> | null = null;
  const beginShutdown = (): void => {
    if (shutdownPromise !== null) return;
    shutdownPromise = (async () => {
      await closeContextEngineShadowRuntime(250);
      await closeContextEngineTaskPackCanaryRuntime(250);
      await closeContextEngineTaskPackPrimaryRuntime(250);
      await closeContextComposerEngineRuntime(250);
      try { await new Promise<void>((resolve) => server.close(() => resolve())); }
      finally { await closeSqliteStorage(); }
    })().catch(() => undefined);
  };
  process.once("SIGINT", beginShutdown);
  process.once("SIGTERM", beginShutdown);
}

bootstrap().catch(async (error) => {
  if (error instanceof SqliteStorageError) process.stderr.write(error.code + ": SQLite startup failed.\n");
  else console.error("Failed to start ContextForge server:", error);
  await closeSqliteStorage().catch(() => undefined);
  process.exit(1);
});
