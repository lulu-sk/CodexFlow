#pragma once
#include <aclapi.h>
#pragma comment(lib, "advapi32.lib")
// 在写入任何私有资料前检查固定盘和文件系统，并去除目录继承权限。
void protect() {
  wchar_t volume[MAX_PATH], format[MAX_PATH];
  auto cwd = std::filesystem::current_path();
  require(cwd.parent_path().filename() == L".CodexFlow" && cwd.filename().wstring().size() == 36 &&
              std::filesystem::is_empty(cwd),
          "folderError");
  require(GetVolumePathNameW(cwd.c_str(), volume, MAX_PATH) && GetDriveTypeW(volume) == DRIVE_FIXED &&
              GetVolumeInformationW(volume, nullptr, 0, nullptr, nullptr, nullptr, format, MAX_PATH) &&
              (!_wcsicmp(format, L"NTFS") || !_wcsicmp(format, L"ReFS")),
          "folderError");
  HANDLE raw;
  require(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw), "folderError");
  winrt::handle token{raw};
  DWORD bytes;
  GetTokenInformation(raw, TokenUser, nullptr, 0, &bytes);
  std::vector<BYTE> info(bytes);
  require(GetTokenInformation(raw, TokenUser, info.data(), bytes, &bytes), "folderError");
  EXPLICIT_ACCESS access{};
  access.grfAccessPermissions = FILE_ALL_ACCESS;
  access.grfAccessMode = SET_ACCESS;
  access.grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
  BuildTrusteeWithSid(&access.Trustee, ((TOKEN_USER *)info.data())->User.Sid);
  PACL acl;
  require(!SetEntriesInAcl(1, &access, nullptr, &acl), "folderError");
  auto result = SetNamedSecurityInfoW(const_cast<LPWSTR>(cwd.c_str()), SE_FILE_OBJECT,
                                      DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, nullptr,
                                      nullptr, acl, nullptr);
  LocalFree(acl);
  require(!result, "folderError");
}
// 快速索引无法识别时，仅将系统能读取的原始压缩包另存，不触碰源分片。
void remux(int fps, bool recovery) {
  const auto target = recovery ? L"retry.mp4" : L"converted.mp4";
  require(!std::filesystem::exists(target), "folderError");
  ComPtr<IMFSourceReader> reader;
  OK(MFCreateSourceReaderFromURL(L"part.mp4", nullptr, &reader));
  ComPtr<IMFSinkWriter> dest;
  OK(MFCreateSinkWriterFromURL(target, nullptr, nullptr, &dest));
  DWORD streams[2]{}, count = 0;
  DWORD picture = 0;
  int64_t frames = 0;
  bool video = false, audio = false;
  for (;; count++) {
    ComPtr<IMFMediaType> type;
    HRESULT hr = reader->GetNativeMediaType(count, 0, &type);
    if (hr == MF_E_INVALIDSTREAMNUMBER)
      break;
    OK(hr);
    GUID codec;
    OK(type->GetGUID(MF_MT_SUBTYPE, &codec));
    require(count < 2 && (((codec == MFVideoFormat_H264 || codec == MFVideoFormat_HEVC) && !video) || (codec == MFAudioFormat_AAC && !audio)),
            "fragment");
    if (codec != MFAudioFormat_AAC) picture = count;
    video |= (codec == MFVideoFormat_H264 || codec == MFVideoFormat_HEVC);
    audio |= codec == MFAudioFormat_AAC;
    OK(reader->SetStreamSelection(count, TRUE));
    OK(reader->SetCurrentMediaType(count, nullptr, type.Get()));
    OK(dest->AddStream(type.Get(), &streams[count]));
    OK(dest->SetInputMediaType(streams[count], type.Get(), nullptr));
  }
  require(video, "fragment");
  OK(dest->BeginWriting());
  int64_t end = 0, report = 0, next[2]{};
  DWORD ended = 0;
  while (ended != (1u << count) - 1) {
    DWORD stream, flags;
    int64_t at, duration;
    ComPtr<IMFSample> sample;
    OK(reader->ReadSample(MF_SOURCE_READER_ANY_STREAM, 0, &stream, &flags, &at, &sample));
    require(stream < count && !(flags & ~MF_SOURCE_READERF_ENDOFSTREAM), "fragment");
    if (sample) {
      OK(sample->GetSampleDuration(&duration));
      // 不把乱序、缺口或异常短轨经兼容另存重新当作完整片。
      require(at >= 0 && duration > 0 && std::abs(at - next[stream]) <= 1000, "fragment");
      if (stream == picture) {
        ++frames;
        if (fps) {
          // 系统在分片边界会舍入时间戳，允许 0.1 毫秒误差，再按原帧率对齐。
          const auto start = (frames - 1) * 10000000 / fps, stop = frames * 10000000 / fps;
          require(std::abs(at - start) <= 1000 && std::abs(at + duration - stop) <= 1000 &&
                  std::abs(duration - (stop - start)) <= 2, "timeline");
          OK(sample->SetSampleTime(start));
          OK(sample->SetSampleDuration(stop - start));
        }
      }
      next[stream] = at + duration;
      OK(dest->WriteSample(streams[stream], sample.Get()));
      end = std::max(end, at + duration);
      if (end - report >= 10000000) {
        printf("progress %lld\n", end / 10000);
        report = end;
      }
    }
    if (flags & MF_SOURCE_READERF_ENDOFSTREAM) {
      ended |= 1u << stream;
      OK(reader->SetStreamSelection(stream, FALSE));
    }
  }
  for (DWORD i = 0; i < count; i++)
    require(next[i] && end - next[i] <= 800000, "fragment");
  OK(dest->Finalize());
  printf("converted %lld %lu %lld\n", end / 10000, count, frames);
}
// 仅试写时读取色卡中心，检查十位亮度及高光分离；实录不读回像素。
void verifyHighlights(IMFSample *frame, IMFSourceReader *reader, DWORD stream, int probe) {
  const bool hdr = probe == 2;
  ComPtr<IMFMediaType> type;
  OK(reader->GetCurrentMediaType(stream, &type));
  UINT32 width, height;
  OK(MFGetAttributeSize(type.Get(), MF_MT_FRAME_SIZE, &width, &height));
  ComPtr<IMFMediaBuffer> buffer;
  OK(frame->ConvertToContiguousBuffer(&buffer));
  BYTE *raw;
  DWORD size;
  OK(buffer->Lock(&raw, nullptr, &size));
  const UINT bytes = width * (hdr ? 2 : 1);
  const UINT stride = MFGetAttributeUINT32(type.Get(), MF_MT_DEFAULT_STRIDE, bytes);
  bool valid = stride >= bytes && uint64_t(stride) * height <= size;
  if (valid && probe == 1) {
    // 映射后的灰阶应保持顺序，黑色和峰值在视频范围内。
    auto row = raw + stride * (height / 14);
    int black = row[width / 20], grey = row[width / 4], peak = row[width * 95 / 100];
    valid = abs(black - 16) < 12 && grey > black + 50 && grey < peak && abs(peak - 235) < 16;
    printf("mapped %d %d %d\n", black, grey, peak);
  } else if (valid && hdr) {
    auto row = reinterpret_cast<const WORD *>(raw + stride * (height / 14));
    int white = row[width * 45 / 100] >> 6, high = row[width * 85 / 100] >> 6, peak = row[width * 95 / 100] >> 6;
    valid = abs(white - 573) < 15 && abs(high - 723) < 15 && abs(peak - 740) < 15 && peak > high + 5;
    printf("highlights %d %d %d\n", white, high, peak);
  }
  if (valid) {
    // 红色应有高 V，蓝色应有高 U，绿色两个分量都低。
    const auto offset = uint64_t(stride) * (height + height * 16 / 100);
    valid = offset + bytes <= size;
    if (valid) {
      auto uv = raw + offset;
      auto r = width / 6 & ~1u, g = width / 2 & ~1u, b = width * 5 / 6 & ~1u;
      if (hdr) {
        const auto color = reinterpret_cast<const WORD *>(uv);
        valid = (color[r+1] >> 6) > 550 && (color[g] >> 6) < 490 && (color[g+1] >> 6) < 490 && (color[b] >> 6) > 550;
      } else valid = uv[r+1] > 170 && uv[r] < 135 && uv[g] < 100 && uv[g+1] < 100 && uv[b] > 170 && uv[b+1] < 145;
    }
  }
  OK(buffer->Unlock());
  require(valid, "hdr");
}
// 只给音频保留封包边缘误差。视频以实际帧起点校验，不能用相邻帧代替。
bool matchesEdge(bool tail, bool video, int64_t stamp, int64_t end, int64_t last) {
  if (!tail) return std::abs(stamp) <= (video ? 1000 : 800000);
  if (video && last >= 0) return std::abs(stamp - last) <= 1000;
  return stamp >= end - (video ? 1500000 : 800000);
}
// 逐轨定位并实际解码，避免仅凭容器总时长判断音频正常。
void verifyTrack(IMFSourceReader *reader, DWORD stream, bool video, int64_t end, const wchar_t *file, int probe, int64_t last) {
  ComPtr<IMFMediaType> type;
  OK(MFCreateMediaType(&type));
  OK(type->SetGUID(MF_MT_MAJOR_TYPE, video ? MFMediaType_Video : MFMediaType_Audio));
  GUID subtype{};
  if(video){ComPtr<IMFMediaType> track;OK(reader->GetNativeMediaType(stream,0,&track));OK(track->GetGUID(MF_MT_SUBTYPE,&subtype));}
  OK(type->SetGUID(MF_MT_SUBTYPE, video ? (subtype==MFVideoFormat_HEVC && probe!=3 ? MFVideoFormat_P010 : MFVideoFormat_NV12) : MFAudioFormat_PCM));
  OK(reader->SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS, FALSE));
  OK(reader->SetStreamSelection(stream, TRUE));
  // HEVC 标准色是八位，部分解码器只接受 NV12。十位验色仍严格要求 P010。
  auto format = reader->SetCurrentMediaType(stream, nullptr, type.Get());
  if (FAILED(format) && subtype == MFVideoFormat_HEVC && !probe) {
    OK(type->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12));
    format = reader->SetCurrentMediaType(stream, nullptr, type.Get());
  }
  OK(format);
  ComPtr<IMFSourceReader> tail;
  for (int i = 0; i < 2; i++) {
    if(i&&video){
      OK(MFCreateSourceReaderFromURL(file,nullptr,&tail));
      reader=tail.Get();
      OK(reader->SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS,FALSE));
      OK(reader->SetStreamSelection(stream,TRUE));
      OK(reader->SetCurrentMediaType(stream,nullptr,type.Get()));
    }
    if (i) {
      PROPVARIANT at{};
      at.vt = VT_I8;
      at.hVal.QuadPart = i ? std::max<int64_t>(0, end - 1500000) : 0;
      OK(reader->SetCurrentPosition(GUID_NULL, at));
    }
    int64_t stamp = 0;
    bool valid = false;
    for (int n = 0; n < 600; n++) {
      DWORD flags;
      ComPtr<IMFSample> frame;
      OK(reader->ReadSample(stream, 0, nullptr, &flags, &stamp, &frame));
      if (frame && matchesEdge(i != 0, video, stamp, end, last)) {
        if (!i && video && probe) {
          require(subtype == (probe == 2 ? MFVideoFormat_HEVC : MFVideoFormat_H264) || (probe == 3 && subtype == MFVideoFormat_HEVC), "hdr");
          verifyHighlights(frame.Get(), reader, stream, probe);
        }
        valid = true;
        break;
      }
      if (flags & MF_SOURCE_READERF_ENDOFSTREAM)
        break;
    }
    require(valid, "fragment");
  }
}
// 主片必须有视频，独立分轨只能包含音频。
void verify(const wchar_t *file, bool stems, int probe, int64_t last) {
  ComPtr<IMFSourceReader> reader;
  OK(MFCreateSourceReaderFromURL(file, nullptr, &reader));
  PROPVARIANT length{};
  OK(reader->GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE, MF_PD_DURATION, &length));
  int64_t end = length.uhVal.QuadPart;
  PropVariantClear(&length);
  require(end > 0, "empty");
  DWORD count = 0, videos = 0;
  for (;; count++) {
    ComPtr<IMFMediaType> type;
    HRESULT hr = reader->GetNativeMediaType(count, 0, &type);
    if (hr == MF_E_INVALIDSTREAMNUMBER) break;
    OK(hr);
    GUID major;
    OK(type->GetMajorType(&major));
    require(major == MFMediaType_Video || major == MFMediaType_Audio, "fragment");
    videos += major == MFMediaType_Video;
    ComPtr<IMFSourceReader> separate;
    if(count) { OK(MFCreateSourceReaderFromURL(file,nullptr,&separate)); }
    verifyTrack(count?separate.Get():reader.Get(), count, major == MFMediaType_Video, end, file, probe, last);
  }
  require(stems ? !videos && count >= 2 && count <= 3 : videos == 1 && count <= 2, "fragment");
}
