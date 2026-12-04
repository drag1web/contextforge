const { createHash, createHmac, timingSafeEqual, randomBytes } = require("node:crypto");
const VERSION = "contextforge-desktop-session-v1";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const random = () => randomBytes(32).toString("hex");
function equal(left, right) {
  return typeof left === "string" && typeof right === "string" && Buffer.byteLength(left) === Buffer.byteLength(right) &&
    timingSafeEqual(Buffer.from(left), Buffer.from(right));
}
function proof(secret, values) { return createHmac("sha256", secret).update(JSON.stringify([VERSION, ...values])).digest("hex"); }
function requestHeaders(secret, instance, method, resource, bytes, issued = Date.now(), nonce = random()) {
  const hash = digest(bytes), time = String(issued);
  return { "x-desktop-instance": instance, "x-desktop-nonce": nonce, "x-desktop-issued": time, "x-desktop-body": hash,
    "x-desktop-proof": proof(secret, ["request", instance, method, resource, nonce, time, hash]), "content-type": "application/json" };
}
function replyProof(secret, instance, nonce, status, bytes) { return proof(secret, ["reply", instance, nonce, status, digest(bytes)]); }
const draftId = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const draftPath = new RegExp("^/desktop-drafts/" + draftId + "$", "u");
const discardDraftPath = new RegExp("^/desktop-drafts/" + draftId + "/discard$", "u");
function isDocumentFailure(code) {
  return typeof code === "string" &&
    /^(?:(?:task_pack|agents_document|reports_export)_[a-z_]+|task_pack_additional_rules_limit:[1-9]\d{0,4})$/u.test(code);
}
function allowedRequest(method, resource) {
  if (typeof resource !== "string" || resource.length > 800 || /[?#%\\\x00-\x20]/u.test(resource)) return false;
  return method === "GET" && (resource === "/desktop-drafts" || draftPath.test(resource) || /^\/desktop-drafts\/project\/[1-9]\d*$/u.test(resource)) ||
    method === "PATCH" && draftPath.test(resource) ||
    method === "POST" && (resource === "/desktop-drafts" || discardDraftPath.test(resource)) ||
    method === "GET" && (["/projects", "/projects/registered", "/task-packs", "/task-packs/workflows/current", "/settings", "/settings/storage-status", "/templates", "/rule-profiles"].includes(resource) ||
      /^\/task-packs\/[1-9]\d*\/workflow$/u.test(resource) ||
      /^\/task-packs\/[1-9]\d*\/revisions(?:\/[1-9]\d*)?$/u.test(resource) ||
      /^\/projects\/[1-9]\d*\/(?:memories|git-head|git-worktree|git-task-pack-scope|agents-document\/preview)$/u.test(resource) ||
      /^\/projects\/[1-9]\d*\/context-files(?:\/(?:AGENTS\.md|AGENTS\.generated\.md))?$/u.test(resource)) ||
    method === "PATCH" && resource === "/settings/preferences" ||
    (method === "PUT" || method === "DELETE") && /^\/catalog\/(?:templates\/custom\.template|rules\/custom\.rule|profiles\/custom\.profile|criteria\/custom\.criteria)\.[0-9a-f-]{36}$/u.test(resource) ||
    method === "POST" && /^\/projects\/[1-9]\d*\/notes$/u.test(resource) ||
    (method === "PATCH" || method === "DELETE") && /^\/projects\/[1-9]\d*\/notes\/[1-9]\d*$/u.test(resource) ||
    method === "POST" && ["/catalog/templates", "/catalog/rules", "/catalog/profiles", "/catalog/criteria"].includes(resource) ||
    method === "POST" && /^\/task-packs\/[1-9]\d*\/transitions$/u.test(resource) ||
    method === "POST" && (/^\/projects\/[1-9]\d*\/rescan$/u.test(resource) ||
      ["/context-composer/files", "/context-composer/snippet"].includes(resource));
}
module.exports = { VERSION, digest, random, equal, proof, requestHeaders, replyProof, allowedRequest, isDocumentFailure };
