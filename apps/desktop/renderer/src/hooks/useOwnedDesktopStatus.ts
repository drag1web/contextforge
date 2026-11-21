import { useEffect, useState } from "react";

export function useOwnedDesktopStatus() {
  const [status, setStatus] = useState<OwnedDesktopStatus>();
  useEffect(() => {
    const backend = window.contextforge?.readonlyBackend;
    if (!backend) return;
    let active = true;
    let receivedEvent = false;
    const unsubscribe = backend.onState(value => {
      receivedEvent = true;
      setStatus(value);
    });
    void backend.status().then(value => {
      if (active && !receivedEvent) setStatus(value);
    }).catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return status;
}
