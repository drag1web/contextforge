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
function allowedRequest(method, resource) {
  if (typeof resource !== "string" || resource.length > 800 || /[?#%\\\x00-\x20]/u.test(resource)) return false;
  return method === "GET" && (["/projects", "/task-packs", "/settings", "/templates", "/rule-profiles"].includes(resource) ||
      /^\/projects\/[1-9]\d*\/(?:memories|git-head)$/u.test(resource) ||
      /^\/projects\/[1-9]\d*\/context-files(?:\/(?:AGENTS\.md|AGENTS\.generated\.md))?$/u.test(resource)) ||
    method === "PATCH" && resource === "/settings/preferences" ||
    (method === "PUT" || method === "DELETE") && /^\/catalog\/templates\/custom\.template\.[0-9a-f-]{36}$/u.test(resource) ||
    method === "POST" && resource === "/catalog/templates" ||
    method === "POST" && (/^\/projects\/[1-9]\d*\/rescan$/u.test(resource) ||
      ["/context-composer/files", "/context-composer/snippet"].includes(resource));
}
module.exports = { VERSION, digest, random, equal, proof, requestHeaders, replyProof, allowedRequest };
