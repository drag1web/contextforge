const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { OwnedBackend } = require("./owned-backend.cjs");

function ensureSyntheticStorage(directory, identityId) {
  const marker = path.join(directory, ".contextforge-synthetic-storage");
  const identity = Buffer.from("contextforge-m3-synthetic-v1\n" + identityId + "\n");
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
    fs.writeFileSync(marker, identity, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      fs.realpathSync.native(directory).toLowerCase() !== directory.toLowerCase()) throw new Error("desktop_synthetic_profile_invalid");
  const metadata = fs.lstatSync(marker);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1 || metadata.size !== identity.length ||
      !fs.readFileSync(marker).equals(identity)) throw new Error("desktop_synthetic_profile_invalid");
}

function overlaps(left, right) {
  const contains = (parent, child) => {
    const relative = path.relative(parent, child);
    return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
  };
  return contains(left, right) || contains(right, left);
}

function localStorageDirectory(app, sourceDirectory) {
  const appData = app.getPath("appData");
  if (process.platform !== "win32" || !path.isAbsolute(appData)) throw new Error("desktop_local_profile_invalid");
  const canonical = fs.realpathSync.native(appData);
  if (canonical.toLowerCase() !== path.resolve(appData).toLowerCase()) throw new Error("desktop_local_profile_invalid");
  const directory = path.join(canonical, "ContextForge-Unified-Local-v1");
  const excluded = [os.tmpdir(), sourceDirectory, app.getAppPath(), path.dirname(process.execPath)];
  if (excluded.some(root => overlaps(directory, fs.realpathSync.native(root)))) {
    throw new Error("desktop_local_profile_invalid");
  }
  return directory;
}

function prepareDevelopmentRuntime(app) {
  const url = new URL(process.env.CONTEXTFORGE_DESKTOP_VITE_URL ?? "");
  const nonce = process.env.CONTEXTFORGE_DESKTOP_CSP_NONCE;
  if (app.isPackaged || url.origin !== "http://127.0.0.1:" + url.port || !url.port ||
      url.href !== url.origin + "/" || typeof nonce !== "string" || !/^[A-Za-z0-9+/]{24}$/u.test(nonce)) {
    throw new Error("desktop_dev_configuration_invalid");
  }
  const profiles = process.argv.filter(value => value.startsWith("--synthetic-profile") || value === "--local-profile");
  if (profiles.length > 1) throw new Error("desktop_profile_options_conflict");
  const localProfile = profiles[0] === "--local-profile";
  if (localProfile && (process.env.CI || process.env.NODE_ENV === "test" ||
      process.env.CONTEXTFORGE_DESKTOP_LOCAL_PROFILE !== nonce)) {
    throw new Error("desktop_local_profile_launcher_required");
  }
  const sourceDirectory = path.resolve(__dirname, "../../..");
  const syntheticId = !localProfile && profiles.length
    ? /^--synthetic-profile=([a-f0-9]{32})$/u.exec(profiles[0])?.[1] : undefined;
  if (!localProfile && profiles.length && !syntheticId) throw new Error("desktop_synthetic_profile_invalid");
  const storageDirectory = localProfile ? localStorageDirectory(app, sourceDirectory)
    : syntheticId ? path.join(os.tmpdir(), "contextforge-m3-synthetic-" + syntheticId) : undefined;
  return { url, nonce, sourceDirectory, storageDirectory, localProfile, syntheticId };
}

function acquireProfileInstanceLock(app, { storageDirectory }) {
  if (!storageDirectory) return true;

  // Electron keys its instance lock by userData at the time of this call.
  // Keep the lock location stable while Chromium uses an isolated directory.
  const lockDirectory = storageDirectory + ".instance";
  try { fs.mkdirSync(lockDirectory, { mode: 0o700 }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const stat = fs.lstatSync(lockDirectory);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      fs.realpathSync.native(lockDirectory).toLowerCase() !== lockDirectory.toLowerCase()) {
    throw new Error("desktop_instance_profile_invalid");
  }
  app.setPath("userData", lockDirectory);
  return app.requestSingleInstanceLock();
}

function developmentRuntime(app, configuration, onState) {
  const { url, nonce, sourceDirectory, storageDirectory, localProfile, syntheticId } = configuration;
  if (syntheticId) ensureSyntheticStorage(storageDirectory, syntheticId);

  // Chromium state stays isolated on every launch, including with local storage.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "contextforge-m3-profile-"));
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  const downloads = path.join(profile, "downloads");
  fs.mkdirSync(downloads);
  app.setPath("downloads", downloads);
  const loader = pathToFileURL(require.resolve("tsx")).href;
  const entry = path.join(__dirname, "../../../server/src/desktop/childEntry.ts");
  const profileMode = localProfile ? "local" : syntheticId ? "synthetic" : "temporary";
  const directory = storageDirectory ?? profile;
  const databasePath = path.join(directory, "contextforge.sqlite");
  const backend = new OwnedBackend({ entry, execArgv: ["--import", loader], databasePath, profileMode, onState });
  return { url, nonce, backend, profile, storageDirectory: directory, sourceDirectory };
}

function secureWindow(win, runtime) {
  const { webContents: contents } = win;
  const { url, nonce } = runtime;
  const permittedNetwork = new Set([url.origin, "ws://" + url.host]);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, target) => { if (target !== url.href) event.preventDefault(); });
  contents.on("will-frame-navigate", (event, target, _inPlace, isMainFrame) => {
    if (!isMainFrame || target !== url.href) event.preventDefault();
  });
  contents.on("will-redirect", event => event.preventDefault());
  contents.on("will-attach-webview", event => event.preventDefault());
  contents.on("did-navigate", (_event, target) => {
    if (target !== url.href && !win.isDestroyed()) win.destroy();
  });
  contents.session.on("will-download", event => event.preventDefault());
  contents.session.setPermissionCheckHandler(() => false);
  contents.session.setPermissionRequestHandler((_request, _permission, reply) => reply(false));
  contents.session.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*", "file:///*"] },
    (details, reply) => {
      let allowed = false;
      try { allowed = permittedNetwork.has(new URL(details.url).origin); } catch { /* invalid URL */ }
      reply({ cancel: !allowed });
    },
  );
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'nonce-" + nonce + "'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' ws://" + url.host,
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  contents.session.webRequest.onHeadersReceived((details, reply) => {
    const headers = { ...details.responseHeaders };
    const existing = Object.keys(headers).find(name => name.toLowerCase() === "content-security-policy");
    const key = existing ?? "Content-Security-Policy";
    headers[key] = [...(headers[key] ?? []), csp];
    reply({ responseHeaders: headers });
  });
}

module.exports = { prepareDevelopmentRuntime, acquireProfileInstanceLock, developmentRuntime, secureWindow };

