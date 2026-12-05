const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");

const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
const powershell = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const unavailable = () => new Error("github_storage_unavailable");

function command(operation) {
  return Buffer.from(`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$purpose = [Text.Encoding]::UTF8.GetBytes('ContextForge/GitHubOAuth/v1')
$protected = [Security.Cryptography.ProtectedData]::${operation}($inputBytes, $purpose, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($protected))
`, "utf16le").toString("base64");
}

// Current-user DPAPI survives disposable Chromium userData directories.
// Credential bytes travel only over private pipes to this fixed command.
function runDpapi(script, bytes, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", script], {
      windowsHide: true,
      env: { SystemRoot: systemRoot, WINDIR: systemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP },
      timeout: 5000, maxBuffer: 32_768, signal,
    }, (error, stdout) => {
      const output = typeof stdout === "string" ? stdout.trim() : "";
      if (error || !/^[a-z0-9+/]+={0,2}$/iu.test(output)) reject(unavailable());
      else resolve(Buffer.from(output, "base64"));
    });
    child.stdin.on("error", () => { /* An aborted process may close its input early. */ });
    child.stdin.end(bytes.toString("base64"));
  });
}

const protect = command("Protect");
const unprotect = command("Unprotect");
module.exports = {
  available: () => process.platform === "win32" && path.isAbsolute(powershell) && fs.existsSync(powershell),
  protect: (bytes, signal) => runDpapi(protect, bytes, signal),
  unprotect: (bytes, signal) => runDpapi(unprotect, bytes, signal),
};
