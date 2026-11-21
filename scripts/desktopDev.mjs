import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { createServer as reservePort } from "node:net";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const repository = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);

export async function startDevelopmentRenderer() {
  const root = path.join(repository, "apps", "desktop", "renderer");
  const nonce = randomBytes(18).toString("base64");
  const disposable = await mkdtemp(path.join(os.tmpdir(), "contextforge-m2-vite-"));
  const probe = reservePort();
  const port = await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(error => error ? reject(error) : resolve(address.port));
    });
  });
  const server = await createServer({
    root, cacheDir: path.join(disposable, "cache"), envDir: disposable, envPrefix: "CONTEXTFORGE_RENDERER_",
    html: { cspNonce: nonce },
    server: { host: "127.0.0.1", port, strictPort: true, fs: { strict: true, allow: [repository] },
      hmr: { host: "127.0.0.1", protocol: "ws" } },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
    await server.close();
    throw new Error("Vite did not bind to the development loopback interface");
  }
  return { repository, root, url: "http://127.0.0.1:" + address.port + "/", nonce, server, close: () => server.close() };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  let renderer;
  try {
    const args = process.argv.slice(2);
    const localProfile = args[0] === "--local-profile";
    if (args.length > 1 || (args.length === 1 && !localProfile && !/^--synthetic-profile=[a-f0-9]{32}$/u.test(args[0]))) {
      throw new Error("Use --local-profile or --synthetic-profile with exactly 32 lowercase hexadecimal characters");
    }
    renderer = await startDevelopmentRenderer();
    const entry = path.join(repository, "apps", "desktop", "electron", "main.cjs");
    const storage = localProfile ? "persistent local profile" : args.length ? "synthetic storage" : "disposable profile";
    console.log("ContextForge development (READ, " + storage + "): " + renderer.url);
    const env = { ...process.env, CONTEXTFORGE_DESKTOP_VITE_URL: renderer.url, CONTEXTFORGE_DESKTOP_CSP_NONCE: renderer.nonce };
    delete env.CONTEXTFORGE_DESKTOP_LOCAL_PROFILE;
    if (localProfile) env.CONTEXTFORGE_DESKTOP_LOCAL_PROFILE = renderer.nonce;
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    const child = spawn(require("electron"), [entry, ...args], { cwd: repository, env, stdio: "inherit" });
    const stop = () => { if (child.exitCode === null && child.signalCode === null) child.kill(); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve(code ?? (signal ? 130 : 1)));
    });
  } catch {
    console.error("ContextForge development launch failed.");
    process.exitCode = 1;
  } finally { await renderer?.close(); }
}

