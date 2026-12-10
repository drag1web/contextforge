import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";

const limit = 64 * 1024;
const unavailable = "MCP_DESKTOP_UNAVAILABLE: Start ContextForge Desktop and use its current MCP configuration.";
const selfTest = process.env.CONTEXTFORGE_DESKTOP_MCP_SELF_TEST;
delete process.env.CONTEXTFORGE_DESKTOP_MCP_SELF_TEST;
let socket: Duplex | undefined;
let connection: http.ClientRequest | undefined;
let buffer = Buffer.alloc(0);
let ready = false;
let finished = false;

function finish(error?: string) {
  if (finished) return;
  finished = true;
  process.stdin.pause();
  connection?.destroy();
  socket?.destroy();
  if (!error) return;
  process.exitCode = 1;
  process.stderr.write(error + "\n");
  if (ready) return;
  try {
    const request = JSON.parse(buffer.subarray(0, buffer.indexOf(10)).toString("utf8"));
    if (request?.method === "initialize" && (typeof request.id === "number" || typeof request.id === "string")) {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0", id: request.id, error: { code: -32000, message: error },
      }) + "\n");
    }
  } catch { /* Client has not sent a complete initialization request. */ }
}

function bufferInput(chunk: Buffer) {
  if (buffer.length + chunk.length > limit) return finish("MCP_INVALID_INPUT: MCP request is too large.");
  buffer = Buffer.concat([buffer, chunk]);
}

async function desktopEndpoint() {
  if (process.argv.length !== 3) throw new Error();
  const file = process.argv[2]!;
  if (!path.isAbsolute(file) || path.basename(file) !== "mcp-desktop-v1.json") throw new Error();
  const info = await fs.lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 256) throw new Error();
  const descriptor = await fs.open(file, "r");
  let value;
  try {
    const opened = await descriptor.stat();
    if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== info.ino || opened.dev !== info.dev) throw new Error();
    const bytes = Buffer.alloc(257);
    const { bytesRead } = await descriptor.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 256) throw new Error();
    value = JSON.parse(bytes.subarray(0, bytesRead).toString("utf8"));
  } finally { await descriptor.close(); }
  if (!Number.isSafeInteger(value.port) || value.port < 1 || value.port > 65535 ||
      typeof value.route !== "string" || !/^\/contextforge-mcp\/[0-9a-f]{32}$/u.test(value.route)) throw new Error();
  return { port: value.port as number, route: value.route as string };
}

async function main() {
  const { port, route } = await desktopEndpoint();
  if (finished) return;
  const request = http.get({ host: "127.0.0.1", port, path: route,
    headers: { Connection: "Upgrade", Upgrade: "contextforge-mcp",
      ...(selfTest && { "x-contextforge-mcp-self-test": selfTest }) },
    agent: false });
  connection = request;
  request.setTimeout(5000, () => request.destroy());
  request.once("error", () => finish(unavailable));
  request.once("response", reply => {
    reply.resume();
    finish(reply.statusCode === 403 ? "MCP_SERVER_DISABLED: Enable Local MCP in ContextForge Desktop."
      : reply.statusCode === 409 ? "MCP_DESKTOP_BUSY: A client is connected or awaiting approval." : unavailable);
  });
  request.once("upgrade", (_reply, peer, head) => {
    connection = undefined;
    if (finished) { peer.destroy(); return; }
    socket = peer;
    let handshake = Buffer.alloc(0), paired = false;
    const timer = setTimeout(() => finish("MCP_DESKTOP_APPROVAL_REQUIRED: Approve the client in ContextForge Desktop."), 65_000);
    const receive = (chunk: Buffer) => {
      handshake = Buffer.concat([handshake, chunk]);
      try {
        while (handshake.includes(10)) {
          const end = handshake.indexOf(10);
          if (end > 128) throw new Error();
          const message = JSON.parse(handshake.subarray(0, end).toString("utf8"));
          handshake = handshake.subarray(end + 1);
          if (!selfTest && !paired && typeof message?.pairingCode === "string" && /^\d{6}$/u.test(message.pairingCode)) {
            paired = true;
            process.stderr.write("ContextForge Desktop verification code: " + message.pairingCode + "\n");
          } else if ((paired || selfTest) && message?.ready === true && !handshake.length) {
            ready = true;
            clearTimeout(timer);
            peer.off("data", receive);
            process.stdin.off("data", bufferInput);
            peer.pipe(process.stdout, { end: false });
            peer.write(buffer);
            buffer = Buffer.alloc(0);
            process.stdin.pipe(peer);
            return;
          } else throw new Error();
        }
        if (handshake.length > 128) throw new Error();
      } catch { finish(unavailable); }
    };
    peer.once("error", () => finish(unavailable));
    peer.once("close", () => {
      clearTimeout(timer);
      finish(ready ? "MCP_DESKTOP_DISCONNECTED: The Desktop MCP connection was closed."
        : "MCP_DESKTOP_APPROVAL_REQUIRED: The connection was not approved.");
    });
    peer.on("data", receive);
    if (head.length) receive(head);
  });
}

process.stdin.on("data", bufferInput);
process.stdin.once("end", () => finish());
process.stdin.once("error", () => finish(unavailable));
void main().catch(() => finish(unavailable));
