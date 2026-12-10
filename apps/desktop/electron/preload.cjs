const { contextBridge, ipcRenderer, webFrame } = require("electron");

const MIN_WORKSPACE_ZOOM = 0.75;
const MAX_WORKSPACE_ZOOM = 1.5;

function clampWorkspaceZoom(value) {
  const factor = Number(value);
  if (!Number.isFinite(factor)) return webFrame.getZoomFactor();
  return Math.min(MAX_WORKSPACE_ZOOM, Math.max(MIN_WORKSPACE_ZOOM, factor));
}

async function invokeDesktop(name, ...args) {
  const value = await ipcRenderer.invoke(name, ...args);
  if (value?.desktopIpcError) throw new Error(value.desktopIpcError);
  return value;
}

contextBridge.exposeInMainWorld("contextforge", {
  selectProjectFolder: (language) => invokeDesktop("desktop:select-root", language),
  restoreProjectFolder: (reference, language) => invokeDesktop("desktop:restore-root", reference, language),
  onProjectScanStarted: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("desktop:project-scan-started", handler);
    return () => ipcRenderer.removeListener("desktop:project-scan-started", handler);
  },
  revokeProjectTrust: (reference, language) => invokeDesktop("desktop:revoke-project-trust", reference, language),
  agentsDocument: {
    copy: markdown => invokeDesktop("desktop:agents-copy", markdown),
    export: (markdown, language) => invokeDesktop("desktop:agents-export", markdown, language),
    save: (projectId, markdown, language) => invokeDesktop("desktop:agents-save", projectId, markdown, language),
  },
  localTaskPacks: {
    understand: (input) => invokeDesktop("desktop:task-pack-understand", input),
    preview: (input) => invokeDesktop("desktop:task-pack-preview", input),
    candidates: (projectId) => invokeDesktop("desktop:task-pack-candidates", projectId),
    prepare: (input) => invokeDesktop("desktop:task-pack-prepare", input),
    prepareRevision: (input) => invokeDesktop("desktop:task-pack-prepare-revision", input),
    save: (draftId, documentSha256, language) => invokeDesktop("desktop:task-pack-save", draftId, documentSha256, language),
    open: (packId, revisionId) => invokeDesktop("desktop:task-pack-saved", packId, revisionId),
    copy: (packId, revisionId, format = "md") => invokeDesktop("desktop:task-pack-copy", packId, revisionId, format),
    export: (packId, language, format = "md", revisionId) => invokeDesktop("desktop:task-pack-export", packId, language, format, revisionId)
  },
  saveReportsExport: (request, language) => invokeDesktop("desktop:reports-export", request, language),
  githubAuth: {
    status: () => invokeDesktop("desktop:github-status"),
    start: () => invokeDesktop("desktop:github-start"),
    poll: sessionId => invokeDesktop("desktop:github-poll", sessionId),
    cancel: sessionId => invokeDesktop("desktop:github-cancel", sessionId),
    disconnect: () => invokeDesktop("desktop:github-disconnect"),
    openDevice: sessionId => invokeDesktop("desktop:github-open-device", sessionId),
    openProfile: () => invokeDesktop("desktop:github-open-profile"),
  },
  githubRepository: {
    request: command => invokeDesktop("desktop:github-repository", command),
    onProjectAccessChanged: handler => {
      const listener = () => handler();
      ipcRenderer.on("desktop:github-project-access-changed", listener);
      return () => ipcRenderer.removeListener("desktop:github-project-access-changed", listener);
    },
  },
  githubIssues: { request: command => invokeDesktop("desktop:github-issues", command) },
  discordPresence: {
    getStatus: () => invokeDesktop("desktop:discord-status"),
    setEnabled: (enabled, language) => invokeDesktop("desktop:discord-consent", enabled, language),
    setActivity: activity => invokeDesktop("desktop:discord-activity", activity),
    onStatus: callback => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on("desktop:discord-status-changed", listener);
      return () => ipcRenderer.removeListener("desktop:discord-status-changed", listener);
    },
  },
  readonlyBackend: {
    request: (input) => invokeDesktop("desktop:request", input),
    status: () => invokeDesktop("desktop:status"),
    restart: () => invokeDesktop("desktop:restart"),
    revoke: () => invokeDesktop("desktop:revoke"),
    onState: (listener) => {
      const handler = (_event, status) => listener(status);
      ipcRenderer.on("desktop:state", handler);
      return () => ipcRenderer.removeListener("desktop:state", handler);
    }
  },
  desktopMcp: {
    status: () => invokeDesktop("desktop:mcp-status"),
    selfTest: () => invokeDesktop("desktop:mcp-self-test"),
    setEnabled: enabled => invokeDesktop("desktop:mcp-set-enabled", enabled),
    disconnect: () => invokeDesktop("desktop:mcp-disconnect"),
    reviewClient: language => invokeDesktop("desktop:mcp-review-client", language),
    setCreateAllowed: enabled => invokeDesktop("desktop:mcp-set-create", enabled),
    reviewCreate: language => invokeDesktop("desktop:mcp-review-create", language),
    copyConfiguration: kind => invokeDesktop("desktop:mcp-copy-config", kind),
  },
  workspaceZoom: {
    getFactor: () => webFrame.getZoomFactor(),
    setFactor: (factor) => {
      webFrame.setZoomFactor(clampWorkspaceZoom(factor));
      return webFrame.getZoomFactor();
    }
  },
  ...(process.platform === "win32" && { windowsIntegrations: {
    getStatus: () => invokeDesktop("desktop:windows-integrations-status"),
    setEnabled: (key, enabled) => invokeDesktop("desktop:windows-integration-set", key, enabled),
    refreshLanguage: () => invokeDesktop("desktop:windows-integrations-language"),
    notify: kind => invokeDesktop("desktop:windows-notification", kind),
    onStatus: handler => {
      const listener = (_event, status) => handler(status);
      ipcRenderer.on("desktop:windows-integrations-changed", listener);
      return () => ipcRenderer.removeListener("desktop:windows-integrations-changed", listener);
    },
  } }),

  desktopNavigation: {
    peek: () =>
      ipcRenderer.invoke("desktop-navigation:peek"),
    acknowledge: (id) =>
      ipcRenderer.invoke("desktop-navigation:acknowledge", id),
    onRequest: (handler) => {
      const listener = (_event, request) => handler(request);
      ipcRenderer.on("desktop-navigation:request", listener);

      return () => {
        ipcRenderer.removeListener("desktop-navigation:request", listener);
      };
    }
  },

  taskbarProgress: {
    setActive: (active) =>
      ipcRenderer.invoke("window:set-taskbar-progress", active === true)
  },

  windowControls: {
    minimize: () => ipcRenderer.send("window:minimize"),
    toggleMaximize: () => ipcRenderer.send("window:toggle-maximize"),
    close: () => ipcRenderer.send("window:close"),
    isMaximized: () => ipcRenderer.invoke("window:is-maximized"),
    startupLayoutReady: () => ipcRenderer.invoke("window:startup-layout-ready")
  }
});
