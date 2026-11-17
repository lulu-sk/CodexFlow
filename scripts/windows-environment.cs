// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

using System;
using System.Collections;
using System.Text;

internal static class WindowsEnvironment
{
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
    private static int Main()
    {
        if (!Console.IsOutputRedirected) return 1;
        try
        {
            var snapshot = new StringBuilder("{\"machine\":");
            AppendScope(snapshot, EnvironmentVariableTarget.Machine);
            snapshot.Append(",\"user\":");
            AppendScope(snapshot, EnvironmentVariableTarget.User);
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.Write(snapshot.Append('}').ToString());
            return 0;
        }
        catch (Exception)
        {
            return 1;
        }
    }
}
