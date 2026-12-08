const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const notificationCopy = {
  en: {
    task_pack_generated: "Task Pack generated successfully.",
    validation_finished: "Validation Lab run finished.",
  },
  ru: {
    task_pack_generated: "Пакет задач готов.",
    validation_finished: "Проверка в Validation Lab завершена.",
  },
};

const taskCopy = {
  en: [
    ["dashboard", "Open Dashboard", "Open the ContextForge dashboard"],
    ["projects", "Open Projects", "Open the ContextForge projects workspace"],
    ["taskPacks", "Open Task Packs", "Open the Task Pack archive"],
    ["reports", "Open Reports", "Open workspace reports"],
    ["settings", "Open Settings", "Open ContextForge settings"],
  ],
  ru: [
    ["dashboard", "Открыть дашборд", "Открыть дашборд ContextForge"],
    ["projects", "Открыть проекты", "Открыть список проектов ContextForge"],
    ["taskPacks", "Открыть пакеты задач", "Открыть архив пакетов задач"],
    ["reports", "Открыть отчёты", "Открыть отчёты рабочего пространства"],
    ["settings", "Открыть настройки", "Открыть настройки ContextForge"],
  ],
};

function developmentTaskLauncher(sourceDirectory, executable) {
  if (typeof executable !== "string" || !path.isAbsolute(executable) ||
      path.basename(executable).toLowerCase() !== "node.exe") return null;
  const entry = path.join(sourceDirectory, "scripts", "desktopDev.mjs");
  try {
    const program = fs.realpathSync.native(executable);
    if (!fs.statSync(program).isFile() || !fs.statSync(entry).isFile()) return null;
    return { program, workingDirectory: sourceDirectory, prefix: `"${entry}" --local-profile` };
  } catch {
    return null;
  }
}

function createWindowsIntegrations({ directory, icon, Notification, setJumpList, launcher, language, focus, onStatus }) {
  const file = path.join(directory, "windows-integrations-v1.json");
  const notifications = new Map();
  let preferences = { notifications: false, quickActions: false };
  let revision = 0, restored = false, storageError = false, notificationError = false;
  let quickActionsState = launcher ? "disabled" : "unavailable";

  function notificationSupport() {
    try { return Notification?.isSupported() === true; }
    catch { return false; }
  }

  function status() {
    const supported = notificationSupport();
    return {
      revision, storageError,
      notifications: {
        enabled: preferences.notifications,
        state: !supported ? "unavailable" : !preferences.notifications ? "disabled" : notificationError ? "error" : "enabled",
      },
      quickActions: { enabled: preferences.quickActions, state: quickActionsState },
    };
  }

  function publish() {
    revision++;
    const current = status();
    onStatus(current);
    return current;
  }

  function checkProfileFile() {
    const root = fs.lstatSync(directory);
    if (!root.isDirectory() || root.isSymbolicLink() ||
        fs.realpathSync.native(directory).toLowerCase() !== directory.toLowerCase()) {
      throw new Error("windows_integrations_storage_unavailable");
    }
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 512 ||
        fs.realpathSync.native(file).toLowerCase() !== file.toLowerCase())) {
      throw new Error("windows_integrations_storage_unavailable");
    }
    return info;
  }

  function applyQuickActions() {
    const enabled = preferences.quickActions;
    if (!setJumpList || (enabled && !launcher)) {
      quickActionsState = "unavailable";
      return;
    }
    const categories = enabled ? [{ type: "tasks", items: taskCopy[language].map(([page, title, description]) => ({
      type: "task",
      program: launcher.program,
      workingDirectory: launcher.workingDirectory,
      args: `${launcher.prefix} --contextforge-page=${page}`,
      iconPath: icon,
      iconIndex: 0,
      title,
      description,
    })) }] : null;
    let ok = false;
    try { ok = setJumpList(categories) === "ok"; }
    catch { /* Report the operation failure without exposing platform details. */ }
    quickActionsState = enabled ? (ok ? "registered" : "registrationError")
      : ok ? (launcher ? "disabled" : "unavailable") : "removalError";
  }

  function restore(nextLanguage) {
    restored = true;
    language = nextLanguage;
    try {
      if (checkProfileFile()) {
        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        if (typeof saved?.notifications !== "boolean" || typeof saved?.quickActions !== "boolean") {
          throw new Error("windows_integrations_storage_invalid");
        }
        preferences = { notifications: saved.notifications, quickActions: Boolean(setJumpList) && saved.quickActions };
        applyQuickActions();
      }
    } catch { storageError = true; }
    return publish();
  }

  function setLanguage(nextLanguage) {
    if (!restored) return restore(nextLanguage);
    if (language === nextLanguage) return status();
    language = nextLanguage;
    if (preferences.quickActions) applyQuickActions();
    return publish();
  }

  function dismiss(kind) {
    const previous = notifications.get(kind);
    if (!previous) return;
    notifications.delete(kind);
    try { previous.close(); } catch { /* Windows may already have removed the notification. */ }
  }

  function setEnabled(key, enabled) {
    if (typeof key !== "string" || typeof enabled !== "boolean" || !Object.hasOwn(preferences, key)) {
      throw new Error("windows_integrations_invalid");
    }
    if (!restored) restore(language);
    if ((key === "notifications" && enabled && !notificationSupport()) ||
        (key === "quickActions" && (!setJumpList || (enabled && !launcher)))) return status();
    if (preferences[key] !== enabled || storageError) {
      const next = { ...preferences, [key]: enabled };
      try {
        checkProfileFile();
        const temporary = `${file}.${randomUUID()}`;
        try {
          fs.writeFileSync(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600, flush: true });
          fs.renameSync(temporary, file);
        } finally { fs.rmSync(temporary, { force: true }); }
        preferences = next;
        storageError = false;
      } catch {
        storageError = true;
        return publish();
      }
    }
    if (key === "notifications") {
      notificationError = false;
      if (!enabled) for (const kind of notifications.keys()) dismiss(kind);
    } else {
      applyQuickActions();
    }
    return publish();
  }

  function show(win, kind) {
    if (typeof kind !== "string" || !Object.hasOwn(notificationCopy[language], kind) ||
        !preferences.notifications || !notificationSupport() || (win.isFocused() && !win.isMinimized())) return false;
    dismiss(kind);
    try {
      const notification = new Notification({ title: "ContextForge", body: notificationCopy[language][kind], icon });
      notifications.set(kind, notification);
      notification.once("close", () => {
        if (notifications.get(kind) === notification) notifications.delete(kind);
      });
      notification.once("click", () => {
        if (notifications.get(kind) === notification && preferences.notifications) focus();
      });
      notification.once("failed", () => {
        if (notifications.get(kind) !== notification) return;
        notifications.delete(kind);
        notificationError = true;
        publish();
      });
      notification.once("show", () => {
        if (notifications.get(kind) !== notification || !notificationError) return;
        notificationError = false;
        publish();
      });
      notification.show();
      return true;
    } catch {
      dismiss(kind);
      notificationError = true;
      publish();
      return false;
    }
  }

  return { status, setEnabled, setLanguage, show };
}

module.exports = { createWindowsIntegrations, developmentTaskLauncher };
