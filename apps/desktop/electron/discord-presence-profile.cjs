const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createDiscordPresenceService } = require("./discord-presence.cjs");

const clientId = "1544321040098791444";
// Only this marker represents consent obtained through the current native dialog.
const consentMarker = "contextforge-discord-presence-consent-v1\n";
const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

function createDiscordPresenceProfile({ directory, onStatus }) {
  const file = path.join(directory, "discord-presence-consent-v1");
  let enabled = false;
  let state = "disabled";
  let storageError = false;
  let revision = 0;
  let disposed = false;
  let shutdown;

  const status = () => ({ enabled, state, storageError, revision });
  const publish = () => { revision++; onStatus(status()); };
  const service = createDiscordPresenceService({ clientId, onStatus: next => { state = next; publish(); } });

  function fileInfo() {
    const root = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!root) return undefined;
    if (!root.isDirectory() || root.isSymbolicLink() || !samePath(fs.realpathSync.native(directory), directory)) {
      throw new Error("discord_consent_storage_unavailable");
    }
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (entry && (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1 ||
        !samePath(fs.realpathSync.native(file), file))) throw new Error("discord_consent_storage_unavailable");
    return entry;
  }

  function restore() {
    try { enabled = fileInfo()?.size === consentMarker.length && fs.readFileSync(file, "utf8") === consentMarker; }
    catch { storageError = true; }
    if (enabled) service.start();
    else publish();
  }

  async function setEnabled(value) {
    if (disposed) return status();
    storageError = false;
    if (value) {
      if (enabled) return status();
      try {
        fileInfo();
        const temporary = file + "." + randomUUID();
        try {
          fs.writeFileSync(temporary, consentMarker, { flag: "wx", mode: 0o600 });
          fs.renameSync(temporary, file);
        } finally { fs.rmSync(temporary, { force: true }); }
        enabled = true;
        service.start();
      } catch { storageError = true; }
    } else {
      const stopped = service.stop();
      try {
        if (fileInfo()) fs.unlinkSync(file);
        enabled = false;
      } catch { storageError = true; }
      publish();
      await stopped;
      return status();
    }
    publish();
    return status();
  }

  function dispose() {
    disposed = true;
    shutdown ??= service.stop();
    return shutdown;
  }

  return { restore, status, setEnabled, setActivity: service.setActivity, dispose };
}

module.exports = { createDiscordPresenceProfile };
