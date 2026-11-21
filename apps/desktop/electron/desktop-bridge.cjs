const { trustedFrame } = require("./ipc-authority.cjs");
const { captureDestination, exportTaskPack } = require("./task-pack-export.cjs");
const validId = value => Number.isSafeInteger(value) && value > 0;
const validToken = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const invalid = () => { throw new Error("task_pack_invalid"); };
// Trusted host assembly. chooseRoot is main's native dialog, never a renderer callback.
function registerDesktopBridge({ ipcMain, window, approvedUrl, backend, chooseRoot, confirmTaskPack, chooseExport, copyTaskPackText, protectedDirectories }) {
  let selecting = false, restarting = null, taskDialog = false;
  let selectionGeneration = 0;
  const channels = [];
  const handle = (name, action) => {
    channels.push(name);
    ipcMain.handle(name, async (event, ...args) => {
      try { trustedFrame(event, window, approvedUrl); }
      catch { return { desktopIpcError: "desktop_ipc_denied" }; }
      try { return await action(event, ...args); }
      catch (error) {
        const code = /^task_pack_[a-z_]+$/u.test(error?.message) ? error.message : "desktop_ipc_failed";
        return { desktopIpcError: code };
      }
    });
  };
  handle("desktop:request", (_event, input) => backend.request(input));
  handle("desktop:status", () => backend.status());
  handle("desktop:restart", async () => {
    if (!restarting) {
      selectionGeneration++;
      restarting = (async () => { await backend.stop(); return backend.start(); })().finally(() => { restarting = null; });
    }
    return restarting;
  });
  handle("desktop:revoke", async () => {
    selectionGeneration++;
    await backend.revokeRoots();
    if (!window.isDestroyed() && window.webContents.getURL() === approvedUrl) window.webContents.send("desktop:state", backend.status());
    return true;
  });
  handle("desktop:select-root", async event => {
    if (selecting || taskDialog || backend.status().state !== "ready") return null;
    selecting = true;
    const generation = selectionGeneration;
    const launch = backend.status().generation;
    try {
      const result = await chooseRoot();
      trustedFrame(event, window, approvedUrl);
      if (generation !== selectionGeneration || launch !== backend.status().generation ||
          backend.status().state !== "ready" || typeof result !== "string") return null;
      const project = await backend.approveRootFromHost(result);
      trustedFrame(event, window, approvedUrl);
      if (generation !== selectionGeneration || launch !== backend.status().generation || backend.status().state !== "ready") return null;
      if (!project || !Number.isSafeInteger(project.id) || project.id < 1 ||
          typeof project.localPath !== "string" || typeof project.name !== "string") throw new Error("desktop_reply_invalid");
      return project;
    } finally { selecting = false; }
  });
  function verifySession(event, generation) {
    trustedFrame(event, window, approvedUrl);
    if (backend.sessionGeneration() !== generation) throw new Error("task_pack_stale");
  }
  const analyze = command => async (event, input) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || !validId(input.projectId) ||
        Buffer.byteLength(JSON.stringify(input)) > 32_000) invalid();
    const generation = backend.sessionGeneration();
    const result = await command(input);
    verifySession(event, generation);
    return result;
  };
  handle("desktop:task-pack-understand", analyze(input => backend.understandTaskPack(input)));
  handle("desktop:task-pack-preview", analyze(input => backend.previewTaskPack(input)));
  handle("desktop:task-pack-candidates", async (event, projectId) => {
    if (!validId(projectId)) invalid();
    const generation = backend.sessionGeneration();
    const result = await backend.taskPackCandidates(projectId);
    verifySession(event, generation);
    return result;
  });
  handle("desktop:task-pack-prepare", async (event, input) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || !validId(input.projectId)) invalid();
    const shape = Object.keys(input).sort().join(",");
    const discard = shape === "discardDraftId,projectId" && validToken(input.discardDraftId);
    const intelligent = shape === "authoring,description,paths,previewId,projectId,title";
    const withAuthoring = intelligent || shape === "authoring,description,paths,projectId,title";
    const prepare = (shape === "description,paths,projectId,title" || withAuthoring) &&
      typeof input.title === "string" && input.title.length <= 100 &&
      typeof input.description === "string" && input.description.length <= (withAuthoring ? 6000 : 1500) &&
      (!withAuthoring || Buffer.byteLength(JSON.stringify(input.authoring) ?? "") <= 48_000) &&
      (!intelligent || (typeof input.previewId === "string" && input.previewId.length === 36)) &&
      Array.isArray(input.paths) && input.paths.length <= (intelligent ? 12 : 6) &&
      input.paths.every(file => typeof file === "string" && file.length <= 180);
    if (!prepare && !discard) invalid();
    const generation = backend.sessionGeneration();
    const result = await backend.prepareTaskPack(input);
    verifySession(event, generation);
    return result;
  });
  handle("desktop:task-pack-prepare-revision", async (event, input) => {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).sort().join(",") !== "baseRevisionId,markdown,packId" ||
        !validId(input.packId) || !validId(input.baseRevisionId) ||
        typeof input.markdown !== "string" || Buffer.byteLength(input.markdown) > 24_576) invalid();
    const generation = backend.sessionGeneration();
    const prepared = await backend.prepareTaskPackRevision(input);
    verifySession(event, generation);
    return prepared;
  });
  handle("desktop:task-pack-save", async (event, draftId, documentSha256, language) => {
    if (!validToken(draftId) || !validToken(documentSha256)) invalid();
    if (selecting || taskDialog) throw new Error("task_pack_busy");
    taskDialog = true;
    try {
      const generation = backend.sessionGeneration();
      const draft = await backend.describeTaskPack(draftId);
      verifySession(event, generation);
      if (draft.documentSha256 !== documentSha256) throw new Error("task_pack_stale");
      if (!await confirmTaskPack(draft, language === "ru")) return null;
      verifySession(event, generation);
      const result = await backend.saveTaskPackFromHost(draftId, draft.documentSha256);
      verifySession(event, generation);
      return result;
    } finally { taskDialog = false; }
  });
  handle("desktop:task-pack-saved", async (event, packId, revisionId) => {
    if (!validId(packId) || (revisionId !== undefined && !validId(revisionId))) invalid();
    const generation = backend.sessionGeneration();
    const result = await backend.readSavedTaskPack(packId, revisionId);
    verifySession(event, generation);
    return result;
  });
  handle("desktop:task-pack-copy", async (event, packId, revisionId) => {
    if (!validId(packId) || (revisionId !== undefined && !validId(revisionId))) invalid();
    const generation = backend.sessionGeneration();
    const pack = await backend.readSavedTaskPack(packId, revisionId);
    verifySession(event, generation);
    copyTaskPackText(pack.markdown);
    return true;
  });
  handle("desktop:task-pack-export", async (event, packId, language, format = "md", revisionId) => {
    if (!validId(packId) || (revisionId !== undefined && !validId(revisionId)) || !["md", "txt"].includes(format)) invalid();
    if (selecting || taskDialog) throw new Error("task_pack_busy");
    taskDialog = true;
    try {
      const generation = backend.sessionGeneration();
      const pack = await backend.readSavedTaskPack(packId, revisionId);
      verifySession(event, generation);
      const destination = await chooseExport(pack.id, language === "ru", format);
      if (!destination) return false;
      verifySession(event, generation);
      const selection = captureDestination(destination, format);
      const current = await backend.taskPackExportInfo(packId, pack.revisionId);
      verifySession(event, generation);
      if (current.documentSha256 !== pack.documentSha256) throw new Error("task_pack_stale");
      if (format === "txt" && current.textSha256 !== pack.textSha256) throw new Error("task_pack_stale");
      exportTaskPack(selection, format === "txt" ? current.text : current.markdown,
        format === "txt" ? current.textSha256 : current.documentSha256, [...protectedDirectories, ...current.roots]);
      return true;
    } finally { taskDialog = false; }
  });
  return () => { for (const name of channels) ipcMain.removeHandler(name); };
}
module.exports = { registerDesktopBridge };
