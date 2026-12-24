// Windows 虚拟桌面使用物理像素，避免跨屏时按各显示器缩放后出现接缝。
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

internal static class DesktopCapture {
  [StructLayout(LayoutKind.Sequential)]
  struct Bounds { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)]
  struct BitmapInfo {
    public int Size, Width, Height;
    public short Planes, Bits;
    public int Compression, ImageSize, XPels, YPels, Used, Important;
  }
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfo info, uint usage, out IntPtr data, IntPtr section, uint offset);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr bitmap);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dc, int x, int y, int w, int h, IntPtr source, int sx, int sy, uint mode);
  [DllImport("gdi32.dll")] static extern bool GdiFlush();
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr bitmap);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
  delegate bool Visitor(IntPtr window, IntPtr data);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
  [DllImport("kernel32.dll")] static extern bool PeekNamedPipe(IntPtr pipe, IntPtr buffer, int size, IntPtr read, out int available, IntPtr remaining);
  [DllImport("kernel32.dll")] static extern bool WriteFile(IntPtr handle, IntPtr data, int length, out int written, IntPtr overlapped);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visitor visit, IntPtr data);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Bounds rect);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr keys, IntPtr position);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] static extern bool GetLayeredWindowAttributes(IntPtr window, out uint key, out byte alpha, out uint flags);
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr window, uint id, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out Accessibility.IAccessible item);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Bounds rect);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int key, out Bounds rect, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int key, out int value, int size);

  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, System.Text.StringBuilder text, int length);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, System.Text.StringBuilder text, int length);

  // 仅在用户打开应用选择器时枚举窗口，不捕获画面。
  static void ListApplications() {
    var items = new List<object>();
    EnumWindows(delegate(IntPtr window, IntPtr data) {
      int pid, hidden;
      var title = new System.Text.StringBuilder(512);
      if (!IsWindowVisible(window) || DwmGetWindowAttribute(window, 14, out hidden, 4) == 0 && hidden != 0 ||
          GetWindowText(window, title, title.Capacity) == 0 || GetWindowThreadProcessId(window, out pid) == 0) return true;
      var kind = new System.Text.StringBuilder(256);
      GetClassName(window, kind, kind.Capacity);
      if (kind.ToString() == "Progman") return true;
      try {
        using (var proc = System.Diagnostics.Process.GetProcessById(pid)) {
          string path = "";
          try { path = proc.MainModule.FileName; } catch (System.ComponentModel.Win32Exception) {}
          items.Add(new { title = title.ToString(), handle = window.ToString(), className = kind.ToString(), pid,
            app = path.Length > 0 ? Path.GetFileName(path) : proc.ProcessName + ".exe", path });
        }
      } catch (ArgumentException) {} catch (InvalidOperationException) {}
      return true;
    }, IntPtr.Zero);
    using (var writer = new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)))
      writer.Write(new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(items));
  }

  // 固定四个整数，避免把任何窗口标题或进程信息带到渲染层。
  internal static void WriteRect(BinaryWriter output, Rectangle rect) {
    output.Write(rect.X);
    output.Write(rect.Y);
    output.Write(rect.Width);
    output.Write(rect.Height);
  }

  struct Region {
    public Rectangle Box;
    public IntPtr Window;
    public bool Uncertain;
  }

  // 分层窗口只有明确穿透或完全透明时才跳过，保留终端等半透明窗口。
  static bool PassThrough(IntPtr window) {
    int style = GetWindowLong(window, -20);
    uint key, flags;
    byte alpha;
    return (style & 0x80000) != 0 && ((style & 0x20) != 0 ||
      GetLayeredWindowAttributes(window, out key, out alpha, out flags) && (flags & 2) != 0 && alpha == 0);
  }

  // 优先取不含隐形缩放边框的可见范围，部分普通窗口没有合成器边界。
  static Rectangle WindowBox(IntPtr window, Rectangle desktop, out bool uncertain) {
    Bounds box;
    int hidden;
    uncertain = DwmGetWindowAttribute(window, 14, out hidden, 4) != 0;
    if (!uncertain && hidden != 0) return Rectangle.Empty;
    if (DwmGetWindowAttribute(window, 9, out box, 16) != 0 || box.Right <= box.Left || box.Bottom <= box.Top) {
      uncertain = true;
      if (!GetWindowRect(window, out box)) return Rectangle.Empty;
    }
    return Rectangle.Intersect(desktop, Rectangle.FromLTRB(box.Left, box.Top, box.Right, box.Bottom));
  }

  // 只取可见且未最小化的窗口，保留从前到后的顺序。
  static List<Region> Regions(Rectangle desktop, IntPtr owner, IntPtr overlay, out int front) {
    var regions = new List<Region>();
    var kind = new System.Text.StringBuilder(64);
    int above = -1;
    EnumWindows(delegate(IntPtr window, IntPtr data) {
      if (window == owner) above = regions.Count;
      if (window == overlay || !IsWindowVisible(window) || IsIconic(window) || PassThrough(window)) return true;
      bool uncertain;
      var rect = WindowBox(window, desktop, out uncertain);
      if (rect.Width <= 8 || rect.Height <= 8) return true;
      // 不能按桌面大小过滤，全屏应用也会铺满单屏桌面。
      if (GetClassName(window, kind, kind.Capacity) > 0) {
        string name = kind.ToString();
        if (name == "Progman" || name == "WorkerW" || name == "SysShadow") return true;
      }
      int start = regions.Count;
      EnumChildWindows(window, delegate(IntPtr child, IntPtr unused) {
        Bounds item;
        if (IsWindowVisible(child) && GetWindowRect(child, out item)) {
          var part = Rectangle.Intersect(rect, Rectangle.FromLTRB(item.Left, item.Top, item.Right, item.Bottom));
          if (part.Width > 8 && part.Height > 8 && part != rect && !PassThrough(child)) regions.Add(new Region { Box = part });
        }
        return regions.Count-start < 256;
      }, IntPtr.Zero);
      regions.Sort(start, regions.Count-start, ByArea);
      regions.Add(new Region { Box = rect, Window = window, Uncertain = uncertain || rect == desktop });
      return true;
    }, IntPtr.Zero);
    front = Math.Max(0, above);
    return regions;
  }

  // 同一窗口内先命中最小控件，顶层窗口始终紧随自己的控件。
  static readonly IComparer<Region> ByArea = Comparer<Region>.Create((a,b) => (a.Box.Width*a.Box.Height).CompareTo(b.Box.Width*b.Box.Height));

  // 从冻结时的窗口向下命中，避免辅助功能把置顶的截图层当成目标。只读取坐标。
  static Rectangle ElementAt(Region target, Rectangle desktop, Point point) {
    try {
      SetThreadDpiAwarenessContext(new IntPtr(-4));
      bool uncertain;
      if (!IsWindowVisible(target.Window) || IsIconic(target.Window) || WindowBox(target.Window, desktop, out uncertain) != target.Box) return Rectangle.Empty;
      var iid = typeof(Accessibility.IAccessible).GUID;
      Accessibility.IAccessible item;
      const uint Client = 0xfffffffc;
      if (AccessibleObjectFromWindow(target.Window, Client, ref iid, out item) != 0) return Rectangle.Empty;
      for (int depth = 0; item != null && depth < 12; depth++) {
        object hit = item.accHitTest(point.X, point.Y);
        if (hit is int) {
          int x, y, w, h;
          item.accLocation(out x, out y, out w, out h, hit);
          var box = new Rectangle(x, y, w, h);
          if (w > 8 && h > 8 && box.Contains(point) && target.Box.Contains(box)) return box;
          break;
        }
        item = hit as Accessibility.IAccessible;
      }
    } catch (Exception) { /* 应用退出或不支持辅助功能时沿用窗口选区。 */ }
    return Rectangle.Empty;
  }

  // 只询问最前面的窗口。无响应的应用最多占用一个后台任务，不拖住后续导出。
  static Func<int,int,Rectangle> ElementFinder(List<Region> regions, Rectangle desktop, IntPtr owner) {
    Task<Rectangle> pending = null;
    return (x,y) => {
      if (pending != null && !pending.IsCompleted) return Rectangle.Empty;
      var point = new Point(desktop.X+x, desktop.Y+y);
      foreach (var r in regions) {
        if (r.Window == IntPtr.Zero || !r.Box.Contains(point)) continue;
        if (r.Window == owner) break;
        pending = Task.Run(() => ElementAt(r, desktop, point));
        return pending.Wait(150) ? pending.Result : Rectangle.Empty;
      }
      return Rectangle.Empty;
    };
  }

  // 桌面不含透明像素，用高字节记录连续同色像素数，边压缩边传输。
  static void WriteDesktop(BinaryWriter output, IntPtr data, int length) {
    var pixels = new int[131072];
    var bytes = new byte[pixels.Length * 4];
    for (int offset = 0; offset < length; offset += pixels.Length) {
      int count = Math.Min(length - offset, pixels.Length), used = 0;
      Marshal.Copy(IntPtr.Add(data, offset * 4), pixels, 0, count);
      for (int i = 0; i < count;) {
        int color = pixels[i], start = i++;
        while (i < count && pixels[i] == color && i - start < 255) i++;
        pixels[used++] = ((i - start) << 24) | (color & 0xffffff);
      }
      Buffer.BlockCopy(pixels, 0, bytes, 0, used * 4);
      output.Write(bytes, 0, used * 4);
    }
  }

  // 不移动鼠标或切换前台。手动按钮以选区中心为目标，自动滚动只跟随选区内的指针。
  public static bool Scroll(Rectangle area, int step) {
    var point = new Point(area.Left + area.Width / 2, area.Top + area.Height / 2);
    if (step >= 4 && (!GetCursorPos(out point) || !area.Contains(point))) return false;
    if (GetAsyncKeyState(17) < 0 || GetAsyncKeyState(18) < 0 || GetAsyncKeyState(1) < 0) return false;
    var target = WindowFromPoint(point);
    if (target == IntPtr.Zero) return false;
    int delta = (step % 4 == 0 || step % 4 == 3) ? 120 : -120;
    return PostMessage(target, (step & 2) == 0 ? 0x020Au : 0x020Eu,
      new IntPtr(delta << 16), new IntPtr((point.Y << 16) | (point.X & 65535)));
  }

  // 由主进程传入本应用的窗口句柄；滚动模式只抓用户指定的矩形。
  static int Main(string[] args) {
    try {
      if (args.Length == 1 && args[0] == "applications") { ListApplications(); return 0; }
      if (args.Length == 1 && args[0] == "ocr") return DesktopOcr.Run();
      SetThreadDpiAwarenessContext(new IntPtr(-4));
      if (args.Length == 1 && args[0] == "hdr") return DesktopHdr.Available() ? 0 : 1;
      // 混合缩放跨屏时 Electron 会再次换算尺寸。窗口换屏后再按物理像素定位。
      if (args.Length == 3 && args[0] == "pin") {
        var pin = new IntPtr(long.Parse(args[1]));
        int process;
        if (GetWindowThreadProcessId(pin, out process) == 0 || process != int.Parse(args[2]) || IsWindowVisible(pin)) return 3;
        // 确认窗口归属和隐藏状态后，主进程才能提前显示透明空页。
        Console.WriteLine("checked");
        // 仅在该贴图存活时接收物理位置，避免每次缩放都重新启动进程。
        bool first = true;
        for (;;) {
          string request = Console.ReadLine();
          if (request == null) return 0;
          var fields = request.Split(' ');
          if (fields.Length != 4) return 3;
          int x = int.Parse(fields[0]), y = int.Parse(fields[1]), w = int.Parse(fields[2]), h = int.Parse(fields[3]);
          if (w < 1 || h < 1 || GetWindowThreadProcessId(pin, out process) == 0 || process != int.Parse(args[2])) return 3;
          for (int pass = 0; pass < 2; pass++) {
            // 不让系统在窗口尺寸变更前把小贴图强制撑到默认最小尺寸。
            if (!SetWindowPos(pin, IntPtr.Zero, x, y, w, h, 0x0414)) return 3;
            Bounds b;
            if (GetWindowRect(pin, out b) && b.Left == x && b.Top == y && b.Right == x+w && b.Bottom == y+h) break;
            if (pass == 1) return 3;
          }
          if (first) { Console.WriteLine("ready"); first = false; }
        }
      }
      // 预热时只初始化系统组件，收到请求后才读取窗口和像素。
      bool streaming = args.Length == 3 && args[0] == "wait";
      int tone = -1;
      bool keep = false;
      if (streaming) {
        // 指令已在管道中时立即取帧，空闲等待时才提前加载显示器组件。
        int available;
        if (PeekNamedPipe(GetStdHandle(-10), IntPtr.Zero, 0, IntPtr.Zero, out available, IntPtr.Zero) &&
            available == 0 && Screen.AllScreens.Length == 0) return 2;
        var pending = new IntPtr(long.Parse(args[1]));
        int pid;
        if (GetWindowThreadProcessId(pending,out pid) == 0 || pid != int.Parse(args[2]) || IsWindowVisible(pending)) return 3;
        var desktop = SystemInformation.VirtualScreen;
        if (!SetWindowPos(pending,IntPtr.Zero,desktop.X,desktop.Y,desktop.Width,desktop.Height,0x0014)) return 3;
        var request = Console.ReadLine();
        if (request == null) return 0;
        args = request.Split(' ');
        if (args.Length == 3) {
          tone = int.Parse(args[2]);
          if (tone < 0 || tone > 2) return 2;
          Array.Resize(ref args, 2);
        }
        if (args.Length != 2 || long.Parse(args[1]) != pending.ToInt64()) return 2;
      }
      var area = SystemInformation.VirtualScreen;
      Screen[] screens = null;
      var owner = Rectangle.Empty;
      var window = IntPtr.Zero;
      var regions = new List<Region>();
      System.Threading.Thread listing = null;
      int front = 0;
      if (args.Length == 2) {
        window = new IntPtr(long.Parse(args[0]));
        var overlay = new IntPtr(long.Parse(args[1]));
        var pos = Point.Empty;
        Bounds bounds;
        if (!ClientToScreen(window, ref pos) || !GetClientRect(window, out bounds)) return 2;
        owner = new Rectangle(pos.X, pos.Y, bounds.Right, bounds.Bottom);
        // 枚举窗口和显卡读回互不依赖，不能让枚举延迟桌面冻结。
        listing = new System.Threading.Thread(() => {
          SetThreadDpiAwarenessContext(new IntPtr(-4));
          regions = Regions(area, window, overlay, out front);
        });
        listing.Start();
        // 换屏时系统可能按新缩放再次改写窗口大小。正常预热命中时只读一次位置。
        for (int pass = 0; ; pass++) {
          Bounds actual;
          if (GetWindowRect(overlay,out actual) && Rectangle.FromLTRB(actual.Left,actual.Top,actual.Right,actual.Bottom) == area) break;
          if (pass == 2 || !SetWindowPos(overlay, new IntPtr(-1), area.X, area.Y, area.Width, area.Height, 0x0010)) return 3;
        }
      } else if (args.Length == 4) {
        var crop = new Rectangle(int.Parse(args[0]), int.Parse(args[1]), int.Parse(args[2]), int.Parse(args[3]));
        if (!area.Contains(crop)) return 4;
        area = crop;
      } else return 5;
      if ((long)area.Width * area.Height > 32000000) return 6;
      // 负高度让扫描行从上到下排列，直接写管道，无需锁图和复制像素。
      var info = new BitmapInfo { Size = 40, Width = area.Width, Height = -area.Height, Planes = 1, Bits = 32 };
      var screenDC = GetDC(IntPtr.Zero);
      if (screenDC == IntPtr.Zero) return 7;
      var dc = CreateCompatibleDC(screenDC);
      IntPtr data;
      var bitmap = CreateDIBSection(screenDC, ref info, 0, out data, IntPtr.Zero, 0);
      var old = SelectObject(dc, bitmap);
      try {
        using (var output = new BinaryWriter(Console.OpenStandardOutput())) {
          // 先发尺寸，编辑器可在系统读回期间分配画布。
          WriteRect(output, area);
          output.Flush();
          int[] tokens = null;
          if (streaming && tone >= 0 && DesktopHdr.Available()) {
            screens = Screen.AllScreens;
            tokens = Array.ConvertAll(screens, s => DesktopHdr.Begin(s,area,tone));
          }
          if (old == IntPtr.Zero || data == IntPtr.Zero ||
              !BitBlt(dc, 0, 0, area.Width, area.Height, screenDC, area.X, area.Y, 0x00CC0020) || !GdiFlush()) return 7;
          if (listing != null) listing.Join();
          WriteRect(output, owner);
          output.Write(regions.Count);
          if (screens == null) screens = Screen.AllScreens;
          if (screens.Length == 0) return 2;
          output.Write(screens.Length);
          output.Write(front);
          for (int i = 0; i < screens.Length; i++) {
            var b = screens[i].Bounds;
            // 区分真 HDR 帧与捕获失败的屏幕，不污染原来的坐标和历史格式。
            int status = tokens == null ? 0 : tokens[i];
            if (status > 0) status = DesktopHdr.MapHDR(status,area.Width,data);
            if (status == 1) { b.Width = -b.Width; keep = true; }
            if (status == -1) b.Height = -b.Height;
            WriteRect(output, b);
          }
          foreach (var region in regions) {
            var rect = region.Box;
            // 负宽标记顶层窗口，负高标记仅可选取、不可据此移除隐私遮挡的范围。
            if (region.Window != IntPtr.Zero) rect.Width = -rect.Width;
            if (region.Uncertain) rect.Height = -rect.Height;
            WriteRect(output, rect);
          }
          output.Flush();
          if (streaming) {
            WriteDesktop(output, data, area.Width * area.Height);
            // 零长度游程表示画面已齐，主进程无需等待系统释放图形资源。
            output.Write(0);
          } else {
            var pipe = GetStdHandle(-11);
            int length = area.Width * area.Height * 4;
            for (int offset = 0; offset < length;) {
              int written;
              if (!WriteFile(pipe, IntPtr.Add(data, offset), Math.Min(1048576, length-offset), out written, IntPtr.Zero) || written <= 0) return 7;
              offset += written;
            }
          }
        }
      } finally {
        if (old != IntPtr.Zero) SelectObject(dc, old);
        DeleteObject(bitmap);
        DeleteDC(dc);
        ReleaseDC(IntPtr.Zero, screenDC);
      }
      if (streaming) DesktopHdr.Serve(keep, ElementFinder(regions, area, window));
      return 0;
    } catch { return 1; }
  }
}
