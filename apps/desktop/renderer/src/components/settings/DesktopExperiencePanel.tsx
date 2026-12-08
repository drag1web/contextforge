import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  Bell,
  ListTree,
  MonitorDot,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { Switch } from "../ui/Switch";
import { getAppSettings, updateDesktopPreferences as saveLocalPreferences } from "../../api/client";
import { setDesktopTaskbarProgress } from "../../lib/desktopTaskbarProgress";
import type { DiscordPresenceStatus } from "../../lib/discordPresence";
import type { WindowsIntegrationKey, WindowsIntegrationsStatus } from "../../lib/desktopNotifications";

type PreferenceKey = "discordRichPresence" | "taskbarActivity" | WindowsIntegrationKey;

function DiscordMark({
  size = 16,
  className,
}: {
  size?: number;
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M19.73 4.87a17.4 17.4 0 0 0-4.33-1.35l-.53 1.08a16.2 16.2 0 0 0-5.73 0L8.6 3.52a17.5 17.5 0 0 0-4.34 1.36C1.52 8.97.78 12.96 1.15 16.9a17.4 17.4 0 0 0 5.32 2.67l1.3-1.78a10.9 10.9 0 0 1-2.03-.98l.5-.39c3.92 1.82 8.18 1.82 12.06 0l.52.39c-.65.38-1.33.71-2.04.98l1.3 1.78a17.4 17.4 0 0 0 5.32-2.67c.44-4.57-.75-8.52-3.67-12.03ZM8.68 14.49c-1.16 0-2.12-1.08-2.12-2.42 0-1.33.94-2.42 2.12-2.42 1.2 0 2.14 1.1 2.12 2.42 0 1.34-.94 2.42-2.12 2.42Zm6.64 0c-1.16 0-2.12-1.08-2.12-2.42 0-1.33.94-2.42 2.12-2.42 1.2 0 2.14 1.1 2.12 2.42 0 1.34-.92 2.42-2.12 2.42Z" />
    </svg>
  );
}

export function DesktopExperiencePanel() {
  const { t, i18n } = useTranslation();
  const localDesktop = Boolean(window.contextforge?.readonlyBackend);
  const discord = window.contextforge?.discordPresence;
  const windows = window.contextforge?.windowsIntegrations;
  const [discordStatus, setDiscordStatus] = useState<DiscordPresenceStatus | null>(null);
  const [discordLoadError, setDiscordLoadError] = useState(false);
  const [failed, setFailed] = useState(false);
  const [taskbarActivity, setTaskbarActivity] = useState<boolean | null>(null);
  const [windowsStatus, setWindowsStatus] = useState<WindowsIntegrationsStatus | null>(null);
  const [windowsLoadError, setWindowsLoadError] = useState(false);
  const [windowsRetry, setWindowsRetry] = useState(0);
  const [savingKey, setSavingKey] = useState<PreferenceKey | null>(null);

  useEffect(() => {
    let disposed = false;

    if (!localDesktop) return;
    void getAppSettings().then(next => {
      if (!disposed) setTaskbarActivity(next.taskbarActivity === true);
    }).catch(() => {
      if (!disposed) setFailed(true);
    });

    return () => { disposed = true; };
  }, [localDesktop]);

  function acceptWindowsStatus(next: WindowsIntegrationsStatus) {
    setWindowsStatus(previous => !previous || next.revision >= previous.revision ? next : previous);
  }

  useEffect(() => {
    if (!windows) return;
    let disposed = false;
    const accept = (status: WindowsIntegrationsStatus) => {
      if (!disposed) { setWindowsLoadError(false); acceptWindowsStatus(status); }
    };
    const unsubscribe = windows.onStatus(accept);
    void windows.getStatus().then(accept).catch(() => {
      if (!disposed) setWindowsLoadError(true);
    });
    return () => { disposed = true; unsubscribe(); };
  }, [windows, windowsRetry]);

  function acceptDiscordStatus(next: DiscordPresenceStatus) {
    setDiscordStatus(previous => !previous || next.revision >= previous.revision ? next : previous);
  }

  useEffect(() => {
    if (!discord) return;
    let disposed = false;
    const unsubscribe = discord.onStatus(status => {
      if (!disposed) { setDiscordLoadError(false); acceptDiscordStatus(status); }
    });
    void discord.getStatus().then(status => {
      if (!disposed) acceptDiscordStatus(status);
    }).catch(() => {
      if (!disposed) setDiscordLoadError(true);
    });
    return () => { disposed = true; unsubscribe(); };
  }, [discord]);

  const updatePreference = async (
    key: PreferenceKey,
    value: boolean,
  ) => {
    if (savingKey) return;
    if (key === "discordRichPresence" && (!discord || !discordStatus)) return;
    if (key === "taskbarActivity" && taskbarActivity === null) return;
    if ((key === "notifications" || key === "quickActions") && (!windows || !windowsStatus)) return;
    setSavingKey(key);
    setFailed(false);

    try {
      if (key === "discordRichPresence" && discord) {
        const language = i18n.resolvedLanguage?.startsWith("ru") ? "ru" : "en";
        acceptDiscordStatus(await discord.setEnabled(value, language));
      } else if (key === "taskbarActivity") {
        const next = await saveLocalPreferences({ taskbarActivity: value });
        setTaskbarActivity(next.taskbarActivity === true);
        if (next.taskbarActivity !== true) await setDesktopTaskbarProgress(false);
      } else if (windows && (key === "notifications" || key === "quickActions")) {
        acceptWindowsStatus(await windows.setEnabled(key, value));
      }
    } catch {
      if (key === "discordRichPresence") setDiscordLoadError(true);
      else if (key === "taskbarActivity") setFailed(true);
      else setWindowsLoadError(true);
    } finally {
      setSavingKey(null);
    }
  };

  const rows = [
        {
          key: "discordRichPresence" as const,
          icon: DiscordMark,
          title: t("desktopExperience.discordTitle"),
          description: t("desktopExperience.discordDescription"),
        },
        {
          key: "notifications" as const,
          icon: Bell,
          title: t("desktopExperience.notificationsTitle"),
          description: t("desktopExperience.notificationsDescription"),
        },
        {
          key: "taskbarActivity" as const,
          icon: MonitorDot,
          title: t("desktopExperience.taskbarTitle"),
          description: t("desktopExperience.taskbarDescription"),
        },
        {
          key: "quickActions" as const,
          icon: ListTree,
          title: t("desktopExperience.jumpListTitle"),
          description: t("desktopExperience.jumpListDescription"),
        },
      ];

  return (
    <section className="overflow-hidden rounded-[1.65rem] border border-neutral-900 bg-black/25">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-900 px-5 py-5">
        <div className="max-w-3xl">
          <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
            {t("desktopExperience.eyebrow")}
          </p>
          <h2 className="mt-2 text-xl font-semibold tracking-[-0.035em] text-white">
            {t("desktopExperience.title")}
          </h2>
          <p className="mt-2 text-sm leading-6 text-neutral-500">
            {t("desktopExperience.description")}
          </p>
        </div>

        <span className="rounded-full border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-[10px] font-medium uppercase tracking-[0.12em] text-neutral-500">
          {t("desktopExperience.localBadge")}
        </span>
      </div>

      {failed && <p role="alert" className="px-5 pt-4 text-sm text-rose-300">{t("settings.operationFailed")}</p>}
      {(windowsStatus?.storageError || windowsLoadError) && (
        <p role="alert" className="px-5 pt-4 text-sm text-rose-300">
          {t(`desktopExperience.${windowsStatus?.storageError ? "windowsStorageError" : "windowsRequestError"}`)}
          {windowsLoadError && (
            <button type="button" className="ml-2 underline hover:text-white" onClick={() => setWindowsRetry(value => value + 1)}>
              {t("desktopExperience.retryWindowsOperation")}
            </button>
          )}
        </p>
      )}
      {rows.map((row, index) => {
          const Icon = row.icon;
          const isDiscord = row.key === "discordRichPresence";
          const windowsKey = row.key === "notifications" || row.key === "quickActions" ? row.key : null;
          const integration = windowsKey ? windowsStatus?.[windowsKey] : null;
          const checked = isDiscord ? discordStatus?.enabled ?? false : windowsKey ? integration?.enabled ?? false : taskbarActivity === true;
          const restricted = isDiscord ? !discord : windowsKey ? !windows || (integration?.state === "unavailable" && !checked) : !localDesktop;
          const loading = isDiscord ? !discordStatus : windowsKey ? !windowsStatus : taskbarActivity === null;
          const discordConnection = discordLoadError ? "unavailable" : discordStatus?.state ?? "loading";
          const windowsState = windowsKey && (integration?.state ??
            (windows && !windowsLoadError ? "loading" : "unavailable"));
          const quickActionsError = windowsState === "registrationError" || windowsState === "removalError";

          return (
            <motion.div
              key={row.key}
              initial={false}
              animate={{ opacity: 1 }}
              className={[
                "flex min-h-[74px] items-center justify-between gap-5 px-5 py-4",
                index > 0 ? "border-t border-neutral-900" : "",
              ].join(" ")}
            >
              <div className="flex min-w-0 items-start gap-3.5">
                <span
                  className={[
                    "mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl border",
                    "transition-colors duration-200",
                    checked
                      ? "border-neutral-700 bg-neutral-900 text-neutral-200"
                      : "border-neutral-900 bg-black/35 text-neutral-600",
                  ].join(" ")}
                >
                  <Icon size={16} strokeWidth={1.8} />
                </span>

                <div className="min-w-0">
                  <p
                    className={[
                      "text-sm font-semibold transition-colors duration-200",
                      checked ? "text-white" : "text-neutral-400",
                    ].join(" ")}
                  >
                    {row.title}
                  </p>
                  <p className="mt-1 max-w-4xl text-xs leading-5 text-neutral-600">
                    {isDiscord && restricted ? t("settings.desktopOperationRestricted.discordRichPresence") : row.description}
                  </p>
                  {isDiscord && discord && (
                    <p role={discordStatus?.storageError || discordLoadError ? "alert" : "status"}
                      className="mt-1 text-xs leading-5 text-neutral-400">
                      {t(`desktopExperience.discordConnection.${discordConnection}`)}
                      {discordStatus?.storageError && ` ${t("desktopExperience.discordStorageError")}`}
                    </p>
                  )}
                  {windowsState && windowsState !== "disabled" && (
                    <p role={quickActionsError || windowsState === "error" ? "alert" : "status"} className="mt-1 text-xs leading-5 text-neutral-400">
                      {t(`desktopExperience.windowsState.${windowsState}`)}
                      {quickActionsError && (
                        <button type="button" className="ml-2 underline hover:text-white" disabled={savingKey !== null}
                          onClick={() => void updatePreference("quickActions", checked)}>
                          {t("desktopExperience.retryWindowsOperation")}
                        </button>
                      )}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-3">
                <span className="hidden min-w-10 text-right text-[10px] font-medium uppercase tracking-[0.12em] text-neutral-600 sm:block">
                  {!loading && (checked
                    ? t("desktopExperience.enabled")
                    : t("desktopExperience.disabled"))}
                </span>
                <Switch
                  checked={checked}
                  disabled={savingKey !== null || restricted || loading}
                  label={t("desktopExperience.preferenceToggle", {
                    name: row.title,
                    state: checked
                      ? t("desktopExperience.enabled")
                      : t("desktopExperience.disabled"),
                  })}
                  onCheckedChange={(next) =>
                    void updatePreference(row.key, next)
                  }
                  className={savingKey !== null ? "cursor-wait" : ""}
                />
              </div>
            </motion.div>
          );
      })}
    </section>
  );
}
