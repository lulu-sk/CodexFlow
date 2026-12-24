#pragma once
// 编译头来自 nv-codec-headers n12.1.14.0，不随应用分发驱动。
#include "sdk/nvEncodeAPI.h"

// 无预看时最多积压两张十位纹理。
int ring = 1;
// HEVC 同时支持十位 HDR 和超宽桌面的八位标准色，不改变采集色彩路径。
bool hevc = false;
struct NativeEncoder {
  HMODULE library{};
  IMFSinkWriter *sink{};
  DWORD stream{};
  int width{}, height{}, fps{};
  int64_t written{};
  // 只从已打开的驱动解析入口。
  template<class T> T symbol(const char *name) {
    auto fn = GetProcAddress(library, name);
    require(fn != nullptr, "hardware");
    return reinterpret_cast<T>(fn);
  }
  // 固定顺序写入，实际独立帧另由索引器核对。
  void packet(const void *bytes, DWORD length, bool key) {
    require(length && bytes, "hardware");
    if (hevc) {
      channel.send(bytes, length, key ? 1 : 0, written++);
      return;
    }
    ComPtr<IMFMediaBuffer> buffer;
    OK(MFCreateMemoryBuffer(length, &buffer));
    BYTE *dst;
    OK(buffer->Lock(&dst, nullptr, nullptr));
    memcpy(dst, bytes, length);
    OK(buffer->Unlock());
    OK(buffer->SetCurrentLength(length));
    ComPtr<IMFSample> sample;
    OK(MFCreateSample(&sample));
    OK(sample->AddBuffer(buffer.Get()));
    auto start = written * 10000000 / fps;
    OK(sample->SetSampleTime(start));
    OK(sample->SetSampleDuration((written + 1) * 10000000 / fps - start));
    if (key) OK(sample->SetUINT32(MFSampleExtension_CleanPoint, TRUE));
    OK(sink->WriteSample(stream, sample.Get()));
    ++written;
  }
  // 编码器无重排，预看只延后提交。
  virtual void submit(ID3D11Texture2D *texture, bool key) = 0;
  // 停止时写出所有延迟包。
  virtual void drain() {}
  // 驱动会话先于动态库释放。
  virtual ~NativeEncoder() { if (library) FreeLibrary(library); }
};

struct NvidiaEncoder final : NativeEncoder {
  NV_ENCODE_API_FUNCTION_LIST fn{NV_ENCODE_API_FUNCTION_LIST_VER};
  void *session{};
  struct Slot {
    ComPtr<ID3D11Texture2D> texture;
    NV_ENC_REGISTERED_PTR resource{};
    NV_ENC_INPUT_PTR input{};
    NV_ENC_OUTPUT_PTR output{};
  };
  std::vector<Slot> slots;
  int64_t sent{};
  // 拒绝无法执行的选项，交由录前试写回退。
  static void check(NVENCSTATUS status) {
    if (status != NV_ENC_SUCCESS) {
      fprintf(stderr, "nvenc %d\n", status);
      throw "hardware";
    }
  }
  // 能力查询与正式编码使用同一块显卡和同一个驱动入口。
  void connect(ID3D11Device *dev) {
    library = LoadLibraryExW(L"nvEncodeAPI64.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    require(library, "hardware");
    check(symbol<decltype(&NvEncodeAPICreateInstance)>("NvEncodeAPICreateInstance")(&fn));
    NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS params{NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER};
    params.deviceType = NV_ENC_DEVICE_TYPE_DIRECTX;
    params.device = dev;
    params.apiVersion = NVENCAPI_VERSION;
    check(fn.nvEncOpenEncodeSessionEx(&params, &session));
  }
  // 只在驱动明确报告超限时优先试 HEVC，旧驱动查询失败仍走原试录顺序。
  bool exceedsAvc(ID3D11Device *dev, int w, int h) {
    try {
      connect(dev);
      NV_ENC_CAPS_PARAM caps{NV_ENC_CAPS_PARAM_VER};
      int maxWidth = 0, maxHeight = 0;
      caps.capsToQuery = NV_ENC_CAPS_WIDTH_MAX;
      check(fn.nvEncGetEncodeCaps(session, NV_ENC_CODEC_H264_GUID, &caps, &maxWidth));
      caps.capsToQuery = NV_ENC_CAPS_HEIGHT_MAX;
      check(fn.nvEncGetEncodeCaps(session, NV_ENC_CODEC_H264_GUID, &caps, &maxHeight));
      return (maxWidth > 0 && w > maxWidth) || (maxHeight > 0 && h > maxHeight);
    } catch (const char *) { return false; }
  }
  // 同一显卡完成转换、预看和编码，预看关闭时仅需一张输入纹理。
  void open(ID3D11Device *dev, int look, unsigned floor, bool reference) {
    connect(dev);
    NV_ENC_INITIALIZE_PARAMS init{NV_ENC_INITIALIZE_PARAMS_VER};
    init.encodeGUID = hevc ? NV_ENC_CODEC_HEVC_GUID : NV_ENC_CODEC_H264_GUID;
    // 超宽高帧率桌面优先保证实时吞吐，普通录制和 HDR 沿用原档位。
    const bool wideFast = hevc && route == 0 && fps >= 60;
    init.presetGUID = wideFast ? NV_ENC_PRESET_P3_GUID : NV_ENC_PRESET_P5_GUID;
    init.tuningInfo = NV_ENC_TUNING_INFO_HIGH_QUALITY;
    init.darWidth = init.encodeWidth = width;
    init.darHeight = init.encodeHeight = height;
    init.frameRateNum = fps;
    init.frameRateDen = 1;
    init.enablePTD = 1;
    NV_ENC_PRESET_CONFIG preset{NV_ENC_PRESET_CONFIG_VER};
    auto &cfg = preset.presetCfg;
    cfg.version = NV_ENC_CONFIG_VER;
    check(fn.nvEncGetEncodePresetConfigEx(session, init.encodeGUID, init.presetGUID, init.tuningInfo, &preset));
    init.encodeConfig = &cfg;
    cfg.profileGUID = route == 2 ? NV_ENC_HEVC_PROFILE_MAIN10_GUID : hevc ? NV_ENC_HEVC_PROFILE_MAIN_GUID : NV_ENC_H264_PROFILE_HIGH_GUID;
    cfg.gopLength = fps;
    cfg.frameIntervalP = 1;
    if (hevc) {
      auto &h=cfg.encodeCodecConfig.hevcConfig;
      h.idrPeriod=fps; h.repeatSPSPPS=1; h.pixelBitDepthMinus8=route == 2 ? 2 : 0; h.chromaFormatIDC=1;
      auto &v=h.hevcVUIParameters;
      v.videoSignalTypePresentFlag=v.colourDescriptionPresentFlag=1;
      v.videoFullRangeFlag=0;v.videoFormat=NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED;
      v.colourPrimaries=route == 2 ? NV_ENC_VUI_COLOR_PRIMARIES_BT2020 : NV_ENC_VUI_COLOR_PRIMARIES_BT709;
      v.transferCharacteristics=route == 2 ? NV_ENC_VUI_TRANSFER_CHARACTERISTIC_SMPTE2084 : NV_ENC_VUI_TRANSFER_CHARACTERISTIC_BT709;
      v.colourMatrix=route == 2 ? NV_ENC_VUI_MATRIX_COEFFS_BT2020_NCL : NV_ENC_VUI_MATRIX_COEFFS_BT709;
    }else{
    auto &avc = cfg.encodeCodecConfig.h264Config;
    avc.idrPeriod = fps;
    avc.repeatSPSPPS = 1;
    auto &vui = avc.h264VUIParameters;
    vui.videoSignalTypePresentFlag = vui.colourDescriptionPresentFlag = 1;
    vui.videoFormat = NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED;
    vui.videoFullRangeFlag = 0;
    vui.colourPrimaries = NV_ENC_VUI_COLOR_PRIMARIES_BT709;
    vui.transferCharacteristics = NV_ENC_VUI_TRANSFER_CHARACTERISTIC_BT709;
    vui.colourMatrix = NV_ENC_VUI_MATRIX_COEFFS_BT709;
    }
    auto &rc = cfg.rcParams;
    rc.multiPass = wideFast ? NV_ENC_MULTI_PASS_DISABLED : NV_ENC_TWO_PASS_QUARTER_RESOLUTION;
    rc.enableAQ = 1;
    rc.enableLookahead = look != 0;
    rc.lookaheadDepth = look;
    if (reference) {
      rc.rateControlMode = NV_ENC_PARAMS_RC_CONSTQP;
      rc.constQP = {26, 26, 26};
    } else {
      rc.rateControlMode = NV_ENC_PARAMS_RC_VBR;
      rc.averageBitRate = averageBitrate(width, height, fps);
      rc.maxBitRate = 4 * rc.averageBitRate;
      rc.vbvBufferSize = rc.maxBitRate;
      rc.enableMinQP = 1;
      rc.minQP = {floor, floor, floor};
    }
    check(fn.nvEncInitializeEncoder(session, &init));
    slots.resize(look ? look + 4 : ring);
    for (auto &slot : slots) {
      NV_ENC_CREATE_BITSTREAM_BUFFER out{NV_ENC_CREATE_BITSTREAM_BUFFER_VER};
      check(fn.nvEncCreateBitstreamBuffer(session, &out));
      slot.output = out.bitstreamBuffer;
    }
    printf("encoder nvenc %d %d %u %u\n", floor, look, rc.averageBitRate, rc.maxBitRate);
  }
  // 锁定最早的输出后再归还对应纹理。
  void receive() {
    auto &slot = slots[written % slots.size()];
    NV_ENC_LOCK_BITSTREAM data{NV_ENC_LOCK_BITSTREAM_VER};
    data.outputBitstream = slot.output;
    check(fn.nvEncLockBitstream(session, &data));
    try {
      require(data.outputTimeStamp == written, "timeline");
      packet(data.bitstreamBufferPtr, data.bitstreamSizeInBytes, data.pictureType == NV_ENC_PIC_TYPE_IDR);
    } catch (...) {
      fn.nvEncUnlockBitstream(session, slot.output);
      throw;
    }
    check(fn.nvEncUnlockBitstream(session, slot.output));
    check(fn.nvEncUnmapInputResource(session, slot.input));
    slot.input = nullptr;
  }
  // 每张纹理只注册一次，预看期间由队列持有。
  void submit(ID3D11Texture2D *texture, bool key) override {
    auto &slot = slots[sent % slots.size()];
    require(!slot.input, "slow");
    if (slot.texture.Get() != texture) {
      if (slot.resource) check(fn.nvEncUnregisterResource(session, slot.resource));
      slot.resource = nullptr;
      slot.texture = texture;
      NV_ENC_REGISTER_RESOURCE reg{NV_ENC_REGISTER_RESOURCE_VER};
      reg.resourceType = NV_ENC_INPUT_RESOURCE_TYPE_DIRECTX;
      reg.resourceToRegister = texture;
      reg.width = width;
      reg.height = height;
      reg.bufferFormat = route == 2 ? NV_ENC_BUFFER_FORMAT_YUV420_10BIT : NV_ENC_BUFFER_FORMAT_NV12;
      check(fn.nvEncRegisterResource(session, &reg));
      slot.resource = reg.registeredResource;
    }
    NV_ENC_MAP_INPUT_RESOURCE map{NV_ENC_MAP_INPUT_RESOURCE_VER};
    map.registeredResource = slot.resource;
    check(fn.nvEncMapInputResource(session, &map));
    slot.input = map.mappedResource;
    NV_ENC_PIC_PARAMS pic{NV_ENC_PIC_PARAMS_VER};
    pic.inputBuffer = slot.input;
    pic.bufferFmt = map.mappedBufferFmt;
    pic.inputWidth = width;
    pic.inputHeight = height;
    pic.inputTimeStamp = sent;
    pic.pictureStruct = NV_ENC_PIC_STRUCT_FRAME;
    pic.outputBitstream = slot.output;
    if (key) pic.encodePicFlags = NV_ENC_PIC_FLAG_FORCEIDR;
    auto status = fn.nvEncEncodePicture(session, &pic);
    if (status != NV_ENC_ERR_NEED_MORE_INPUT) check(status);
    ++sent;
    if (status == NV_ENC_SUCCESS && sent - written >= ring) receive();
  }
  // 通知驱动不再输入，排空预看。
  void drain() override {
    NV_ENC_PIC_PARAMS eos{NV_ENC_PIC_PARAMS_VER};
    eos.encodePicFlags = NV_ENC_PIC_FLAG_EOS;
    check(fn.nvEncEncodePicture(session, &eos));
    while (written < sent) receive();
  }
  // 也覆盖初始化中途失败的资源。
  ~NvidiaEncoder() {
    if (!session) return;
    for (auto &slot : slots) {
      if (slot.input) fn.nvEncUnmapInputResource(session, slot.input);
      if (slot.resource) fn.nvEncUnregisterResource(session, slot.resource);
      if (slot.output) fn.nvEncDestroyBitstreamBuffer(session, slot.output);
    }
    fn.nvEncDestroyEncoder(session);
  }
};
