import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import type { createProjectAccess } from "./projectAccess.js";
import { AgentsDocumentError, runAgentsFile } from "./windowsAgentsDocument.js";

type Project = { name: string; localPath: string; storageId: number };
type Access = Pick<ReturnType<typeof createProjectAccess>, "agentsRootPin">;

export function createLocalAgentsDocument(access: Access, findProject: (id: number) => Project | undefined, now = Date.now) {
  let pending: {
    id: string;
    projectId: number;
    project: Project;
    grant: string;
    expires: number;
    expected: string;
    sha256: string;
    content: string;
  } | undefined;

  async function rootPin(project: Project) {
    try { return await access.agentsRootPin(project.localPath); }
    catch { throw new AgentsDocumentError("agents_document_access"); }
  }

  async function prepare(projectId: number, markdown: string) {
    if (!Number.isSafeInteger(projectId) || projectId < 1 || typeof markdown !== "string" ||
        Buffer.byteLength(markdown, "utf8") > 1_048_576 || !markdown.trim()) {
      throw new AgentsDocumentError("agents_document_invalid_text");
    }
    const project = findProject(projectId);
    if (!project) throw new AgentsDocumentError("agents_document_access");
    const pin = await rootPin(project);
    const expected = runAgentsFile(pin, { kind: "inspect" });
    const id = randomBytes(32).toString("hex");
    const bytes = Buffer.from(markdown, "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    pending = {
      id, projectId, project, grant: pin.generation, expires: Math.min(pin.expires, now() + 90_000),
      expected, sha256, content: bytes.toString("base64"),
    };
    return { id, sha256, projectName: project.name, target: path.join(pin.root, "AGENTS.md"), overwrite: expected !== "missing" };
  }

  async function publish(id: string, sha256: string) {
    const grant = pending;
    if (!grant || grant.id !== id) throw new AgentsDocumentError("agents_document_stale");
    pending = undefined;
    if (grant.sha256 !== sha256 || now() >= grant.expires) throw new AgentsDocumentError("agents_document_stale");

    const project = findProject(grant.projectId);
    if (!project || project.localPath !== grant.project.localPath || project.storageId !== grant.project.storageId) {
      throw new AgentsDocumentError("agents_document_access");
    }
    const pin = await rootPin(project);
    if (pin.generation !== grant.grant) throw new AgentsDocumentError("agents_document_access");
    if (now() >= grant.expires) throw new AgentsDocumentError("agents_document_stale");
    // The short native call is synchronous in the owned child. A queued revoke
    // cannot report completion before the transaction commits or rolls back.
    runAgentsFile({ ...pin, expires: Math.min(pin.expires, grant.expires) }, {
      kind: "publish", expected: grant.expected, sha256, content: grant.content,
    });
    return true;
  }

  return {
    prepare, publish,
    cancel(id: string) { if (pending?.id === id) pending = undefined; },
  };
}
