export type GitHubAuthState =
  | {
      state: "connected";
      hasCredential: true;
      login: string;
      lastCheckedAt: string;
    }
  | {
      state: "pairing";
      hasCredential: false;
      sessionId: string;
      userCode: string;
      expiresAt: number;
      retryAt: number;
      note: "pending" | "slow_down" | "network_error";
    }
  | {
      state: "disconnected" | "missing_configuration" | "storage_unavailable" | "unavailable"
        | "starting" | "cancelled" | "expired" | "access_denied" | "network_error"
        | "configuration_rejected" | "client_changed" | "scope_rejected" | "credential_rejected";
      hasCredential: boolean;
    };

export interface GitHubAuthBridge {
  status(): Promise<GitHubAuthState>;
  start(): Promise<GitHubAuthState>;
  poll(sessionId: string): Promise<GitHubAuthState>;
  cancel(sessionId?: string): Promise<GitHubAuthState>;
  disconnect(): Promise<GitHubAuthState>;
  openDevice(sessionId: string): Promise<boolean>;
  openProfile(): Promise<boolean>;
}
