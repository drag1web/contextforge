import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import type { IncomingMessage, Server } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, isJSONRPCRequest, JSONRPCMessageSchema, type JSONRPCMessage, type RequestId } from "@modelcontextprotocol/sdk/types.js";
import { silentMcpAuditLogger } from "../mcp/mcpAudit.js";
import { CONTEXTFORGE_MCP_SERVER_NAME, type McpResultEnvelope } from "../mcp/mcpContracts.js";
import { ContextForgeMcpError } from "../mcp/mcpErrors.js";
import { ContextForgeMcpServices, type McpReadStorage } from "../mcp/mcpServices.js";
import { mcpVersion } from "../mcp/mcpVersion.js";
import { registerContextForgePrompts } from "../mcp/registerPrompts.js";
import { registerContextForgeResources } from "../mcp/registerResources.js";
import { registerContextForgeTools, type DesktopMcpCreateInput } from "../mcp/registerTools.js";
import { testDesktopMcpStdio } from "./desktopMcpSelfTest.js";
import { desktopMcpTaskInput, type createDesktopMcpTaskPacks, type DesktopMcpProject } from "./desktopMcpTaskPacks.js";

const pairingTimeout = 60_000;
const maxRequestBytes = 64 * 1024;
const maxOutstanding = 16;
const upgrade = "contextforge-mcp";
const testMethods = new Set(["initialize", "ping", "tools/list", "resources/templates/list", "prompts/list"]);
const denyTestRead = async () => { throw new Error("desktop_mcp_test_read_denied"); };
const testStorage: McpReadStorage = {
  listProjects: denyTestRead, getProjectById: denyTestRead, listProjectMemories: denyTestRead,
  listTaskPacks: denyTestRead, getTaskPackById: denyTestRead, getTaskPackRevisionHistorySnapshot: denyTestRead,
};
type IdleClientState = "ready" | "disconnected" | "error";
type ClientIssue = "declined" | "approvalExpired" | "handshakeFailed";
type TestResult =
  | { ok: true; tools: number; resources: number; prompts: number }
  | { ok: false };

class DesktopMcpTransport implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onclose?: () => void;
  private buffer: Buffer = Buffer.alloc(0);
  private readonly pending = new Map<RequestId, number | null>();

  constructor(private readonly socket: Duplex, private readonly accessEpoch: () => number | null,
    private readonly selfTest = false) {}

  async start() {
    this.socket.on("close", () => { this.pending.clear(); this.onclose?.(); });
    this.socket.on("data", (chunk: Buffer) => {
      try {
        this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
        let length: number;
        while ((length = this.buffer.indexOf(10)) !== -1) {
          if (length > maxRequestBytes || this.socket.destroyed) throw new Error();
          const message = JSONRPCMessageSchema.parse(JSON.parse(this.buffer.subarray(0, length).toString("utf8")));
          this.buffer = this.buffer.subarray(length + 1);
          if (isJSONRPCRequest(message)) {
            if (this.selfTest && !testMethods.has(message.method)) {
              this.socket.destroy();
              return;
            }
            if (this.pending.size >= maxOutstanding || this.pending.has(message.id)) throw new Error();
            this.pending.set(message.id, this.accessEpoch());
          }
          this.onmessage?.(message);
        }
        if (this.buffer.length > maxRequestBytes) throw new Error();
      } catch { this.socket.destroy(); }
    });
    this.socket.resume();
  }

  async send(message: JSONRPCMessage) {
    if (this.socket.destroyed) return;
    if ("id" in message && !("method" in message)) {
      if (message.id === undefined) return;
      const requestEpoch = this.pending.get(message.id);
      this.pending.delete(message.id);
      const currentEpoch = this.accessEpoch();
      if (requestEpoch === undefined) return;
      if (currentEpoch === null || requestEpoch !== currentEpoch) {
        message = { jsonrpc: "2.0", id: message.id, error: {
          code: ErrorCode.InvalidRequest, message: "MCP_DESKTOP_ACCESS_CHANGED: Desktop project access changed. Retry the request.",
        } };
      }
    }
    if (this.socket.writableLength > 512 * 1024) { this.socket.destroy(); return; }
    this.socket.write(JSON.stringify(message) + "\n");
  }

  async close() { this.socket.destroy(); }
}

export async function createDesktopMcp({ server, directory, port, storage, accessEpoch, taskPacks }: {
  server: Server;
  directory: string;
  port: number;
  storage: McpReadStorage;
  accessEpoch: () => number | null;
  taskPacks?: ReturnType<typeof createDesktopMcpTaskPacks>;
}) {
  const endpoint = path.join(directory, "mcp-desktop-v1.json");
  const route = "/contextforge-mcp/" + randomBytes(16).toString("hex");
  const descriptor = JSON.stringify({ port, route });
  let published = false;
  let enabled = false;
  let allowCreate = false;
  let createPermissionVersion = 0;
  let createRequest: {
    id: string;
    operation: ReturnType<typeof desktopMcpTaskInput>;
    project: DesktopMcpProject;
    digest: string;
    running: boolean;
    assertAuthorized: () => void;
    assertPermission: () => void;
    controller: AbortController;
    signal: AbortSignal;
    resolve: (value: McpResultEnvelope) => void;
    reject: (error: unknown) => void;
  } | null = null;
  let client: Duplex | null = null;
  let initialized = false;
  let idleState: IdleClientState = "ready";
  let issue: ClientIssue | null = null;
  let probe: { token: string | null; socket: Duplex | null; controller: AbortController; signal: AbortSignal } | null = null;
  let lastTest: TestResult | null = null;
  let pending: { socket: Duplex; id: string; code: string; timer: NodeJS.Timeout; rejectEarlyData: () => void } | null = null;

  function status() {
    try { createRequest?.assertAuthorized(); }
    catch { createRequest?.controller.abort(); }
    const state = !published ? "error" : !enabled ? "disabled" : pending ? "awaitingApproval" :
      client ? (initialized ? "connected" : "connecting") : idleState;
    return { available: published, enabled, pending: Boolean(pending), connected: state === "connected",
      state, issue, testing: Boolean(probe), lastTest, allowCreate,
      createRequest: createRequest ? (createRequest.running ? "running" : "awaitingApproval") : null };
  }

  function setAllowCreate(value: boolean) {
    const next = value && enabled && Boolean(taskPacks);
    if (allowCreate !== next) {
      allowCreate = next;
      createPermissionVersion++;
      createRequest?.controller.abort();
    }
    return status();
  }

  async function requestCreate(socket: Duplex, args: DesktopMcpCreateInput, callerSignal: AbortSignal) {
    if (!allowCreate || !taskPacks) throw new ContextForgeMcpError("MCP_WRITE_DISABLED", "Enable Task Pack creation in Desktop first.");
    if (args.confirmCreate !== true) throw new ContextForgeMcpError("MCP_CONFIRMATION_REQUIRED", "Set confirmCreate to true and approve this request in Desktop.");
    const epoch = accessEpoch(), version = createPermissionVersion;
    const assertPermission = () => {
      if (client !== socket || socket.destroyed || !initialized || !enabled || !allowCreate || version !== createPermissionVersion ||
          epoch === null || epoch !== accessEpoch()) {
        throw new ContextForgeMcpError("MCP_DESKTOP_ACCESS_CHANGED", "Desktop permission or project READ changed.");
      }
    };
    assertPermission();
    const operation = desktopMcpTaskInput(args);
    const project = await taskPacks.activeProject(operation.projectId);
    assertPermission();
    if (!project) throw new ContextForgeMcpError("MCP_PROJECT_NOT_FOUND", "Desktop project READ is unavailable.");
    if (createRequest) throw new ContextForgeMcpError("MCP_DESKTOP_BUSY", "A Task Pack request is already in progress.");
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, callerSignal, AbortSignal.timeout(45_000)]);
    const expired = () => new ContextForgeMcpError("MCP_CONFIRMATION_REQUIRED", "The Task Pack request expired or was cancelled.");
    const assertAuthorized = () => {
      assertPermission();
      if (signal.aborted) throw expired();
    };
    assertAuthorized();
    const digest = createHash("sha256").update(JSON.stringify([operation, project])).digest("hex");
    return new Promise<McpResultEnvelope>((resolve, reject) => {
      const request = { id: randomBytes(16).toString("hex"), operation, project, digest, running: false,
        assertAuthorized, assertPermission, controller, signal, resolve, reject };
      createRequest = request;
      signal.addEventListener("abort", () => {
        if (createRequest === request) createRequest = null;
        try { assertPermission(); }
        catch (error) { reject(error); return; }
        reject(expired());
      }, { once: true });
    });
  }

  function pendingCreate() {
    const request = createRequest;
    if (!request || request.running) return null;
    try { request.assertAuthorized(); }
    catch {
      request.controller.abort();
      return null;
    }
    const { id, operation, project, digest } = request;
    return { id, operation, projectName: project.name, digest };
  }

  async function completeCreate(id: string, accepted: boolean) {
    const request = createRequest;
    if (!taskPacks || !request || request.id !== id || request.running) return { kind: "unavailable" as const };
    request.running = true; // Consume the native decision before any async work.
    try {
      request.assertAuthorized();
      if (!accepted) {
        throw new ContextForgeMcpError("MCP_CONFIRMATION_DECLINED", "Task Pack creation was declined in Desktop.");
      }
      const outcome = await taskPacks.run(request.operation, request.project, request.assertAuthorized, request.assertPermission, request.signal);
      if (outcome.review) {
        request.assertAuthorized();
        request.reject(new ContextForgeMcpError("MCP_CONTEXT_REVIEW_REQUIRED",
          "Continue in Desktop Context Review. No Task Pack was saved."));
        return { kind: "review" as const, ...outcome.review };
      }
      request.resolve(outcome.result);
      return { kind: "saved" as const };
    } catch (error) {
      request.reject(error);
      return { kind: !accepted && error instanceof ContextForgeMcpError && error.code === "MCP_CONFIRMATION_DECLINED"
        ? "declined" as const : "unavailable" as const };
    } finally {
      if (createRequest === request) createRequest = null;
      request.controller.abort();
    }
  }

  function cancelPending(reason?: ClientIssue) {
    if (!pending) return;
    const { socket, timer } = pending;
    pending = null;
    idleState = reason === "approvalExpired" || reason === "handshakeFailed" ? "error" : "disconnected";
    issue = reason ?? null;
    clearTimeout(timer);
    socket.destroy();
  }

  function setEnabled(value: boolean) {
    if (value && !enabled) { idleState = "ready"; issue = null; }
    enabled = value && published;
    if (!enabled) {
      setAllowCreate(false);
      disconnect();
      cancelTest();
      issue = null;
      lastTest = null;
    }
    return status();
  }

  function disconnect() {
    cancelPending();
    const socket = client;
    client = null;
    initialized = false;
    createRequest?.controller.abort();
    if (socket) { idleState = "disconnected"; issue = null; }
    socket?.destroy();
    return status();
  }

  function admission(request: IncomingMessage, socket: Duplex, head: Buffer) {
    // The existing listener binds 127.0.0.1. Reject browser requests and
    // ignore the signed internal Desktop authority on this separate channel.
    if (request.url !== route || request.method !== "GET" || request.headers.upgrade !== upgrade ||
        request.headers.host !== "127.0.0.1:" + port || request.socket.remoteAddress !== "127.0.0.1" ||
        request.headers.origin !== undefined || request.headers["sec-fetch-site"] !== undefined || head.length) {
      socket.destroy();
      return;
    }
    socket.on("error", () => socket.destroy());
    const testToken = request.headers["x-contextforge-mcp-self-test"];
    if (testToken !== undefined) {
      // A Desktop-triggered, one-use diagnostic grant. It cannot reach project
      // storage and never takes the approved client's connection slot.
      if (!published || !enabled || !probe?.token || probe.signal.aborted || typeof testToken !== "string" ||
          !/^[a-f0-9]{64}$/u.test(testToken) ||
          !timingSafeEqual(Buffer.from(probe.token, "hex"), Buffer.from(testToken, "hex"))) {
        socket.destroy();
        return;
      }
      probe.token = null;
      probe.socket = socket;
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: " + upgrade +
        '\r\n\r\n{"ready":true}\n');
      void serve(socket, true);
      return;
    }
    if (!published || !enabled || pending || client) {
      socket.end(`HTTP/1.1 ${enabled ? "409 Conflict" : "403 Forbidden"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    issue = null;
    const timer = setTimeout(() => cancelPending("approvalExpired"), pairingTimeout);
    const rejectEarlyData = () => cancelPending("handshakeFailed");
    pending = { socket, id: randomBytes(16).toString("hex"), code, timer, rejectEarlyData };
    socket.once("close", () => {
      if (pending?.socket === socket) cancelPending();
      if (client === socket) {
        idleState = initialized ? "disconnected" : "error";
        issue = initialized ? null : "handshakeFailed";
        initialized = false;
        client = null;
        createRequest?.controller.abort();
      }
    });
    socket.on("data", rejectEarlyData);
    socket.once("end", () => socket.destroy());
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: " + upgrade +
      "\r\n\r\n" + JSON.stringify({ pairingCode: code }) + "\n");
  }

  async function approve(id: string) {
    if (!enabled || !pending || pending.id !== id || pending.socket.destroyed) return status();
    const { socket, timer, rejectEarlyData } = pending;
    pending = null;
    clearTimeout(timer);
    client = socket;
    socket.pause();
    socket.off("data", rejectEarlyData);
    socket.write('{"ready":true}\n');
    await serve(socket, false);
    return status();
  }

  async function serve(socket: Duplex, selfTest: boolean) {
    try {
      const mcp = new McpServer({ name: CONTEXTFORGE_MCP_SERVER_NAME, version: mcpVersion }, {
        instructions: "Discover projects and saved documents through ContextForge Desktop MCP. Local Task Pack creation requires explicit Desktop approval. " +
          "Project data requires current Desktop READ. Saved Task Packs describe context and grant no filesystem permissions.",
      });
      const readStorage = selfTest ? testStorage : storage;
      const services = new ContextForgeMcpServices(readStorage, {
        enabled: true, readProjects: true, readProjectMemory: true, readTaskPacks: true, allowCreateTaskPacks: false,
      }, undefined, true);
      registerContextForgeTools({ server: mcp, services, audit: silentMcpAuditLogger, readOnly: true,
        desktopCreate: !selfTest && taskPacks ? (args, signal) => requestCreate(socket, args, signal) : undefined });
      registerContextForgeResources(mcp, services);
      registerContextForgePrompts(mcp, async projectId => Boolean(await readStorage.getProjectById(projectId)));
      if (!selfTest) {
        const timer = setTimeout(() => socket.destroy(), 10000);
        socket.once("close", () => clearTimeout(timer));
        mcp.server.oninitialized = () => {
          clearTimeout(timer);
          if (client === socket) initialized = true;
        };
      }
      await mcp.connect(new DesktopMcpTransport(socket, selfTest ? () => 0 : accessEpoch, selfTest));
    } catch { socket.destroy(); }
  }

  function cancelTest() {
    const current = probe;
    probe = null;
    current?.controller.abort();
    current?.socket?.destroy();
  }

  async function selfTest() {
    if (!enabled || !published || probe) return status();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]);
    const current = { token: randomBytes(32).toString("hex"), socket: null, controller, signal };
    probe = current;
    lastTest = null;
    let result: TestResult;
    try {
      const counts = await testDesktopMcpStdio(endpoint, current.token, signal);
      result = { ok: true, ...counts };
    } catch { result = { ok: false }; }
    if (probe === current) {
      lastTest = result;
      cancelTest();
    }
    return status();
  }

  server.on("upgrade", admission);
  try {
    const root = await fs.lstat(directory);
    const canonical = await fs.realpath(directory);
    if (!root.isDirectory() || root.isSymbolicLink() || canonical.toLowerCase() !== directory.toLowerCase()) throw new Error();
    const temporary = endpoint + "." + randomBytes(16).toString("hex");
    try {
      await fs.writeFile(temporary, descriptor, { flag: "wx", mode: 0o600 });
      await fs.rename(temporary, endpoint);
      published = true;
    } finally { await fs.rm(temporary, { force: true }); }
  } catch { /* Leave a working Desktop with an unavailable MCP bridge. */ }

  return {
    status, setEnabled, disconnect, approve, selfTest, setAllowCreate, pendingCreate, completeCreate,
    pendingClient: () => pending && { id: pending.id, code: pending.code },
    reject: (id: string) => { if (pending?.id === id) cancelPending("declined"); return status(); },
    async close() {
      setEnabled(false);
      server.off("upgrade", admission);
      if (published) {
        published = false;
        try {
          // Remove only this backend's rendezvous. A stale record cannot select a new session.
          const entry = await fs.lstat(endpoint);
          if (entry.isFile() && !entry.isSymbolicLink() && entry.size === Buffer.byteLength(descriptor) &&
              await fs.readFile(endpoint, "utf8") === descriptor) await fs.unlink(endpoint);
        } catch { /* No rendezvous to clean up. */ }
      }
    },
  };
}
