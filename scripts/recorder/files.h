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
void remux() {
  require(!std::filesystem::exists(L"converted.mp4"), "folderError");
  ComPtr<IMFSourceReader> reader;
  OK(MFCreateSourceReaderFromURL(L"part.mp4", nullptr, &reader));
  ComPtr<IMFSinkWriter> dest;
  OK(MFCreateSinkWriterFromURL(L"converted.mp4", nullptr, nullptr, &dest));
  DWORD streams[2]{}, count = 0;
  bool video = false, audio = false;
  for (;; count++) {
    ComPtr<IMFMediaType> type;
    HRESULT hr = reader->GetNativeMediaType(count, 0, &type);
    if (hr == MF_E_INVALIDSTREAMNUMBER)
      break;
    OK(hr);
    GUID codec;
    OK(type->GetGUID(MF_MT_SUBTYPE, &codec));
    require(count < 2 && ((codec == MFVideoFormat_H264 && !video) || (codec == MFAudioFormat_AAC && !audio)),
            "fragment");
    video |= codec == MFVideoFormat_H264;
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
  printf("converted %lld %lu\n", end / 10000, count);
}
// 逐轨定位并实际解码，避免仅凭容器总时长判断音频正常。
void verifyTrack(IMFSourceReader *reader, DWORD stream, bool video, int64_t end) {
  ComPtr<IMFMediaType> type;
  OK(MFCreateMediaType(&type));
  OK(type->SetGUID(MF_MT_MAJOR_TYPE, video ? MFMediaType_Video : MFMediaType_Audio));
  OK(type->SetGUID(MF_MT_SUBTYPE, video ? MFVideoFormat_NV12 : MFAudioFormat_PCM));
  OK(reader->SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS, FALSE));
  OK(reader->SetStreamSelection(stream, TRUE));
  OK(reader->SetCurrentMediaType(stream, nullptr, type.Get()));
  for (int i = 0; i < 2; i++) {
    if (i || stream) {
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
      if (frame && (i ? stamp >= end - (video ? 1500000 : 800000) : std::abs(stamp) <= 800000)) {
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
void verify(const wchar_t *file, bool stems) {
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
    verifyTrack(reader.Get(), count, major == MFMediaType_Video, end);
  }
  require(stems ? !videos && count >= 2 && count <= 3 : videos == 1 && count <= 2, "fragment");
}
