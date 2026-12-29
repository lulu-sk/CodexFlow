// SPDX-License-Identifier: Apache-2.0
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

internal static class PromptEditor
{
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out int pid);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out int pid);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, [Out] IntPtr[] info, int length, out int returned);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, int length, uint flags);
    [DllImport("kernel32.dll")] static extern bool GetFileInformationByHandle(SafeFileHandle file, [Out] uint[] info);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern SafeFileHandle CreateFile(string name, uint access, FileShare share, IntPtr security, FileMode mode, uint flags, IntPtr template);
    const uint GenericRead = 0x80000000, GenericWrite = 0x40000000;
    const uint BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;
    // 新旧版使用不同前缀，客户端识别和服务端校验必须一致。
    const string AntigravityDraft = @"(?:jetski|antigravity)-prompt-\d+\.txt";
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);

    // 仅接受本轮启动的同一助手，父链必须经过目标引擎，且回到原终端。
    static bool BelongsTo(int pid, int root, string provider, DateTime since)
    {
        var info = new IntPtr[6];
        bool engine = false;
        DateTime child = DateTime.MaxValue;
        for (int i = 0; i < 12; i++) using (var p = Process.GetProcessById(pid)) {
            var started = p.StartTime.ToUniversalTime();
            if (started > child) return false;
            child = started;
            var name = p.ProcessName.ToLowerInvariant();
            if (i == 0) {
                if (started < since || !String.Equals(p.MainModule.FileName, typeof(PromptEditor).Assembly.Location, StringComparison.OrdinalIgnoreCase)) return false;
            } else if (name == provider || (provider == "antigravity" && name == "agy") || (provider == "gemini" && name == "node")) engine = true;
            else if (!engine && name != "cmd" && name != "powershell" && name != "pwsh" && name != "sh") return false;
            if (pid == root) return engine;
            int size;
            if (NtQueryInformationProcess(p.Handle, 0, info, IntPtr.Size * info.Length, out size) != 0) return false;
            pid = info[5].ToInt32();
        }
        return false;
    }

    // 根目录与文件都从句柄取得真实路径，拒绝截断的结果。
    static string FinalPath(SafeFileHandle handle)
    {
        var path = new StringBuilder(32768);
        uint length = GetFinalPathNameByHandle(handle, path, path.Capacity, 0);
        if (length == 0 || length >= path.Capacity) throw new IOException();
        string result = path.ToString();
        if (!result.StartsWith(@"\\?\", StringComparison.Ordinal)) throw new IOException();
        return result.Substring(4);
    }

    // 核对原始相对路径，不允许通过规范化绕开引擎草稿格式。
    static bool Allowed(string relative, string provider)
    {
        if (provider == "codex") return Regex.IsMatch(relative, @"^editor\\[.\w-]+\.md$");
        if (provider == "claude") return Regex.IsMatch(relative, @"^claude\\claude-prompt-[a-fA-F0-9-]+\.md$");
        if (provider == "grok") return Regex.IsMatch(relative, @"^grok-prompt-[a-fA-F0-9-]+\.md$");
        if (provider == "antigravity") return Regex.IsMatch(relative, "^" + AntigravityDraft + "$");
        return provider == "gemini" && Regex.IsMatch(relative, @"^gemini-edit-[\w-]+\\buffer\.txt$");
    }

    // 用独占句柄核对真实路径、硬链接数和文件类型，校验和写入共用此句柄。
    static string Edit(string file, string provider, string root, bool read)
    {
        if (!Regex.IsMatch(file, @"^[A-Za-z]:\\") || file.IndexOf(':', 2) >= 0 || file.Contains(@"\..\") || file.Contains(@"\.\")) return "unsafe";
        string full = Path.GetFullPath(root);
        string real;
        using (var dir = CreateFile(full, 0, FileShare.ReadWrite | FileShare.Delete, IntPtr.Zero, FileMode.Open, BackupSemantics, IntPtr.Zero))
            real = FinalPath(dir).TrimEnd('\\') + "\\";
        // 仅根目录可以用短名、联接名或展开后的路径，根下各段必须与实际文件逐段相同。
        string prefix = Array.Find(new [] { root.TrimEnd('\\') + "\\", full.TrimEnd('\\') + "\\", real },
            p => file.StartsWith(p, StringComparison.OrdinalIgnoreCase));
        if (prefix == null) return "unsafe";
        string relative = file.Substring(prefix.Length);
        if (!Allowed(relative, provider)) return "unsafe";
        using (var handle = CreateFile(file, read ? GenericRead : GenericRead | GenericWrite, FileShare.None, IntPtr.Zero, FileMode.Open, OpenReparsePoint, IntPtr.Zero))
        using (var stream = new FileStream(handle, read ? FileAccess.Read : FileAccess.ReadWrite)) {
            var info = new uint[13];
            if (!GetFileInformationByHandle(handle, info) || info[10] != 1 || (info[0] & 0x410) != 0
                || !String.Equals(FinalPath(handle), real + relative, StringComparison.OrdinalIgnoreCase)) return "unsafe";
            if (!read && stream.Length != 0) return "occupied";
            if (stream.Length > 8388608) return "limit";
            Console.WriteLine("claim");
            var input = Console.ReadLine();
            if (input == null || !input.StartsWith("allow:")) return "cancelled";
            if (!read) {
                byte[] bytes = Convert.FromBase64String(input.Substring(6));
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(true);
                stream.Position = 0;
            }
            var actual = new BinaryReader(stream).ReadBytes((int)stream.Length);
            return "data:" + Convert.ToBase64String(actual);
        }
    }

    // 每次请求独占一个服务端，正文只在主进程确认领取后通过标准输入提供。
    static int Serve(string[] args)
    {
        var since = DateTime.UtcNow;
        using (var pipe = new NamedPipeServerStream(args[1], PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous)) {
            var pending = pipe.BeginWaitForConnection(null, null);
            Console.WriteLine("ready");
            if (!pending.AsyncWaitHandle.WaitOne(20000)) return 2;
            pipe.EndWaitForConnection(pending);
            int pid;
            if (!GetNamedPipeClientProcessId(pipe.SafePipeHandle, out pid) || !BelongsTo(pid, Int32.Parse(args[2]), args[3], since)) return 3;
            var file = new BinaryReader(pipe, Utf8).ReadString();
            string result = Edit(file, args[3], args[3] == "codex" ? args[5] : args[4], args[6] == "read");
            Console.WriteLine(result);
            // 先让前端订阅恢复信号，避免快机器在监听前完成重绘。
            if (Console.ReadLine() != "release") return 5;
            pipe.WriteByte(1);
            pipe.Flush();
            return 0;
        }
    }

    // 遵循 Windows 进程参数转义规则，文件名永远作为独立参数。
    static string Quote(string value)
    {
        return "\"" + Regex.Replace(value, @"(\\*)(""|$)", m => m.Groups[1].Value + m.Groups[1].Value + (m.Groups[2].Length == 0 ? "" : "\\\"")) + "\"";
    }

    // 省略扩展名时按 PATH、PATHEXT 顺序查找，不额外搜索当前仓库里的同名脚本。
    static string FindProgram(string name)
    {
        var dirs = name.IndexOfAny(new [] { '/', '\\' }) >= 0 ? new [] { Path.GetDirectoryName(Path.GetFullPath(name)) }
            : (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';');
        string file = Path.GetFileName(name);
        var extensions = Path.HasExtension(file) ? new [] { "" }
            : (Environment.GetEnvironmentVariable("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").Split(';');
        foreach (var entry in dirs) {
            string dir = entry.Trim(' ', '"');
            if (!Path.IsPathRooted(dir)) continue;
            foreach (var ext in extensions) {
                string candidate = Path.Combine(dir, file + ext);
                if (File.Exists(candidate) && Regex.IsMatch(candidate, @"\.(exe|com|cmd|bat)$", RegexOptions.IgnoreCase)) return candidate;
            }
        }
        return null;
    }

    // 让当前 Git 决定编辑器及其配套的 shell，避免从仓库或其他工具链中猜测 sh 的位置。
    static string GitVariable(string git, string key)
    {
        using (var query = Process.Start(new ProcessStartInfo(git, "var " + key) {
            UseShellExecute = false, RedirectStandardOutput = true, StandardOutputEncoding = Utf8
        })) {
            string value = query.StandardOutput.ReadToEnd().TrimEnd('\r', '\n');
            query.WaitForExit();
            return query.ExitCode == 0 ? value : null;
        }
    }

    // 批处理只展开一轮变量，文件名中的百分号、感叹号和命令分隔符均按原文传入。
    static ProcessStartInfo BatchEditor(string file, string tail, string[] args)
    {
        // 不让未闭合的引号或转义符破坏后续文件参数的引号边界。
        if (Regex.IsMatch(tail, @"[\^\r\n%]") || Regex.Matches(tail, "\"").Count % 2 != 0) throw new ArgumentException();
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"));
        start.EnvironmentVariables["CF_EDITOR_FILE"] = file;
        string command = "\"%CF_EDITOR_FILE%\"" + tail;
        for (int i = 0; i < args.Length; i++) {
            if (args[i].IndexOfAny(new [] { '"', '\r', '\n' }) >= 0) throw new ArgumentException();
            string key = "CF_EDITOR_ARG_" + i;
            start.EnvironmentVariables[key] = args[i];
            command += " \"%" + key + "%\"";
        }
        start.Arguments = "/d /v:off /s /c \"" + command + "\"";
        return start;
    }

    // 恢复原始环境，Git 在自己的工作目录内重新选择编辑器，用户命令保留参数和退出码。
    static int Manual(string[] args)
    {
        string selected = Environment.GetEnvironmentVariable("CF_DRAFT_MANUAL");
        foreach (string key in new [] { "VISUAL", "EDITOR" }) {
            Environment.SetEnvironmentVariable(key, Environment.GetEnvironmentVariable("CF_DRAFT_" + key));
            Environment.SetEnvironmentVariable("CF_DRAFT_" + key, null);
        }
        Environment.SetEnvironmentVariable("CF_DRAFT_PIPE", null);
        Environment.SetEnvironmentVariable("CF_DRAFT_MANUAL", null);
        if (Environment.GetEnvironmentVariable("CF_DRAFT_ACTIVE") != null) return 1;
        Environment.SetEnvironmentVariable("CF_DRAFT_ACTIVE", "1");
        string command = Environment.GetEnvironmentVariable("VISUAL") ?? Environment.GetEnvironmentVariable("EDITOR");
        string shell = null;
        if (Environment.GetEnvironmentVariable("GIT_PREFIX") != null || Environment.GetEnvironmentVariable("GIT_DIR") != null
            || Array.Exists(args, a => Regex.IsMatch(a, @"(?:^|[\\/])(?:COMMIT_EDITMSG|MERGE_MSG|TAG_EDITMSG|git-rebase-todo|SQUASH_MSG)$"))) {
            string git = FindProgram("git.exe");
            if (git == null) return 1;
            command = GitVariable(git, "GIT_EDITOR");
            shell = GitVariable(git, "GIT_SHELL_PATH");
        } else if (String.IsNullOrEmpty(command)) command = selected;
        if (String.IsNullOrEmpty(command) || command.IndexOf("cf-prompt-editor", StringComparison.OrdinalIgnoreCase) >= 0) return 1;
        ProcessStartInfo start;
        string files = " " + String.Join(" ", Array.ConvertAll(args, Quote));
        if (!String.IsNullOrEmpty(shell) && Path.IsPathRooted(shell) && File.Exists(shell)) {
            // 与 Git 一样只把编辑器配置当命令解析，文件名通过位置参数传入。
            start = new ProcessStartInfo(shell, "-c " + Quote(command + " \"$@\"") + " " + Quote(command) + files);
        } else {
            var parts = Regex.Match(command, "^\\s*(?:\"([^\"]+)\"|'([^']+)'|(\\S+))(.*)$");
            var exe = FindProgram(parts.Groups[1].Value + parts.Groups[2].Value + parts.Groups[3].Value);
            if (exe == null) return 1;
            var tail = parts.Groups[4].Value;
            start = Regex.IsMatch(exe, @"\.(cmd|bat)$", RegexOptions.IgnoreCase)
                ? BatchEditor(exe, tail, args) : new ProcessStartInfo(exe, tail + files);
        }
        start.UseShellExecute = false;
        using (var editor = Process.Start(start)) {
            editor.WaitForExit();
            return editor.ExitCode;
        }
    }

    // 非自动操作直接透传。连接成功后不得再切换到其他编辑器。
    static int Main(string[] args)
    {
        try {
            if (args.Length == 7 && args[0] == "--serve") return Serve(args);
            string name = Environment.GetEnvironmentVariable("CF_DRAFT_PIPE");
            if (String.IsNullOrEmpty(name) || args.Length == 0) return 1;
            string file = args[args.Length - 1];
            if (Regex.IsMatch(file, @"(?:[\\/]editor[\\/][.\w-]+\.md|[\\/]claude[\\/]claude-prompt-[a-fA-F0-9-]+\.md|[\\/]grok-prompt-[a-fA-F0-9-]+\.md|[\\/]" + AntigravityDraft + @"|[\\/]gemini-edit-[\w-]+[\\/]buffer\.txt)$")) {
                using (var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut)) {
                    try { pipe.Connect(120); } catch (TimeoutException) { return Manual(args); }
                    int pid;
                    if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out pid)) return 1;
                    using (var server = Process.GetProcessById(pid))
                        if (!String.Equals(server.MainModule.FileName, typeof(PromptEditor).Assembly.Location, StringComparison.OrdinalIgnoreCase)) return 1;
                    var writer = new BinaryWriter(pipe, Utf8);
                    writer.Write(file);
                    writer.Flush();
                    return pipe.ReadByte() == 1 ? 0 : 1;
                }
            }
            return Manual(args);
        } catch { return 1; }
    }
}
