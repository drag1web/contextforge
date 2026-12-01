import { spawnSync } from "node:child_process";
import path from "node:path";

export interface AgentsRootPin {
  root: string;
  volume: string;
  inode: string;
  created: string;
  expires: number;
}

export class AgentsDocumentError extends Error {
  constructor(readonly code:
    "agents_document_access" | "agents_document_stale" | "agents_document_conflict" |
    "agents_document_write_unavailable" | "agents_document_write_failed" | "agents_document_invalid_text") {
    super(code);
  }
}

type Operation = { kind: "inspect" } | { kind: "publish"; expected: string; sha256: string; content: string };
const invalid = () => new AgentsDocumentError("agents_document_write_failed");

// TxF gives the validated file and its name one isolation boundary through commit.
// The helper accepts a pinned project root, never a caller-selected filename.
const script = String.raw`$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
$r=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class ContextForgeAgentsDocument {
    const uint Read = 0x80000000, ReadWrite = 0xC0000000;
    const uint Existing = 3, CreateNew = 1, ShareRead = 1;
    const uint NoFollow = 0x00200000, Directory = 0x02000000;
    const uint ReparseOrDirectory = 0x410;
    const int MaxBytes = 1048576;

    [StructLayout(LayoutKind.Sequential)]
    struct FileInfo {
        public uint Attributes, CreatedLow, CreatedHigh, AccessedLow, AccessedHigh,
                    WrittenLow, WrittenHigh, Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BasicInfo {
        public long CreationTime, LastAccessTime, LastWriteTime, ChangeTime;
        public uint Attributes;
    }

    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileTransactedW(string path,uint access,uint share,IntPtr security,uint create,uint flags,
        IntPtr template,SafeFileHandle tx,IntPtr mini,IntPtr ext);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle fd,out FileInfo info);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle fd,int kind,out BasicInfo info,uint size);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle fd,StringBuilder name,uint capacity,uint flags);
    [DllImport("KtmW32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateTransaction(IntPtr attr,IntPtr unit,uint flags,uint isolation,uint isoFlags,uint timeout,string desc);
    [DllImport("KtmW32", SetLastError=true)]
    static extern bool CommitTransaction(SafeFileHandle tx);
    [DllImport("KtmW32", SetLastError=true)]
    static extern bool RollbackTransaction(SafeFileHandle tx);

    static ulong Join(uint high,uint low) { return ((ulong)high << 32) | low; }
    static bool Expired(long expires) { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() >= expires; }
    static string Hash(byte[] bytes) {
        using (var sha=SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();
    }
    static bool AtPath(SafeFileHandle fd,string expected) {
        var buffer=new StringBuilder(512);
        uint count=GetFinalPathNameByHandleW(fd,buffer,(uint)buffer.Capacity,0);
        return count>0 && count<buffer.Capacity &&
            buffer.ToString().Equals(@"\\?\"+expected,StringComparison.OrdinalIgnoreCase);
    }
    static bool PlainFile(SafeFileHandle fd,string target,out FileInfo info) {
        return GetFileInformationByHandle(fd,out info) && (info.Attributes & ReparseOrDirectory)==0 &&
            info.Links==1 && info.SizeHigh==0 && info.SizeLow<=MaxBytes && AtPath(fd,target);
    }
    static string Version(SafeFileHandle fd,FileStream file,string target,FileInfo info) {
        BasicInfo basic;
        if (!GetFileInformationByHandleEx(fd,0,out basic,(uint)Marshal.SizeOf(typeof(BasicInfo)))) return null;
        string sha;
        using (var hash=SHA256.Create()) sha=BitConverter.ToString(hash.ComputeHash(file));
        BasicInfo after;
        FileInfo checkedInfo;
        if (!PlainFile(fd,target,out checkedInfo) || checkedInfo.SizeLow!=info.SizeLow ||
            !GetFileInformationByHandleEx(fd,0,out after,(uint)Marshal.SizeOf(typeof(BasicInfo))) ||
            after.ChangeTime!=basic.ChangeTime || after.LastWriteTime!=basic.LastWriteTime) return null;
        return Hash(Encoding.ASCII.GetBytes(String.Join(":",new object[] {
            info.Volume,Join(info.IndexHigh,info.IndexLow),basic.CreationTime,basic.LastWriteTime,
            basic.ChangeTime,info.SizeLow,sha
        })));
    }

    static string Publish(string target,string expected,string sha256,byte[] content,long expires) {
        if (content.Length<1 || content.Length>MaxBytes || Hash(content)!=sha256) return "invalid";
        using (var tx=CreateTransaction(IntPtr.Zero,IntPtr.Zero,0,0,0,3500,null)) {
            if (tx.IsInvalid) return "unavailable";
            bool committed=false;
            try {
                bool create=expected=="missing";
                // Open the existing file without truncation. Taking transactional write access
                // reserves it through commit and makes the version check part of the write.
                using (var fd=CreateFileTransactedW(target,ReadWrite,ShareRead,IntPtr.Zero,create?CreateNew:Existing,
                        NoFollow,IntPtr.Zero,tx,IntPtr.Zero,IntPtr.Zero)) {
                    if (fd.IsInvalid) {
                        int error=Marshal.GetLastWin32Error();
                        if (error==2 || error==5 || error==32 || error==80 || error==183 || error==6800) return "conflict";
                        return "unavailable";
                    }
                    FileInfo info;
                    if (!PlainFile(fd,target,out info)) return "conflict";
                    using (var file=new FileStream(fd,FileAccess.ReadWrite)) {
                        if (!create && Version(fd,file,target,info)!=expected) return "conflict";
                        if (Expired(expires)) return "stale";
                        file.Position=0;
                        file.Write(content,0,content.Length);
                        file.SetLength(content.Length);
                        file.Flush(true);
                        file.Position=0;
                        using (var hash=SHA256.Create()) {
                            var actual=BitConverter.ToString(hash.ComputeHash(file)).Replace("-","").ToLowerInvariant();
                            if (actual!=sha256 || file.Length!=content.Length) return "failed";
                        }
                    }
                }
                if (Expired(expires)) return "stale";
                committed=CommitTransaction(tx);
                return committed?"saved":"failed";
            } finally { if (!committed) RollbackTransaction(tx); }
        }
    }

    public static string Run(string root,string volume,string inode,string created,long expires,string mode,string expected,string sha,string base64) {
        var pins=new List<SafeFileHandle>();
        try {
            if (Expired(expires)) return "stale";
            var drive=new DriveInfo(Path.GetPathRoot(root));
            if (drive.DriveType!=DriveType.Fixed || drive.DriveFormat!="NTFS") return "unavailable";
            var parents=new Stack<string>();
            for (string p=root;p!=null;p=Path.GetDirectoryName(p)) parents.Push(p);
            foreach (string p in parents) {
                // Listing access participates in share checks. Attribute access alone
                // does not prevent replacement of an empty directory on NTFS.
                var dir=CreateFileW(p,0x81,ShareRead,IntPtr.Zero,Existing,Directory|NoFollow,IntPtr.Zero);
                pins.Add(dir);
                FileInfo info;
                if (dir.IsInvalid || !GetFileInformationByHandle(dir,out info) ||
                    (info.Attributes & ReparseOrDirectory)!=0x10 || !AtPath(dir,p)) return "conflict";
                if (p==root && (info.Volume.ToString()!=volume || Join(info.IndexHigh,info.IndexLow).ToString()!=inode ||
                        Join(info.CreatedHigh,info.CreatedLow).ToString()!=created)) return "conflict";
            }
            string target=Path.Combine(root,"AGENTS.md");
            if (mode=="publish") return Publish(target,expected,sha,Convert.FromBase64String(base64),expires);
            if (mode!="inspect") return "failed";
            using (var fd=CreateFileW(target,Read,ShareRead,IntPtr.Zero,Existing,NoFollow,IntPtr.Zero)) {
                if (fd.IsInvalid) return Marshal.GetLastWin32Error()==2?"missing":"conflict";
                FileInfo info;
                if (!PlainFile(fd,target,out info)) return "conflict";
                using (var file=new FileStream(fd,FileAccess.Read)) return Version(fd,file,target,info)??"conflict";
            }
        } catch (EntryPointNotFoundException) { return "unavailable"; }
        catch (DllNotFoundException) { return "unavailable"; }
        catch (IOException) { return "failed"; }
        catch (UnauthorizedAccessException) { return "unavailable"; }
        finally { for(int i=pins.Count-1;i>=0;i--) pins[i].Dispose(); }
    }
}
'@
[Console]::WriteLine([ContextForgeAgentsDocument]::Run($r.root,$r.volume,$r.inode,$r.created,[long]$r.expires,$r.kind,$r.expected,$r.sha256,$r.content))`;

export function runAgentsFile(pin: AgentsRootPin, operation: Operation) {
  if (process.platform !== "win32" || !/^[a-z]:\\[^:\p{Cc}\p{Cf}]+$/iu.test(pin.root) || pin.root.length > 230 ||
      path.resolve(pin.root) !== pin.root) {
    throw new AgentsDocumentError("agents_document_write_unavailable");
  }
  const shell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    input: Buffer.from(JSON.stringify({ ...pin, ...operation }), "utf8"),
    timeout: 5000,
    maxBuffer: 4096,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) throw invalid();
  const output = result.stdout.toString("utf8").trim();
  switch (output) {
    case "conflict": throw new AgentsDocumentError("agents_document_conflict");
    case "stale": throw new AgentsDocumentError("agents_document_stale");
    case "unavailable": throw new AgentsDocumentError("agents_document_write_unavailable");
    case "invalid": throw new AgentsDocumentError("agents_document_invalid_text");
  }
  if (operation.kind === "publish" ? output !== "saved" : !/^(?:missing|[a-f0-9]{64})$/u.test(output)) {
    throw invalid();
  }
  return output;
}
