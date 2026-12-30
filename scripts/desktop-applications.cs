// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

internal static partial class DesktopCapture {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct ProcessEntry {
    public int Size, Usage, Pid;
    public IntPtr Heap;
    public int Module, Threads, Parent, Priority, Flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string Name;
  }
  [DllImport("kernel32.dll")] static extern SafeFileHandle CreateToolhelp32Snapshot(int flags, int pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32First(SafeFileHandle snapshot, ref ProcessEntry entry);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32Next(SafeFileHandle snapshot, ref ProcessEntry entry);
  [DllImport("kernel32.dll")] static extern int GetCurrentProcessId();
  [DllImport("kernel32.dll")] static extern SafeProcessHandle OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(SafeProcessHandle process, int flags, StringBuilder path, ref int length);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string kind, string title);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, int flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);

  [StructLayout(LayoutKind.Sequential)]
  struct GuiThreadInfo {
    public int Size, Flags;
    public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
    public Bounds CaretRect;
  }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("user32.dll")] static extern IntPtr GetFocus();
  [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr window);

  // 只补回前台窗口空缺的键盘焦点，不切换前台应用，也不打断菜单或其他控件。
  static int RestoreKeyboardFocus(IntPtr window, int ownerPid) {
    int pid;
    uint thread = GetWindowThreadProcessId(window, out pid);
    var info = new GuiThreadInfo { Size = Marshal.SizeOf(typeof(GuiThreadInfo)) };
    if (thread == 0 || pid != ownerPid || GetForegroundWindow() != window || !IsWindowVisible(window) || IsIconic(window) ||
        !IsWindowEnabled(window) || !GetGUIThreadInfo(thread, ref info) || info.Active != window || info.Focus != IntPtr.Zero ||
        info.MenuOwner != IntPtr.Zero || info.MoveSize != IntPtr.Zero) return 0;
    uint self = GetCurrentThreadId();
    if (!AttachThreadInput(self, thread, true)) return 1;
    try {
      if (GetForegroundWindow() != window || GetFocus() != IntPtr.Zero || !IsWindowEnabled(window) ||
          GetWindowThreadProcessId(window, out pid) != thread || pid != ownerPid) return 0;
      SetFocus(window);
      if (GetFocus() != window) return 1;
    } finally { AttachThreadInput(self, thread, false); }
    Console.Write("restored");
    return 0;
  }

  // 一次快照保留受保护进程的名称，避免逐窗口查询所有模块。
  static Dictionary<int,string> ProcessNames() {
    var names = new Dictionary<int,string>();
    int self = GetCurrentProcessId();
    using (var snapshot = CreateToolhelp32Snapshot(2, 0)) {
      var entry = new ProcessEntry { Size = Marshal.SizeOf(typeof(ProcessEntry)) };
      if (!snapshot.IsInvalid && Process32First(snapshot, ref entry)) do {
        if (entry.Pid > 0 && entry.Pid != self) names[entry.Pid] = entry.Name;
      } while (Process32Next(snapshot, ref entry));
    }
    return names;
  }

  // 进程路径只需有限查询权限，读不到时仍能按名称和进程号查找。
  static string ImagePath(int pid, StringBuilder buffer) {
    using (var process = OpenProcess(0x1000, false, pid)) {
      int size = buffer.Capacity;
      return !process.IsInvalid && QueryFullProcessImageName(process, 0, buffer, ref size) ? buffer.ToString() : "";
    }
  }

  // 排除桌面和任务栏。商店应用保留外框句柄，进程取实际承载内容的子窗口。
  static int WindowOwner(IntPtr window, out string kind) {
    var name = new StringBuilder(256);
    GetClassName(window, name, name.Capacity);
    kind = name.ToString();
    if (kind == "Progman" || kind == "WorkerW" || kind == "Shell_TrayWnd" || kind == "Shell_SecondaryTrayWnd" || kind == "SysShadow") return 0;
    int pid;
    if (kind == "ApplicationFrameWindow") {
      var core = FindWindowEx(window, IntPtr.Zero, "Windows.UI.Core.CoreWindow", null);
      if (core != IntPtr.Zero && GetWindowThreadProcessId(core, out pid) != 0) return pid;
    }
    return GetWindowThreadProcessId(window, out pid) == 0 ? 0 : pid;
  }

  // 仅输出供用户选择的元数据，不读取画面、命令行和进程内存。
  static void WriteApplication(StreamWriter writer, IntPtr window, string className, int pid, string name, StringBuilder buffer) {
    string path = ImagePath(pid, buffer);
    if (path.Length > 0) name = Path.GetFileName(path);
    else if (name == null) ProcessNames().TryGetValue(pid, out name);
    string title = "", handle = "";
    if (window != IntPtr.Zero) {
      handle = window.ToString();
      if (GetWindowText(window, buffer, buffer.Capacity) > 0) title = buffer.ToString().Trim();
    }
    // 系统返回的字符串以空字符结尾，字段内不会出现该分隔符，标题中的换行原样保留。
    writer.Write(title); writer.Write('\0'); writer.Write(handle); writer.Write('\0');
    writer.Write(className); writer.Write('\0'); writer.Write(pid); writer.Write('\0');
    writer.Write(name ?? className); writer.Write('\0'); writer.Write(path); writer.Write('\0');
  }

  // 保留最小化、无标题和其他虚拟桌面的窗口，同一进程的多个窗口分别列出。
  static void ListApplications() {
    var names = ProcessNames();
    var listed = new HashSet<int>();
    var buffer = new StringBuilder(2048);
    using (var writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) {
      EnumWindows(delegate(IntPtr window, IntPtr data) {
        Bounds rect;
        if (!IsWindowVisible(window) || !GetWindowRect(window, out rect) || rect.Right <= rect.Left || rect.Bottom <= rect.Top) return true;
        string kind, name;
        int pid = WindowOwner(window, out kind), hidden;
        if (pid == 0) return true;
        // 系统外壳会遮蔽其他桌面的窗口，应用自己隐藏的窗口则不展示。
        if (DwmGetWindowAttribute(window, 14, out hidden, 4) == 0 && hidden != 0 &&
            (hidden != 2 || kind == "Windows.UI.Core.CoreWindow")) return true;
        names.TryGetValue(pid, out name);
        WriteApplication(writer, window, kind, pid, name ?? kind, buffer);
        listed.Add(pid);
        return true;
      }, IntPtr.Zero);
      foreach (var pair in names) {
        if (!listed.Contains(pair.Key)) WriteApplication(writer, IntPtr.Zero, "", pair.Key, pair.Value, buffer);
      }
    }
  }

  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string kind, string name, uint style,
    int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr data);
  [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] static extern int GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr window, IntPtr screen, ref Point position, ref Size size,
    IntPtr source, ref Point origin, int key, ref uint blend, int flags);

  // 两条对边共用一张窄位图，避免首次选中大窗口时分配整屏像素或初始化绘图库。
  static void DrawEdges(IntPtr first, IntPtr second, Point pos, Point opposite, Size size) {
    var origin = Point.Empty;
    var info = new BitmapInfo { Size = 40, Width = size.Width, Height = -size.Height, Planes = 1, Bits = 32 };
    var dc = CreateCompatibleDC(IntPtr.Zero);
    IntPtr data;
    var bitmap = CreateDIBSection(dc, ref info, 0, out data, IntPtr.Zero, 0);
    var old = SelectObject(dc, bitmap);
    try {
      if (old == IntPtr.Zero || data == IntPtr.Zero) throw new InvalidOperationException();
      // 与界面强调色一致，浅色细边让蓝色背景上的轮廓依然可见。
      for (int y = 0, offset = 0; y < size.Height; y++) {
        for (int x = 0; x < size.Width; x++)
          Marshal.WriteInt32(data, (offset++) * 4, x == 0 || x == size.Width - 1 || y == 0 || y == size.Height - 1
            ? unchecked((int)0x90909090) : unchecked((int)0xff007aff));
      }
      uint blend = 0x01ff0000;
      if (!UpdateLayeredWindow(first, IntPtr.Zero, ref pos, ref size, dc, ref origin, 0, ref blend, 2) ||
          !UpdateLayeredWindow(second, IntPtr.Zero, ref opposite, ref size, dc, ref origin, 0, ref blend, 2)) throw new InvalidOperationException();
      ShowWindow(first, 4);
      ShowWindow(second, 4);
    } finally {
      SelectObject(dc, old);
      DeleteObject(bitmap);
      DeleteDC(dc);
    }
  }

  // 四边只在目标范围变化时移动，中央完全留空，不给目标窗口染色。
  static void Highlight(IntPtr[] edges, Rectangle rect, int dpi) {
    int border = Math.Max(2, (2 * dpi + 48) / 96) + 2;
    if (rect.Width <= 2 * border || rect.Height <= 2 * border) {
      foreach (var edge in edges) if (edge != IntPtr.Zero) ShowWindow(edge, 0);
      return;
    }
    // 先让出主窗口，真正命中目标时才创建穿透鼠标的置顶边框。
    if (edges[0] == IntPtr.Zero) {
      for (int i = 0; i < edges.Length; i++) {
        edges[i] = CreateWindowEx(0x080800a8, "STATIC", null, 0x88000000, 0, 0, 0, 0,
          IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        if (edges[i] == IntPtr.Zero) throw new InvalidOperationException();
      }
    }
    DrawEdges(edges[0], edges[1], rect.Location, new Point(rect.Left, rect.Bottom - border), new Size(rect.Width, border));
    DrawEdges(edges[2], edges[3], new Point(rect.Left, rect.Top + border), new Point(rect.Right - border, rect.Top + border),
      new Size(border, rect.Height - 2 * border));
  }

  // 拖动期间暂时沉底，保持原窗口的焦点和鼠标捕获。取消、失焦和管道断开都走同一清理路径。
  static int PickWindow(IntPtr owner, int ownerPid) {
    int pid;
    if (GetWindowThreadProcessId(owner, out pid) == 0 || pid != ownerPid || GetForegroundWindow() != owner) return 0;
    bool swapped = GetSystemMetrics(23) != 0;
    bool topmost = (GetWindowLong(owner, -20) & 8) != 0;
    var pipe = GetStdHandle(-10);
    // 直接使用虚拟桌面的物理坐标，拾取不需要初始化 Windows Forms。
    var desktop = new Rectangle(GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78), GetSystemMetrics(79));
    var elapsed = System.Diagnostics.Stopwatch.StartNew();
    var edges = new IntPtr[4];
    bool lowered = false;
    IntPtr target = IntPtr.Zero;
    string kind = "";
    try {
      var previous = Rectangle.Empty;
      Point? last = null;
      while (true) {
        int pending;
        Point point;
        if (elapsed.ElapsedMilliseconds > 60000 || GetForegroundWindow() != owner || GetAsyncKeyState(27) < 0 ||
            GetAsyncKeyState(swapped ? 1 : 2) < 0 || !GetCursorPos(out point) ||
            !PeekNamedPipe(pipe, IntPtr.Zero, 0, IntPtr.Zero, out pending, IntPtr.Zero) || pending != 0) return 0;
        if (!lowered) {
          lowered = SetWindowPos(owner, new IntPtr(1), 0, 0, 0, 0, 0x13);
          if (!lowered) return 3;
        }
        bool released = GetAsyncKeyState(swapped ? 2 : 1) >= 0;
        if (released || point != last) {
          last = point;
          target = GetAncestor(WindowFromPoint(point), 2);
          pid = target == IntPtr.Zero ? 0 : WindowOwner(target, out kind);
          bool uncertain;
          var rect = pid == 0 || pid == ownerPid || PassThrough(target) ? Rectangle.Empty : WindowBox(target, desktop, out uncertain);
          if (!rect.Contains(point)) { target = IntPtr.Zero; rect = Rectangle.Empty; }
          if (released) break;
          if (rect != previous) Highlight(edges, rect, GetDpiForWindow(target));
          previous = rect;
        }
        System.Threading.Thread.Sleep(10);
      }
    } finally {
      foreach (var edge in edges) if (edge != IntPtr.Zero) DestroyWindow(edge);
      int current;
      if (lowered && GetWindowThreadProcessId(owner, out current) != 0 && current == ownerPid && (topmost || GetForegroundWindow() == owner)) {
        // 辅助进程不是前台进程，单用 HWND_TOP 可能仍被目标遮住。普通窗口随即退回非置顶层。
        SetWindowPos(owner, new IntPtr(-1), 0, 0, 0, 0, 0x13);
        if (!topmost) SetWindowPos(owner, new IntPtr(-2), 0, 0, 0, 0, 0x13);
      }
    }
    if (target != IntPtr.Zero && WindowOwner(target, out kind) == pid) {
      using (var writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
        WriteApplication(writer, target, kind, pid, null, new StringBuilder(2048));
    }
    return 0;
  }
}
