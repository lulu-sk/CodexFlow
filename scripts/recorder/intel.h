#pragma once
// 编译头来自 Intel Media SDK 23.2.2，保留原始许可。
#include "sdk/mfxvideo.h"

// 使用驱动自带的 Media SDK 接口，视频内存不跨显卡。
struct IntelEncoder final : NativeEncoder {
  mfxSession session{};
  mfxFrameAllocator allocator{};
  mfxFrameSurface1 surface{};
  std::vector<BYTE> bytes;
  decltype(&MFXVideoENCODE_EncodeFrameAsync) encode{};
  decltype(&MFXVideoCORE_SyncOperation) sync{};
  decltype(&MFXClose) close{};
  // 拒绝软件回退和未完成的同步操作。
  static void check(mfxStatus status, int line = __builtin_LINE()) {
    if (status != MFX_ERR_NONE) {
      fprintf(stderr, "qsv %d %d\n", line, status);
      throw "hardware";
    }
  }
  // 驱动读取转换器提供的单张纹理，子资源编号固定为零。
  static mfxStatus getHandle(mfxHDL, mfxMemId id, mfxHDL *handle) {
    *reinterpret_cast<mfxHDLPair *>(handle) = {id, nullptr};
    return MFX_ERR_NONE;
  }
  // 不允许驱动为输入申请额外的系统内存。
  static mfxStatus allocate(mfxHDL, mfxFrameAllocRequest *, mfxFrameAllocResponse *) { return MFX_ERR_UNSUPPORTED; }
  // 禁止回读显存。
  static mfxStatus lock(mfxHDL, mfxMemId, mfxFrameData *) { return MFX_ERR_UNSUPPORTED; }
  // 纹理由采集端统一回收。
  static mfxStatus release(mfxHDL, mfxFrameAllocResponse *) { return MFX_ERR_NONE; }
  // 初始化并回读实际采用的质量和帧序。
  void open(ID3D11Device *dev, int icq) {
    // 新核显的运行库与已加载的图形驱动同目录，不搜索录制目录。
    wchar_t path[MAX_PATH]{}, system[MAX_PATH]{};
    auto module = GetModuleHandleW(L"igd10iumd64.dll");
    if (module && GetModuleFileNameW(module, path, MAX_PATH) < MAX_PATH && GetSystemDirectoryW(system, MAX_PATH) < MAX_PATH) {
      auto root = std::wstring(system) + L"\\DriverStore\\FileRepository\\";
      if (!_wcsnicmp(path, root.c_str(), root.size())) {
        auto driver = std::filesystem::path(path).parent_path() / L"libmfx64-gen.dll";
        library = LoadLibraryExW(driver.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
      }
    }
    if (!library) library = LoadLibraryExW(L"libmfxhw64.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    require(library, "hardware");
    close = symbol<decltype(close)>("MFXClose");
    encode = symbol<decltype(encode)>("MFXVideoENCODE_EncodeFrameAsync");
    sync = symbol<decltype(sync)>("MFXVideoCORE_SyncOperation");
    mfxVersion version{};
    version.Major = 1;
    version.Minor = 19;
    auto init = symbol<decltype(&MFXInit)>("MFXInit");
    for (int adapter : {MFX_IMPL_HARDWARE, MFX_IMPL_HARDWARE2, MFX_IMPL_HARDWARE3, MFX_IMPL_HARDWARE4}) {
      if (init(adapter | MFX_IMPL_VIA_D3D11, &version, &session) == MFX_ERR_NONE) break;
      if (session) close(session);
      session = nullptr;
    }
    require(session, "hardware");
    check(symbol<decltype(&MFXVideoCORE_SetHandle)>("MFXVideoCORE_SetHandle")(session, MFX_HANDLE_D3D11_DEVICE, dev));
    allocator.Alloc = allocate;
    allocator.Lock = allocator.Unlock = lock;
    allocator.GetHDL = getHandle;
    allocator.Free = release;
    check(symbol<decltype(&MFXVideoCORE_SetFrameAllocator)>("MFXVideoCORE_SetFrameAllocator")(session, &allocator));
    mfxVideoParam params{};
    params.AsyncDepth = 1;
    params.IOPattern = MFX_IOPATTERN_IN_VIDEO_MEMORY;
    auto &m = params.mfx;
    m.CodecId = MFX_CODEC_AVC;
    m.CodecProfile = MFX_PROFILE_AVC_HIGH;
    m.TargetUsage = MFX_TARGETUSAGE_BALANCED;
    m.RateControlMethod = MFX_RATECONTROL_ICQ;
    m.ICQQuality = icq;
    m.GopPicSize = fps;
    m.GopRefDist = 1;
    auto &f = m.FrameInfo;
    f.FourCC = MFX_FOURCC_NV12;
    f.ChromaFormat = MFX_CHROMAFORMAT_YUV420;
    f.PicStruct = MFX_PICSTRUCT_PROGRESSIVE;
    f.Width = (width + 15) & ~15;
    f.Height = (height + 15) & ~15;
    f.CropW = width;
    f.CropH = height;
    f.FrameRateExtN = fps;
    f.FrameRateExtD = 1;
    mfxExtVideoSignalInfo color{{MFX_EXTBUFF_VIDEO_SIGNAL_INFO, sizeof(mfxExtVideoSignalInfo)}, 5, 0, 1, 1, 1, 1};
    mfxExtBuffer *ext = &color.Header;
    params.ExtParam = &ext;
    params.NumExtParam = 1;
    auto status = symbol<decltype(&MFXVideoENCODE_Init)>("MFXVideoENCODE_Init")(session, &params);
    if (status != MFX_WRN_INCOMPATIBLE_VIDEO_PARAM) check(status);
    mfxVideoParam actual{};
    check(symbol<decltype(&MFXVideoENCODE_GetVideoParam)>("MFXVideoENCODE_GetVideoParam")(session, &actual));
    const auto &used = actual.mfx;
    require(used.RateControlMethod == MFX_RATECONTROL_ICQ && used.ICQQuality == icq && used.GopRefDist == 1 &&
            used.GopPicSize == fps && used.FrameInfo.CropW == width && used.FrameInfo.CropH == height, "hardware");
    surface.Info = used.FrameInfo;
    bytes.resize(std::max<size_t>(used.BufferSizeInKB * 1000ULL, size_t(width) * height * 2));
    printf("encoder icq %d\n", icq);
  }
  // 单帧同步后才复用显存，避免重排和积压。
  void submit(ID3D11Texture2D *texture, bool key) override {
    require(!surface.Data.Locked, "slow");
    surface.Data.MemId = texture;
    surface.Data.TimeStamp = written * 90000 / fps;
    mfxBitstream output{};
    output.Data = bytes.data();
    output.MaxLength = DWORD(bytes.size());
    mfxEncodeCtrl ctrl{};
    if (key) ctrl.FrameType = MFX_FRAMETYPE_I | MFX_FRAMETYPE_IDR | MFX_FRAMETYPE_REF;
    mfxSyncPoint done{};
    check(encode(session, &ctrl, &surface, &output, &done));
    check(sync(session, done, 1500));
    require(output.TimeStamp == surface.Data.TimeStamp && uint64_t(output.DataOffset) + output.DataLength <= bytes.size(), "timeline");
    packet(bytes.data() + output.DataOffset, output.DataLength, output.FrameType & MFX_FRAMETYPE_IDR);
  }
  // 先结束会话再卸载系统库。
  ~IntelEncoder() { if (session) close(session); }
};
