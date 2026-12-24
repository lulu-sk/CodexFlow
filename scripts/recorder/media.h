#pragma once
#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <codecapi.h>
#include <icodecapi.h>
#include <d2d1.h>
#include <dwrite.h>
#include <dxgi1_6.h>
#include <d3d11_4.h>

// 原片请求值和录前估算共用相同的限幅规则。
UINT32 averageBitrate(int w, int h, int fps) {
  return UINT32(std::clamp(1LL * w * h * fps / 20, 1200000LL, 50000000LL));
}
#include "../hdr/white.h"
#include "color.h"
#include "channel.h"
#include "native.h"
#include "intel.h"
#include "hints.h"
// 生成统一的逐行视频媒体类型。
ComPtr<IMFMediaType> video(GUID fmt, int w, int h, int fps, bool bt709) {
  ComPtr<IMFMediaType> m;
  OK(MFCreateMediaType(&m));
  OK(m->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video));
  OK(m->SetGUID(MF_MT_SUBTYPE, fmt));
  OK(MFSetAttributeSize(m.Get(), MF_MT_FRAME_SIZE, w, h));
  OK(MFSetAttributeRatio(m.Get(), MF_MT_FRAME_RATE, fps, 1));
  OK(m->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive));
  if (bt709) {
    OK(m->SetUINT32(MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709));
    OK(m->SetUINT32(MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235));
    OK(m->SetUINT32(MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709));
    OK(m->SetUINT32(MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709));
  }
  if (fmt == MFVideoFormat_H264) {
    OK(m->SetUINT32(MF_MT_AVG_BITRATE, averageBitrate(w, h, fps)));
    OK(m->SetUINT32(MF_MT_MPEG2_PROFILE, 100));
  }
  return m;
}
// 声音统一为双声道，每秒 48000 个采样点。
ComPtr<IMFMediaType> audio(bool aac) {
  ComPtr<IMFMediaType> m;
  OK(MFCreateMediaType(&m));
  OK(m->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio));
  OK(m->SetGUID(MF_MT_SUBTYPE, aac ? MFAudioFormat_AAC : MFAudioFormat_PCM));
  OK(m->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, 2));
  OK(m->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16));
  OK(m->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, 48000));
  OK(m->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, aac ? 16000 : 192000));
  if (!aac)
    OK(m->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, 4));
  return m;
}
// 主片和分轨走相同的分片写入路径。
ComPtr<IMFSinkWriter> writer(const wchar_t *file, IMFDXGIDeviceManager *manager = nullptr) {
  ComPtr<IMFAttributes> opts;
  OK(MFCreateAttributes(&opts, 4));
  if (manager) {
    OK(opts->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1));
    OK(opts->SetUnknown(MF_SINK_WRITER_D3D_MANAGER, manager));
  }
  OK(opts->SetGUID(MF_TRANSCODE_CONTAINERTYPE, MFTranscodeContainerType_FMPEG4));
  ComPtr<IMFSinkWriter> sw;
  OK(MFCreateSinkWriterFromURL(file, nullptr, opts.Get(), &sw));
  return sw;
}
// 同一时钟下交给系统编码器。
void put(IMFSinkWriter *sw, DWORD stream, IMFMediaBuffer *buf, int64_t start, int64_t end) {
  ComPtr<IMFSample> sample;
  OK(MFCreateSample(&sample));
  OK(sample->AddBuffer(buf));
  OK(sample->SetSampleTime(start));
  OK(sample->SetSampleDuration(end - start));
  if (!sw) {
    OK(mixEncoder.encoder->ProcessInput(0, sample.Get(), 0));
    mixEncoder.receive();
  } else OK(sw->WriteSample(stream, sample.Get()));
}
struct Screen {
  ColorPass pass;
  ComPtr<ID3D11Device> dev;
  ComPtr<ID3D11DeviceContext> ctx;
  ComPtr<ID3D11VideoDevice> vd;
  ComPtr<ID3D11VideoContext> vc;
  ComPtr<ID3D11VideoProcessorEnumerator> formats;
  ComPtr<ID3D11VideoProcessor> processor;
  ComPtr<ID3D11Texture2D> base, canvas;
  ComPtr<ID3D11VideoProcessorInputView> input;
  ComPtr<IMFDXGIDeviceManager> manager;
  ComPtr<IMFVideoSampleAllocatorEx> allocator;
  ComPtr<ID2D1RenderTarget> target;
  ComPtr<ID2D1SolidColorBrush> brush;
  ComPtr<ID2D1PathGeometry> arrowHead;
  ComPtr<IDWriteTextFormat> font;
  HintArt art;
  D3D11_TEXTURE2D_DESC desc{};
  ComPtr<ICodecAPI> api;
  unsigned requests = 0, failed = 0;
  HRESULT forceResult = S_OK;
  DWORD index;
  // 每次探测都重新枚举，缓存键包括驱动、颜色模式与参考白。
  static ComPtr<IDXGIAdapter1> findAdapter(HMONITOR monitor, bool intelTest = false, float *level = nullptr) {
    ComPtr<IDXGIFactory1> factory;
    OK(CreateDXGIFactory1(IID_PPV_ARGS(&factory)));
    ComPtr<IDXGIAdapter1> adapter;
    for (UINT i = 0; !adapter; i++) {
      ComPtr<IDXGIAdapter1> a;
      OK(factory->EnumAdapters1(i, &a));
      DXGI_ADAPTER_DESC1 info{};
      OK(a->GetDesc1(&info));
      if (intelTest) {
        if (info.VendorId == 0x8086) return a;
        continue;
      }
      for (UINT j = 0;; j++) {
        ComPtr<IDXGIOutput> out;
        if (FAILED(a->EnumOutputs(j, &out)))
          break;
        ComPtr<IDXGIOutput6> current;
        OK(out.As(&current));
        DXGI_OUTPUT_DESC1 d;
        OK(current->GetDesc1(&d));
        if (d.Monitor == monitor) {
          float white = whiteLevel(d.DeviceName);
          // 远程桌面等环境查不到颜色状态。显卡未报告 HDR 时按普通屏幕录制。
          if (d.ColorSpace != DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020) white = std::max(white, 0.f);
          else require(white > 0, "hdr");
          if (level) *level = white;
          printf("white %.3f\n", white);
          adapter = a;
          LARGE_INTEGER driver{};
          a->CheckInterfaceSupport(__uuidof(IDXGIDevice), &driver);
          printf("adapter %04x %04x %08lx%08lx %lld %d\n", info.VendorId, info.DeviceId,
                 info.AdapterLuid.HighPart, info.AdapterLuid.LowPart, driver.QuadPart, int(d.ColorSpace));
          break;
        }
      }
    }
    return adapter;
  }
  bool bt709;
  UINT vendor;
  // 只有试验入口可在无显示器连接的核显上生成合成画面。
  Screen(HMONITOR monitor, UINT w, UINT h, UINT fps, bool color, bool intelTest, bool synthetic) : bt709(color) {
    auto adapter = findAdapter(monitor, intelTest);
    DXGI_ADAPTER_DESC1 info{};
    OK(adapter->GetDesc1(&info));
    vendor = info.VendorId;
    OK(D3D11CreateDevice(adapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr,
                         D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0,
                         D3D11_SDK_VERSION, &dev, nullptr, &ctx));
    ComPtr<ID3D11Multithread> mt;
    OK(ctx.As(&mt));
    mt->SetMultithreadProtected(TRUE);
    UINT token;
    OK(MFCreateDXGIDeviceManager(&token, &manager));
    OK(manager->ResetDevice(dev.Get(), token));
    if (route != 2) {
      OK(dev.As(&vd));
      OK(ctx.As(&vc));
      D3D11_VIDEO_PROCESSOR_CONTENT_DESC c{};
      c.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
      c.InputWidth = c.OutputWidth = w;
      c.InputHeight = c.OutputHeight = h;
      c.InputFrameRate = c.OutputFrameRate = {fps, 1};
      OK(vd->CreateVideoProcessorEnumerator(&c, &formats));
      OK(vd->CreateVideoProcessor(formats.Get(), 0, &processor));
      vc->VideoProcessorSetStreamAutoProcessingMode(processor.Get(), 0, FALSE);
      if (bt709) {
        constexpr auto rgb = DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709;
        constexpr auto yuv = DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709;
        ComPtr<ID3D11VideoProcessorEnumerator1> check;
        ComPtr<ID3D11VideoContext1> colorContext;
        OK(formats.As(&check));
        OK(vc.As(&colorContext));
        BOOL supported = FALSE;
        OK(check->CheckVideoProcessorFormatConversion(DXGI_FORMAT_B8G8R8A8_UNORM, rgb, DXGI_FORMAT_NV12, yuv, &supported));
        require(supported, "hardware");
        colorContext->VideoProcessorSetStreamColorSpace1(processor.Get(), 0, rgb);
        colorContext->VideoProcessorSetOutputColorSpace1(processor.Get(), yuv);
      }
    }
    desc.Width = w;
    desc.Height = h;
    desc.MipLevels = desc.ArraySize = desc.SampleDesc.Count = 1;
    desc.Format = route ? DXGI_FORMAT_R16G16B16A16_FLOAT : DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
    OK(dev->CreateTexture2D(&desc, nullptr, &base));
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    OK(dev->CreateTexture2D(&desc, nullptr, &canvas));
    if (route) pass.init(dev.Get(), ctx.Get(), base.Get(), canvas.Get(), w, h, synthetic);
    if (route != 2) {
      D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC in{};
      in.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
      OK(vd->CreateVideoProcessorInputView(canvas.Get(), formats.Get(), &in, &input));
    }
    desc.Format = route == 2 ? DXGI_FORMAT_P010 : DXGI_FORMAT_NV12;
    desc.BindFlags = D3D11_BIND_RENDER_TARGET;
    ComPtr<ID2D1Factory> draw;
    OK(D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, draw.GetAddressOf()));
    ComPtr<IDXGISurface> surface;
    OK(canvas.As(&surface));
    auto props =
        D2D1::RenderTargetProperties(D2D1_RENDER_TARGET_TYPE_DEFAULT,
                                     D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, route == 2 ? D2D1_ALPHA_MODE_PREMULTIPLIED : D2D1_ALPHA_MODE_IGNORE), 96, 96);
    OK(draw->CreateDxgiSurfaceRenderTarget(surface.Get(), props, &target));
    OK(target->CreateSolidColorBrush(D2D1::ColorF(0u), &brush));
    // 与浮条预览的 8 × 8 箭头按 3 像素线宽换算，每帧仅变换方向和位置。
    OK(draw->CreatePathGeometry(&arrowHead));
    ComPtr<ID2D1GeometrySink> sink;
    OK(arrowHead->Open(&sink));
    sink->BeginFigure({-18, -12}, D2D1_FIGURE_BEGIN_FILLED);
    sink->AddLine({6, 0});
    sink->AddLine({-18, 12});
    sink->EndFigure(D2D1_FIGURE_END_CLOSED);
    OK(sink->Close());
    ComPtr<IDWriteFactory> fonts;
    OK(DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory), (IUnknown **)fonts.GetAddressOf()));
    OK(fonts->CreateTextFormat(L"Segoe UI", nullptr, DWRITE_FONT_WEIGHT_BOLD, DWRITE_FONT_STYLE_NORMAL,
                               DWRITE_FONT_STRETCH_NORMAL, 24, L"", &font));
    art.init(target.Get(), monitor);
  }
  std::unique_ptr<NativeEncoder> native;
  std::vector<ComPtr<ID3D11Texture2D>> textures;
  size_t current = 0;
  // 原生编码只用屏幕所在的显卡，输出压缩包直接进入系统封装器。
  void beginNative(IMFSinkWriter *sw, int fps, int minQP, int look, bool reference, int icq) {
    require(bt709, "invalid");
    require(vendor == (icq ? 0x8086 : 0x10de), "hardware");
    if (icq) native = std::make_unique<IntelEncoder>();
    else native = std::make_unique<NvidiaEncoder>();
    native->width = desc.Width;
    native->height = desc.Height;
    native->fps = fps;
    native->sink = sw;
    if (icq) static_cast<IntelEncoder *>(native.get())->open(dev.Get(), icq);
    else static_cast<NvidiaEncoder *>(native.get())->open(dev.Get(), look, minQP, reference);
    textures.resize(look ? look + 4 : ring);
    auto allocation = desc;
    if (icq) {
      allocation.Width = (desc.Width + 15) & ~15;
      allocation.Height = (desc.Height + 15) & ~15;
      RECT crop{0, 0, LONG(desc.Width), LONG(desc.Height)};
      vc->VideoProcessorSetStreamDestRect(processor.Get(), 0, TRUE, &crop);
    }
    for (auto &texture : textures) OK(dev->CreateTexture2D(&allocation, nullptr, &texture));
    if (hevc) {
      if (route == 2) for (auto &texture : textures) pass.bind(dev.Get(), texture.Get());
      return;
    }
    auto type = video(MFVideoFormat_H264, desc.Width, desc.Height, fps, true);
    OK(sw->AddStream(type.Get(), &index));
    native->stream = index;
    OK(sw->SetInputMediaType(index, type.Get(), nullptr));
    OK(sw->BeginWriting());
  }
  // 限制帧重排，硬编不可用时仅允许用户主动选择兼容档。
  void begin(IMFSinkWriter *sw, int fps, bool compatible, int quality, bool legacy, int peak, int minQP) {
    auto encoded = video(MFVideoFormat_H264, desc.Width, desc.Height, fps, bt709);
    OK(sw->AddStream(encoded.Get(), &index));
    auto type = video(MFVideoFormat_NV12, desc.Width, desc.Height, fps, bt709);
    ComPtr<IMFAttributes> options;
    const auto mean = averageBitrate(desc.Width, desc.Height, fps);
    const auto maximum = UINT32(1LL * mean * peak / 100);
    if (!legacy) {
      OK(MFCreateAttributes(&options, 4));
      OK(options->SetUINT32(CODECAPI_AVEncMPVGOPSize, fps));
      if (minQP) OK(options->SetUINT32(CODECAPI_AVEncVideoMinQP, minQP));
      if (quality) {
        OK(options->SetUINT32(CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_Quality));
        OK(options->SetUINT32(CODECAPI_AVEncCommonQuality, quality));
      } else if (peak) {
        OK(options->SetUINT32(CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_PeakConstrainedVBR));
        OK(options->SetUINT32(CODECAPI_AVEncCommonMeanBitRate, mean));
        OK(options->SetUINT32(CODECAPI_AVEncCommonMaxBitRate, maximum));
      }
    }
    OK(sw->SetInputMediaType(index, type.Get(), options.Get()));
    OK(MFCreateVideoSampleAllocatorEx(IID_PPV_ARGS(&allocator)));
    OK(allocator->SetDirectXManager(manager.Get()));
    ComPtr<IMFAttributes> attrs;
    OK(MFCreateAttributes(&attrs, 2));
    OK(attrs->SetUINT32(MF_SA_D3D11_BINDFLAGS, D3D11_BIND_RENDER_TARGET));
    OK(attrs->SetUINT32(MF_SA_BUFFERS_PER_SAMPLE, 1));
    OK(allocator->InitializeSampleAllocatorEx(3, 24, attrs.Get(), type.Get()));
    HRESULT group = E_NOINTERFACE, pictures = E_NOINTERFACE, latency = E_NOINTERFACE;
    if (SUCCEEDED(sw->GetServiceForStream(index, GUID_NULL, IID_PPV_ARGS(&api)))) {
      VARIANT g{};
      g.vt = VT_UI4;
      g.ulVal = fps;
      group = api->SetValue(&CODECAPI_AVEncMPVGOPSize, &g);
      g.ulVal = 0;
      pictures = api->SetValue(&CODECAPI_AVEncMPVDefaultBPictureCount, &g);
      g.vt = VT_BOOL;
      g.boolVal = VARIANT_TRUE;
      latency = api->SetValue(&CODECAPI_AVLowLatencyMode, &g);
    }
    OK(sw->BeginWriting());
    // 驱动可能接受参数却在开始写入时重置，分别记录请求、支持、设置、读取和值。
    auto read = [&](const char *name, const GUID &id, long requested, HRESULT set) {
      VARIANT value{};
      HRESULT support = api ? api->IsSupported(&id) : E_NOINTERFACE;
      HRESULT get = api ? api->GetValue(&id, &value) : E_NOINTERFACE;
      long actual = value.vt == VT_UI4 ? long(value.ulVal) : value.vt == VT_BOOL ? int(value.boolVal != 0) : -1;
      VariantClear(&value);
      printf("codec %s %ld %08lx %08lx %08lx %ld\n", name, requested, support, set, get, actual);
      return support == S_OK && SUCCEEDED(get) ? actual : -1L;
    };
    if (minQP) require(read("minqp", CODECAPI_AVEncVideoMinQP, minQP, S_FALSE) == minQP, "hardware");
    auto gop = read("gop", CODECAPI_AVEncMPVGOPSize, fps, group);
    auto b = read("b", CODECAPI_AVEncMPVDefaultBPictureCount, 0, pictures);
    read("latency", CODECAPI_AVLowLatencyMode, 1, latency);
    read("mean", CODECAPI_AVEncCommonMeanBitRate, mean, S_FALSE);
    read("peak", CODECAPI_AVEncCommonMaxBitRate, maximum, S_FALSE);
    int requested = quality ? eAVEncCommonRateControlMode_Quality : peak ? eAVEncCommonRateControlMode_PeakConstrainedVBR : -1;
    auto mode = read("mode", CODECAPI_AVEncCommonRateControlMode, requested, S_FALSE);
    auto q = read("quality", CODECAPI_AVEncCommonQuality, quality, S_FALSE);
    require(legacy || (SUCCEEDED(group) && gop == fps && b <= 0), "hardware");
    require(!quality || (mode == eAVEncCommonRateControlMode_Quality && q == quality), "hardware");
    ComPtr<IMFSinkWriterEx> ex;
    OK(sw->QueryInterface(IID_PPV_ARGS(&ex)));
    ComPtr<IMFTransform> tr;
    GUID cat;
    ComPtr<IMFAttributes> attr;
    OK(ex->GetTransformForStream(index, 0, &cat, &tr));
    const bool attributes = SUCCEEDED(tr->GetAttributes(&attr));
    GUID clsid{};
    if (attributes && SUCCEEDED(attr->GetGUID(MFT_TRANSFORM_CLSID_Attribute, &clsid))) {
      wchar_t id[40];
      StringFromGUID2(clsid, id, 40);
      printf("encoder %ls\n", id);
    }
    UINT32 length = 0;
    const bool hardware = attributes && SUCCEEDED(attr->GetStringLength(MFT_ENUM_HARDWARE_URL_Attribute, &length)) && length;
    const bool async = attributes && MFGetAttributeUINT32(attr.Get(), MF_TRANSFORM_ASYNC, 0);
    const bool d3d = attributes && MFGetAttributeUINT32(attr.Get(), MF_SA_D3D11_AWARE, 0);
    printf("encoder %d %d %d\n", hardware, async, d3d);
    require(compatible || (hardware && async && d3d), "hardware");
  }
  // 同一套显卡转换同时供系统和原生编码使用。
  void convert(ID3D11Texture2D *texture) {
    ComPtr<ID3D11VideoProcessorOutputView> output;
    D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC out{};
    out.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
    OK(vd->CreateVideoProcessorOutputView(texture, formats.Get(), &out, &output));
    D3D11_VIDEO_PROCESSOR_STREAM stream{};
    stream.Enable = TRUE;
    stream.pInputSurface = input.Get();
    OK(vc->VideoProcessorBlt(processor.Get(), output.Get(), 0, 1, &stream));
  }
  // 在显存中完成颜色转换，编码器释放前不复写输出纹理。
  void send(IMFSinkWriter *sw, int64_t start, int64_t end, bool key) {
    if (native) {
      auto texture = textures[current++ % textures.size()].Get();
      if (route == 2) {
        auto slot = (current - 1) % textures.size();
        pass.draw(pass.luma.Get(), pass.ys[slot].Get());
        pass.draw(pass.chroma.Get(), pass.uvs[slot].Get(), 2);
      } else convert(texture);
      native->submit(texture, key);
      if (key) requests++;
      return;
    }
    if (key && api) {
      VARIANT v{};
      v.vt = VT_UI4;
      v.ulVal = 1;
      requests++;
      auto result = api->SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &v);
      if (FAILED(result)) {
        failed++;
        forceResult = result;
      }
    }
    ComPtr<IMFSample> sample;
    auto deadline = GetTickCount64() + 1500;
    for (;;) {
      auto hr = allocator->AllocateSample(&sample);
      if (hr != MF_E_SAMPLEALLOCATOR_EMPTY) {
        OK(hr);
        break;
      }
      require(GetTickCount64() < deadline, "slow");
      Sleep(1);
    }
    ComPtr<IMFMediaBuffer> buf;
    OK(sample->GetBufferByIndex(0, &buf));
    ComPtr<IMFDXGIBuffer> dx;
    OK(buf.As(&dx));
    ComPtr<ID3D11Texture2D> tex;
    OK(dx->GetResource(IID_PPV_ARGS(&tex)));
    convert(tex.Get());
    OK(buf->SetCurrentLength(desc.Width * desc.Height * 3 / 2));
    OK(sample->SetSampleTime(start));
    OK(sample->SetSampleDuration(end - start));
    OK(sw->WriteSample(index, sample.Get()));
  }
};
