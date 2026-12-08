export type DesktopNotificationKind =
  | "task_pack_generated"
  | "validation_finished";

export type WindowsIntegrationKey = "notifications" | "quickActions";

export type WindowsIntegrationsStatus = {
  revision: number;
  storageError: boolean;
  notifications: {
    enabled: boolean;
    state: "disabled" | "enabled" | "unavailable" | "error";
  };
  quickActions: {
    enabled: boolean;
    state: "disabled" | "registered" | "unavailable" | "registrationError" | "removalError";
  };
};

export type WindowsIntegrationsBridge = {
  getStatus: () => Promise<WindowsIntegrationsStatus>;
  setEnabled: (key: WindowsIntegrationKey, enabled: boolean) => Promise<WindowsIntegrationsStatus>;
  refreshLanguage: () => Promise<void>;
  notify: (kind: DesktopNotificationKind) => Promise<boolean>;
  onStatus: (handler: (status: WindowsIntegrationsStatus) => void) => () => void;
};

export async function showDesktopNotification(
  kind: DesktopNotificationKind,
): Promise<void> {
  try {
    await window.contextforge?.windowsIntegrations?.notify(kind);
  } catch {
    // Native notifications are optional and must never affect app workflows.
  }
}
