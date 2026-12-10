const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  clipboard,
  Menu,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  shell
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const {
  DEFAULT_WEBSITE_ORIGIN,
  createDesktopSyncService,
  normalizeWebsiteOrigin
} = require("./desktop-sync.cjs");
const {
  DESKTOP_PROTOCOL,
  findDesktopConnectUrl,
  parseDesktopConnectUrl
} = require("./deep-link.cjs");
const { createDiscordPresenceProfile } = require("./discord-presence-profile.cjs");

const { trustedFrame } = require("./ipc-authority.cjs");
const { registerDesktopBridge } = require("./desktop-bridge.cjs");
const { prepareDevelopmentRuntime, acquireProfileInstanceLock, developmentRuntime, secureWindow } = require("./desktop-runtime.cjs");
const { findDesktopNavigationPage } = require("./desktop-navigation.cjs");
const { createGitHubAuth, readGitHubClientId } = require("./github-auth.cjs");
const { createWindowsIntegrations, developmentTaskLauncher } = require("./windows-integrations.cjs");

const isDev = !app.isPackaged;
let desktopWindow = null, runtime = null, quitting = false, stopping = false;
const presentStartup = new WeakMap();
const presentedWindows = new WeakSet();
const permittedLegacyIpc = new Set(["desktop-navigation:peek", "desktop-navigation:acknowledge",
  "window:minimize", "window:toggle-maximize", "window:close", "window:is-maximized", "window:set-taskbar-progress",
  "window:startup-layout-ready"]);
function guardedLegacy(channel, action) {
  return (event, ...args) => {
    if (!runtime || !permittedLegacyIpc.has(channel)) return { desktopIpcError: "desktop_operation_denied" };
    try { trustedFrame(event, desktopWindow, runtime.url.href); }
    catch { return { desktopIpcError: "desktop_ipc_denied" }; }
    return action(event, ...args);
  };
}
const handleLegacy = (name, action) => ipcMain.handle(name, guardedLegacy(name, action));
const onLegacy = (name, action) => ipcMain.on(name, guardedLegacy(name, action));
const desktopHeartbeatIntervalMs = 60_000;
let desktopHeartbeatTimer = null;
let desktopSyncService = null;
let discordPresence = null;
let windowsIntegrations = null;
let windowsLanguageRequest = 0;
let pendingDesktopLaunchRequest = null;
const desktopNavigationQueue = [];
let nextDesktopNavigationId = 0;

const appIconPath = path.join(
  __dirname,
  "assets",
  process.platform === "win32" ? "icon.ico" : "icon.png"
);

async function refreshWindowsLanguage(authorize) {
  const request = ++windowsLanguageRequest;
  const generation = runtime.backend.status().generation;
  const result = await runtime.backend.request({ method: "GET", path: "/settings" });
  authorize?.();
  if (request !== windowsLanguageRequest || stopping || generation !== runtime.backend.status().generation ||
      result.status !== 200) return;
  const setting = result.data?.settings?.language;
  const language = setting === "en" || setting === "ru" ? setting : systemWindowsLanguage();
  windowsIntegrations?.setLanguage(language);
}

function systemWindowsLanguage() {
  return app.getLocale().toLowerCase().startsWith("ru") ? "ru" : "en";
}

function getDesktopAppVersion() {
  if (!isDev) {
    return app.getVersion();
  }

  try {
    const packageMetadata = require(path.join(__dirname, "../../../package.json"));
    return String(packageMetadata.version ?? app.getVersion());
  } catch {
    return app.getVersion();
  }
}

async function getLocalProjects() {
  const response = await runtime?.backend.request({ method: "GET", path: "/projects" });
  const payload = response?.data;
  return Array.isArray(payload?.projects) ? payload.projects : null;
}

async function getLocalProjectCount() {
  const projects = await getLocalProjects();
  return Array.isArray(projects) ? projects.length : null;
}

async function getLocalProjectSnapshot() {
  const projects = await getLocalProjects();
  if (!Array.isArray(projects)) return null;

  return projects.slice(0, 100).map((project) => {
    const readinessScore = Number.isInteger(project?.readinessScore)
      ? Math.max(0, Math.min(100, project.readinessScore))
      : null;
    const rawId = String(project?.id ?? "unknown").replace(/[^a-zA-Z0-9._:-]/g, "-");

    return {
      projectId: `local-${rawId}`,
      name: String(project?.name ?? "Local project").slice(0, 120),
      stack: Array.isArray(project?.detectedStack)
        ? [...new Set(project.detectedStack.filter((item) => typeof item === "string"))].slice(0, 12)
        : [],
      readinessScore,
      gitBranch: null,
      gitDirty: null,
      hasTaskPack: false,
      status: readinessScore === null ? "unknown" : readinessScore >= 80 ? "ready" : "attention",
      lastScannedAt: project?.lastScanAt ?? project?.updatedAt ?? null
    };
  });
}

function broadcastDesktopSyncStatus(status) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send("desktop-sync:status-changed", status);
    }
  }
}

function focusMainWindow() {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win || win.isDestroyed() || !presentedWindows.has(win)) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function notifyDesktopNavigation() {
  const request = desktopNavigationQueue[0];
  if (request && desktopWindow && !desktopWindow.isDestroyed() &&
      desktopWindow.webContents.getURL() === runtime?.url.href) {
    try { desktopWindow.webContents.send("desktop-navigation:request", request); }
    catch { /* The command remains queued if the renderer frame is being replaced. */ }
  }
}

function queueDesktopNavigationPage(page) {
  desktopNavigationQueue.push({ id: ++nextDesktopNavigationId, page });
  notifyDesktopNavigation();
}

function queueDesktopConnectUrl(rawUrl) {
  try {
    const trustedOrigin = normalizeWebsiteOrigin(
      process.env.CONTEXTFORGE_WEB_ORIGIN ??
        (isDev ? "http://127.0.0.1:5177" : DEFAULT_WEBSITE_ORIGIN),
      { allowInsecureLocal: isDev }
    );
    pendingDesktopLaunchRequest = parseDesktopConnectUrl(rawUrl, {
      allowInsecureLocal: isDev,
      allowedOrigins: [trustedOrigin]
    });
  } catch {
    return false;
  }

  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send("desktop-sync:launch-request", pendingDesktopLaunchRequest);
    }
  }
  focusMainWindow();
  return true;
}

function registerDesktopProtocolClient() {
  if (process.defaultApp && process.argv[1]) {
    return app.setAsDefaultProtocolClient(
      DESKTOP_PROTOCOL,
      process.execPath,
      [path.resolve(process.argv[1])]
    );
  }

  return app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL);
}

function createDesktopSync() {
  return createDesktopSyncService({
    appVersion: getDesktopAppVersion(),
    platform: process.platform,
    arch: process.arch,
    isDev,
    defaultSiteUrl:
      process.env.CONTEXTFORGE_WEB_ORIGIN ??
      (isDev ? "http://127.0.0.1:5177" : DEFAULT_WEBSITE_ORIGIN),
    userDataPath: app.getPath("userData"),
    secureStorage: safeStorage,
    getProjectCount: getLocalProjectCount,
    getProjectSnapshot: getLocalProjectSnapshot,
    onStatusChanged: broadcastDesktopSyncStatus
  });
}

function startDesktopHeartbeat() {
  if (desktopHeartbeatTimer) {
    return;
  }

  desktopHeartbeatTimer = setInterval(() => {
    if (desktopSyncService?.getStatus().configured) {
      void desktopSyncService.heartbeat().catch(() => {
        // Offline website access never interrupts the local-first workspace.
      });
    }
  }, desktopHeartbeatIntervalMs);

  desktopHeartbeatTimer.unref?.();
}

function stopDesktopHeartbeat() {
  if (desktopHeartbeatTimer) {
    clearInterval(desktopHeartbeatTimer);
    desktopHeartbeatTimer = null;
  }
}

function requireDesktopSync() {
  if (!desktopSyncService) {
    throw new Error("DESKTOP_SYNC_NOT_READY: Desktop sync is not ready.");
  }

  return desktopSyncService;
}

async function runDesktopSyncOperation(operation) {
  try {
    return await operation(requireDesktopSync());
  } catch (error) {
    const code =
      typeof error?.code === "string" ? error.code : "DESKTOP_SYNC_FAILED";
    const message =
      error instanceof Error ? error.message : "Desktop sync failed.";
    throw new Error(`${code}: ${message}`);
  }
}

function isAllowedExternalUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);

    return (
      (url.protocol === "https:" &&
        (url.hostname === "github.com" ||
          url.hostname.endsWith(".github.com") ||
          url.hostname === "githubusercontent.com" ||
          url.hostname.endsWith(".githubusercontent.com"))) ||
      Boolean(desktopSyncService?.isAllowedWebsiteUrl(rawUrl))
    );
  } catch {
    return false;
  }
}

function getWindowStatePath() {
  return path.join(app.getPath("userData"), "window-state.json");
}

function readWindowState() {
  try {
    const raw = fs.readFileSync(getWindowStatePath(), "utf-8");
    const parsed = JSON.parse(raw);

    if (!parsed || typeof parsed !== "object") {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

function writeWindowState(win) {
  if (!win || win.isDestroyed() || win.isMinimized()) {
    return;
  }

  const state = {
    bounds: win.isMaximized() ? win.getNormalBounds() : win.getBounds(),
    isMaximized: win.isMaximized()
  };

  try {
    fs.writeFileSync(getWindowStatePath(), JSON.stringify(state, null, 2));
  } catch {
    // Ignore window state write errors.
  }
}

function getDefaultWindowBounds() {
  const { workArea } = screen.getPrimaryDisplay();

  const width = Math.min(1280, workArea.width);
  const height = Math.min(820, workArea.height);

  return {
    width,
    height,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2)
  };
}

function isValidBounds(bounds) {
  return (
    bounds &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height) &&
    bounds.width >= 900 &&
    bounds.height >= 600
  );
}

function isBoundsVisible(bounds) {
  if (!isValidBounds(bounds)) {
    return false;
  }

  return screen.getAllDisplays().some((display) => {
    const area = display.workArea;

    return (
      bounds.x < area.x + area.width &&
      bounds.x + bounds.width > area.x &&
      bounds.y < area.y + area.height &&
      bounds.y + bounds.height > area.y
    );
  });
}

function getInitialWindowState() {
  const savedState = readWindowState();
  const defaultBounds = getDefaultWindowBounds();

  const bounds =
    savedState?.bounds && isBoundsVisible(savedState.bounds)
      ? savedState.bounds
      : defaultBounds;

  return {
    bounds,
    shouldMaximize: savedState?.isMaximized ?? true
  };
}

function createWindow() {
  const initialWindowState = getInitialWindowState();

  const win = new BrowserWindow({
    ...initialWindowState.bounds,
    minWidth: 1100,
    minHeight: 720,
    title: "ContextForge",
    backgroundColor: "#000000",
    frame: false,
    show: false,
    icon: appIconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      partition: "contextforge-m2-development"
    }
  });

  win.removeMenu();

  let nativePaintReady = false;
  let rendererLayoutReady = false;
  let resolvePresentation;
  const presentation = new Promise(resolve => { resolvePresentation = resolve; });

  function showStartup() {
    if (!nativePaintReady || !rendererLayoutReady || presentedWindows.has(win) || win.isDestroyed()) return;
    presentedWindows.add(win);
    if (initialWindowState.shouldMaximize) win.maximize();
    win.show();
    resolvePresentation(true);
  }

  presentStartup.set(win, () => {
    rendererLayoutReady = true;
    showStartup();
    return presentation;
  });
  win.once("ready-to-show", () => {
    nativePaintReady = true;
    showStartup();
  });
  win.once("closed", () => resolvePresentation(false));

  win.on("close", () => {
    writeWindowState(win);
  });

  desktopWindow = win;
  secureWindow(win, runtime);
  const githubAuth = createGitHubAuth({
    clientId: readGitHubClientId(runtime.sourceDirectory),
    storageDirectory: runtime.storageDirectory,
    retireLegacyCredential: () => runtime.backend.retireLegacyGitHubCredential(),
    openExternal: uri => shell.openExternal(uri),
  });
  const release = registerDesktopBridge({
    ipcMain,
    window: win,
    approvedUrl: runtime.url.href,
    backend: runtime.backend,
    mcpConfiguration: () => {
      const entry = path.join(runtime.sourceDirectory, "server", "dist", "mcp", "desktopStdio.js");
      const endpoint = path.join(runtime.storageDirectory, "mcp-desktop-v1.json");
      const quote = value => "'" + value.replace(/'/g, "''") + "'";
      const args = [entry, endpoint];
      return {
        ready: fs.existsSync(entry),
        command: `codex mcp add contextforge -- node ${args.map(quote).join(" ")}`,
        config: [
          "[mcp_servers.contextforge]", 'command = "node"',
          `args = ${JSON.stringify(args)}`, "startup_timeout_sec = 75.0",
        ].join("\n"),
      };
    },
    confirmMcpClient: async (code, ru) => {
      const { response } = await dialog.showMessageBox(win, {
        type: "question",
        title: ru ? "Подключение Local MCP" : "Local MCP connection",
        message: ru ? `Разрешить клиенту с кодом ${code} подключение?` : `Allow the client showing code ${code} to connect?`,
        detail: ru
          ? "Сверьте код с кодом в журнале клиента. Клиент сможет читать сохранённые пакеты задач, метаданные и активные заметки проектов с доступом READ. Подключение можно отключить в ContextForge."
          : "Match this code with the client's output. The client can read saved Task Packs and read-enabled projects' metadata and active notes. You can disconnect it in ContextForge.",
        buttons: ru ? ["Отклонить", "Разрешить"] : ["Deny", "Allow"],
        defaultId: 0, cancelId: 0, noLink: true,
      });
      return response === 1;
    },
    copyMcpConfiguration: text => clipboard.writeText(text),
    githubAuth,
    discordPresence,
    windowsIntegrations,
    refreshWindowsLanguage,
    confirmDiscordPresence: async (ru) => {
      const { response } = await dialog.showMessageBox(win, {
        type: "question",
        title: ru ? "Активность в Discord" : "Discord activity",
        message: ru ? "Показывать активность ContextForge в Discord?" : "Show ContextForge activity in Discord?",
        detail: ru
          ? "Discord получит общий статус и время начала сеанса. Названия проектов, задачи и пути останутся на этом устройстве. Активность можно выключить в настройках ContextForge."
          : "Discord will receive a generic status and the session start time. Project names, tasks and paths stay on this device. You can turn sharing off in ContextForge settings.",
        buttons: ru ? ["Отмена", "Включить"] : ["Cancel", "Enable"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1;
    },
    openGitHubRepository: uri => shell.openExternal(uri),
    protectedDirectories: [runtime.profile, runtime.storageDirectory, runtime.sourceDirectory, app.getAppPath(), path.dirname(process.execPath)],
    chooseRoot: async (ru) => {
      const result = await dialog.showOpenDialog(win, {
        title: ru ? "Выберите папку проекта" : "Choose project folder",
        buttonLabel: ru ? "Выбрать папку" : "Select folder",
        properties: ["openDirectory"],
      });
      return result.canceled || result.filePaths.length !== 1 ? null : result.filePaths[0];
    },
    chooseProjectTrust: async (root, ru, canRemember) => {
      const { response } = await dialog.showMessageBox(win, {
        type: "question",
        title: ru ? "Доступ к проекту" : "Project access",
        message: ru ? "Разрешить чтение этой папки?" : "Allow read-only access to this folder?",
        detail: root + "\n\n" + (canRemember
          ? (ru
            ? "Постоянное доверие позволяет открывать этот проект после перезапуска. Его можно отозвать в настройках проекта. ContextForge не получает права менять файлы."
            : "Permanent trust lets ContextForge reopen this project after restart. You can revoke it in the project's settings. This gives ContextForge no permission to change files.")
          : (ru ? "Этот временный профиль доступен до закрытия приложения." : "This temporary profile lasts until the application closes.")),
        buttons: canRemember
          ? (ru ? ["Доверять постоянно", "Только этот сеанс", "Отмена"] : ["Trust permanently", "This session only", "Cancel"])
          : (ru ? ["Только этот сеанс", "Отмена"] : ["This session only", "Cancel"]),
        defaultId: canRemember ? 1 : 0,
        cancelId: canRemember ? 2 : 1,
        noLink: true,
      });
      if (!canRemember) return response === 0 ? "session" : null;
      return response === 0 ? "persistent" : response === 1 ? "session" : null;
    },
    confirmProjectTrustRevocation: async (name, ru) => {
      const { response } = await dialog.showMessageBox(win, {
        type: "question",
        title: ru ? "Отозвать доверие к проекту" : "Revoke project trust",
        message: name,
        detail: ru ? "Доступ к исходникам будет прекращён. Проект и сохранённые пакеты задач останутся в приложении."
          : "Source access will stop. The project and its saved Task Packs will remain in ContextForge.",
        buttons: ru ? ["Отмена", "Отозвать доверие"] : ["Cancel", "Revoke trust"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1;
    },
    confirmMcpTaskPack: async ({ projectName, operation, digest }, ru) => {
      const { authoring, rawTask, selectedFilePaths, clarifications } = operation;
      const label = (ruText, enText, value) => (ru ? ruText : enText) + "\n" + value;
      const result = await dialog.showMessageBox(win, {
        type: "question",
        title: ru ? "Запрос Local MCP" : "Local MCP request",
        message: ru ? "Разрешить создание Task Pack для «" + projectName + "»?" : "Allow Task Pack creation for “" + projectName + "”?",
        detail: [
          label("Задача от подключённого клиента", "Task from the connected client", rawTask),
          label("Агент и тип задачи", "Agent and task type", authoring.targetTool + " / " + authoring.taskType),
          authoring.templateId && label("Шаблон", "Template", authoring.templateId),
          authoring.ruleProfileId && label("Профиль правил", "Rule profile", authoring.ruleProfileId),
          authoring.enabledRuleIds.length > 0 && label("Правила каталога", "Catalog rules", authoring.enabledRuleIds.join(", ")),
          authoring.customRules.length > 0 && label("Дополнительные правила", "Additional rules", authoring.customRules.join("\n")),
          authoring.acceptanceCriteriaPresetId && label("Набор критериев", "Criteria preset", authoring.acceptanceCriteriaPresetId),
          authoring.acceptanceCriteria.length > 0 && label("Критерии приёмки", "Acceptance criteria", authoring.acceptanceCriteria.join("\n")),
          clarifications.length > 0 && label("Уточнения", "Clarifications", clarifications.map(x => x.question + "\n" + x.answer).join("\n")),
          selectedFilePaths?.length ? label("Выбранные файлы", "Selected files", selectedFilePaths.join("\n"))
            : (ru ? "Автоматический подбор с проверкой контекста при необходимости." : "Automatic selection with Context Review if required."),
          ru ? "Разрешение действует один раз. Файлы проекта останутся без изменений."
            : "This approval applies once. Project files stay unchanged.",
          "SHA-256: " + digest,
        ].filter(Boolean).join("\n\n"),
        buttons: ru ? ["Отмена", "Разрешить один раз"] : ["Cancel", "Allow once"],
        defaultId: 0, cancelId: 0, noLink: true,
      });
      return result.response === 1;
    },
    confirmTaskPack: async (draft, ru) => {
      const result = await dialog.showMessageBox(win, {
        type: "question",
        title: draft.revision ? (ru ? "Сохранить новую ревизию" : "Save new revision") :
          (ru ? "Сохранить проверенный пакет задач" : "Save reviewed Task Pack"),
        message: draft.title,
        detail: [
          ru ? "Сохранить выбранный текст в локальной базе ContextForge? Файлы проекта останутся без изменений."
            : "Save this selected text to the local ContextForge database? The project files stay unchanged.",
          draft.projectName,
          draft.sources.map(source => source.path).join("\n"),
          (ru ? "Байт исходного контекста: " : "Source context bytes: ") + draft.bytes,
          "SHA-256: " + draft.documentSha256,
        ].join("\n\n"),
        buttons: ru ? ["Отмена", "Сохранить в ContextForge"] : ["Cancel", "Save to ContextForge"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return result.response === 1;
    },
    copyTaskPackText: text => clipboard.writeText(text),
    confirmAgentsWrite: async ({ projectName, target, overwrite }, ru) => {
      const action = overwrite
        ? (ru ? "Перезаписать AGENTS.md" : "Replace AGENTS.md")
        : (ru ? "Создать AGENTS.md" : "Create AGENTS.md");
      const warning = overwrite
        ? (ru ? "Текущее содержимое файла будет заменено." : "The current file contents will be replaced.")
        : (ru ? "В корне проекта будет создан новый файл." : "A new file will be created in the project root.");
      // Wrap long paths so the native dialog cannot elide the approved directory.
      const pathLines = target.match(/.{1,55}(?:\\|$)|.{1,55}/gu) ?? [target];
      const { response } = await dialog.showMessageBox(win, {
        type: overwrite ? "warning" : "question",
        title: action,
        message: action,
        detail: [projectName.replace(/[\p{Cc}\p{Cf}]/gu, "\uFFFD"), pathLines.join("\n"), warning].join("\n\n"),
        buttons: [ru ? "Отмена" : "Cancel", action],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1;
    },
    chooseAgentsExport: async ru => {
      const result = await dialog.showSaveDialog(win, {
        title: ru ? "Экспорт AGENTS.md" : "Export AGENTS.md",
        defaultPath: "AGENTS.md",
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      return result.canceled ? null : result.filePath;
    },
    chooseExport: async (id, ru, format) => {
      const result = await dialog.showSaveDialog(win, {
        title: ru ? "Экспорт пакета задач" : "Export Task Pack",
        defaultPath: "ContextForge-Task-Pack-" + id + "." + format,
        filters: [{ name: format === "txt" ? "Text" : "Markdown", extensions: [format] }],
      });
      return result.canceled ? null : result.filePath;
    },
    chooseReportExport: async ({ kind, format, fileName }, ru) => {
      const titles = {
        workspace: ru ? "Экспорт отчёта" : "Export Workspace Report",
        manifest: ru ? "Сохранить шаблон манифеста" : "Save Manifest Template",
        validation: ru ? "Сохранить отчёт Validation Lab" : "Save Validation Lab Report",
      };
      const types = { md: "Markdown", txt: ru ? "Текст" : "Text", json: "JSON", zip: "ZIP" };
      const result = await dialog.showSaveDialog(win, {
        title: titles[kind],
        defaultPath: fileName,
        filters: [{ name: types[format], extensions: [format] }],
      });
      return result.canceled ? null : result.filePath;
    },
  });
  win.once("closed", () => { githubAuth.dispose(); release(); if (desktopWindow === win) desktopWindow = null; });
  void win.loadURL(runtime.url.href).catch(() => { if (!win.isDestroyed()) win.destroy(); });
}

function getWindowFromEvent(event) {
  return BrowserWindow.fromWebContents(event.sender);
}


handleLegacy("shell:open-external", async (_event, rawUrl) => {
  if (typeof rawUrl !== "string" || !isAllowedExternalUrl(rawUrl)) {
    return false;
  }

  await shell.openExternal(rawUrl);
  return true;
});

handleLegacy("desktop-sync:get-status", async (_event, options) =>
  runDesktopSyncOperation(async (service) => {
    if (options?.refresh && service.getStatus().configured) {
      try {
        await service.refreshAccount();
      } catch {
        // Return the current offline/error state to the renderer.
      }
    }

    return service.getStatus();
  })
);

handleLegacy("desktop-sync:pair", async (_event, input) =>
  runDesktopSyncOperation((service) => service.pair(input))
);

handleLegacy("desktop-sync:peek-launch-request", async () =>
  pendingDesktopLaunchRequest
);

handleLegacy("desktop-navigation:peek", () => desktopNavigationQueue[0] ?? null);
handleLegacy("desktop-navigation:acknowledge", (_event, id) => {
  const request = desktopNavigationQueue[0];
  if (!request || request.id !== id) return false;
  desktopNavigationQueue.shift();
  notifyDesktopNavigation();
  return true;
});

handleLegacy("desktop-sync:consume-launch-request", async () => {
  const request = pendingDesktopLaunchRequest;
  pendingDesktopLaunchRequest = null;
  return request;
});

handleLegacy("desktop-sync:heartbeat", async () =>
  runDesktopSyncOperation((service) => service.heartbeat())
);

handleLegacy("desktop-sync:check-update", async () =>
  runDesktopSyncOperation((service) => service.checkForUpdates())
);

handleLegacy("desktop-sync:publish-task-pack", async (_event, taskPack) =>
  runDesktopSyncOperation((service) => service.publishTaskPack(taskPack))
);

handleLegacy("desktop-sync:get-task-pack-inbox", async () =>
  runDesktopSyncOperation((service) => service.getTaskPackInbox())
);

handleLegacy("desktop-sync:ack-task-pack", async (_event, input) =>
  runDesktopSyncOperation((service) =>
    service.acknowledgeTaskPack(input?.deliveryId, input?.status, input?.options)
  )
);

handleLegacy("desktop-sync:unpair", async () =>
  runDesktopSyncOperation((service) => service.unpair())
);

handleLegacy("desktop-sync:open-pairing-page", async (_event, rawSiteUrl) =>
  runDesktopSyncOperation(async () => {
    const origin = normalizeWebsiteOrigin(rawSiteUrl, {
      allowInsecureLocal: isDev
    });
    await shell.openExternal(`${origin}/devices`);
    return true;
  })
);

handleLegacy("dialog:select-project-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "Select project folder",
    properties: ["openDirectory"]
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  return result.filePaths[0];
});

handleLegacy("drop:resolve-project-folder", async (_event, rawPath) => {
  if (
    typeof rawPath !== "string" ||
    rawPath.length === 0 ||
    rawPath.length > 4096 ||
    rawPath.includes("\0")
  ) {
    return null;
  }

  try {
    const resolvedPath = path.resolve(rawPath);
    const stats = await fs.promises.stat(resolvedPath);
    return stats.isDirectory() ? resolvedPath : null;
  } catch {
    return null;
  }
});

onLegacy("window:minimize", (event) => {
  const win = getWindowFromEvent(event);
  win?.minimize();
});

onLegacy("window:toggle-maximize", (event) => {
  const win = getWindowFromEvent(event);

  if (!win) {
    return;
  }

  if (win.isMaximized()) {
    win.unmaximize();
    return;
  }

  win.maximize();
});

onLegacy("window:close", (event) => {
  const win = getWindowFromEvent(event);
  win?.close();
});

handleLegacy("window:startup-layout-ready", event => presentStartup.get(getWindowFromEvent(event))?.() ?? false);

handleLegacy("window:is-maximized", (event) => {
  const win = getWindowFromEvent(event);
  return Boolean(win?.isMaximized());
});

let taskbarRequest = 0;
handleLegacy("window:set-taskbar-progress", async (event, active) => {
  if (process.platform !== "win32") {
    return false;
  }

  const win = getWindowFromEvent(event);
  if (!win || win.isDestroyed()) return false;

  const request = ++taskbarRequest;
  if (active !== true) {
    win.setProgressBar(-1);
    return true;
  }
  const generation = runtime.backend.status().generation;
  const reply = await runtime.backend.request({ method: "GET", path: "/settings" });
  try { trustedFrame(event, desktopWindow, runtime.url.href); }
  catch { return false; }
  if (request !== taskbarRequest || generation !== runtime.backend.status().generation || win.isDestroyed()) return false;
  const show = reply.status === 200 && reply.data?.settings?.taskbarActivity === true;
  if (show) win.setProgressBar(2, { mode: "indeterminate" });
  else win.setProgressBar(-1);
  return show;
});

try {
  app.setName("ContextForge");
  const configuration = prepareDevelopmentRuntime(app);
  if (acquireProfileInstanceLock(app, configuration)) {
    runtime = developmentRuntime(app, configuration, status => {
      if (windowsIntegrations && status.state === "ready") void refreshWindowsLanguage();
      if (desktopWindow && !desktopWindow.isDestroyed() && desktopWindow.webContents.getURL() === runtime.url.href) {
        desktopWindow.webContents.send("desktop:state", status);
      }
    });
  }
} catch {
  console.error("ContextForge Desktop profile or development configuration was rejected.");
  app.exit(2);
}

if (!runtime) {
  app.quit();
} else {
  const initialNavigationPage = findDesktopNavigationPage(process.argv);
  if (initialNavigationPage) queueDesktopNavigationPage(initialNavigationPage);

  app.on("second-instance", (_event, commandLine) => {
    const deepLink = findDesktopConnectUrl(commandLine);
    if (deepLink) queueDesktopConnectUrl(deepLink);

    const navigationPage = findDesktopNavigationPage(commandLine);
    if (navigationPage) {
      queueDesktopNavigationPage(navigationPage);
    }

    focusMainWindow();
  });
}

app.on("open-url", (event, rawUrl) => {
  event.preventDefault();
  queueDesktopConnectUrl(rawUrl);
});

if (process.platform === "win32") {
  app.setAppUserModelId("com.contextforge.desktop");
}

app.whenReady().then(async () => {
  if (!runtime) return;
  Menu.setApplicationMenu(null);
  if (process.platform === "win32") {
    const local = runtime.backend.status().profileMode === "local";
    windowsIntegrations = createWindowsIntegrations({
      directory: runtime.storageDirectory,
      icon: appIconPath,
      Notification,
      setJumpList: local ? categories => app.setJumpList(categories) : undefined,
      launcher: local ? developmentTaskLauncher(runtime.sourceDirectory, process.env.CONTEXTFORGE_DESKTOP_DEV_NODE) : null,
      language: systemWindowsLanguage(),
      focus: focusMainWindow,
      onStatus: status => {
        if (desktopWindow && !desktopWindow.isDestroyed() && desktopWindow.webContents.getURL() === runtime.url.href) {
          try { desktopWindow.webContents.send("desktop:windows-integrations-changed", status); }
          catch { /* The next renderer can read the current status. */ }
        }
      },
    });
  }
  discordPresence = createDiscordPresenceProfile({
    directory: runtime.storageDirectory ?? runtime.profile,
    onStatus: status => {
      try {
        if (desktopWindow && !desktopWindow.isDestroyed() && desktopWindow.webContents.getURL() === runtime.url.href) {
          desktopWindow.webContents.send("desktop:discord-status-changed", status);
        }
      } catch { /* The window may have closed during the update. */ }
    },
  });
  discordPresence.restore();
  void runtime.backend.start().catch(() => { /* Expose the sanitized status over IPC. */ });
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("before-quit", event => {
  if (!runtime || quitting) return;
  event.preventDefault();
  if (stopping) return;
  stopping = true;
  void Promise.all([discordPresence?.dispose(), runtime.backend.stop()]).then(() => { quitting = true; app.quit(); }).catch(() => {
    stopping = false;
    dialog.showErrorBox("ContextForge", "Desktop backend shutdown did not complete.");
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
