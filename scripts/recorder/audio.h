#pragma once
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <mmdeviceapi.h>
#include <functiondiscoverykeys_devpkey.h>
#include <wrl/implements.h>
#include <deque>
#pragma comment(lib, "mmdevapi.lib")
using namespace Microsoft::WRL;
struct Activation final
    : RuntimeClass<RuntimeClassFlags<ClassicCom>, IActivateAudioInterfaceCompletionHandler, FtmBase> {
  winrt::handle done{CreateEvent(nullptr, TRUE, FALSE, nullptr)};
  // 等待系统完成进程回环授权。
  HRESULT STDMETHODCALLTYPE ActivateCompleted(IActivateAudioInterfaceAsyncOperation *) override {
    SetEvent(done.get());
    return S_OK;
  }
};
// 以创建时间绑定进程，避免复用同一编号。
std::wstring identity(HANDLE process) {
  FILETIME t, a, b, c;
  if (!GetProcessTimes(process, &t, &a, &b, &c))
    return L"";
  return std::to_wstring((uint64_t(t.dwHighDateTime) << 32) | t.dwLowDateTime);
}
// 只列出设备名、进程名和实例编号，忽略窗口标题。
void sources() {
  JsonArray list;
  EnumWindows(
      [](HWND window, LPARAM l) -> BOOL {
        if (!IsWindowVisible(window) || GetWindow(window, GW_OWNER))
          return TRUE;
        DWORD pid;
        GetWindowThreadProcessId(window, &pid);
        winrt::handle p{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)};
        wchar_t path[MAX_PATH];
        DWORD n = MAX_PATH;
        if (p && QueryFullProcessImageNameW(p.get(), 0, path, &n)) {
          JsonObject item;
          item.SetNamedValue(L"pid", JsonValue::CreateNumberValue(pid));
          item.SetNamedValue(L"birth", JsonValue::CreateStringValue(identity(p.get())));
          item.SetNamedValue(L"name", JsonValue::CreateStringValue(std::filesystem::path(path).filename().wstring()));
          ((JsonArray *)l)->Append(item);
        }
        return TRUE;
      },
      (LPARAM)&list);
  ComPtr<IMMDeviceEnumerator> en;
  OK(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&en)));
  for (auto flow : {eRender, eCapture}) {
    ComPtr<IMMDeviceCollection> items;
    OK(en->EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, &items));
    UINT n;
    OK(items->GetCount(&n));
    for (UINT i = 0; i < n; i++) {
      ComPtr<IMMDevice> device;
      OK(items->Item(i, &device));
      ComPtr<IPropertyStore> store;
      OK(device->OpenPropertyStore(STGM_READ, &store));
      PROPVARIANT v{};
      OK(store->GetValue(PKEY_Device_FriendlyName, &v));
      LPWSTR id;
      OK(device->GetId(&id));
      JsonObject item;
      item.SetNamedValue(L"id", JsonValue::CreateStringValue(id));
      item.SetNamedValue(L"name", JsonValue::CreateStringValue(v.pwszVal));
      item.SetNamedValue(L"mic", JsonValue::CreateBooleanValue(flow == eCapture));
      list.Append(item);
      PropVariantClear(&v);
      CoTaskMemFree(id);
    }
  }
  puts(winrt::to_string(list.Stringify()).c_str());
}
struct Sound {
  ComPtr<IAudioClient> client;
  ComPtr<IAudioCaptureClient> input;
  DWORD track = 0;
  int gain = 100;
  int64_t since = 0, tail = 0;
  UINT64 nextPosition = 0;
  std::deque<short> samples;
  // 包含和排除均使用同一个目标进程树，失败禁止退回整机声音。
  void open(int source, DWORD pid, winrt::hstring device) {
    if (pid && source != 2) {
      AUDIOCLIENT_ACTIVATION_PARAMS params{};
      params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
      params.ProcessLoopbackParams = {pid, source == 1 ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
                                                       : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE};
      PROPVARIANT v{};
      v.vt = VT_BLOB;
      v.blob = {sizeof(params), (BYTE *)&params};
      auto callback = Make<Activation>();
      ComPtr<IActivateAudioInterfaceAsyncOperation> op;
      OK(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &v,
                                     callback.Get(), &op));
      require(WaitForSingleObject(callback->done.get(), 5000) == WAIT_OBJECT_0, "audio");
      HRESULT hr;
      ComPtr<IUnknown> result;
      OK(op->GetActivateResult(&hr, &result));
      OK(hr);
      OK(result.As(&client));
    } else {
      ComPtr<IMMDeviceEnumerator> en;
      OK(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&en)));
      ComPtr<IMMDevice> dev;
      if (device.empty())
        OK(en->GetDefaultAudioEndpoint(source == 2 ? eCapture : eRender, eConsole, &dev));
      else
        OK(en->GetDevice(device.c_str(), &dev));
      OK(dev->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void **)client.GetAddressOf()));
    }
    WAVEFORMATEX fmt{WAVE_FORMAT_PCM, 2, 48000, 192000, 4, 16, 0};
    DWORD flags = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
    if (source != 2)
      flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
    OK(client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 1000000, 0, &fmt, nullptr));
    OK(client->GetService(IID_PPV_ARGS(&input)));
    OK(client->Start());
  }
  // 清除静音和暂停边界上的旧数据。
  void clear(int64_t now) {
    since = now;
    samples.clear();
    tail = 0;
    nextPosition = 0;
  }
  // 准备阶段只返回峰值，不缓存采样内容。
  int peak() {
    UINT n;
    DWORD flags;
    BYTE *raw;
    int high = 0;
    while (true) {
      OK(input->GetNextPacketSize(&n));
      if (!n)
        break;
      OK(input->GetBuffer(&raw, &n, &flags, nullptr, nullptr));
      if (!(flags & AUDCLNT_BUFFERFLAGS_SILENT))
        for (UINT i = 0; i < 2 * n; i++)
          high = std::max(high, std::abs(int(((short *)raw)[i])));
      OK(input->ReleaseBuffer(n));
    }
    return high * 100 / 32768;
  }
  // 设备时间映射到统一采样位置，空洞补零，过期包不回填。
  void drain(int64_t origin, int64_t cursor) {
    UINT n;
    DWORD flags;
    UINT64 pos, qpc;
    BYTE *raw;
    while (true) {
      OK(input->GetNextPacketSize(&n));
      if (!n)
        break;
      OK(input->GetBuffer(&raw, &n, &flags, &pos, &qpc));
      if (gain && int64_t(qpc) >= since && !(flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR)) {
        int64_t start = (int64_t(qpc) - origin) * 48 / 10000;
        if (samples.empty())
          tail = cursor;
        // 连续设备包每次最多校正一个采样点，设备时间突变时保留真实缺口。
        int correction = 0;
        if (pos == nextPosition && !(flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) &&
            std::abs(start - tail) < 240) {
          if (std::abs(start - tail) > 12)
            correction = start > tail ? 1 : -1;
          start = tail;
        }
        nextPosition = pos + n;
        if (start - tail > 48000) {
          samples.clear();
          tail = start;
        }
        if (start > tail)
          samples.insert(samples.end(), (start - tail) * 2, 0);
        const int64_t frames = int64_t(n) + correction;
        for (int64_t i = std::max<int64_t>(0, tail - start); i < frames; i++) {
          double point = correction ? double(i) * n / frames : double(i);
          UINT left = UINT(point), right = std::min(left + 1, n - 1);
          for (int c = 0; c < 2; c++) {
            if (flags & AUDCLNT_BUFFERFLAGS_SILENT)
              samples.push_back(0);
            else {
              auto p = (short *)raw + c;
              samples.push_back(short(p[2 * left] + (p[2 * right] - p[2 * left]) * (point - left)));
            }
          }
        }
        tail = std::max(tail, start + frames);
      }
      OK(input->ReleaseBuffer(n));
    }
  }
};
// 进程包含与排除预览共用同一份身份校验，管道关闭后立即退出。
void meter(JsonObject cfg) {
  DWORD pid = cfg.GetNamedNumber(L"pid");
  winrt::handle process;
  if (pid) {
    process.attach(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, pid));
    require(process && identity(process.get()) == cfg.GetNamedString(L"birth"), "app");
  }
  Sound sounds[3];
  auto gains = cfg.GetNamedArray(L"gains");
  for (int i = 0; i < 3; i++)
    if (gains.GetNumberAt(i) >= 0)
      sounds[i].open(i, pid, cfg.GetNamedString(i == 2 ? L"mic" : L"device"));
  DWORD available;
  while (PeekNamedPipe(GetStdHandle(STD_INPUT_HANDLE), nullptr, 0, nullptr, &available, nullptr)) {
    require(!process || WaitForSingleObject(process.get(), 0) == WAIT_TIMEOUT, "app");
    int peaks[3]{};
    for (int i = 0; i < 3; i++)
      if (sounds[i].client)
        peaks[i] = sounds[i].peak();
    printf("levels %d %d %d\n", peaks[0], peaks[1], peaks[2]);
    Sleep(60);
  }
}
// 音轨以实际采样数计时。
void pcm(IMFSinkWriter *sw, DWORD stream, const std::vector<short> &data, int64_t start) {
  DWORD len = DWORD(data.size() * 2);
  ComPtr<IMFMediaBuffer> buf;
  OK(MFCreateMemoryBuffer(len, &buf));
  BYTE *raw;
  OK(buf->Lock(&raw, nullptr, nullptr));
  memcpy(raw, data.data(), len);
  OK(buf->Unlock());
  OK(buf->SetCurrentLength(len));
  put(sw, stream, buf.Get(), start * 10000 / 48, (start + data.size() / 2) * 10000 / 48);
}
