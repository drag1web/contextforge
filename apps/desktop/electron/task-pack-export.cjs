const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");

const denied = () => new Error("task_pack_export_destination");
const failed = () => new Error("task_pack_export_failed");
const maxAgentsMarkdownBytes = 1_048_576;
const normalize = file => path.normalize(file).toLowerCase();
const inside = (root, file) => normalize(file) === normalize(root) ||
  normalize(file).startsWith(normalize(root).replace(/\\$/u, "") + "\\");

function captureDestination(destination, format = "md") {
  if (process.platform !== "win32" || typeof destination !== "string" || destination.length > 245 ||
      !/^[a-z]:\\[^:]+\.(?:md|txt|json|zip)$/iu.test(destination) || path.extname(destination).toLowerCase() !== "." + format ||
      path.resolve(destination) !== destination ||
      /[<>|"?:*\x00-\x1f]/u.test(destination.slice(2)) ||
      destination.slice(3).split("\\").some(part => /[. ]$/u.test(part) ||
        /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(part))) throw denied();

  const directories = [];
  for (let directory = path.dirname(destination);;) {
    const entry = fs.lstatSync(directory, { bigint: true });
    if (!entry.isDirectory() || entry.isSymbolicLink() || !entry.ino ||
        normalize(fs.realpathSync.native(directory)) !== normalize(directory)) throw denied();
    directories.unshift({ path: directory, inode: entry.ino.toString() });
    const parent = path.dirname(directory);
    if (directory === parent) break;
    directory = parent;
  }
  return { destination, directories };
}

// Directory handles deny mutation and rename while the selected destination is
// opened. Reparse points and file identities are checked on the held handles.
const windowsExport = String.raw`$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
$request=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class ContextForgeMarkdownExport {
    [StructLayout(LayoutKind.Sequential)]
    private struct FileInfo {
        public uint Attributes, CreatedLow, CreatedHigh, AccessedLow, AccessedHigh, WrittenLow, WrittenHigh,
                    Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder name, uint capacity, uint flags);

    public static int Write(string destination, string[] directories, string[] identities, byte[] bytes, string expected) {
        var pins = new List<SafeFileHandle>();
        try {
            var drive = new DriveInfo(directories[0]);
            if (drive.DriveType != DriveType.Fixed || drive.DriveFormat != "NTFS") return 3;
            for (int i = 0; i < directories.Length; ++i) {
                // FILE_READ_ATTRIBUTES, FILE_SHARE_READ, OPEN_EXISTING,
                // FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT.
                var handle = CreateFileW(directories[i], 0x80, 1, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
                pins.Add(handle);
                FileInfo info;
                if (handle.IsInvalid || !GetFileInformationByHandle(handle, out info)) return 3;
                var inode = ((ulong)info.IndexHigh << 32) | info.IndexLow;
                if (inode.ToString(System.Globalization.CultureInfo.InvariantCulture) != identities[i] ||
                    (info.Attributes & 0x410) != 0x10) return 3;
                var actual = new StringBuilder(512);
                uint length = GetFinalPathNameByHandleW(handle, actual, (uint)actual.Capacity, 0);
                if (length == 0 || length >= actual.Capacity ||
                    !actual.ToString().Equals(@"\\?\" + directories[i], StringComparison.OrdinalIgnoreCase)) return 3;
            }
            if (File.Exists(destination) || Directory.Exists(destination)) return 3;
            using (var file = new FileStream(destination, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None)) {
                file.Write(bytes, 0, bytes.Length);
                file.Flush(true);
                file.Position = 0;
                using (var hash = SHA256.Create()) {
                    var actual = BitConverter.ToString(hash.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
                    if (actual != expected || file.Length != bytes.Length) return 5;
                }
            }
            return 0;
        } catch (IOException error) {
            int code = Marshal.GetHRForException(error) & 0xffff;
            return code == 80 || code == 183 ? 3 : 5;
        } finally {
            for (int i = pins.Count - 1; i >= 0; --i) pins[i].Dispose();
        }
    }
}
'@
$directories = [string[]]@($request.directories | ForEach-Object { $_.path })
$identities = [string[]]@($request.directories | ForEach-Object { $_.inode })
$result=[ContextForgeMarkdownExport]::Write($request.destination,$directories,$identities,[Convert]::FromBase64String($request.content),$request.sha256)
if ($result -eq 0) { [Console]::WriteLine($request.sha256) }
exit $result`;

function writeVerifiedExport(selection, content, sha256, protectedRoots, maxBytes) {
  const { destination, directories } = selection;
  const checksum = createHash("sha256").update(content).digest("hex");
  if (!content.length || content.length > maxBytes || checksum !== sha256) throw failed();
  for (const root of protectedRoots) {
    if (!path.isAbsolute(root) || inside(root, destination)) throw denied();
    try {
      if (inside(fs.realpathSync.native(root), destination)) throw denied();
    } catch (error) {
      if (error.code !== "ENOENT") throw denied();
    }
  }
  const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", windowsExport], {
    input: Buffer.from(JSON.stringify({ destination, directories, content: content.toString("base64"), sha256 })),
    windowsHide: true, timeout: 15_000, maxBuffer: 4096,
  });
  if (result.status === 3) throw denied();
  if (result.status !== 0 || result.error || result.stdout?.toString("utf8").trim() !== checksum) throw failed();
}

function exportTaskPack(selection, markdown, sha256, protectedRoots) {
  writeVerifiedExport(selection, Buffer.from(markdown, "utf8"), sha256, protectedRoots, 24_576);
}

function exportAgentsMarkdown(selection, markdown, protectedRoots) {
  const checksum = createHash("sha256").update(markdown, "utf8").digest("hex");
  writeVerifiedExport(selection, Buffer.from(markdown, "utf8"), checksum, protectedRoots, maxAgentsMarkdownBytes);
}

function exportReport(selection, content, protectedRoots) {
  const bytes = Buffer.from(content);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  writeVerifiedExport(selection, bytes, checksum, protectedRoots, 524_288);
}

module.exports = { captureDestination, exportTaskPack, exportAgentsMarkdown, exportReport, maxAgentsMarkdownBytes };
