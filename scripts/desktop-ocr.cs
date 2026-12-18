using System;
using System.IO;
using System.Text;
using System.Threading;
using Windows.Data.Json;
using Windows.Foundation;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

internal static class DesktopOcr {
  // 等待系统识别线程完成，主进程负责超时退出。
  static T Wait<T>(IAsyncOperation<T> operation) {
    using (var done = new ManualResetEvent(false)) {
      operation.Completed = (sender, status) => done.Set();
      done.WaitOne();
      return operation.GetResults();
    }
  }

  // 图片只经标准输入传输，普通识别保留系统提供的分词和换行。
  internal static int Run() {
    var engine = OcrEngine.TryCreateFromUserProfileLanguages();
    if (engine == null) return 8;
    using (var stream = new InMemoryRandomAccessStream())
    using (var writer = new DataWriter(stream)) {
      var input = new BinaryReader(Console.OpenStandardInput());
      bool boxes = input.ReadBoolean();
      int length = input.ReadInt32();
      if (length < 33 || length > 64 * 1024 * 1024) return 9;
      writer.WriteBytes(input.ReadBytes(length));
      if (Wait(writer.StoreAsync()) != length) return 9;
      stream.Seek(0);
      var decoder = Wait(BitmapDecoder.CreateAsync(stream));
      using (var bitmap = Wait(decoder.GetSoftwareBitmapAsync())) {
        var result = Wait(engine.RecognizeAsync(bitmap));
        using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) {
          foreach (var line in result.Lines) {
            if (!boxes) { output.WriteLine(line.Text); continue; }
            var words = new JsonArray();
            foreach (var word in line.Words) {
              var b = word.BoundingRect;
              words.Add(new JsonObject {
                { "text", JsonValue.CreateStringValue(word.Text) },
                { "x", JsonValue.CreateNumberValue(b.X) }, { "y", JsonValue.CreateNumberValue(b.Y) },
                { "w", JsonValue.CreateNumberValue(b.Width) }, { "h", JsonValue.CreateNumberValue(b.Height) }
              });
            }
            output.WriteLine(words.Stringify());
          }
        }
      }
    }
    return 0;
  }
}
