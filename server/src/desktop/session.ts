import type { RequestHandler } from "express";
import { equal, proof, replyProof, digest } from "../../../packages/shared/src/desktopTransport.cjs";

const HEX = /^[a-f0-9]{64}$/u;
const REQUEST_WINDOW_MS = 30_000;
export function createSession(secret: string, instance: string, now: () => number = Date.now) {
  if (!HEX.test(secret) || !HEX.test(instance)) throw new Error("desktop_session_invalid");
  let active = true;
  const started = now(), used = new Map<string, number>();
  const authenticate: RequestHandler = (req, res, next) => {
    const nonce = req.headers["x-desktop-nonce"], issued = req.headers["x-desktop-issued"], hash = req.headers["x-desktop-body"], signature = req.headers["x-desktop-proof"];
    const time = now();
    if (!active || time - started > 8 * 60 * 60_000 || !equal(req.headers["x-desktop-instance"], instance) ||
        typeof nonce !== "string" || !HEX.test(nonce) || typeof issued !== "string" || !/^\d{13}$/u.test(issued) ||
        Math.abs(time - Number(issued)) > REQUEST_WINDOW_MS || typeof hash !== "string" || !HEX.test(hash) ||
        !equal(signature, proof(secret, ["request", instance, req.method, req.originalUrl, nonce, issued, hash])) ||
        used.has(nonce) || req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) {
      res.status(401).json({ ok: false, code: "desktop_session_invalid", message: "Desktop session unavailable" }); return;
    }
    for (const [key, expiresAt] of used) if (time > expiresAt) used.delete(key);
    if (used.size >= 4096) { res.status(429).json({ ok: false, code: "desktop_session_busy", message: "Desktop session busy" }); return; }
    used.set(nonce, Number(issued) + REQUEST_WINDOW_MS);
    res.json = data => {
      // Sign exact response bytes, not a second JSON reconstruction at the host.
      const bytes = Buffer.from(JSON.stringify(data));
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Desktop-Reply", replyProof(secret, instance, nonce, res.statusCode, bytes));
      res.type("json"); res.send(bytes); return res;
    };
    res.locals.desktopBodyHash = hash;
    next();
  };
  const verifyBody: RequestHandler = (req, res, next) => {
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!equal(digest(bytes), res.locals.desktopBodyHash)) { res.status(400).json({ ok: false, code: "desktop_body_mismatch", message: "Request rejected" }); return; }
    try { req.body = bytes.length ? JSON.parse(bytes.toString("utf8")) : {}; next(); }
    catch { res.status(400).json({ ok: false, code: "desktop_request_invalid", message: "Request rejected" }); }
  };
  return { authenticate, verifyBody, revoke: () => { active = false; used.clear(); } };
}
