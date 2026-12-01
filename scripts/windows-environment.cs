// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

using System;
using System.Collections;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class WindowsEnvironment
{
    /// <summary>用 Win32 长路径接口读取文件属性。</summary>
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFileAttributesW(string fileName);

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

    /// <summary>只向调用方的管道返回系统和用户环境，不读取或写入个人配置文件。</summary>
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
