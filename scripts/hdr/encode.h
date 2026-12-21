#pragma once
#include <libavif-1.3.0/include/avif/avif.h>
#include <libultrahdr-1.4.0/ultrahdr_api.h>
#include <jxl/encode.h>
#include <filesystem>
#include <memory>

// 编码器只从助手旁的固定目录加载，关联库也不从当前工作目录查找。
struct Codec {
  HMODULE module;
  explicit Codec(const wchar_t *name) {
    wchar_t exe[32768];
    check(GetModuleFileNameW(nullptr, exe, std::size(exe)) > 0);
    const auto path = std::filesystem::path(exe).parent_path() / L"hdr" / name;
    module = LoadLibraryExW(path.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    check(module != nullptr);
  }
  ~Codec() { FreeLibrary(module); }
  // 使用对应版本的公开头文件检查函数签名。
  template<class T> T get(const char *name) {
    auto p = GetProcAddress(module, name);
    check(p != nullptr);
    return reinterpret_cast<T>(p);
  }
};
#define API(name) lib.get<decltype(&name)>(#name)

// 线性 scRGB 转 BT.2020，保留 sRGB 三角形外的颜色到最后一步。
RGB wide(RGB v) {
  return {0.627404f*v.r + 0.329283f*v.g + 0.043313f*v.b,
          0.069097f*v.r + 0.919540f*v.g + 0.011363f*v.b,
          0.016391f*v.r + 0.088013f*v.g + 0.895596f*v.b};
}
using Bytes = std::vector<uint8_t>;
// SDR 底图与编辑器使用同一套映射。Windows 线性 1.0 表示 80 尼特，Ultra HDR 用 203 尼特。
Bytes jpeg(unsigned w, unsigned h, std::vector<Pixel> &pixels, std::vector<uint32_t> &base) {
  Codec lib(L"uhdr.dll");
  std::unique_ptr<uhdr_codec_private_t, decltype(&uhdr_release_encoder)> enc(API(uhdr_create_encoder)(), API(uhdr_release_encoder));
  check(enc != nullptr);
  for (auto &p : pixels) {
    auto rgb = wide(p.rgb());
    p = Pixel::from({std::max(0.f,rgb.r)*80/203, std::max(0.f,rgb.g)*80/203, std::max(0.f,rgb.b)*80/203});
  }
  uhdr_raw_image_t hdr{UHDR_IMG_FMT_64bppRGBAHalfFloat, UHDR_CG_BT_2100, UHDR_CT_LINEAR, UHDR_CR_FULL_RANGE, w,h,{pixels.data()},{w}};
  uhdr_raw_image_t sdr{UHDR_IMG_FMT_32bppRGBA8888, UHDR_CG_BT_709, UHDR_CT_SRGB, UHDR_CR_FULL_RANGE, w,h,{base.data()},{w}};
  check(!API(uhdr_enc_set_raw_image)(enc.get(), &hdr, UHDR_HDR_IMG).error_code);
  check(!API(uhdr_enc_set_raw_image)(enc.get(), &sdr, UHDR_SDR_IMG).error_code);
  check(!API(uhdr_enc_set_quality)(enc.get(), 95, UHDR_BASE_IMG).error_code);
  check(!API(uhdr_enc_set_using_multi_channel_gainmap)(enc.get(), 1).error_code);
  check(!API(uhdr_enc_set_gainmap_scale_factor)(enc.get(), std::min({w,h,2u})).error_code);
  check(!API(uhdr_encode)(enc.get()).error_code);
  auto out = API(uhdr_get_encoded_stream)(enc.get());
  check(out && out->data_sz);
  auto data = static_cast<uint8_t *>(out->data);
  return {data, data + out->data_sz};
}

// 保留原始线性半精度 RGB，包括负值和超过参考白的分量。
Bytes jxl(unsigned w, unsigned h, const std::vector<Pixel> &pixels) {
  Codec lib(L"jxl.dll");
  std::unique_ptr<JxlEncoder, decltype(&JxlEncoderDestroy)> enc(API(JxlEncoderCreate)(nullptr), API(JxlEncoderDestroy));
  check(enc != nullptr);
  JxlBasicInfo info;
  API(JxlEncoderInitBasicInfo)(&info);
  info.xsize=w; info.ysize=h; info.bits_per_sample=16; info.exponent_bits_per_sample=5;
  info.uses_original_profile=JXL_TRUE;
  info.intensity_target=80;
  check(API(JxlEncoderSetBasicInfo)(enc.get(), &info)==JXL_ENC_SUCCESS);
  JxlColorEncoding color;
  API(JxlColorEncodingSetToLinearSRGB)(&color, JXL_FALSE);
  check(API(JxlEncoderSetColorEncoding)(enc.get(), &color)==JXL_ENC_SUCCESS);
  auto frame=API(JxlEncoderFrameSettingsCreate)(enc.get(), nullptr);
  check(frame && API(JxlEncoderSetFrameLossless)(frame, JXL_TRUE)==JXL_ENC_SUCCESS);
  check(API(JxlEncoderFrameSettingsSetOption)(frame,JXL_ENC_FRAME_SETTING_EFFORT,3)==JXL_ENC_SUCCESS);
  JxlPixelFormat format{3,JXL_TYPE_FLOAT16,JXL_NATIVE_ENDIAN,0};
  std::vector<HALF> rgb(pixels.size()*3);
  auto dst=rgb.data();
  for (auto p:pixels) { *dst++=p.r; *dst++=p.g; *dst++=p.b; }
  check(API(JxlEncoderAddImageFrame)(frame,&format,rgb.data(),rgb.size()*sizeof(HALF))==JXL_ENC_SUCCESS);
  API(JxlEncoderCloseInput)(enc.get());
  Bytes result(65536);
  size_t used=0;
  for (;;) {
    auto dst=result.data()+used;
    size_t space=result.size()-used;
    auto status=API(JxlEncoderProcessOutput)(enc.get(), &dst, &space);
    used=result.size()-space;
    if (status==JXL_ENC_SUCCESS) { result.resize(used); return result; }
    check(status==JXL_ENC_NEED_MORE_OUTPUT && result.size()<268435456);
    result.resize(result.size()*2);
  }
}

// ST 2084 量化到 10 位，查表避免逐像素调用幂函数。
uint16_t pq(float value) {
  static const auto table=[] {
    std::array<uint16_t,65536> values{};
    for (int i=0;i<65536;i++) {
      double v=std::pow(std::clamp(double(XMConvertHalfToFloat(HALF(i)))*.008,0.,1.),2610./16384);
      if (std::isfinite(v)) values[i]=uint16_t(std::round(1023*std::pow((3424+2413*32*v)/(4096+2392*32*v),2523./32)));
    }
    return values;
  }();
  return table[XMConvertFloatToHalf(value)];
}
// 4:4:4 避免彩色文字边缘的色度抽样损失。
Bytes avif(unsigned w, unsigned h, const std::vector<Pixel> &pixels) {
  Codec lib(L"avif.dll");
  std::unique_ptr<avifImage, decltype(&avifImageDestroy)> img(API(avifImageCreate)(w,h,10,AVIF_PIXEL_FORMAT_YUV444), API(avifImageDestroy));
  std::unique_ptr<avifEncoder, decltype(&avifEncoderDestroy)> enc(API(avifEncoderCreate)(),API(avifEncoderDestroy));
  check(img && enc);
  img->colorPrimaries=AVIF_COLOR_PRIMARIES_BT2020;
  img->transferCharacteristics=AVIF_TRANSFER_CHARACTERISTICS_PQ;
  img->matrixCoefficients=AVIF_MATRIX_COEFFICIENTS_BT2020_NCL;
  img->yuvRange=AVIF_RANGE_FULL;
  avifRGBImage rgb;
  API(avifRGBImageSetDefaults)(&rgb,img.get());
  rgb.format=AVIF_RGB_FORMAT_RGB;
  std::vector<uint16_t> data(pixels.size()*3);
  auto dst=data.data();
  for (auto &p:pixels) {
    auto v=wide(p.rgb());
    *dst++=pq(v.r); *dst++=pq(v.g); *dst++=pq(v.b);
  }
  rgb.pixels=reinterpret_cast<uint8_t*>(data.data()); rgb.rowBytes=w*6;
  check(API(avifImageRGBToYUV)(img.get(),&rgb)==AVIF_RESULT_OK);
  enc->maxThreads=4; enc->speed=6; enc->quality=95;
  avifRWData out{};
  auto status=API(avifEncoderWrite)(enc.get(),img.get(),&out);
  std::unique_ptr<avifRWData, decltype(&avifRWDataFree)> cleanup(&out, API(avifRWDataFree));
  check(status==AVIF_RESULT_OK && out.size);
  return {out.data, out.data+out.size};
}
#undef API
