// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

using System;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

internal static class WindowsProcessDirectory
{
    /// <summary>以查询和只读权限打开进程。</summary>
    [DllImport("kernel32.dll")]
    private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int pid);

    /// <summary>读取本机架构进程的 PEB 地址。</summary>
    [DllImport("ntdll.dll", EntryPoint = "NtQueryInformationProcess")]
    private static extern int QueryBasic(SafeProcessHandle process, int kind, [Out] IntPtr[] info, int length, out int returned);

    /// <summary>读取 WOW64 进程的 32 位 PEB 地址。</summary>
    [DllImport("ntdll.dll", EntryPoint = "NtQueryInformationProcess")]
    private static extern int QueryWow64(SafeProcessHandle process, int kind, out IntPtr info, int length, out int returned);

    /// <summary>仅读取指定大小的远程数据。</summary>
    [DllImport("kernel32.dll")]
    private static extern bool ReadProcessMemory(SafeProcessHandle process, IntPtr address, byte[] data, IntPtr size, out IntPtr read);

    /// <summary>跨架构读取当前目录，遇到权限受限、进程退出或结构不兼容时跳过。</summary>
    internal static string Read(int pid, out int parentPid)
    {
        parentPid = 0;
        using (var process = OpenProcess(0x0410, false, pid))
        {
            if (process.IsInvalid) return null;
            var basic = new IntPtr[6];
            int returned;
            if (QueryBasic(process, 0, basic, basic.Length * IntPtr.Size, out returned) != 0) return null;
            parentPid = basic[5].ToInt32();
            IntPtr wow64 = IntPtr.Zero;
            if (IntPtr.Size == 8 && QueryWow64(process, 26, out wow64, IntPtr.Size, out returned) != 0) return null;
            bool wide = IntPtr.Size == 8 && wow64 == IntPtr.Zero;
            long peb = (wow64 == IntPtr.Zero ? basic[1] : wow64).ToInt64();
            if (peb == 0) return null;

            // PEB 的 ProcessParameters 和 RTL_USER_PROCESS_PARAMETERS 的 CurrentDirectory 在两种位宽下偏移不同。
            byte[] pointer = ReadBytes(process, peb + (wide ? 0x20 : 0x10), wide ? 8 : 4);
            if (pointer == null) return null;
            long parameters = wide ? BitConverter.ToInt64(pointer, 0) : BitConverter.ToUInt32(pointer, 0);
            if (parameters == 0) return null;
            byte[] description = ReadBytes(process, parameters + (wide ? 0x38 : 0x24), wide ? 16 : 8);
            if (description == null) return null;
            int length = BitConverter.ToUInt16(description, 0);
            if (length == 0 || length % 2 != 0 || length > BitConverter.ToUInt16(description, 2)) return null;
            long address = wide ? BitConverter.ToInt64(description, 8) : BitConverter.ToUInt32(description, 4);
            byte[] value = ReadBytes(process, address, length);
            return value == null ? null : Encoding.Unicode.GetString(value);
        }
    }

    /// <summary>只接受完整读取，避免展示失效进程的数据。</summary>
    private static byte[] ReadBytes(SafeProcessHandle process, long address, int length)
    {
        var value = new byte[length];
        IntPtr pointer = IntPtr.Size == 8 ? new IntPtr(address) : new IntPtr(unchecked((int)address));
        IntPtr read;
        return ReadProcessMemory(process, pointer, value, new IntPtr(length), out read) && read.ToInt64() == length ? value : null;
    }
}
