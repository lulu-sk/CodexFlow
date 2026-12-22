#pragma once
// 避免完整编解码头与 icodecapi.h 重复定义事件类型。
EXTERN_C const CLSID CLSID_AACMFTEncoder;

// 只有主进程创建管道，助手只能写压缩包。时间单位分别为帧和采样点。
struct PacketChannel {
  winrt::handle pipe, event;
  bool shiftFirst = false;
  // 限制慢盘等待，取消后等系统归还缓冲区。
  void write(const void *data, DWORD size) {
    OVERLAPPED op{};
    op.hEvent = event.get();
    DWORD bytes{};
    if (!WriteFile(pipe.get(), data, size, &bytes, &op)) {
      require(GetLastError() == ERROR_IO_PENDING, "fragment");
      if (!GetOverlappedResultEx(pipe.get(), &op, &bytes, 2000, FALSE)) {
        CancelIoEx(pipe.get(), &op);
        GetOverlappedResult(pipe.get(), &op, &bytes, TRUE);
        throw "slow";
      }
    }
    require(bytes == size, "fragment");
  }
  // 数据头跟随小端系统字节序，禁止发送空包。
  void send(const void *data, DWORD size, DWORD kind, int64_t stamp) {
    // 仅合成验收可开启，保留真实编码和首包交付时机。
    if (shiftFirst && kind != 2 && !stamp) ++stamp;
    struct { DWORD size, kind; int64_t stamp; } header{size, kind, stamp};
    require(size && size <= 16777216, "fragment");
    write(&header, sizeof(header));
    write(data, size);
  }
  // 不允许从配置传入任意文件路径。
  void open(std::wstring id) {
    require(id.size() == 36 && id.find_first_not_of(L"0123456789abcdef-") == id.npos, "invalid");
    auto name = L"\\\\.\\pipe\\cf-rec-" + id;
    pipe.attach(CreateFileW(name.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
                            FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr));
    event.attach(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    require(pipe && event, "fragment");
  }
} channel;

// 系统 AAC 编码器按双声道 48 kHz 输出，分轨仍走原写入器。
struct MixEncoder {
  ComPtr<IMFTransform> encoder;
  DWORD capacity{};
  int64_t next = 0, first = 0;
  // 输入输出格式与普通录屏一致。
  void open(IMFMediaType *pcm, IMFMediaType *aac) {
    OK(CoCreateInstance(CLSID_AACMFTEncoder, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&encoder)));
    OK(encoder->SetInputType(0, pcm, 0));
    OK(encoder->SetOutputType(0, aac, 0));
    MFT_OUTPUT_STREAM_INFO info{};
    OK(encoder->GetOutputStreamInfo(0, &info));
    capacity = info.cbSize;
    OK(encoder->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0));
    OK(encoder->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0));
  }
  // 以首包为时间原点，核对后续包的实际时间戳。
  void receive() {
    for (;;) {
      ComPtr<IMFSample> sample;
      ComPtr<IMFMediaBuffer> buf;
      OK(MFCreateSample(&sample));
      OK(MFCreateMemoryBuffer(capacity, &buf));
      OK(sample->AddBuffer(buf.Get()));
      MFT_OUTPUT_DATA_BUFFER out{0, sample.Get()};
      DWORD status{};
      HRESULT hr = encoder->ProcessOutput(0, 1, &out, &status);
      if (out.pEvents) out.pEvents->Release();
      if (hr == MF_E_TRANSFORM_NEED_MORE_INPUT) return;
      OK(hr);
      int64_t time{};
      OK(sample->GetSampleTime(&time));
      if (!next) first = time;
      require(std::abs(time - first - next * 10000 / 48) <= 210, "timeline");
      BYTE *raw;
      DWORD size;
      OK(buf->Lock(&raw, nullptr, &size));
      try { channel.send(raw, size, 2, next); }
      catch (...) { buf->Unlock(); throw; }
      OK(buf->Unlock());
      next += 1024;
    }
  }
  // 停止时只排空已提交的混音。
  void finish() {
    OK(encoder->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0));
    OK(encoder->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0));
    receive();
  }
} mixEncoder;
