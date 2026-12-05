import { useCallback, useEffect, useRef, useState } from "react";
import type { GitHubAuthBridge, GitHubAuthState } from "../types/githubAuth";

type Action = "refresh" | "connect" | "poll" | "cancel" | "sign-out";

export function useGitHubAuthentication() {
  const bridge = window.contextforge?.githubAuth;
  const [state, setState] = useState<GitHubAuthState | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const active = useRef<{ kind: Action } | null>(null);

  const run = useCallback(async (kind: Action, request: (bridge: GitHubAuthBridge) => Promise<GitHubAuthState>) => {
    if (active.current && kind !== "cancel") return false;
    const operation = { kind };
    active.current = operation;
    setAction(kind);
    try {
      const next = bridge ? await request(bridge) : { state: "unavailable" as const, hasCredential: false };
      if (active.current !== operation) return false;
      setState(next);
      return true;
    } catch (error) {
      if (active.current !== operation) return false;
      setState(previous => ({
        state: error instanceof Error && error.message === "desktop_ipc_denied" ? "access_denied" : "unavailable",
        hasCredential: previous?.hasCredential ?? false,
      }));
      return false;
    } finally {
      if (active.current === operation) {
        active.current = null;
        setAction(null);
      }
    }
  }, [bridge]);

  useEffect(() => {
    void run("refresh", host => host.status());
    return () => {
      active.current = null;
      void bridge?.cancel().catch(() => undefined);
    };
  }, [bridge, run]);

  const pairing = state?.state === "pairing" ? state : null;
  const poll = useCallback((sessionId: string) => run("poll", host => host.poll(sessionId)), [run]);
  useEffect(() => {
    if (!pairing || action) return;
    const next = Math.min(pairing.retryAt, pairing.expiresAt);
    const timer = window.setTimeout(() => { void poll(pairing.sessionId); }, Math.max(100, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [pairing, action, poll]);

  return {
    state, pairing, action, poll,
    refresh: () => run("refresh", host => host.status()),
    connect: () => run("connect", host => host.start()),
    cancel: (sessionId: string) => run("cancel", host => host.cancel(sessionId)),
    disconnect: () => run("sign-out", host => host.disconnect()),
    openDevice: (sessionId: string) => bridge?.openDevice(sessionId),
    openProfile: () => bridge?.openProfile(),
  };
}
