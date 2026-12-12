// SPDX-License-Identifier: Apache-2.0
using System;
using System.ComponentModel;
using System.Collections.Generic;
using System.Text;
using System.Web.Script.Serialization;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

[assembly: AssemblyTitle("CodexFlow Administrator Terminal")]
[assembly: AssemblyProduct("CodexFlow")]

internal static class TerminalAdmin
{
    // 双方都核对内核返回的进程号，管道名本身不作为授权凭据。
    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out int pid);
    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out int pid);

    // 普通进程只请求提升本程序，启动参数和环境留在标准输入中。
    private static int Launch(bool external)
    {
        string name = "CodexFlow-" + Guid.NewGuid().ToString("N");
        using (var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous))
        using (var child = Process.Start(new ProcessStartInfo {
            FileName = Assembly.GetExecutingAssembly().Location,
            UseShellExecute = true, Verb = "runas",
            Arguments = name + " " + Process.GetCurrentProcess().Id + (external ? " external" : "")
        }))
        {
            var connection = pipe.BeginWaitForConnection(null, null);
            if (!connection.AsyncWaitHandle.WaitOne(10000)) return 2;
            pipe.EndWaitForConnection(connection);
            int pid;
            if (!GetNamedPipeClientProcessId(pipe.SafePipeHandle, out pid) || pid != child.Id || child.HasExited)
                return 3;
            var input = Task.Run(() => Console.OpenStandardInput().CopyTo(pipe));
            var output = Task.Run(() => pipe.CopyTo(Console.OpenStandardOutput()));
            Task.WaitAny(input, output);
            return 0;
        }
    }

    // 标准输入有文件缓冲；每次写后立即刷新，否则短按键和关闭指令会积压。
    private static void ForwardInput(Stream source, Stream target)
    {
        var buffer = new byte[16384];
        int length;
        while ((length = source.Read(buffer, 0, buffer.Length)) > 0)
        {
            target.Write(buffer, 0, length);
            target.Flush();
        }
    }

    private sealed class ExternalLaunch
    {
        public string file { get; set; }
        public string args { get; set; }
        public string cwd { get; set; }
        public Dictionary<string, string> env { get; set; }
    }

    // 从无控制台的窗口程序直接启动，让系统分配可交互的新控制台。
    private static int OpenExternal(Stream pipe)
    {
        using (var writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true })
        {
            var reader = new StreamReader(pipe, Encoding.UTF8);
            writer.WriteLine("{\"type\":\"connected\"}");
            try
            {
                var launch = new JavaScriptSerializer().Deserialize<ExternalLaunch>(reader.ReadLine());
                var start = new ProcessStartInfo(launch.file, launch.args) {
                    WorkingDirectory = launch.cwd, UseShellExecute = false, CreateNoWindow = false
                };
                start.EnvironmentVariables.Clear();
                foreach (var pair in launch.env) start.EnvironmentVariables[pair.Key] = pair.Value;
                using (var child = Process.Start(start))
                {
                    if (child.WaitForExit(250) && child.ExitCode != 0)
                        throw new Win32Exception(child.ExitCode);
                }
                writer.WriteLine("{\"type\":\"opened\"}");
            }
            catch (Exception)
            {
                writer.WriteLine("{\"type\":\"init-error\",\"error\":\"External terminal launch failed\"}");
            }
            // 等调用端读完回执再断开，避免另一侧的转发线程提前结束。
            reader.ReadLine();
            return 0;
        }
    }

    // 提升后只接受这次请求，断开即关闭宿主输入，禁止服务端模拟客户端身份。
    private static int Serve(string name, int parent, bool external)
    {
        var principal = new WindowsPrincipal(WindowsIdentity.GetCurrent());
        if (!principal.IsInRole(WindowsBuiltInRole.Administrator)) return 4;
        using (var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut,
            PipeOptions.Asynchronous, TokenImpersonationLevel.Identification))
        {
            pipe.Connect(5000);
            int pid;
            if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out pid) || pid != parent) return 5;
            if (external) return OpenExternal(pipe);
            string dir = AppDomain.CurrentDomain.BaseDirectory;
            string root = Path.GetFullPath(Path.Combine(dir, @"..\.."));
            bool packaged = Path.GetFileName(root).Equals("app.asar.unpacked", StringComparison.OrdinalIgnoreCase);
            var start = new ProcessStartInfo {
                FileName = Path.GetFullPath(Path.Combine(root, packaged ? @"..\..\CodexFlow.exe" : @"node_modules\electron\dist\electron.exe")),
                Arguments = "\"" + Path.Combine(packaged ? Path.Combine(root, @"..\app.asar\dist\electron") : dir, "adminHost.js") + "\"",
                WorkingDirectory = dir, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true
            };
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            start.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";
            using (var host = Process.Start(start))
            {
                var input = Task.Run(() => ForwardInput(pipe, host.StandardInput.BaseStream));
                var output = Task.Run(() => host.StandardOutput.BaseStream.CopyTo(pipe));
                Task.WaitAny(input, output);
                host.StandardInput.Close();
                if (!host.WaitForExit(2500)) host.Kill();
                return 0;
            }
        }
    }

    // 仅系统明确返回取消时才静默结束。
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 0) return Launch(false);
            if (args.Length == 1 && args[0] == "external") return Launch(true);
            if ((args.Length == 2 || args.Length == 3) && args[0].StartsWith("CodexFlow-", StringComparison.Ordinal))
                return Serve(args[0], int.Parse(args[1]), args.Length == 3);
        }
        catch (Win32Exception e) { return e.NativeErrorCode; }
        catch (Exception) { return 1; }
        return 1;
    }
}
