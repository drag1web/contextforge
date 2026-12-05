const { Client } = require("@xhayper/discord-rpc");

const DEFAULT_ACTIVITY = "dashboard";
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];
const PUBLISH_RETRY_DELAYS_MS = [1_000, 2_000, 5_000];
const CONNECT_TIMEOUT_MS = 10_000;
const PUBLISH_TIMEOUT_MS = 5_000;
const CLEAR_TIMEOUT_MS = 750;
const DESTROY_TIMEOUT_MS = 250;

const ACTIVITY_COPY = Object.freeze({
  dashboard: {
    details: "Exploring ContextForge",
    state: "Preparing AI-ready projects"
  },
  projects: {
    details: "Reviewing projects",
    state: "Checking repository readiness"
  },
  project_details: {
    details: "Reviewing a project",
    state: "Inspecting readiness and local changes"
  },
  scanners: {
    details: "Analyzing repositories",
    state: "Reviewing scanner signals"
  },
  context_builder: {
    details: "Building project context",
    state: "Preparing AI-ready instructions"
  },
  task_pack_archive: {
    details: "Reviewing Task Packs",
    state: "Browsing prepared context"
  },
  task_pack_builder: {
    details: "Building a Task Pack",
    state: "Preparing grounded context"
  },
  analyzing_task_context: {
    details: "Analyzing task context",
    state: "Finding grounded evidence"
  },
  generating_task_pack: {
    details: "Generating a Task Pack",
    state: "Building grounded context"
  },
  running_validation: {
    details: "Running Validation Lab",
    state: "Validating grounded context"
  },
  context_review: {
    details: "Reviewing grounded context",
    state: "Selecting relevant evidence"
  },
  task_pack_result: {
    details: "Reviewing a Task Pack",
    state: "Inspecting generated context"
  },
  agents: {
    details: "Configuring agents",
    state: "Preparing coding workflows"
  },
  templates: {
    details: "Working with templates",
    state: "Preparing reusable context"
  },
  integrations: {
    details: "Reviewing integrations",
    state: "Connecting developer workflows"
  },
  github: {
    details: "Working with GitHub",
    state: "Preparing repository workflows"
  },
  reports: {
    details: "Reviewing reports",
    state: "Inspecting workspace health"
  },
  validation_lab: {
    details: "Validation Lab",
    state: "Reviewing grounded evidence"
  },
  account_sync: {
    details: "Managing desktop sync",
    state: "Reviewing connected workspace"
  },
  settings: {
    details: "Configuring ContextForge",
    state: "Adjusting workspace settings"
  }
});

function isKnownActivity(activity) {
  return typeof activity === "string" &&
    Object.prototype.hasOwnProperty.call(ACTIVITY_COPY, activity);
}

function rpcOutcome(call, timeoutMs, signal) {
  return new Promise(resolve => {
    if (signal?.aborted) { resolve("cancelled"); return; }
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    const cancel = () => finish("cancelled");
    function finish(outcome) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      resolve(outcome);
    }
    signal?.addEventListener("abort", cancel, { once: true });
    try { Promise.resolve(call()).then(() => finish("ok"), () => finish("failed")); }
    catch { finish("failed"); }
  });
}

function createDiscordPresenceService({ clientId, onStatus = () => {} }) {
  if (typeof clientId !== "string" || !/^\d{17,20}$/.test(clientId)) {
    throw new Error("DISCORD_PRESENCE_INVALID_CLIENT_ID");
  }

  let running = false;
  let session = null;
  let closing = null;
  let retryTimer = null;
  let connectionFailures = 0;
  let desiredActivity = DEFAULT_ACTIVITY;
  let state = "disabled";
  const sessionStartedAt = new Date();

  function report(next) {
    if (state === next) return;
    state = next;
    onStatus(state);
  }

  function clearRetry() {
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  function retry(delays, failures, next) {
    clearRetry();
    retryTimer = setTimeout(() => {
      retryTimer = null;
      next();
    }, delays[Math.min(failures - 1, delays.length - 1)]);
    retryTimer.unref?.();
  }

  const isCurrent = current => running && session === current;

  function retire(current, clearActivity) {
    if (!current) return closing ?? Promise.resolve();
    session = null;
    current.abort.abort();
    const { client } = current;
    const finished = (async () => {
      // The IPC transport writes synchronously. Clear is queued after every
      // submitted activity on this socket, with no later activity writes.
      if (clearActivity && client.isConnected && client.user) {
        await rpcOutcome(() => client.user.clearActivity(), CLEAR_TIMEOUT_MS);
      }
      await rpcOutcome(() => client.destroy(), DESTROY_TIMEOUT_MS);
    })();
    closing = finished;
    void finished.then(() => { if (closing === finished) closing = null; });
    return finished;
  }

  function dropped(current, clearActivity = false) {
    if (!isCurrent(current)) return;
    void retire(current, clearActivity);
    report("waiting");
    retry(RETRY_DELAYS_MS, ++connectionFailures, () => void connect());
  }

  async function publish(current) {
    if (!current || !isCurrent(current) || !current.ready || current.sending || retryTimer || current.applied === desiredActivity) return;
    const { client } = current;
    if (!client.isConnected || !client.user) {
      dropped(current);
      return;
    }
    const activity = desiredActivity;
    current.sending = true;
    const result = await rpcOutcome(() => client.user.setActivity({
      ...ACTIVITY_COPY[activity], startTimestamp: sessionStartedAt,
    }), PUBLISH_TIMEOUT_MS, current.abort.signal);
    if (!isCurrent(current)) return;
    current.sending = false;
    if (result === "ok") {
      current.applied = activity;
      current.failures = 0;
      report("connected");
      void publish(current);
    } else if (result === "timeout" || !client.isConnected) {
      dropped(current, true);
    } else {
      current.applied = null;
      report("retrying");
      retry(PUBLISH_RETRY_DELAYS_MS, ++current.failures, () => void publish(current));
    }
  }

  async function connect() {
    if (closing) await closing;
    if (!running || session || retryTimer) return;
    report("connecting");
    let client;
    try {
      client = new Client({ clientId });
    } catch {
      report("waiting");
      retry(RETRY_DELAYS_MS, ++connectionFailures, () => void connect());
      return;
    }
    const current = { client, abort: new AbortController(), ready: false, sending: false, applied: null, failures: 0 };
    session = current;
    client.on("disconnected", () => dropped(current));

    const result = await rpcOutcome(async () => {
      await client.login();
      // A transport still acquiring its socket can finish after cancellation.
      if (!isCurrent(current)) await rpcOutcome(() => client.destroy(), DESTROY_TIMEOUT_MS);
    }, CONNECT_TIMEOUT_MS, current.abort.signal);
    if (!isCurrent(current)) return;
    if (result !== "ok" || !client.isConnected || !client.user) {
      dropped(current);
      return;
    }
    current.ready = true;
    connectionFailures = 0;
    report("connected");
    void publish(current);
  }

  function start() {
    if (running) return;
    running = true;
    connectionFailures = 0;
    report("connecting");
    void connect();
  }

  function setActivity(activity) {
    if (!isKnownActivity(activity)) return false;
    desiredActivity = activity;
    if (session?.ready) void publish(session);
    return true;
  }

  function stop() {
    running = false;
    clearRetry();
    const finished = retire(session, true);
    report("disabled");
    return finished;
  }

  return { start, stop, setActivity };
}

module.exports = {
  ACTIVITY_COPY,
  createDiscordPresenceService,
  isKnownActivity
};
