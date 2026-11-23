import { LocalTaskPackError } from "./localTaskPacks.js";
import { SqliteStorageError } from "../storage/sqliteWriter.js";

// Only the held Electron child IPC channel initializes this process.
if (!process.send || !process.connected) throw new Error("desktop_parent_required");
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
        if (input.type === "approve-root" && typeof input.root === "string") value = await server.approve(input.root);
        else if (input.type === "revoke-roots") {
          server.revoke();
          for (const controller of analyses.values()) controller.abort();
        }
        else if (input.type === "diagnostics") value = (await import("./projectAccess.js")).acquisitionCounts();
        else if (input.type === "task-pack-understand") value = await server.taskAnalysis.understand(input.payload, signal);
        else if (input.type === "task-pack-preview") value = await server.taskAnalysis.composer(input.payload, signal);
        else if (input.type === "task-pack-candidates") value = await server.taskPacks.candidates(input.payload);
        else if (input.type === "task-pack-prepare") value = await server.taskPacks.prepare(input.payload);
        else if (input.type === "task-pack-prepare-revision") value = await server.taskPacks.prepareRevision(input.payload);
        else if (input.type === "task-pack-describe") value = server.taskPacks.describe(input.payload);
        else if (input.type === "task-pack-save") value = await server.taskPacks.save(input.payload);
        else if (input.type === "task-pack-saved") value = await server.taskPacks.saved(input.payload);
        else if (input.type === "task-pack-export") value = await server.taskPacks.exportInfo(input.payload);
        else throw new Error("invalid_operation");
        if (signal?.aborted) throw new LocalTaskPackError("task_pack_timeout");
        if (process.connected) process.send?.({ type: "control-result", requestId: input.requestId, ok: true, value });
      } catch (error) {
        const code = error instanceof LocalTaskPackError ? error.code : undefined;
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
