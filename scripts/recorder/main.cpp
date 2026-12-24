#include <windows.h>
#include <wrl/client.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Data.Json.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <shlobj.h>
#include <filesystem>
#include <iostream>
#include <algorithm>
#include <vector>
#include <atomic>
#include <memory>
#include <cmath>
using Microsoft::WRL::ComPtr;
using namespace winrt::Windows::Data::Json;
using namespace winrt::Windows::Graphics::Capture;
#define OK(call)                                                                                                     \
  do {                                                                                                               \
    auto hr_ = (call);                                                                                               \
    if (FAILED(hr_)) {                                                                                               \
      fprintf(stderr, "%d %08lx\n", __LINE__, hr_);                                                                  \
      throw "native";                                                                                                \
    }                                                                                                                \
  } while (0)
// 对不能安全降级的条件直接中止。
void require(bool ok, const char *reason) {
  if (!ok)
    throw reason;
}
#include "media.h"
#include "audio.h"
// 每个相交的显示器独立取帧，输出偏移以选区左上角为原点。
struct CapturePart {
  HMONITOR monitor{};
  RECT screen{}, crop{};
  LONG left{}, top{};
  int64_t stamp = -1, refreshed = 0;
  bool sameRate = false;
  GraphicsCaptureItem item{nullptr};
  std::shared_ptr<std::atomic_bool> closed = std::make_shared<std::atomic_bool>(false);
  Direct3D11CaptureFramePool pool{nullptr};
  GraphicsCaptureSession session{nullptr};
};
// 静止桌面重建帧池后也可能没有新帧。只请求一次刷新，关闭事件才表示源已断开。
bool refreshSource(bool closed, int64_t t, int64_t stamp, int64_t refreshed) {
  require(!closed, "display");
  return !refreshed && stamp >= 0 && t - stamp >= 50000000;
}
#include "input.h"
#include "files.h"

// 与采集帧、音频时间戳相同的单调时钟，单位为 100 纳秒。
int64_t now() {
  LARGE_INTEGER f, t;
  QueryPerformanceFrequency(&f);
  QueryPerformanceCounter(&t);
  return int64_t(t.QuadPart * (10000000.0 / f.QuadPart));
}
// 写入文件对象并立即回读，不泄露编辑资料路径。
void copyFile(const wchar_t *path) {
  size_t bytes = (wcslen(path) + 2) * sizeof(wchar_t);
  auto mem = GlobalAlloc(GHND, sizeof(DROPFILES) + bytes);
  require(mem, "clipboard");
  auto drop = (DROPFILES *)GlobalLock(mem);
  drop->pFiles = sizeof(DROPFILES);
  drop->fWide = TRUE;
  memcpy(drop + 1, path, bytes - 2);
  GlobalUnlock(mem);
  auto owner = CreateWindow(L"STATIC", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, nullptr, nullptr);
  require(OpenClipboard(owner) && EmptyClipboard() && SetClipboardData(CF_HDROP, mem), "clipboard");
  wchar_t result[32768];
  auto files = (HDROP)GetClipboardData(CF_HDROP);
  require(files && DragQueryFileW(files, UINT_MAX, nullptr, 0) == 1 &&
          DragQueryFileW(files, 0, result, 32768) && !wcscmp(result, path), "clipboard");
  CloseClipboard();
}
// 从专用管道接收单行配置，不接收任意文件名。
JsonObject command() {
  std::string line;
  require(bool(std::getline(std::cin, line)), "pipe");
  return JsonObject::Parse(winrt::to_hstring(line));
}
// 校验每块的源矩形和目标矩形，禁止跨出实际显示器或写出画布。
std::vector<CapturePart> captureParts(JsonObject cfg) {
  JsonArray list;
  if (cfg.HasKey(L"parts")) list = cfg.GetNamedArray(L"parts");
  else list.Append(cfg);
  require(list.Size() && list.Size() <= GetSystemMetrics(SM_CMONITORS), "bounds");
  int width = cfg.GetNamedNumber(L"w", 1), height = cfg.GetNamedNumber(L"h", 1);
  require(width > 0 && width <= 16384 && height > 0 && height <= 16384, "bounds");
  std::vector<CapturePart> parts;
  for (auto value : list) {
    auto p = value.GetObject();
    LONG x = p.GetNamedNumber(L"x"), y = p.GetNamedNumber(L"y");
    LONG w = p.GetNamedNumber(L"w", 1), h = p.GetNamedNumber(L"h", 1);
    auto &part = parts.emplace_back();
    part.left = p.GetNamedNumber(L"left", 0);
    part.top = p.GetNamedNumber(L"top", 0);
    part.monitor = MonitorFromPoint({x, y}, MONITOR_DEFAULTTONULL);
    MONITORINFO mi{sizeof(mi)};
    require(GetMonitorInfo(part.monitor, &mi) && w > 0 && h > 0 && part.left >= 0 && part.top >= 0 &&
            part.left <= width - w && part.top <= height - h &&
            x <= mi.rcMonitor.right - w && y <= mi.rcMonitor.bottom - h, "bounds");
    part.screen = mi.rcMonitor;
    part.crop = {x, y, x + w, y + h};
  }
  return parts;
}
// 录制循环只取最新的桌面帧，暂停、断线和设备故障共用收尾路径。
void record(JsonObject cfg, bool test) {
  // 录屏快捷键属于正在录制的实例，不能随主窗口焦点转移。
  winrt::handle owner;
  if (!test) {
    owner.attach(CreateMutexW(nullptr, FALSE, L"Local\\CodexFlow.Recorder"));
    require(owner && GetLastError() != ERROR_ALREADY_EXISTS, "busy");
  }
  winrt::handle lock{
      CreateFileW(L"active", GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_FLAG_DELETE_ON_CLOSE, nullptr)};
  require(bool(lock), "folderError");
  int x = cfg.GetNamedNumber(L"x"), y = cfg.GetNamedNumber(L"y"), w = cfg.GetNamedNumber(L"w"),
      h = cfg.GetNamedNumber(L"h"), fps = cfg.GetNamedNumber(L"fps");
  require(w >= 64 && h >= 64 && fps >= 15 && fps <= 120 && 48000 % fps == 0, "bounds");
  auto parts = captureParts(cfg);
  RECT area{x, y, x + w, y + h};
  const bool bt709 = cfg.GetNamedBoolean(L"bt709", false);
  const int minQP = cfg.GetNamedNumber(L"minQP", 0);
  route = int(cfg.GetNamedNumber(L"color", 0));
  sdrWhite = float(cfg.GetNamedNumber(L"white", 0));
  require(route >= 0 && route <= 2 && (!route || (parts.size() == 1 && sdrWhite >= 1 && sdrWhite <= 10)), "hdr");
  hevc = route == 2 || cfg.GetNamedBoolean(L"hevc", false);
  // 错位屏之间的空白也属于成片，实际有像素的分块可能只有一个。
  require(!hevc || route == 2 || !route, "invalid");
  if (hevc) {
    ring = 3;
    channel.open(cfg.GetNamedString(L"pipe").c_str());
    channel.shiftFirst = test && cfg.GetNamedBoolean(L"shiftFirst", false);
    // 通过真实管道验证首包时间戳拒绝路径。
    if (test && cfg.GetNamedBoolean(L"badFirstPacket", false)) {
      channel.send("x", 1, 1, 1);
      throw "fragment";
    }
  }
  std::vector<std::wstring> names;
  if (!test) for (auto &part : parts) {
    MONITORINFOEXW mi{};
    mi.cbSize = sizeof(mi);
    require(GetMonitorInfoW(part.monitor, &mi), "display");
    DEVMODEW mode{};
    mode.dmSize = sizeof(mode);
    part.sameRate = fps == 60 && EnumDisplaySettingsW(mi.szDevice, ENUM_CURRENT_SETTINGS, &mode) &&
                    (mode.dmDisplayFrequency == 59 || mode.dmDisplayFrequency == 60);
    if (route) names.emplace_back(mi.szDevice);
    // 查不到颜色状态时不拦普通录制，下方创建显卡设备时仍会拒绝 HDR 屏幕。
    require(std::max(whiteLevel(mi.szDevice), 0.f) == sdrWhite && bool(route) == bool(sdrWhite), "hdr");
  }
  Screen gpu(parts.front().monitor, w + w % 2, h + h % 2, fps, bt709, test && cfg.GetNamedBoolean(L"intelTest", false), test);
  if (test && cfg.GetNamedBoolean(L"checkAvc", false) && gpu.vendor == 0x10de &&
      NvidiaEncoder().exceedsAvc(gpu.dev.Get(), w + w % 2, h + h % 2)) throw "avcLimit";
  // NV12 需要偶数宽高，奇数尾边和屏幕间隙只补黑，不读取相邻像素。
  ComPtr<ID3D11RenderTargetView> background;
  OK(gpu.dev->CreateRenderTargetView(gpu.base.Get(), nullptr, &background));
  const float black[] = {0, 0, 0, 1};
  gpu.ctx->ClearRenderTargetView(background.Get(), black);
  auto file = hevc ? ComPtr<IMFSinkWriter>{} : writer(L"part.mp4", gpu.manager.Get());
  ComPtr<IMFSinkWriter> stems;
  auto gains = cfg.GetNamedArray(L"gains");
  Sound sounds[3];
  int count = 0;
  DWORD mix = 0, pid = cfg.GetNamedNumber(L"pid", 0);
  winrt::handle process;
  if (pid) {
    process.attach(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, pid));
    require(process && identity(process.get()) == cfg.GetNamedString(L"birth"), "app");
  }
  for (int i = 0; i < 3; i++)
    if (gains.GetNumberAt(i) >= 0) {
      count++;
      sounds[i].gain = gains.GetNumberAt(i);
      if (!test)
        try {
          sounds[i].open(i, pid, cfg.GetNamedString(i == 2 ? L"mic" : L"device", L""));
        } catch (...) {
          throw "audio";
        }
    }
  if (count > 1 && cfg.GetNamedBoolean(L"stems"))
    stems = writer(L"tracks.mp4");
  if (count) {
    if (hevc) mixEncoder.open(audio(false).Get(), audio(true).Get());
    else {
      OK(file->AddStream(audio(true).Get(), &mix));
      OK(file->SetInputMediaType(mix, audio(false).Get(), nullptr));
    }
    if (stems) {
      for (int i = 0; i < 3; i++)
        if (gains.GetNumberAt(i) >= 0) {
          auto &id = sounds[i].track;
          OK(stems->AddStream(audio(true).Get(), &id));
          OK(stems->SetInputMediaType(id, audio(false).Get(), nullptr));
          printf("track %d %lu\n", i, id + 2);
        }
      OK(stems->BeginWriting());
    }
  }
  const int quality = cfg.GetNamedNumber(L"quality", 0);
  const bool legacy = cfg.GetNamedBoolean(L"legacy", fps == 15);
  require(!quality || (!legacy && fps >= 30 && (quality == 45 || quality == 40)), "invalid");
  const int peak = test ? cfg.GetNamedNumber(L"peak", 0) : 0;
  require(!peak || (!legacy && !quality && (peak == 125 || peak == 150)), "invalid");
  require(!bt709 || (!legacy && (fps == 15 || fps == 30 || fps == 60 || fps == 120 || (test && fps == 50)) && !quality && !peak), "invalid");
  require(!minQP || (bt709 && (minQP == 28 || minQP == 30)), "invalid");
  int look = cfg.GetNamedNumber(L"look", 0), icq = cfg.GetNamedNumber(L"icq", 0);
  bool reference = test && cfg.GetNamedBoolean(L"reference", false);
  bool nv = cfg.GetNamedBoolean(L"nv", false);
  require(!look || (nv && look == 16), "invalid");
  require(!icq || (!nv && !minQP && (icq == 23 || icq == 28)), "invalid");
  require(!hevc || (nv && !look && bt709), "hdr");
  require(!nv || minQP || reference || route == 2, "invalid");
  auto bar = (HWND)(uintptr_t)cfg.GetNamedNumber(L"bar", 0);
  bool showControls = cfg.GetNamedBoolean(L"showControls", false);
  auto window = CreateWindow(L"STATIC", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, nullptr, nullptr);
  bool clicks = cfg.GetNamedBoolean(L"clicks", false), keys = cfg.GetNamedBoolean(L"keys", false),
       editable = cfg.GetNamedBoolean(L"editable", true), lost = false;
  // 全部按键可能包含密码，只写入可删除的提示，不允许直接画进视频。
  const bool allKeys = editable && cfg.GetNamedBoolean(L"allKeys", false);
  auto marks = cfg.GetNamedArray(L"marks", JsonArray());
  std::deque<Hint> hints;
  // shortcut: 沿用开始录制时的停止键和暂停键，录制中改键后新键会显示，需要时再增加更新指令。
  std::set<std::wstring> ownKeys;
  for (auto key : cfg.GetNamedArray(L"ownKeys", JsonArray())) ownKeys.emplace(key.GetString());
  int64_t epoch = now();
  winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice device{nullptr};
  const auto format = route ? winrt::Windows::Graphics::DirectX::DirectXPixelFormat::R16G16B16A16Float :
                              winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized;
  // 继续录制时若桌面完全静止，原会话可能一直不发帧。重启该屏的采集以取得暂停后的真实画面。
  auto startCapture = [&](CapturePart &part) {
    if (part.session) {
      part.session.Close();
      part.pool.Close();
    }
    part.pool = Direct3D11CaptureFramePool::CreateFreeThreaded(device, format, 3, part.item.Size());
    part.session = part.pool.CreateCaptureSession(part.item);
    part.session.IsCursorCaptureEnabled(cfg.GetNamedBoolean(L"cursor"));
    // 系统默认间隔可能略长于一次刷新，导致连续动画隔几帧就跳号。
    if (fps >= 60) {
      if (auto timing = part.session.try_as<IGraphicsCaptureSession5>()) {
        try {
          timing.MinUpdateInterval(std::chrono::milliseconds(500 / fps));
        } catch (const winrt::hresult_error &) {
          // 旧驱动保留系统节奏，写入时钟仍按目标帧率运行。
        }
      }
    }
    part.session.StartCapture();
  };
  if (!test) {
    DWORD affinity = 0;
    require(showControls || !IsWindowVisible(bar) || (GetWindowDisplayAffinity(bar, &affinity) && affinity == WDA_EXCLUDEFROMCAPTURE),
            "protection");
    auto factory = winrt::get_activation_factory<GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
    ComPtr<IDXGIDevice> dx;
    OK(gpu.dev.As(&dx));
    OK(CreateDirect3D11DeviceFromDXGIDevice(dx.Get(), reinterpret_cast<IInspectable **>(winrt::put_abi(device))));
    DwmFlush();
    for (auto &part : parts) {
      auto &item = part.item;
      OK(factory->CreateForMonitor(part.monitor, winrt::guid_of<GraphicsCaptureItem>(), winrt::put_abi(item)));
      item.Closed([flag = part.closed](auto const &, auto const &) { flag->store(true); });
      startCapture(part);
    }
  }
  // 用户确认且浮条保护生效后，让系统准备首帧和编码器初始化重叠。取帧时只保留各屏最新画面。
  if (nv || icq) gpu.beginNative(file.Get(), fps, minQP, look, reference, icq);
  else gpu.begin(file.Get(), fps, fps == 15, quality, legacy, peak, minQP);
  int64_t origin = epoch, frame = 0, cursor = 0, lastKey = -10000000, heartbeat = epoch;
  bool fresh = test, paused = false, stoppedEmpty = false;
  const bool trace = cfg.GetNamedBoolean(L"traceFrames", false);
  int64_t lastSource = -1, arrival = 0, serial = 0;
  bool redrawn = true, dirty = true;
  int64_t captured = 0, dropped = 0, repeated = 0, backlog = 0;
  const int testFrames = test ? int(std::round(fps * std::clamp(cfg.GetNamedNumber(L"seconds", 3), 1., 28800.))) : 0;
  const int resumeFrame = test ? cfg.GetNamedNumber(L"resumeFrame", 0) : 0;
  const bool periodic = cfg.GetNamedBoolean(L"periodic", true);
  // 隔离验收仅替换媒体源，重用命令、进程监控和收尾路径。
  const bool controlled = test && cfg.GetNamedBoolean(L"controlled", false);
  if (controlled && process && cfg.GetNamedBoolean(L"waitTarget", false)) {
    puts("targetReady");
    require(WaitForSingleObject(process.get(), 5000) == WAIT_OBJECT_0, "app");
  }
  const bool cueTest = test && cfg.GetNamedBoolean(L"cueTest", false);
  const bool audioFault = test && cfg.GetNamedBoolean(L"audioFault", false);
  const bool paced = test && cfg.GetNamedBoolean(L"paced", false);
  // 仅测试入口可读取固定名称的无损帧文件，不允许指定路径。
  winrt::handle source;
  std::vector<uint32_t> pixels;
  if (test && !route && cfg.GetNamedBoolean(L"raw", false)) {
    source.attach(CreateFileW(L"source.bgra", GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, nullptr));
    require(bool(source) && uint64_t(w) * h <= 3840 * 2160, "source");
    pixels.resize(size_t(w) * h);
  }
  int micPeak = 0;
  // 给回环设备留出交付时间，停止时排空至最后一个视频帧。
  auto mixUntil = [&](int64_t limit) {
    if (!count)
      return;
    while (cursor < limit) {
      int n = 48000 / fps;
      std::vector<int> total(n * 2);
      for (int i = 0; i < 3; i++)
        if (gains.GetNumberAt(i) >= 0) {
          auto &s = sounds[i];
          const bool failRead = audioFault && ((i == 0 && (cursor == 9600 || cursor == 19200)) || (i == 2 && cursor == 14400));
          if (failRead || (!test && !paused && s.input))
            try {
              if (failRead) throw "audio";
              s.drain(origin, cursor);
            } catch (...) {
              s.input.Reset();
              s.client.Reset();
              s.clear(now());
              printf("warning audio %d %lld\n", i, cursor / 48);
            }
          std::vector<short> data(n * 2);
          for (int j = 0; j < 2 * n; j++) {
            if (test && s.gain)
              data[j] = short(4000 * sin((cursor + j / 2) * 6.283185307 * (220 + 110 * i) / 48000));
            else if (!s.samples.empty() && s.tail - int64_t(s.samples.size() + 1) / 2 <= cursor + j / 2) {
              data[j] = s.samples.front();
              s.samples.pop_front();
            }
            total[j] += data[j] * s.gain / 100;
            if (i == 2 && s.gain)
              micPeak = std::max(micPeak, std::abs(int(data[j])));
          }
          if (stems)
            try {
              pcm(stems.Get(), s.track, data, cursor);
            } catch (...) {
              stems.Reset();
              printf("warning stems %d %lld\n", i, cursor / 48);
            }
        }
      std::vector<short> mixed;
      for (int a : total)
        mixed.push_back(short(std::clamp(a, -32768, 32767)));
      pcm(file.Get(), mix, mixed, cursor);
      cursor += n;
    }
  };
  winrt::handle timer;
  if (fps > 60) timer.attach(CreateWaitableTimerExW(nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS));
  int64_t nextCheck = epoch, prevSerial = 0, prevRepeated = 0, prevDropped = 0;
  int64_t firstSent = 0;
  const auto maxFrames = int64_t(cfg.GetNamedNumber(L"maxFrames", 22000000));
  require(maxFrames > 0 && maxFrames <= 22000000, "invalid");
  const bool fineTimer = timeBeginPeriod(1) == TIMERR_NOERROR;
  try {
    for (;;) {
      int64_t t = now(), start = frame * 10000000 / fps, end = (frame + 1) * 10000000 / fps;
      if (!test || controlled) {
        DWORD bytes = 0;
        if (!PeekNamedPipe(GetStdHandle(STD_INPUT_HANDLE), nullptr, 0, nullptr, &bytes, nullptr) ||
            t - heartbeat > 120000000)
          break;
        if (bytes || std::cin.rdbuf()->in_avail() > 0) {
          auto cmd = command();
          heartbeat = t;
          auto op = cmd.GetNamedString(L"op");
          if (op == L"ping" && paused) puts("paused");
          if (op == L"stop") {
            stoppedEmpty = !frame;
            break;
          }
          if (op == L"restoreBar") {
            showControls = true;
            dirty = true;
          }
          if (op == L"marks") {
            marks = cmd.GetNamedArray(L"marks");
            dirty = true;
            puts("marks");
          }
          if (op == L"gain") {
            int i = cmd.GetNamedNumber(L"i");
            require(i >= 0 && i < 3, "audio");
            auto &s = sounds[i];
            int gain = cmd.GetNamedNumber(L"gain");
            if (!gain || !s.gain)
              s.clear(t);
            s.gain = gain;
            printf("gain %lld %d %d\n", cursor * 1000 / 48000, i, gain);
          }
          if (op == L"target" && lost && paused) {
            DWORD next = cmd.GetNamedNumber(L"pid");
            winrt::handle candidate{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, next)};
            if (candidate && identity(candidate.get()) == cmd.GetNamedString(L"birth")) {
              pid = next;
              process = std::move(candidate);
              lost = false;
              printf("selected %lu %s\n", pid, winrt::to_string(cmd.GetNamedString(L"birth")).c_str());
            } else
              puts("lost");
          }
          if (lost && op == L"resume") {
            puts("lost");
            continue;
          }
          if (op == L"pause" || op == L"resume" || op == L"input") {
            if (op == L"input") {
              dirty = true;
              clicks = cmd.GetNamedBoolean(L"clicks");
              keys = cmd.GetNamedBoolean(L"keys");
            } else {
              if (op == L"pause")
                mixUntil(frame * (48000 / fps));
              paused = op == L"pause";
              fresh = false;
              epoch = t;
              for (auto &part : parts) part.refreshed = 0;
              lastKey = -10000000;
              for (int i = 0; i < 3; i++)
                if (gains.GetNumberAt(i) >= 0) {
                  auto &s = sounds[i];
                  s.clear(t);
                  if (paused) {
                    if (s.client)
                      s.client->Stop();
                    s.input.Reset();
                    s.client.Reset();
                  } else if (!test) {
                    require(!process || WaitForSingleObject(process.get(), 0) == WAIT_TIMEOUT, "app");
                    try {
                      s.open(i, pid, cfg.GetNamedString(i == 2 ? L"mic" : L"device", L""));
                    } catch (...) {
                      s.input.Reset();
                      s.client.Reset();
                      printf("warning audio %d %lld\n", i, cursor / 48);
                    }
                  }
                }
            }
            hints.clear();
            if (!test) {
              messages(hints, area, parts, marks, bar, -1, editable, false, false, false, ownKeys);
              subscribe(window, !paused && fresh && clicks, !paused && fresh && keys);
            } else if (!paused) {
              fresh = true;
              origin = t - start;
            }
            if (paused) puts("paused");
          }
          continue;
        }
        if (process && !lost && WaitForSingleObject(process.get(), 0) != WAIT_TIMEOUT) {
          // 进程退出后同时停用包含与排除，禁止单独保留已失效的排除回环。
          lost = paused = true;
          fresh = false;
          lastKey = -10000000;
          hints.clear();
          if (!test) subscribe(window, false, false);
          for (auto &s : sounds) {
            if (s.client)
              s.client->Stop();
            s.input.Reset();
            s.client.Reset();
            s.clear(t);
          }
          puts("lost");
        }
        if (!test) messages(hints, area, parts, marks, bar, paused || !fresh ? -1 : start, editable, clicks, keys, allKeys, ownKeys);
        // 普通录制沿用系统的显示变更通知，白电平只参与高动态范围转换。
        if (route && t >= nextCheck) {
          for (auto &name : names) require(whiteLevel(name.c_str()) == sdrWhite, "display");
          nextCheck = t + 10000000;
        }
        for (const auto &part : parts) require(!part.closed->load(), "display");
        if (paused) {
          Sleep(10);
          continue;
        }
      }
      if (!test) {
        if (t - origin < start && fresh) {
          // 留一毫秒给消息和采集，避免整帧期间反复空轮询。
          LARGE_INTEGER due;
          due.QuadPart = t - origin - start;
          if (timer && SetWaitableTimer(timer.get(), &due, 0, nullptr, nullptr, FALSE))
            WaitForSingleObject(timer.get(), 10);
          else Sleep(DWORD(std::clamp((start + origin - t) / 10000 - 1, 1LL, 5LL)));
          continue;
        }
        bool changed = false, complete = true;
        for (auto &part : parts) {
          Direct3D11CaptureFrame latest{nullptr};
          // 所有屏共享同一个等待截止时间，静止屏复用上一块画面。
          auto next = part.pool.TryGetNextFrame();
          while (!next && fresh && now() - origin - start < 20000) {
            Sleep(1);
            next = part.pool.TryGetNextFrame();
          }
          for (; next; next = part.pool.TryGetNextFrame()) {
            int64_t stamp = next.SystemRelativeTime().count();
            ++serial;
            if (trace) printf("arrival %lld %lld %lld\n", serial, now(), stamp);
            if (stamp < epoch || stamp <= part.stamp) continue;
            lastSource = part.stamp = stamp;
            arrival = serial;
            if (latest) dropped++;
            latest = next;
            // 同频时保留下一张给下一拍，避免一次抖动造成连续的重复和跳帧。
            // 落后两帧以上仍追到最新画面，不额外排队或复制纹理。
            if (part.sameRate && fresh && t - stamp < 2 * (end - start)) break;
          }
          complete &= part.stamp >= epoch;
          if (!latest) {
            if (!fresh && frame && part.stamp < epoch && !part.refreshed && t - epoch >= 1000000) {
              startCapture(part);
              part.refreshed = t;
            } else if (fresh && refreshSource(part.closed->load(), t, part.stamp, part.refreshed)) {
              part.pool.Recreate(device, format, 3, part.item.Size());
              part.refreshed = t;
            }
            continue;
          }
          part.refreshed = 0;
          changed = true;
          auto size = latest.ContentSize();
          const auto &screen = part.screen, &crop = part.crop;
          require(size.Width == screen.right - screen.left && size.Height == screen.bottom - screen.top,
                  "display");
          ComPtr<ID3D11Texture2D> src;
          OK(latest.Surface()
                 .as<Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>()
                 ->GetInterface(IID_PPV_ARGS(&src)));
          D3D11_BOX box{UINT(crop.left - screen.left), UINT(crop.top - screen.top), 0,
                        UINT(crop.right - screen.left), UINT(crop.bottom - screen.top), 1};
          gpu.ctx->CopySubresourceRegion(gpu.base.Get(), 0, part.left, part.top, 0, src.Get(), 0, &box);
        }
        if (changed && complete) {
          captured++;
          if (!fresh) {
            origin = t - start;
            fresh = true;
            subscribe(window, clicks, keys);
            for (auto &s : sounds)
              s.clear(t);
          }
        } else if (fresh)
          repeated++;
        // 只有完全静止且没有标注、提示残影时才可复用上一张画布。
        redrawn = changed || dirty || !hints.empty() || (showControls && marks.Size() != 0);
        dirty = false;
        if (!fresh) {
          require(t - epoch < 50000000, "display");
          Sleep(2);
          continue;
        }
        const auto lag = now() - origin - start;
        backlog = std::max(backlog, lag);
        // 保护阈值沿用采集前时刻，避免本次取帧的等待使普通录制更早停止。
        require(t - origin - start < 20000000, "slow");
      }
      if (paced && t - origin < start) {
        Sleep(1);
        continue;
      }
      if (cueTest && editable) {
        if (clicks && frame == fps / 5) recordHint(hints, marks, true, {2000000, 50, 50, L"L"});
        if (keys && frame == fps * 2 / 5) recordHint(hints, marks, true, {4000000, 200, 150, L"Ctrl+C"});
        if (clicks && frame == fps * 11 / 10) recordHint(hints, marks, true, {11000000, 130, 120, L"L"});
      }
      if (test && clicks && !editable && frame == fps / 2)
        hints.push_back({start, w / 2, h / 2, L"L"});
      if (test && keys && !editable && (frame == fps || frame == fps * 3 / 2))
        hints.push_back({start, w / 2, h / 2, frame == fps ? L"↑" : L"Ctrl+C"});
      if (source) {
        DWORD bytes = 0, size = DWORD(pixels.size() * 4);
        require(ReadFile(source.get(), pixels.data(), size, &bytes, nullptr) && bytes == size, "source");
        D3D11_BOX box{0, 0, 0, UINT(w), UINT(h), 1};
        gpu.ctx->UpdateSubresource(gpu.base.Get(), 0, &box, pixels.data(), w * 4, 0);
      }
      if (redrawn && route) gpu.pass.prepare(float(frame), test);
      if (redrawn) draw(gpu, marks, hints, start, test && !source, showControls && IsWindowVisible(bar));
      bool key = lastKey < 0 || frame == resumeFrame || (periodic && start - lastKey >= 10000000);
      const auto before = trace ? now() : 0;
      gpu.send(file.Get(), start, end, key);
      if (test && !frame) firstSent = now();
      if (trace) printf("frame %lld %lld %lld %lld %lld %lld\n", frame, arrival, lastSource, origin + start, before, now());
      if (key)
        lastKey = start;
      mixUntil((frame + 1) * (48000 / fps) - (test ? 0 : 3840));
      if (frame % std::max(1, fps / 4) == 0) {
        // 随计时消息返回本段麦克风峰值，静音时不显示上一段电平。
        printf("time %lld %lld %d\n", end / 10000, backlog / 10000, sounds[2].gain ? micPeak * 100 / 32768 : 0);
        micPeak = 0;
      }
      if (!test && (frame + 1) % fps == 0) {
        DXGI_QUERY_VIDEO_MEMORY_INFO memory{};
        ComPtr<IDXGIDevice> device;
        ComPtr<IDXGIAdapter> adapter;
        ComPtr<IDXGIAdapter3> budget;
        if (SUCCEEDED(gpu.dev.As(&device)) && SUCCEEDED(device->GetAdapter(&adapter)) && SUCCEEDED(adapter.As(&budget)))
          budget->QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &memory);
        printf("health %lld %lld %lld %lld %lld %llu\n", serial-prevSerial, lastSource, dropped-prevDropped,
               repeated-prevRepeated, gpu.native ? frame+1-gpu.native->written : 0, memory.Budget-std::min(memory.CurrentUsage,memory.Budget));
        prevSerial = serial; prevRepeated = repeated; prevDropped = dropped;
      }
      frame++;
      if (frame >= maxFrames) {
        puts("warning recordLimit");
        break;
      }
      if (test && frame == testFrames)
        break;
    }
  } catch (const char *reason) {
    printf("warning %s\n", reason);
  } catch (...) {
    puts("warning display");
  }
  if (fineTimer) timeEndPeriod(1);
  if (window) DestroyWindow(window);
  for (auto &part : parts) if (part.session) {
    part.session.Close();
    part.pool.Close();
  }
  try {
    mixUntil(frame * (48000 / fps));
  } catch (...) {
    puts("warning audio");
  }
  for (auto &s : sounds)
    if (s.client)
      s.client->Stop();
  // 主动停止且从未提交过一帧，不能把空编码器收尾当作启动失败。
  if (stoppedEmpty) {
    puts("stoppedEmpty");
    return;
  }
  if (gpu.native) {
    const auto stop = now();
    gpu.native->drain();
    require(gpu.native->written == frame, "timeline");
    printf("drain %lld\n", (now() - stop) / 10000);
  }
  if (file) OK(file->Finalize());
  else if (count) mixEncoder.finish();
  printf("force %u %u %08lx\n", gpu.requests, gpu.failed, gpu.forceResult);
  printf("stats %lld %lld %lld %lld %lld\n", frame, captured, repeated, dropped, backlog / 10000);
  if (stems && FAILED(stems->Finalize()))
    puts("warning stems");
  if (test) printf("encodeMs %lld\n", (now() - firstSent) / 10000);
  require(frame > 0, "empty");
}
// 入口只输出控制状态，禁止输出画面、按键流水或窗口信息到日志。
int wmain(int argc, wchar_t **argv) {
  setvbuf(stdin, nullptr, _IONBF, 0);
  setvbuf(stdout, nullptr, _IONBF, 0);
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  try {
    winrt::init_apartment();
    OK(MFStartup(MF_VERSION));
    std::wstring op = argc > 1 ? argv[1] : L"";
    if (op == L"shield" && argc == 3) {
      DWORD affinity = 0;
      HWND window = (HWND)(uintptr_t)_wcstoui64(argv[2], nullptr, 10);
      require(GetWindowDisplayAffinity(window, &affinity) && affinity == WDA_EXCLUDEFROMCAPTURE, "protection");
    } else if (op == L"protect")
      protect();
    else if (op == L"meter")
      meter(command());
    else if ((op == L"verify" || op == L"verify-hdr" || op == L"verify-mapped" || op == L"verify-color" || op == L"verify-stems") && (argc == 3 || argc == 4))
      verify(argv[2], op == L"verify-stems", op == L"verify-hdr" ? 2 : op == L"verify-mapped" ? 1 : op == L"verify-color" ? 3 : 0, argc == 4 ? _wtoi64(argv[3]) : -1);
    else if (op == L"remux" || op == L"remux-recover")
      remux(argc == 3 ? _wtoi(argv[2]) : 0, op == L"remux-recover");
    else if (op == L"sources")
      sources();
    else if (op == L"copy" && argc == 3)
      copyFile(argv[2]);
    else if (op == L"adapter") {
      auto cfg = command();
      LUID previous{};
      for (auto &part : captureParts(cfg)) {
        DXGI_ADAPTER_DESC1 info{};
        OK(Screen::findAdapter(part.monitor)->GetDesc1(&info));
        require((!previous.HighPart && !previous.LowPart) || !memcmp(&previous, &info.AdapterLuid, sizeof(previous)), "hardware");
        previous = info.AdapterLuid;
      }
    } else if (op == L"record" || op == L"test")
      record(command(), op == L"test");
    else
      require(op == L"probe", "invalid");
    MFShutdown();
    return 0;
  } catch (const char *reason) {
    printf("error %s\n", reason);
  } catch (...) {
    puts("error native");
  }
  return 1;
}
