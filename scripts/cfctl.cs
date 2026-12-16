// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Web.Script.Serialization;

// Windows 和 WSL 共用此入口，不依赖系统安装 Node 或全局命令。
internal static class Cfctl {
    // 只透传参数和标准输入，凭据不进入命令行和错误输出。
    static int Main(string[] args) {
        var utf8 = new UTF8Encoding(false);
        Console.OutputEncoding = utf8;
        try {
            var link = Environment.GetEnvironmentVariable("CF_LINK");
            const string prefix = @"\\.\pipe\";
            if (link == null || link.Length <= 64 || !link.Substring(64).StartsWith(prefix + "cf-"))
                throw new InvalidOperationException();
            if (args.Length == 2 && args[1] == "-") {
                if (!Console.IsInputRedirected) throw new InvalidOperationException();
                using (var reader = new StreamReader(Console.OpenStandardInput(), utf8))
                    args[1] = reader.ReadToEnd().Trim();
            }
            using (var pipe = new NamedPipeClientStream(".", link.Substring(64 + prefix.Length), PipeDirection.InOut)) {
                pipe.Connect(3000);
                var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                var data = utf8.GetBytes(link.Substring(0, 64) + serializer.Serialize(args) + "\n");
                pipe.Write(data, 0, data.Length);
                var result = new StreamReader(pipe, utf8).ReadLineAsync();
                if (!result.Wait(TimeSpan.FromMinutes(42)) || result.Result == null) throw new IOException();
                Console.WriteLine(result.Result);
                return result.Result.StartsWith("{\"ok\":true") ? 0 : 1;
            }
        } catch {
            Console.Error.WriteLine("CodexFlow unavailable. Use a newly opened in-app AI session.");
            return 1;
        }
    }
}
