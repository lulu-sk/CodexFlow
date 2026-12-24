using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using System.Drawing;
using System.Drawing.Imaging;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.AssemblyDirectory | DllImportSearchPath.System32)]

// 仅在本次编辑期间保留原始帧。助手退出或父进程管道关闭时由系统释放。
internal static class DesktopHdr {
  const string Library = @"hdr\capture.dll";
  [DllImport(Library, ExactSpelling=true)] static extern int HasHDR();
  [DllImport(Library, ExactSpelling=true, CharSet=CharSet.Unicode)] static extern int BeginHDR(string name, int left, int top, int w, int h, int x, int y, int stride, int height, int tone);
  [DllImport(Library, ExactSpelling=true)] public static extern int MapHDR(int token, int stride, IntPtr dst);
  [DllImport(Library, ExactSpelling=true)] static extern int ExportHDR(int x, int y, int w, int h, int format, byte[] overlay, out IntPtr output);
  [DllImport(Library, ExactSpelling=true)] static extern void ReleaseHDR();
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
  [DllImport("kernel32.dll")] static extern bool WriteFile(IntPtr handle, IntPtr data, int length, out int written, IntPtr overlapped);

  // 未安装本机构建工具的开发机仍能使用传统截图。
  public static bool Available() {
    try { return HasHDR() != 0; }
    catch (DllNotFoundException) { return false; }
    catch (EntryPointNotFoundException) { return false; }
    catch (BadImageFormatException) { return false; }
  }
  // 所有位置相对虚拟桌面的物理左上角。
  public static int Begin(Screen screen, Rectangle area, int tone) {
    var b = screen.Bounds;
    return BeginHDR(screen.DeviceName,b.X,b.Y,b.Width,b.Height,b.X-area.X,b.Y-area.Y,area.Width,area.Height,tone);
  }
  // 与 HDR 导出共用分块写入，避免为选区再复制一份托管数组。
  static bool WriteBytes(IntPtr bytes, int count) {
    for (int pos = 0; pos < count;) {
      int written;
      if (!WriteFile(GetStdHandle(-12),IntPtr.Add(bytes,pos),Math.Min(1048576,count-pos),out written,IntPtr.Zero) || written <= 0) return false;
      pos += written;
    }
    return true;
  }
  // 常驻助手只读取穿透的物理选区，按从上到下的 BGRX 顺序回传。
  static bool WriteStrip(BinaryWriter reply, Rectangle box) {
    if (box.Width <= 0 || box.Height <= 0 || (long)box.Width*box.Height > 32000000 || !SystemInformation.VirtualScreen.Contains(box)) return false;
    using (var image = new Bitmap(box.Width,box.Height,PixelFormat.Format32bppRgb)) {
      using (var g = Graphics.FromImage(image)) g.CopyFromScreen(box.Location,Point.Empty,box.Size);
      var bits = image.LockBits(new Rectangle(Point.Empty,box.Size),ImageLockMode.ReadOnly,image.PixelFormat);
      try {
        if (bits.Stride != box.Width*4) return false;
        int length = bits.Stride*box.Height;
        reply.Write(length);
        reply.Flush();
        return WriteBytes(bits.Scan0,length);
      } finally { image.UnlockBits(bits); }
    }
  }
  // 画面传完后复用同一条控制管道，负数请求用于控件查询和长截图。
  public static void Serve(bool hdr, Func<int,int,Rectangle> element) {
    using (var input = new BinaryReader(Console.OpenStandardInput()))
    using (var reply = new BinaryWriter(Console.OpenStandardError())) {
      for (;;) {
        int format = input.ReadInt32(), x = input.ReadInt32(), y = input.ReadInt32(), w = input.ReadInt32(), h = input.ReadInt32();
        int length = input.ReadInt32();
        if (format == -10 && length == 0) {
          if (!WriteStrip(reply,new Rectangle(x,y,w,h))) return;
          continue;
        }
        if (format >= -9 && format <= -2 && length == 0 && w > 0 && h > 0) {
          reply.Write(DesktopCapture.Scroll(new Rectangle(x,y,w,h), -2-format) ? 1 : 0);
          reply.Flush();
          continue;
        }
        if (format == -1 && x >= 0 && y >= 0 && w == 0 && h == 0 && length == 0) {
          DesktopCapture.WriteRect(reply, element(x,y));
          reply.Flush();
          continue;
        }
        if (!hdr || format < 0 || format > 3 || x < 0 || y < 0 || w <= 0 || h <= 0 || (long)w*h > 32000000 ||
            (length != 0 && (format == 0 || length != w*h*4))) return;
        byte[] overlay = length == 0 ? null : input.ReadBytes(length);
        if (overlay != null && overlay.Length != length) return;
        IntPtr bytes;
        int count = ExportHDR(x,y,w,h,format,overlay,out bytes);
        reply.Write(count);
        reply.Flush();
        if (format == 0 || count <= 0) continue;
        try { if (!WriteBytes(bytes,count)) return; }
        finally { ReleaseHDR(); }
      }
    }
  }
}
