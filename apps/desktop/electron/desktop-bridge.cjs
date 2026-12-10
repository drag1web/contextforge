const path = require("node:path");
const { trustedFrame } = require("./ipc-authority.cjs");
const { isDocumentFailure } = require("../../../packages/shared/src/desktopTransport.cjs");
const { captureDestination, exportTaskPack, exportAgentsMarkdown, exportReport, maxAgentsMarkdownBytes } = require("./task-pack-export.cjs");
const { parseReportExport, manifestTemplate, validationArchive } = require("./reports-export.cjs");
const { workspaceReport } = require("./workspace-report.cjs");
const validId = value => Number.isSafeInteger(value) && value > 0;
const validToken = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const invalid = () => { throw new Error("task_pack_invalid"); };
function checkAgentsMarkdown(markdown) {
  if (typeof markdown !== "string" || Buffer.byteLength(markdown, "utf8") > maxAgentsMarkdownBytes || !markdown.trim()) {
    throw new Error("agents_document_invalid_text");
  }
}
// Trusted host assembly. chooseRoot is main's native dialog, never a renderer callback.
function registerDesktopBridge({ ipcMain, window, approvedUrl, backend, githubAuth, openGitHubRepository, discordPresence, confirmDiscordPresence, chooseRoot, chooseProjectTrust, confirmProjectTrustRevocation,
  confirmTaskPack, chooseExport, chooseAgentsExport, chooseReportExport, confirmAgentsWrite, copyTaskPackText, protectedDirectories,
  windowsIntegrations, refreshWindowsLanguage, mcpConfiguration, confirmMcpClient, confirmMcpTaskPack, copyMcpConfiguration }) {
  let selecting = false, restarting = null, taskDialog = false;
  let agentsPublication = null;
  let selectionGeneration = 0;
  const channels = [];
  function notifyGitHubProjectAccess() {
    if (!window.isDestroyed() && window.webContents.getURL() === approvedUrl) {
      window.webContents.send("desktop:github-project-access-changed");
    }
  }
  const handle = (name, action) => {
    channels.push(name);
    ipcMain.handle(name, async (event, ...args) => {
      try { trustedFrame(event, window, approvedUrl); }
      catch { return { desktopIpcError: "desktop_ipc_denied" }; }
      try { return await action(event, ...args); }
      catch (error) {
        const code = isDocumentFailure(error?.message) ? error.message : "desktop_ipc_failed";
        return { desktopIpcError: code };
      }
    });
  };
  handle("desktop:request", (_event, input) => backend.request(input));
  if (githubAuth) {
    handle("desktop:github-status", () => githubAuth.status());
    handle("desktop:github-start", () => githubAuth.start());
    handle("desktop:github-poll", (_event, sessionId) => githubAuth.poll(sessionId));
    handle("desktop:github-cancel", (_event, sessionId) => githubAuth.cancel(sessionId));
    handle("desktop:github-disconnect", () => githubAuth.disconnect());
    handle("desktop:github-open-device", (_event, sessionId) => githubAuth.openDevice(sessionId));
    handle("desktop:github-open-profile", () => githubAuth.openProfile());
  }
  if (discordPresence) {
    let consentInFlight = false, consentRevision = 0;
    handle("desktop:discord-status", () => discordPresence.status());
    handle("desktop:discord-activity", (_event, activity) => discordPresence.setActivity(activity));
    handle("desktop:discord-consent", async (event, enabled, language) => {
      if (typeof enabled !== "boolean" || !["ru", "en"].includes(language)) throw new Error("discord_request_invalid");
      if (!enabled) {
        consentRevision++;
        return discordPresence.setEnabled(false);
      }
      if (consentInFlight || discordPresence.status().enabled) return discordPresence.status();
      consentInFlight = true;
      const revision = consentRevision;
      try {
        if (await confirmDiscordPresence(language === "ru")) {
          trustedFrame(event, window, approvedUrl);
          if (revision === consentRevision) return discordPresence.setEnabled(true);
        }
        return discordPresence.status();
      } finally { consentInFlight = false; }
    });
  }
  if (windowsIntegrations) {
    handle("desktop:windows-integrations-status", () => windowsIntegrations.status());
    handle("desktop:windows-integration-set", (_event, key, enabled) => windowsIntegrations.setEnabled(key, enabled));
    handle("desktop:windows-integrations-language", event =>
      refreshWindowsLanguage(() => trustedFrame(event, window, approvedUrl)));
    handle("desktop:windows-notification", (_event, kind) => windowsIntegrations.show(window, kind));
  }
  if (mcpConfiguration) {
    let mcpDialog = false;
    const status = async () => ({
      ...await backend.mcpStatus(), configuration: mcpConfiguration(),
    });
    handle("desktop:mcp-status", status);
    handle("desktop:mcp-self-test", async event => {
      if (!mcpConfiguration().ready) throw new Error("desktop_mcp_unavailable");
      const generation = backend.sessionGeneration();
      await backend.mcpSelfTest();
      verifySession(event, generation);
    });
    handle("desktop:mcp-set-enabled", async (_event, enabled) => {
      if (typeof enabled !== "boolean") throw new Error("desktop_mcp_invalid");
      await backend.setMcpEnabled(enabled);
      return status();
    });
    handle("desktop:mcp-disconnect", async () => {
      await backend.disconnectMcp();
      return status();
    });
    handle("desktop:mcp-set-create", async (_event, enabled) => {
      if (typeof enabled !== "boolean") throw new Error("desktop_mcp_invalid");
      await backend.setMcpCreatePermission(enabled);
      return status();
    });
    handle("desktop:mcp-review-create", async (event, language) => {
      if (!["ru", "en"].includes(language) || mcpDialog || taskDialog) throw new Error("desktop_mcp_invalid");
      mcpDialog = taskDialog = true;
      try {
        const generation = backend.sessionGeneration();
        const accessEpoch = selectionGeneration;
        const pending = await backend.pendingMcpCreate();
        verifySession(event, generation);
        if (!pending) return { kind: "unavailable" };
        const accepted = await confirmMcpTaskPack(pending, language === "ru");
        verifySession(event, generation);
        const result = await backend.completeMcpCreate(pending.id, accepted);
        verifySession(event, generation);
        if (result?.kind === "review" && accessEpoch !== selectionGeneration) return { kind: "unavailable" };
        return result;
      } finally { mcpDialog = taskDialog = false; }
    });
    handle("desktop:mcp-review-client", async (event, language) => {
      if (!["ru", "en"].includes(language) || mcpDialog) throw new Error("desktop_mcp_invalid");
      mcpDialog = true;
      try {
        const generation = backend.sessionGeneration();
        const pending = await backend.pendingMcpClient();
        verifySession(event, generation);
        if (pending && /^[a-f0-9]{32}$/u.test(pending.id) && /^\d{6}$/u.test(pending.code)) {
          const allowed = await confirmMcpClient(pending.code, language === "ru");
          verifySession(event, generation);
          if (allowed) await backend.approveMcpClient(pending.id);
          else await backend.rejectMcpClient(pending.id);
        }
        return status();
      } finally { mcpDialog = false; }
    });
    handle("desktop:mcp-copy-config", (_event, kind) => {
      const configuration = mcpConfiguration();
      if (!configuration.ready || (kind !== "command" && kind !== "config")) return false;
      copyMcpConfiguration(configuration[kind]);
      return true;
    });
  }
  handle("desktop:github-repository", async (event, input) => {
    if (!input || typeof input !== "object" || !validId(input.projectId) ||
        Object.keys(input).some(key => !["projectId", "action", "owner", "repo"].includes(key)) ||
        !["inspect", "link_origin", "link_manual", "refresh", "unlink", "open"].includes(input.action) ||
        (input.action === "link_manual"
          ? typeof input.owner !== "string" || input.owner.length > 39 || typeof input.repo !== "string" || input.repo.length > 104
          : Object.keys(input).length !== 2)) return { kind: "invalid_repository" };
    if (backend.status().state !== "ready") return { kind: "unavailable" };
    const session = backend.sessionGeneration(), access = selectionGeneration;
    try {
      const reply = await backend.githubRepository(input.action === "open" ? { projectId: input.projectId, action: "inspect" } : input);
      verifySession(event, session);
      if (access !== selectionGeneration) return { kind: "access_denied" };
      if (input.action === "open" && reply.kind === "ready") {
        const url = reply.view.linked?.htmlUrl;
        if (!url || !/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+$/iu.test(url)) return { kind: "not_linked" };
        await openGitHubRepository(url);
        verifySession(event, session);
        if (access !== selectionGeneration) return { kind: "access_denied" };
      }
      return reply;
    } catch { return { kind: access !== selectionGeneration ? "access_denied" : "unavailable" }; }
  });
  handle("desktop:status", () => backend.status());
  handle("desktop:github-issues", async (event, input) => {
    if (!input || typeof input !== "object" || !validId(input.projectId) ||
        typeof input.owner !== "string" || input.owner.length > 39 || typeof input.repo !== "string" || input.repo.length > 100) return { kind: "invalid_request" };
    const keyCount = Object.keys(input).length;
    const valid = input.action === "list" && validId(input.page) && ["open", "closed", "all"].includes(input.state) && keyCount === 6 ||
      input.action === "import" && validId(input.number) && keyCount === 5 ||
      input.action === "open" && (input.number === undefined ? keyCount === 4 : validId(input.number) && keyCount === 5);
    if (!valid) return { kind: "invalid_request" };
    if (backend.status().state !== "ready") return { kind: "unavailable" };
    const session = backend.sessionGeneration(), access = selectionGeneration;
    try {
      if (input.action === "open") {
        const reply = await backend.githubRepository({ projectId: input.projectId, action: "inspect" });
        verifySession(event, session);
        if (access !== selectionGeneration || reply.kind === "access_denied") return { kind: "access_denied" };
        if (reply.kind !== "ready") return { kind: "unavailable" };
        const link = reply.view.linked;
        if (!link) return { kind: "not_linked" };
        if (link.owner !== input.owner || link.repo !== input.repo) return { kind: "link_changed" };
        if (!/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+$/iu.test(link.htmlUrl)) return { kind: "unavailable" };
        await openGitHubRepository(`${link.htmlUrl}/issues${input.number === undefined ? "" : `/${input.number}`}`);
        return { kind: "opened" };
      }
      const reply = await backend.githubIssues(input);
      verifySession(event, session);
      return access === selectionGeneration ? reply : { kind: "access_denied" };
    } catch { return { kind: access !== selectionGeneration ? "access_denied" : "unavailable" }; }
  });
  handle("desktop:restart", async () => {
    if (agentsPublication) await agentsPublication.catch(() => undefined);
    if (!restarting) {
      selectionGeneration++;
      restarting = (async () => { await backend.stop(); return backend.start(); })().finally(() => { restarting = null; });
    }
    return restarting;
  });
  handle("desktop:revoke", async () => {
    selectionGeneration++;
    await backend.revokeRoots();
    notifyGitHubProjectAccess();
    if (!window.isDestroyed() && window.webContents.getURL() === approvedUrl) window.webContents.send("desktop:state", backend.status());
    return true;
  });
  async function selectRoot(event, language, reference) {
    const restoring = reference !== undefined;
    if (selecting || taskDialog || backend.status().state !== "ready") {
      return restoring ? { status: "unavailable" } : null;
    }
    selecting = true;
    const generation = selectionGeneration;
    const launch = backend.status().generation;
    function stillCurrent() {
      trustedFrame(event, window, approvedUrl);
      const status = backend.status();
      return generation === selectionGeneration && launch === status.generation && status.state === "ready";
    }
    try {
      const ru = language === "ru";
      const root = await chooseRoot(ru);
      if (!stillCurrent()) return restoring ? { status: "unavailable" } : null;
      if (typeof root !== "string") return restoring ? { status: "cancelled" } : null;
      let project;
      try {
        const ticket = await backend.prepareProjectFromHost(root, reference);
        if (!stillCurrent() || !validToken(ticket)) return restoring ? { status: "unavailable" } : null;
        const trust = await chooseProjectTrust(root, ru, backend.status().profileMode !== "temporary");
        if (!stillCurrent()) return restoring ? { status: "unavailable" } : null;
        if (trust !== "persistent" && trust !== "session") return restoring ? { status: "cancelled" } : null;
        try { window.webContents.send("desktop:project-scan-started"); }
        catch { /* non-authoritative UI observer */ }
        project = await backend.completeProjectFromHost(ticket, trust === "persistent");
      } catch (error) {
        if (!restoring) throw error;
        return { status: stillCurrent() && error?.message === "desktop_project_wrong_root" ? "wrong-root" : "unavailable" };
      }
      if (!stillCurrent()) return restoring ? { status: "unavailable" } : null;
      if (!project || !validId(project.id) || typeof project.localPath !== "string" || typeof project.name !== "string") {
        throw new Error("desktop_reply_invalid");
      }
      notifyGitHubProjectAccess();
      return restoring ? { status: "restored", project } : project;
    } finally { selecting = false; }
  }
  handle("desktop:select-root", (event, language) => selectRoot(event, language));
  handle("desktop:restore-root", (event, reference, language) => {
    if (!validToken(reference)) return { status: "unavailable" };
    return selectRoot(event, language, reference);
  });
  handle("desktop:revoke-project-trust", async (event, reference, language) => {
    if (!validToken(reference) || selecting || taskDialog || backend.status().state !== "ready") return false;
    selecting = true;
    const launch = backend.sessionGeneration();
    const epoch = selectionGeneration;
    try {
      const name = await backend.projectTrustNameFromHost(reference);
      verifySession(event, launch);
      if (epoch !== selectionGeneration || typeof name !== "string" || name.length > 128) return false;
      if (!await confirmProjectTrustRevocation(name, language === "ru")) return false;
      verifySession(event, launch);
      if (epoch !== selectionGeneration) return false;
      selectionGeneration++;
      try { await backend.revokeProjectTrustFromHost(reference); }
      finally { notifyGitHubProjectAccess(); }
      verifySession(event, launch);
      return true;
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
    const accessEpoch = selectionGeneration;
    const result = await command(input);
    verifySession(event, generation);
    if (accessEpoch !== selectionGeneration) throw new Error("task_pack_stale");
    return result;
  };
  handle("desktop:task-pack-understand", analyze(input => backend.understandTaskPack(input)));
  handle("desktop:task-pack-preview", analyze(input => backend.previewTaskPack(input)));
  handle("desktop:task-pack-candidates", async (event, projectId) => {
    if (!validId(projectId)) invalid();
    const generation = backend.sessionGeneration();
    const accessEpoch = selectionGeneration;
    const result = await backend.taskPackCandidates(projectId);
    verifySession(event, generation);
    if (accessEpoch !== selectionGeneration) throw new Error("task_pack_stale");
    return result;
  });
  handle("desktop:task-pack-prepare", async (event, input) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || !validId(input.projectId)) invalid();
    const keys = Object.keys(input);
    const withMemory = keys.includes("projectMemoryIds");
    const withIssue = keys.includes("githubIssue"), issue = input.githubIssue;
    const shape = keys.filter(key => key !== "projectMemoryIds" && key !== "githubIssue").sort().join(",");
    const discard = !withMemory && !withIssue && shape === "discardDraftId,projectId" && validToken(input.discardDraftId);
    const intelligent = shape === "authoring,description,paths,previewId,projectId,title";
    const withAuthoring = intelligent || shape === "authoring,description,paths,projectId,title";
    const prepare = (shape === "description,paths,projectId,title" || withAuthoring) &&
      typeof input.title === "string" && input.title.length <= 100 &&
      typeof input.description === "string" && input.description.length <= (withAuthoring ? 6000 : 1500) &&
      (!withAuthoring || Buffer.byteLength(JSON.stringify(input.authoring) ?? "") <= 48_000) &&
      (!withMemory || (Array.isArray(input.projectMemoryIds) && input.projectMemoryIds.length <= 256 &&
        input.projectMemoryIds.every(validId))) &&
      (!withIssue || (issue && typeof issue === "object" && Object.keys(issue).length === 3 &&
        typeof issue.owner === "string" && issue.owner.length <= 39 && typeof issue.repo === "string" && issue.repo.length <= 100 && validId(issue.number))) &&
      (!intelligent || (typeof input.previewId === "string" && input.previewId.length === 36)) &&
      Array.isArray(input.paths) && input.paths.length <= (intelligent ? 12 : 6) &&
      input.paths.every(file => typeof file === "string" && file.length <= 180);
    if (!prepare && !discard) invalid();
    const generation = backend.sessionGeneration();
    const accessEpoch = selectionGeneration;
    const result = await backend.prepareTaskPack(input);
    verifySession(event, generation);
    if (accessEpoch !== selectionGeneration) throw new Error("task_pack_stale");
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
  handle("desktop:task-pack-copy", async (event, packId, revisionId, format = "md") => {
    if (!validId(packId) || (revisionId !== undefined && !validId(revisionId)) || !["md", "txt"].includes(format)) invalid();
    const generation = backend.sessionGeneration();
    const pack = await backend.readSavedTaskPack(packId, revisionId);
    verifySession(event, generation);
    copyTaskPackText(format === "txt" ? pack.text : pack.markdown);
    return true;
  });
  handle("desktop:agents-copy", (_event, markdown) => {
    checkAgentsMarkdown(markdown);
    copyTaskPackText(markdown);
    return true;
  });
  handle("desktop:agents-save", async (event, projectId, markdown, language) => {
    if (!validId(projectId)) throw new Error("agents_document_access");
    checkAgentsMarkdown(markdown);
    if (selecting || taskDialog) throw new Error("agents_document_busy");
    taskDialog = true;
    let prepared;
    try {
      const session = backend.sessionGeneration(), epoch = selectionGeneration;
      function current() {
        trustedFrame(event, window, approvedUrl);
        if (backend.sessionGeneration() !== session || epoch !== selectionGeneration) {
          throw new Error("agents_document_stale");
        }
      }
      prepared = await backend.prepareAgentsWrite(projectId, markdown);
      current();
      if (!await confirmAgentsWrite(prepared, language === "ru")) return false;
      current();
      agentsPublication = backend.publishAgentsWrite(prepared.id, prepared.sha256);
      try { return await agentsPublication; }
      finally { agentsPublication = null; }
    } finally {
      if (prepared) await backend.cancelAgentsWrite(prepared.id).catch(() => undefined);
      taskDialog = false;
    }
  });
  handle("desktop:agents-export", async (event, markdown, language) => {
    checkAgentsMarkdown(markdown);
    if (selecting || taskDialog) throw new Error("agents_document_busy");
    taskDialog = true;
    try {
      const generation = backend.sessionGeneration();
      const destination = await chooseAgentsExport(language === "ru");
      if (!destination) return false;
      verifySession(event, generation);
      const selection = captureDestination(destination, "md");
      const roots = await backend.agentsExportRootsFromHost();
      verifySession(event, generation);
      if (!Array.isArray(roots) || roots.some(root => typeof root !== "string")) {
        throw new Error("agents_document_export_failed");
      }
      exportAgentsMarkdown(selection, markdown, [...protectedDirectories, ...roots]);
      return true;
    } catch (error) {
      throw new Error(error?.message === "task_pack_export_destination"
        ? "agents_document_export_destination" : "agents_document_export_failed");
    } finally { taskDialog = false; }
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
  handle("desktop:reports-export", async (event, input, language) => {
    const report = parseReportExport(input, language);
    if (selecting || taskDialog) throw new Error("reports_export_busy");
    taskDialog = true;
    try {
      const generation = backend.sessionGeneration();
      const accessEpoch = selectionGeneration;
      const destination = await chooseReportExport(report, language === "ru");
      if (!destination) return false;
      verifySession(event, generation);
      const selection = captureDestination(destination, report.format);
      const roots = await backend.agentsExportRootsFromHost();
      verifySession(event, generation);
      if (!Array.isArray(roots) || roots.some(root => typeof root !== "string")) {
        throw new Error("reports_export_failed");
      }

      let content;
      if (report.kind === "workspace") {
        // Read a fresh workspace snapshot using the same READ-filtered feeds as Reports.
        const [projects, packs] = await Promise.all([
          backend.request({ method: "GET", path: "/projects" }),
          backend.request({ method: "GET", path: "/task-packs" }),
        ]);
        verifySession(event, generation);
        const registeredTotal = projects.data?.registrations?.total;
        if (projects.status !== 200 || packs.status !== 200 ||
            !Array.isArray(projects.data?.projects) || !Array.isArray(packs.data?.taskPacks) ||
            !Number.isSafeInteger(registeredTotal) || registeredTotal < projects.data.projects.length) {
          throw new Error("reports_export_incomplete");
        }
        content = await workspaceReport(projects.data.projects, packs.data.taskPacks, report.format, language, report.date, registeredTotal);
        verifySession(event, generation);
      } else {
        content = report.kind === "manifest" ? manifestTemplate(language) : validationArchive(report.run, language);
      }
      if (report.kind !== "manifest" && accessEpoch !== selectionGeneration) throw new Error("reports_export_stale");
      exportReport(selection, content, [...protectedDirectories, ...roots]);
      return { fileName: path.basename(destination) };
    } catch (error) {
      if (error?.message === "reports_export_incomplete" || error?.message === "reports_export_stale") throw error;
      throw new Error(error?.message === "task_pack_export_destination" ? "reports_export_destination" : "reports_export_failed");
    } finally { taskDialog = false; }
  });
  return () => { for (const name of channels) ipcMain.removeHandler(name); };
}
module.exports = { registerDesktopBridge };
