export type DesktopNavigationPage =
  | "dashboard"
  | "projects"
  | "taskPacks"
  | "reports"
  | "settings";

export type DesktopNavigationRequest = {
  id: number;
  page: DesktopNavigationPage;
};

type DesktopNavigationBridge = {
  peek: () => Promise<DesktopNavigationRequest | null>;
  acknowledge: (id: number) => Promise<boolean>;
  onRequest: (
    handler: (request: DesktopNavigationRequest) => void,
  ) => () => void;
};

type ContextForgeDesktopBridge = {
  desktopNavigation?: DesktopNavigationBridge;
};

function getDesktopBridge(): DesktopNavigationBridge | undefined {
  return (
    window as Window & { contextforge?: ContextForgeDesktopBridge }
  ).contextforge?.desktopNavigation;
}

export async function peekDesktopNavigationRequest(): Promise<
  DesktopNavigationRequest | null
> {
  try {
    return (await getDesktopBridge()?.peek()) ?? null;
  } catch {
    return null;
  }
}

export async function acknowledgeDesktopNavigationRequest(id: number): Promise<boolean> {
  try {
    return (await getDesktopBridge()?.acknowledge(id)) === true;
  } catch {
    return false;
  }
}

export function subscribeDesktopNavigationRequests(
  handler: (request: DesktopNavigationRequest) => void,
): () => void {
  try {
    return getDesktopBridge()?.onRequest(handler) ?? (() => {});
  } catch {
    return () => {};
  }
}
