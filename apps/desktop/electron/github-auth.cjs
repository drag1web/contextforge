const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const dotenv = require("dotenv");
const windowsProtection = require("./github-credential-protection.cjs");

const CLIENT_ID = "GITHUB_OAUTH_CLIENT_ID";
const DEVICE_URL = "https://github.com/login/device";
const USER_URL = "https://api.github.com/user";
const maxBytes = 16_384;
const loginPattern = /^[a-z0-9](?:[a-z0-9-]{0,38})$/iu;
const tokenPattern = /^[a-z0-9_.-]{1,2048}$/iu;

function readGitHubClientId(sourceDirectory) {
  let value = process.env[CLIENT_ID];
  for (const relative of [".env", "server/.env"]) {
    if (value !== undefined) break;
    try { value = dotenv.parse(fs.readFileSync(path.join(sourceDirectory, relative)))[CLIENT_ID]; }
    catch { /* Missing or inaccessible local configuration. */ }
  }
  return /^[a-z0-9_-]{1,128}$/iu.test(value?.trim() ?? "") ? value.trim() : "";
}

function profileCredentials(directory, protection) {
  const file = path.join(directory, "github-oauth-v1.bin");
  const same = (left, right) => process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase() : left === right;
  function checkDirectory() {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !same(fs.realpathSync.native(directory), directory)) {
      throw new Error("github_storage_unavailable");
    }
  }
  function fileInfo() {
    checkDirectory();
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > maxBytes ||
        !same(fs.realpathSync.native(file), file))) {
      throw new Error("github_storage_unavailable");
    }
    return stat;
  }
  return {
    canEncrypt: () => protection.available(),
    exists: () => Boolean(fileInfo()),
    async read(signal) {
      const expected = fileInfo();
      if (!expected) return null;
      const fd = fs.openSync(file, "r");
      const bytes = Buffer.alloc(expected.size);
      try {
        const stat = fs.fstatSync(fd);
        if (stat.ino !== expected.ino || stat.dev !== expected.dev || stat.nlink !== 1 || stat.size !== expected.size) {
          throw new Error("github_storage_unavailable");
        }
        if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw new Error("github_storage_unavailable");
      } finally { fs.closeSync(fd); }
      const decrypted = await protection.unprotect(bytes, signal);
      try {
        const saved = JSON.parse(decrypted.toString("utf8"));
        if (typeof saved?.token !== "string" || !tokenPattern.test(saved.token) ||
            typeof saved.clientId !== "string" || !/^[a-z0-9_-]{1,128}$/iu.test(saved.clientId)) {
          throw new Error("github_storage_unavailable");
        }
        return saved;
      } finally { decrypted.fill(0); }
    },
    async seal(credential, signal) {
      const plaintext = Buffer.from(JSON.stringify(credential));
      try { return await protection.protect(plaintext, signal); }
      finally { plaintext.fill(0); }
    },
    save(encrypted) {
      fileInfo();
      if (!Buffer.isBuffer(encrypted) || encrypted.length < 1 || encrypted.length > maxBytes) {
        throw new Error("github_storage_unavailable");
      }
      const temporary = file + "." + randomUUID();
      try {
        fs.writeFileSync(temporary, encrypted, { flag: "wx", mode: 0o600 });
        fs.renameSync(temporary, file);
      }
      finally { fs.rmSync(temporary, { force: true }); }
    },
    clear() { if (fileInfo()) fs.unlinkSync(file); },
  };
}

function createGitHubAuth({ clientId, storageDirectory, retireLegacyCredential,
  openExternal, protection = windowsProtection, fetchImpl = globalThis.fetch, now = Date.now }) {
  const credentials = profileCredentials(storageDirectory, protection);
  let attempt = null;
  let checking = null;
  let disconnecting = false;
  let disposed = false;
  let accountLogin = null;

  const state = (name, hasCredential = false) => ({ state: name, hasCredential });
  function canEncrypt() {
    try { return credentials.canEncrypt(); } catch { return false; }
  }
  function available() {
    if (disposed || disconnecting) return state("unavailable");
    if (!clientId) return state("missing_configuration");
    return null;
  }
  function abortCheck() {
    checking?.controller.abort();
    checking = null;
  }
  function stopAttempt() {
    if (attempt) {
      attempt.controller.abort();
      attempt.deviceCode = null;
      attempt.credential = null;
    }
    attempt = null;
  }
  function active(session) {
    if (disposed || attempt !== session) return state("cancelled");
    if (session.expiresAt !== null && now() >= session.expiresAt) {
      stopAttempt();
      return state("expired");
    }
    return null;
  }
  function pairing(session) {
    return {
      ...state("pairing"), note: session.note,
      sessionId: session.id, userCode: session.userCode,
      expiresAt: session.expiresAt, retryAt: session.retryAt,
    };
  }
  async function github(url, signal, options) {
    const response = await fetchImpl(url, {
      ...options, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: { "User-Agent": "ContextForge-Desktop", ...options.headers },
    });
    if (response.status === 401 && url === USER_URL) {
      await response.body?.cancel();
      return { status: 401, data: null };
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error("github_network_error");
    const chunks = [];
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 65_536) {
          await reader.cancel();
          throw new Error("github_network_error");
        }
        chunks.push(Buffer.from(value));
      }
      return { status: response.status, data: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        grantedScopes: response.headers.get("X-OAuth-Scopes") };
    } finally { reader.releaseLock(); }
  }
  function oauth(endpoint, payload, signal) {
    return github("https://github.com/login/" + endpoint, signal, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, ...payload }),
    });
  }
  async function profile(token, signal) {
    const response = await github(USER_URL, signal, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28" },
    });
    if (response.status === 401) return null;
    if (response.grantedScopes?.trim()) return false;
    if (response.status !== 200 || typeof response.data?.login !== "string" || !loginPattern.test(response.data.login)) {
      throw new Error("github_network_error");
    }
    return response.data.login;
  }
  function connected(login) {
    accountLogin = login;
    return { ...state("connected", true), login, lastCheckedAt: new Date(now()).toISOString() };
  }

  async function status() {
    try {
      const blocked = available();
      if (blocked) return { ...blocked, hasCredential: credentials.exists() };
      if (attempt) return active(attempt) ?? (attempt.userCode ? pairing(attempt) : state("starting"));
      if (checking) return checking.result;
      accountLogin = null;
      if (!canEncrypt()) return state("storage_unavailable", credentials.exists());
      const check = { controller: new AbortController(), result: null };
      checking = check;
      check.result = (async () => {
        let saved;
        try { saved = await credentials.read(check.controller.signal); }
        catch { return checking === check ? state("storage_unavailable", true) : state("cancelled"); }
        if (checking !== check) return state("cancelled");
        if (!saved) return state("disconnected");
        if (saved.clientId !== clientId) return state("client_changed", true);
        let login;
        try { login = await profile(saved.token, check.controller.signal); }
        catch { return checking === check ? state("network_error", true) : state("cancelled"); }
        if (checking !== check) return state("cancelled");
        if (login) return connected(login);
        accountLogin = null;
        try { credentials.clear(); } catch { return state("storage_unavailable", true); }
        return state(login === false ? "scope_rejected" : "credential_rejected");
      })().finally(() => { if (checking === check) checking = null; });
      return check.result;
    } catch { return state("storage_unavailable", true); }
  }

  async function start() {
    const blocked = available();
    if (blocked) return blocked;
    if (attempt && !active(attempt)) return attempt.userCode ? pairing(attempt) : state("starting");
    if (!canEncrypt()) return state("storage_unavailable");
    try { if (credentials.exists()) return status(); }
    catch { return state("storage_unavailable", true); }
    abortCheck();
    const session = { id: randomUUID(), controller: new AbortController(), expiresAt: null, inFlight: false };
    attempt = session;
    try { await retireLegacyCredential(); }
    catch {
      if (attempt !== session) return state("cancelled");
      stopAttempt();
      return state("storage_unavailable");
    }
    const cancelled = active(session);
    if (cancelled) return cancelled;
    try {
      // The public fields of /user identify the account without additional OAuth scopes.
      const { status, data } = await oauth("device/code", { scope: "" }, session.controller.signal);
      const obsolete = active(session);
      if (obsolete) return obsolete;
      if (["device_flow_disabled", "incorrect_client_credentials", "client_not_found"].includes(data?.error)) {
        stopAttempt();
        return state("configuration_rejected");
      }
      if (status !== 200 || typeof data?.device_code !== "string" || !tokenPattern.test(data.device_code) ||
          typeof data.user_code !== "string" || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/u.test(data.user_code) ||
          data.verification_uri !== DEVICE_URL || !Number.isInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 3600) {
        throw new Error("github_network_error");
      }
      session.deviceCode = data.device_code;
      session.userCode = data.user_code;
      session.interval = Number.isInteger(data.interval) && data.interval > 0 ? Math.min(data.interval, 3600) : 5;
      session.expiresAt = now() + data.expires_in * 1000;
      session.retryAt = now() + session.interval * 1000;
      session.note = "pending";
      return pairing(session);
    } catch {
      if (attempt !== session) return state("cancelled");
      stopAttempt();
      return state("network_error");
    }
  }

  async function poll(sessionId) {
    const session = attempt;
    if (!session || session.id !== sessionId || !session.deviceCode) return state("cancelled");
    const obsolete = active(session);
    if (obsolete) return obsolete;
    if (session.inFlight || now() < session.retryAt) return pairing(session);
    session.inFlight = true;
    const terminal = name => { stopAttempt(); return state(name); };
    const retry = (note, seconds = session.interval) => {
      session.note = note;
      session.retryAt = now() + seconds * 1000;
      return pairing(session);
    };
    const signal = AbortSignal.any([session.controller.signal, AbortSignal.timeout(Math.max(1, session.expiresAt - now()))]);
    try {
      if (!session.credential) {
        const { status, data } = await oauth("oauth/access_token", {
          device_code: session.deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        }, signal);
        const obsolete = active(session);
        if (obsolete) return obsolete;
        if (data?.error === "authorization_pending") return retry("pending");
        if (data?.error === "slow_down") { session.interval += 5; return retry("slow_down"); }
        if (["expired_token", "token_expired", "incorrect_device_code"].includes(data?.error)) return terminal("expired");
        if (data?.error === "access_denied") return terminal("access_denied");
        if (["device_flow_disabled", "incorrect_client_credentials", "client_not_found"].includes(data?.error)) {
          return terminal("configuration_rejected");
        }
        const token = data?.access_token;
        if (status !== 200 || typeof token !== "string" || !tokenPattern.test(token)) {
          return retry("network_error", Math.max(5, session.interval));
        }
        if (data.scope != null && (typeof data.scope !== "string" || data.scope.trim())) return terminal("scope_rejected");
        session.credential = { token, clientId };
      }
      const credential = session.credential;
      const login = await profile(credential.token, signal);
      const afterProfile = active(session);
      if (afterProfile) return afterProfile;
      if (!login) return terminal(login === false ? "scope_rejected" : "credential_rejected");
      try {
        if (!canEncrypt()) return terminal("storage_unavailable");
        const encrypted = await credentials.seal(credential, signal);
        const afterEncryption = active(session);
        if (afterEncryption) return afterEncryption;
        credentials.save(encrypted);
      } catch { return active(session) ?? terminal("storage_unavailable"); }
      stopAttempt();
      return connected(login);
    } catch {
      return active(session) ?? retry("network_error", Math.max(5, session.interval));
    } finally { session.inFlight = false; }
  }

  function cancel(sessionId) {
    if (sessionId !== undefined && attempt?.id !== sessionId) return status();
    if (attempt && (sessionId === undefined || attempt.id === sessionId)) stopAttempt();
    return state("cancelled");
  }
  async function disconnect() {
    if (disposed || disconnecting) return state("unavailable");
    disconnecting = true;
    stopAttempt();
    abortCheck();
    accountLogin = null;
    try {
      credentials.clear();
      await retireLegacyCredential();
      return state("disconnected");
    } catch { return state("storage_unavailable", true); }
    finally { disconnecting = false; }
  }
  async function openDevice(sessionId) {
    const session = attempt;
    if (!session?.userCode || session.id !== sessionId || active(session)) return false;
    await openExternal(DEVICE_URL);
    return true;
  }
  async function openProfile() {
    if (!accountLogin || disposed) return false;
    await openExternal(`https://github.com/${accountLogin}`);
    return true;
  }
  function dispose() { disposed = true; stopAttempt(); abortCheck(); accountLogin = null; }
  return { status, start, poll, cancel, disconnect, openDevice, openProfile, dispose };
}

module.exports = { createGitHubAuth, readGitHubClientId };
