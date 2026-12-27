// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

internal static class WindowsEnvironment
{
    /// <summary>用 Win32 长路径接口读取文件属性。</summary>
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFileAttributesW(string fileName);

    /// <summary>打开目录句柄以检查删除权限，不修改目录。</summary>
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string fileName, uint access, uint share,
        IntPtr security, uint disposition, uint flags, IntPtr template);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct FindData
    {
        public FileAttributes Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime, AccessTime, WriteTime;
        public uint SizeHigh, SizeLow, Reserved0, Reserved1;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string AlternateName;
    }

    /// <summary>开始枚举目录，支持 Win32 长路径。</summary>
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindFirstFileW(string pattern, out FindData data);

    /// <summary>读取同一目录的下一项。</summary>
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool FindNextFileW(IntPtr search, out FindData data);

    /// <summary>释放目录枚举句柄。</summary>
    [DllImport("kernel32.dll")]
    private static extern bool FindClose(IntPtr search);

    /// <summary>转义 JSON 字符串，保留控制字符和未配对的 UTF-16 代理项。</summary>
    private static void AppendString(StringBuilder output, string value)
    {
        output.Append('"');
        foreach (char character in value)
        {
            if (character < ' ' || character == '"' || character == '\\' || char.IsSurrogate(character))
                output.Append("\\u").Append(((int)character).ToString("x4"));
            else
                output.Append(character);
        }
        output.Append('"');
    }

    /// <summary>读取与原 PowerShell 查询相同的作用域，不加载脚本或 Web 配置。</summary>
    private static void AppendScope(StringBuilder output, EnvironmentVariableTarget target)
    {
        output.Append('{');
        foreach (DictionaryEntry entry in Environment.GetEnvironmentVariables(target))
        {
            AppendString(output, (string)entry.Key);
            output.Append(':');
            AppendString(output, (string)entry.Value);
            output.Append(',');
        }
        if (output[output.Length - 1] == ',') output.Length--;
        output.Append('}');
    }

    /// <summary>按参数分派系统操作，默认只向调用方的管道返回环境。</summary>
    private static int Main(string[] args)
    {
        if (!Console.IsOutputRedirected) return 1;
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.InputEncoding = new UTF8Encoding(false);
            if (args.Length == 1 && args[0] == "--update-processes")
                return ReadProcessIdentities();
            if (args.Length == 1 && args[0] == "--update-attributes")
                return ReadUpdateAttributes();
            if (args.Length == 2 && args[0] == "--directory-in-use")
                return ReadDirectoryInUse(args[1]);
            if (args.Length == 2 && args[0] == "--directory-owners")
                return ReadDirectoryOwners(args[1]);
            if (args.Length == 3 && (args[0] == "--replace-codex-auth" || args[0] == "--replace-grok-auth" || args[0] == "--replace-auth") && Console.IsInputRedirected)
                return ReplaceAuth(args[1], args[2], args[0]);
            if (args.Length != 0) return 1;
            var snapshot = new StringBuilder("{\"machine\":");
            AppendScope(snapshot, EnvironmentVariableTarget.Machine);
            snapshot.Append(",\"user\":");
            AppendScope(snapshot, EnvironmentVariableTarget.User);
            Console.Write(snapshot.Append('}').ToString());
            return 0;
        }
        catch (Exception)
        {
            return 1;
        }
    }

    /// <summary>即使自定义 Grok 登录文件名，也要锁住同目录的 auth.json.lock。</summary>
    private static int ReplaceAuth(string target, string temporary, string mode)
    {
        bool lockCodex = mode == "--replace-codex-auth";
        Guid id;
        if (!Path.IsPathRooted(target) || (temporary.Length > 0 && !Guid.TryParseExact(temporary, "D", out id))) return 1;
        string file = lockCodex ? Path.Combine(target, "auth.json") : target;
        if (!lockCodex && (file.Length < 4 || file[1] != ':' || file[2] != '\\' || file.IndexOf(':', 2) >= 0)) return 1;
        string staged = temporary.Length == 0 ? null : file + ".tmp-" + temporary;
        string previous = file + ".tmp-" + Guid.NewGuid();
        using (var auth = lockCodex ? File.Open(Path.Combine(target, "auth.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.ReadWrite) : null)
        using (var json = mode == "--replace-auth" ? null : File.Open(Path.Combine(Path.GetDirectoryName(file), "auth.json.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.ReadWrite))
        using (var sha = SHA256.Create())
        {
            try
            {
                if (auth != null) auth.Lock(0, 1);
                if (json != null) json.Lock(0, 1);
            }
            catch (IOException) { return 10; }
            Console.WriteLine("locked");
            string request = Console.ReadLine();
            if (String.IsNullOrEmpty(request)) return 0;
            string[] hashes = request.Split(':');
            Func<string, string> digest = path => Convert.ToBase64String(sha.ComputeHash(File.ReadAllBytes(path)));
            if (hashes.Length != 2 || digest(file) != hashes[0] || (staged != null && digest(staged) != hashes[1])) return 11;
            if (staged == null) File.Move(file, previous);
            else File.Replace(staged, file, previous);
            // 有的写入方不遵守文件锁，必须核对实际被替换的文件。
            if (digest(previous) != hashes[0])
            {
                if (staged == null) File.Move(previous, file);
                else
                {
                    if (digest(file) != hashes[1]) return 1;
                    string displaced = file + ".tmp-" + Guid.NewGuid();
                    File.Replace(previous, file, displaced);
                    if (digest(displaced) != hashes[1]) return 1;
                    File.Delete(displaced);
                }
                return 11;
            }
            File.Delete(previous);
            return 0;
        }
    }

    /// <summary>只报告共享冲突或锁冲突，避免把权限问题误报为占用。</summary>
    private static int ReadDirectoryInUse(string directory)
    {
        if (!Path.IsPathRooted(directory)) return 1;
        if (FindBlockingWorktreeEntry(directory) != null) Console.Write("1");
        return 0;
    }

    /// <summary>区分共享冲突与其他打开错误。</summary>
    private static bool IsDirectorySharingConflict(int error)
    {
        return error == 32 || error == 33;
    }

    /// <summary>请求删除访问权来检查占用，打开的句柄不执行删除。</summary>
    private static int GetDeleteAccessError(string entry)
    {
        const uint deleteAccess = 0x00010000;
        const uint shareAll = 7;
        const uint openExisting = 3;
        const uint openDirectoryWithoutFollowingLink = 0x02200000;
        using (var handle = CreateFileW(entry, deleteAccess, shareAll, IntPtr.Zero,
            openExisting, openDirectoryWithoutFollowingLink, IntPtr.Zero))
            return handle.IsInvalid ? Marshal.GetLastWin32Error() : 0;
    }

    /// <summary>检查根目录和子项的删除共享冲突，不进入目录链接。</summary>
    private static string FindBlockingWorktreeEntry(string directory)
    {
        int rootError = GetDeleteAccessError(directory);
        if (IsDirectorySharingConflict(rootError)) return directory;
        if (rootError != 0 || (GetFileAttributesW(directory) & (uint)FileAttributes.ReparsePoint) != 0) return null;

        var pending = new Stack<string>();
        pending.Push(directory.TrimEnd('\\'));
        while (pending.Count > 0)
        {
            string prefix = pending.Pop() + "\\";
            FindData data;
            IntPtr search = FindFirstFileW(prefix + "*", out data);
            if (search == new IntPtr(-1)) continue;
            try
            {
                do
                {
                    if (data.Name == "." || data.Name == "..") continue;
                    string entry = prefix + data.Name;
                    if (IsDirectorySharingConflict(GetDeleteAccessError(entry))) return entry;
                    if ((data.Attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == FileAttributes.Directory)
                        pending.Push(entry);
                } while (FindNextFileW(search, out data));
            }
            finally
            {
                FindClose(search);
            }
        }
        return null;
    }

    /// <summary>启动器可能在别的目录。只沿同一登录会话的存活进程向上找，拒绝已复用的父进程号。</summary>
    private static int FindOwnerParent(int pid, Dictionary<int, string> owners, Dictionary<int, Tuple<int, DateTime>> parents)
    {
        Tuple<int, DateTime> child, parent;
        if (!parents.TryGetValue(pid, out child)) return 0;
        for (int i = 0; i < parents.Count; i++)
        {
            int parentPid = child.Item1;
            if (!parents.TryGetValue(parentPid, out parent) || parent.Item2 > child.Item2) return 0;
            if (owners.ContainsKey(parentPid)) return parentPid;
            child = parent;
        }
        return 0;
    }

    /// <summary>返回占用路径，以及当前登录会话中以该路径为工作目录的进程。</summary>
    private static int ReadDirectoryOwners(string directory)
    {
        if (!Path.IsPathRooted(directory)) return 1;
        string blockedPath = FindBlockingWorktreeEntry(directory);
        if (blockedPath == null)
        {
            if (GetDeleteAccessError(directory) != 0) return 1;
            Console.Write("{\"inUse\":false,\"processes\":[]}");
            return 0;
        }

        string target = blockedPath;
        if (target.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
            target = @"\\" + target.Substring(8);
        else if (target.StartsWith(@"\\?\", StringComparison.Ordinal))
            target = target.Substring(4);
        target = target.TrimEnd('\\');
        int session;
        using (var current = Process.GetCurrentProcess()) session = current.SessionId;
        var owners = new Dictionary<int, string>();
        var parents = new Dictionary<int, Tuple<int, DateTime>>();
        foreach (var process in Process.GetProcesses())
        {
            using (process)
            {
                try
                {
                    if (process.SessionId != session) continue;
                    int parentPid;
                    string workingDirectory = WindowsProcessDirectory.Read(process.Id, out parentPid);
                    if (workingDirectory != null && string.Equals(target, workingDirectory.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                    {
                        string name = process.ProcessName;
                        owners[process.Id] = name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? name : name + ".exe";
                    }
                    if (parentPid > 0) parents[process.Id] = Tuple.Create(parentPid, process.StartTime.ToUniversalTime());
                }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
            }
        }
        var result = new StringBuilder("{\"inUse\":true,\"blockedPath\":");
        AppendString(result, target);
        result.Append(",\"processes\":[");
        foreach (var owner in owners)
        {
            int parent = FindOwnerParent(owner.Key, owners, parents);
            result.Append("{\"pid\":").Append(owner.Key).Append(",\"parentPid\":").Append(parent).Append(",\"name\":");
            AppendString(result, owner.Value);
            result.Append("},");
        }
        if (owners.Count > 0) result.Length--;
        Console.Write(result.Append("]}"));
        return 0;
    }

    /// <summary>按 PID 返回进程真实创建时间，跳过已经退出的进程。</summary>
    private static int ReadProcessIdentities()
    {
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            int pid;
            if (!int.TryParse(line, out pid) || pid <= 0) return 1;
            try
            {
                using (var process = Process.GetProcessById(pid))
                    Console.WriteLine("{0} {1}", pid, process.StartTime.ToUniversalTime().ToFileTimeUtc());
            }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
        }
        return 0;
    }

    /// <summary>返回第一个 Windows 重解析点，允许尚未创建的路径。</summary>
    private static int ReadUpdateAttributes()
    {
        string candidate;
        while ((candidate = Console.ReadLine()) != null)
        {
            if (!Path.IsPathRooted(candidate)) return 1;
            string absolute = candidate.StartsWith(@"\\?\") ? candidate : candidate.StartsWith(@"\\")
                ? @"\\?\UNC\" + candidate.Substring(2) : @"\\?\" + candidate;
            uint attributes = GetFileAttributesW(absolute);
            if (attributes == uint.MaxValue)
            {
                int error = Marshal.GetLastWin32Error();
                if (error != 2 && error != 3) return 1;
            }
            else if ((attributes & (uint)FileAttributes.ReparsePoint) != 0)
            {
                Console.WriteLine(candidate);
                break;
            }
        }
        return 0;
    }
}
