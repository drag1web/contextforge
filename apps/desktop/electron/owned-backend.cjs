const { fork } = require("node:child_process");
const path = require("node:path");
const { random, requestHeaders, replyProof, equal, allowedRequest, isDocumentFailure } = require("../../../packages/shared/src/desktopTransport.cjs");

const STORAGE_STARTUP_CODES = new Set(["SQLITE_OWNER_CONFLICT", "SQLITE_OWNER_UNAVAILABLE",
  "SQLITE_UNSAFE_PATH", "SQLITE_PRIMARY_CHANGED", "SQLITE_PRIMARY_INVALID", "SQLITE_PUBLICATION_FAILED", "SQLITE_RESTART_REQUIRED", "SQLITE_PROFILE_MISMATCH"]);

const errorReply = (code, status = 503) => ({ status, data: { ok: false, code, message: status === 403 ? "Operation unavailable in restricted Desktop preview" : "Desktop backend disconnected" } });
class OwnedBackend {
  #child = null; #secret = ""; #instance = ""; #port = 0; #starting = null; #stopping = null;
  #state = "stopped"; #reason = null; #epoch = 0; #pending = new Map(); #terminations = new WeakMap(); #options;
  constructor({ entry, executable = process.execPath, execArgv = [], databasePath, profileMode, timeoutMs = 24_000, onState = () => {} }) {
    this.#options = { entry, executable, execArgv, databasePath, profileMode, timeoutMs, onState };
  }
  status() {
    return { state: this.#state, generation: this.#epoch,
      ...(this.#options.profileMode && { profileMode: this.#options.profileMode }),
      ...(this.#reason && { storageError: this.#reason }) };
  }
  #set(state, reason = null) { this.#state = state; this.#reason = reason; try { this.#options.onState(this.status()); } catch { /* non-authoritative UI observer */ } }
  async start() {
    if (this.#stopping) await this.#stopping;
    if (this.#state === "ready") return this.status();
    if (this.#starting) return this.#starting;
    const epoch = ++this.#epoch;
    this.#starting = this.#launch(epoch).finally(() => { this.#starting = null; });
    return this.#starting;
  }
  async #launch(epoch) {
    if (this.#child) throw new Error("desktop_child_still_owned");
    this.#set("starting");
    const secret = random(), instance = random();
    if (epoch !== this.#epoch) throw new Error("desktop_start_cancelled");
    this.#secret = secret; this.#instance = instance;
    const env = {};
    for (const name of ["SystemRoot", "WINDIR", "TEMP", "TMP"]) if (process.env[name]) env[name] = process.env[name];
    env.ELECTRON_RUN_AS_NODE = "1";
    env.TSX_DISABLE_CACHE = "1";
    const child = fork(this.#options.entry, [], { execPath: this.#options.executable, execArgv: this.#options.execArgv,
      cwd: path.dirname(this.#options.entry), env, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    this.#child = child;
    child.once("close", () => {
      if (this.#child !== child) return;
      this.#child = null; this.#secret = ""; this.#instance = ""; this.#port = 0;
      for (const callback of this.#pending.values()) callback(new Error("desktop_disconnected"));
      this.#pending.clear();
      if (this.#state !== "stopping" && this.#state !== "failed") this.#set("disconnected");
    });
    try {
      await new Promise((resolve, reject) => {
        let verifying = false, settled = false;
        const finish = error => {
          if (settled) return; settled = true; clearTimeout(timer);
          child.removeListener("message", ready); child.removeListener("error", failed); child.removeListener("close", failed);
          error ? reject(error) : resolve();
        };
        const failed = () => finish(new Error("desktop_startup_failed"));
        const timer = setTimeout(() => finish(new Error("desktop_startup_timeout")), this.#options.timeoutMs);
        const ready = async message => {
          if (verifying) return;
          if (message?.type === "bootstrap-failed") {
            finish(new Error(STORAGE_STARTUP_CODES.has(message.code) ? message.code : "desktop_startup_failed"));
            return;
          }
          if (!message || message.type !== "ready" || message.instance !== instance || message.pid !== child.pid ||
              !Number.isSafeInteger(message.port) || message.port < 1 || message.port > 65535) { finish(new Error("desktop_ready_invalid")); return; }
          verifying = true;
          try {
            const result = await this.#http("GET", "/health", undefined, { secret, instance, port: message.port });
            if (result.status !== 200 || result.data?.instance !== instance || epoch !== this.#epoch || this.#child !== child) throw new Error();
            this.#port = message.port; finish();
          } catch { finish(new Error("desktop_ready_invalid")); }
        };
        child.on("message", ready); child.once("error", failed); child.once("close", failed);
        child.send({ type: "initialize", credential: secret, instance, databasePath: this.#options.databasePath,
          localProfile: this.#options.profileMode === "local" }, error => { if (error) failed(); });
      });
      if (epoch !== this.#epoch || this.#child !== child) throw new Error("desktop_start_cancelled");
      child.on("message", message => {
        if (this.#child !== child || message?.type !== "control-result") return;
        const callback = this.#pending.get(message.requestId);
        if (callback) {
          this.#pending.delete(message.requestId);
          const code = isDocumentFailure(message.code) || message.code === "desktop_project_wrong_root"
            ? message.code : "project_access_denied";
          callback(message.ok ? null : new Error(code), message.value);
        }
      });
      this.#set("ready"); return this.status();
    } catch (error) {
      await this.#terminate(child);
      if (epoch === this.#epoch) { this.#secret = ""; this.#instance = ""; this.#port = 0; this.#set("failed", STORAGE_STARTUP_CODES.has(error.message) ? error.message : null); }
      throw error;
    }
  }
  async #http(method, resource, body, endpoint = { secret: this.#secret, instance: this.#instance, port: this.#port }) {
    const bytes = body === undefined ? "" : JSON.stringify(body);
    if (Buffer.byteLength(bytes) > 64 * 1024) throw new Error("desktop_request_limit");
    const headers = requestHeaders(endpoint.secret, endpoint.instance, method, `/api${resource}`, bytes);
    const response = await fetch(`http://127.0.0.1:${endpoint.port}/api${resource}`, { method, headers, redirect: "error", signal: AbortSignal.timeout(10_000),
      ...(body === undefined ? {} : { body: bytes }) });
    const reader = response.body?.getReader(), parts = []; let length = 0;
    if (!reader) throw new Error("desktop_reply_invalid");
    try {
      for (;;) { const item = await reader.read(); if (item.done) break; length += item.value.length;
        if (length > 4 * 1024 * 1024) throw new Error("desktop_response_limit"); parts.push(Buffer.from(item.value)); }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    const raw = Buffer.concat(parts);
    if (!equal(response.headers.get("x-desktop-reply"), replyProof(endpoint.secret, endpoint.instance, headers["x-desktop-nonce"], response.status, raw))) throw new Error("desktop_reply_invalid");
    const data = JSON.parse(raw.toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.ok !== "boolean" ||
        data.ok !== (response.status >= 200 && response.status < 300)) throw new Error("desktop_reply_invalid");
    return { status: response.status, data };
  }
  async request(input) {
    try {
      if (!input || typeof input !== "object" || Array.isArray(input) || !allowedRequest(input.method, input.path) ||
          Object.keys(input).some(k => !["method", "path", "body"].includes(k)) || Buffer.byteLength(JSON.stringify(input)) > 64 * 1024 ||
          (input.method === "GET" && input.body !== undefined)) return errorReply("desktop_operation_denied", 403);
      if (this.#state !== "ready") return errorReply("desktop_disconnected");
      const epoch = this.#epoch;
      const reply = await this.#http(input.method, input.path, input.body);
      return epoch === this.#epoch && this.#state === "ready" ? reply : errorReply("desktop_disconnected");
    } catch { return errorReply("desktop_transport_failed"); }
  }
  async #control(type, args = {}, timeoutMs = 7000) {
    if (this.#state !== "ready" || !this.#child || this.#pending.size >= 32) throw new Error("desktop_disconnected");
    const child = this.#child, requestId = random();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        if (type === "task-pack-understand" || type === "task-pack-preview") {
          if (child.connected) child.send({ type: "cancel-analysis", requestId }, () => {});
          reject(new Error("task_pack_timeout"));
        } else reject(new Error("desktop_control_timeout"));
      }, timeoutMs);
      this.#pending.set(requestId, (error, value) => {
        clearTimeout(timer);
        if (this.#child !== child || this.#state !== "ready") reject(new Error("desktop_disconnected"));
        else if (error) reject(error);
        else resolve(value);
      });
      child.send({ type, requestId, ...args }, error => { if (error) { const callback=this.#pending.get(requestId);this.#pending.delete(requestId);callback?.(new Error("desktop_disconnected")); } });
    });
  }
  prepareProjectFromHost(root, reference) { return this.#control("prepare-project", { root, reference }); }
  completeProjectFromHost(ticket, remember) { return this.#control("complete-project", { ticket, remember }); }
  projectTrustNameFromHost(reference) { return this.#control("project-trust-name", { reference }); }
  revokeProjectTrustFromHost(reference) { return this.#control("revoke-project-trust", { reference }); }
  revokeRoots() { return this.#control("revoke-roots"); }
  retireLegacyGitHubCredential() { return this.#control("retire-legacy-github-credential"); }
  githubRepository(payload) { return this.#control("github-repository", { payload }); }
  githubIssues(payload) { return this.#control("github-issues", { payload }); }
  mcpStatus() { return this.#control("mcp-status"); }
  mcpSelfTest() { return this.#control("mcp-self-test", {}, 12000); }
  setMcpEnabled(enabled) { return this.#control("mcp-enable", { enabled }); }
  disconnectMcp() { return this.#control("mcp-disconnect"); }
  pendingMcpClient() { return this.#control("mcp-pending"); }
  setMcpCreatePermission(enabled) { return this.#control("mcp-create-permission", { enabled }); }
  pendingMcpCreate() { return this.#control("mcp-create-pending"); }
  completeMcpCreate(createId, accepted) { return this.#control("mcp-create-complete", { createId, accepted }, 45000); }
  approveMcpClient(peerId) { return this.#control("mcp-approve", { peerId }); }
  rejectMcpClient(peerId) { return this.#control("mcp-reject", { peerId }); }
  diagnosticsFromHost() { return this.#control("diagnostics"); }
  sessionGeneration() {
    if (this.#state !== "ready") throw new Error("desktop_disconnected");
    return this.#epoch;
  }
  understandTaskPack(payload) { return this.#control("task-pack-understand", { payload }); }
  previewTaskPack(payload) { return this.#control("task-pack-preview", { payload }); }
  taskPackCandidates(projectId) { return this.#control("task-pack-candidates", { payload: { projectId } }); }
  prepareTaskPack(payload) { return this.#control("task-pack-prepare", { payload }); }
  prepareTaskPackRevision(payload) { return this.#control("task-pack-prepare-revision", { payload }); }
  describeTaskPack(draftId) { return this.#control("task-pack-describe", { payload: { draftId } }); }
  saveTaskPackFromHost(draftId, documentSha256) {
    return this.#control("task-pack-save", { payload: { draftId, documentSha256 } });
  }
  readSavedTaskPack(packId, revisionId) { return this.#control("task-pack-saved", { payload: { packId, ...(revisionId !== undefined && { revisionId }) } }); }
  taskPackExportInfo(packId, revisionId) { return this.#control("task-pack-export", { payload: { packId, ...(revisionId !== undefined && { revisionId }) } }); }
  agentsExportRootsFromHost() { return this.#control("agents-export-roots"); }
  prepareAgentsWrite(projectId, markdown) { return this.#control("agents-prepare-write", { projectId, markdown }); }
  publishAgentsWrite(ticket, sha256) { return this.#control("agents-publish-write", { ticket, sha256 }); }
  cancelAgentsWrite(ticket) { return this.#control("agents-cancel-write", { ticket }); }
  #terminate(child) {
    const previous = this.#terminations.get(child); if (previous) return previous;
    const work = new Promise((resolve, reject) => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) { resolve(); return; }
      const kill = setTimeout(() => child.kill(), 4000);
      const last = setTimeout(() => { clearTimeout(kill); reject(new Error("desktop_shutdown_incomplete")); }, 8000);
      child.once("close", () => { clearTimeout(kill); clearTimeout(last); resolve(); });
      if (child.connected) child.send({ type: "shutdown" }, () => {}); else child.kill();
    });
    this.#terminations.set(child, work); return work;
  }
  async stop() {
    if (this.#stopping) return this.#stopping;
    ++this.#epoch; this.#set("stopping"); this.#secret = ""; this.#instance = ""; this.#port = 0;
    this.#stopping = (async () => {
      const child = this.#child;
      if (child) await this.#terminate(child);
      if (this.#starting) await this.#starting.catch(() => {});
      if (this.#child && this.#child.pid && this.#child.exitCode === null && this.#child.signalCode === null) throw new Error("desktop_shutdown_incomplete");
      this.#set("stopped");
    })().finally(() => { this.#stopping = null; });
    return this.#stopping;
  }
}
module.exports = { OwnedBackend, allowedRequest };
