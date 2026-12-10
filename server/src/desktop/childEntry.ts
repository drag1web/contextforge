import { LocalTaskPackError } from "./localTaskPacks.js";
import { SqliteStorageError } from "../storage/sqliteWriter.js";
import { AgentsDocumentError } from "./windowsAgentsDocument.js";

// Only the held Electron child IPC channel initializes this process.
if (!process.send || !process.connected) throw new Error("desktop_parent_required");
const validTicket = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
let initialized = false, closing = false;
const analyses = new Map<string, AbortController>();
let server: Awaited<ReturnType<typeof import("./ownedServer.js")["startOwnedServer"]>> | undefined;
async function close() {
  if (closing) return; closing = true;
  for (const controller of analyses.values()) controller.abort();
  try { await server?.close(); process.exit(0); }
  catch { process.exit(1); }
}
process.on("disconnect", () => { void close(); });
process.on("message", async (message: unknown) => {
  try {
    if (!message || typeof message !== "object" || closing) throw new Error("invalid_message");
    const input = message as Record<string, unknown>;
    if (input.type === "initialize" && !initialized) {
      initialized = true;
      if (typeof input.credential !== "string" || typeof input.instance !== "string" ||
          typeof input.databasePath !== "string" ||
          (input.localProfile !== undefined && typeof input.localProfile !== "boolean")) throw new Error("invalid_initialize");
      server = await (await import("./ownedServer.js")).startOwnedServer({
        credential: input.credential, instance: input.instance, databasePath: input.databasePath,
        localProfile: input.localProfile === true,
      });
      if (!process.connected || closing) { await server.close(); process.exit(0); }
      process.send?.({ type: "ready", pid: process.pid, instance: input.instance, port: server.port });
    } else if (input.type === "shutdown") { await close(); }
    else if (server && typeof input.requestId === "string" && /^[a-f0-9]{64}$/u.test(input.requestId)) {
      if (input.type === "cancel-analysis") { analyses.get(input.requestId)?.abort(); return; }
      const analysis = input.type === "task-pack-understand" || input.type === "task-pack-preview";
      const controller = analysis ? new AbortController() : undefined;
      if (controller) analyses.set(input.requestId, controller);
      const signal = controller && AbortSignal.any([controller.signal, AbortSignal.timeout(6200)]);
      try {
        let value: unknown;
        if (input.type === "prepare-project" && typeof input.root === "string" &&
            (input.reference === undefined || validTicket(input.reference))) {
          value = await server.prepareProject(input.root, input.reference);
        }
        else if (input.type === "complete-project" && validTicket(input.ticket) && typeof input.remember === "boolean") {
          value = await server.completeProject(input.ticket, input.remember);
        }
        else if (input.type === "project-trust-name" && validTicket(input.reference)) {
          value = await server.projectName(input.reference);
        }
        else if (input.type === "revoke-project-trust" && validTicket(input.reference)) {
          await server.revokeProjectTrust(input.reference);
          for (const controller of analyses.values()) controller.abort();
        }
        else if (input.type === "revoke-roots") {
          server.revoke();
          for (const controller of analyses.values()) controller.abort();
        }
        else if (input.type === "diagnostics") value = (await import("./projectAccess.js")).acquisitionCounts();
        else if (input.type === "retire-legacy-github-credential") await server.retireLegacyGitHubCredential();
        else if (input.type === "github-repository") value = await server.githubRepository(input.payload);
        else if (input.type === "github-issues") value = await server.githubIssues(input.payload);
        else if (input.type === "mcp-status") value = server.mcp.status();
        else if (input.type === "mcp-self-test") value = await server.mcp.selfTest();
        else if (input.type === "mcp-enable" && typeof input.enabled === "boolean") value = server.mcp.setEnabled(input.enabled);
        else if (input.type === "mcp-disconnect") value = server.mcp.disconnect();
        else if (input.type === "mcp-pending") value = server.mcp.pendingClient();
        else if (input.type === "mcp-create-permission" && typeof input.enabled === "boolean") {
          value = server.mcp.setAllowCreate(input.enabled);
        }
        else if (input.type === "mcp-create-pending") value = server.mcp.pendingCreate();
        else if (input.type === "mcp-create-complete" && typeof input.createId === "string" &&
            /^[a-f0-9]{32}$/u.test(input.createId) && typeof input.accepted === "boolean") {
          value = await server.mcp.completeCreate(input.createId, input.accepted);
        }
        else if (typeof input.peerId === "string" && /^[a-f0-9]{32}$/u.test(input.peerId) && input.type === "mcp-approve") {
          value = await server.mcp.approve(input.peerId);
        }
        else if (typeof input.peerId === "string" && /^[a-f0-9]{32}$/u.test(input.peerId) && input.type === "mcp-reject") {
          value = server.mcp.reject(input.peerId);
        }
        else if (input.type === "task-pack-understand") value = await server.taskAnalysis.understand(input.payload, signal);
        else if (input.type === "task-pack-preview") value = await server.taskAnalysis.composer(input.payload, signal);
        else if (input.type === "task-pack-candidates") value = await server.taskPacks.candidates(input.payload);
        else if (input.type === "task-pack-prepare") value = await server.taskPacks.prepare(input.payload);
        else if (input.type === "task-pack-prepare-revision") value = await server.taskPacks.prepareRevision(input.payload);
        else if (input.type === "task-pack-describe") value = server.taskPacks.describe(input.payload);
        else if (input.type === "task-pack-save") value = await server.taskPacks.save(input.payload);
        else if (input.type === "task-pack-saved") value = await server.taskPacks.saved(input.payload);
        else if (input.type === "task-pack-export") value = await server.taskPacks.exportInfo(input.payload);
        else if (input.type === "agents-export-roots") value = await server.projectExportRoots();
        else if (input.type === "agents-prepare-write" && typeof input.projectId === "number" && typeof input.markdown === "string") {
          value = await server.agentsDocument.prepare(input.projectId, input.markdown);
        }
        else if (input.type === "agents-cancel-write" && validTicket(input.ticket)) server.agentsDocument.cancel(input.ticket);
        else if (input.type === "agents-publish-write" && validTicket(input.ticket) && validTicket(input.sha256)) {
          value = await server.agentsDocument.publish(input.ticket, input.sha256);
        }
        else throw new Error("invalid_operation");
        if (signal?.aborted) throw new LocalTaskPackError("task_pack_timeout");
        if (process.connected) process.send?.({ type: "control-result", requestId: input.requestId, ok: true, value });
      } catch (error) {
        const code = error instanceof LocalTaskPackError || error instanceof AgentsDocumentError ? error.code :
          input.type === "prepare-project" && error instanceof Error && error.message === "desktop_project_wrong_root"
            ? error.message : undefined;
        if (process.connected) process.send?.({ type: "control-result", requestId: input.requestId, ok: false, code });
      } finally { if (controller) analyses.delete(input.requestId); }
    } else throw new Error("invalid_message");
  } catch (error) {
    const code = error instanceof SqliteStorageError ? error.code : undefined;
    if (process.connected) process.send?.({ type: "bootstrap-failed", ...(code && { code }) }, () => process.exit(1));
    else process.exit(1);
  }
});
setTimeout(() => { if (!initialized) process.exit(1); }, 5000).unref();
