// 单独构建的验收程序，发行助手不包含测试入口。
#define HDR_VERIFY
#include "capture.cpp"
#include <jxl/decode.h>
#include <cstdio>
#include <fstream>
#define FN(name) lib.get<decltype(&name)>(#name)

// 从解码器读回增益图、原始半精度像素和 PQ 色彩标记。
void verify(int format, Bytes &data, int w, int h, const Pixel *expected) {
  if (format==1) {
    Codec lib(L"uhdr.dll");
    check(FN(is_uhdr_image)(data.data(),int(data.size())));
    auto d=FN(uhdr_create_decoder)();
    uhdr_compressed_image_t image{data.data(),data.size(),data.size(),UHDR_CG_UNSPECIFIED,UHDR_CT_UNSPECIFIED,UHDR_CR_UNSPECIFIED};
    check(!FN(uhdr_dec_set_out_img_format)(d,UHDR_IMG_FMT_64bppRGBAHalfFloat).error_code);
    check(!FN(uhdr_dec_set_out_color_transfer)(d,UHDR_CT_LINEAR).error_code);
    check(!FN(uhdr_dec_set_image)(d,&image).error_code && !FN(uhdr_dec_probe)(d).error_code);
    check(FN(uhdr_dec_get_image_width)(d)==w && FN(uhdr_dec_get_image_height)(d)==h && FN(uhdr_dec_get_gainmap_width)(d)>0);
    check(FN(uhdr_dec_get_gainmap_metadata)(d) && !FN(uhdr_decode)(d).error_code);
    // 端到端用例的中心为 640 尼特中性高光，不能只核对格式标记。
    if (!expected) {
      auto raw=FN(uhdr_get_decoded_image)(d);
      check(raw && raw->planes[0]);
      auto c=static_cast<Pixel*>(raw->planes[0])[(h/2)*raw->stride[0]+w/2].rgb();
      for(auto v:{c.r,c.g,c.b}) check(std::abs(v*203-640)<32);
    }
    FN(uhdr_release_decoder)(d);
  } else if (format==2) {
    Codec lib(L"jxl.dll");
    auto d=FN(JxlDecoderCreate)(nullptr);
    check(FN(JxlDecoderSubscribeEvents)(d,JXL_DEC_BASIC_INFO|JXL_DEC_FULL_IMAGE)==JXL_DEC_SUCCESS);
    check(FN(JxlDecoderSetInput)(d,data.data(),data.size())==JXL_DEC_SUCCESS);
    FN(JxlDecoderCloseInput)(d);
    check(FN(JxlDecoderProcessInput)(d)==JXL_DEC_BASIC_INFO);
    JxlBasicInfo info{};
    check(FN(JxlDecoderGetBasicInfo)(d,&info)==JXL_DEC_SUCCESS && info.xsize==w && info.ysize==h && info.bits_per_sample==16 && info.exponent_bits_per_sample==5);
    check(FN(JxlDecoderProcessInput)(d)==JXL_DEC_NEED_IMAGE_OUT_BUFFER);
    std::vector<Pixel> got(w*h);
    JxlPixelFormat fmt{4,JXL_TYPE_FLOAT16,JXL_NATIVE_ENDIAN,0};
    check(FN(JxlDecoderSetImageOutBuffer)(d,&fmt,got.data(),got.size()*sizeof(Pixel))==JXL_DEC_SUCCESS);
    check(FN(JxlDecoderProcessInput)(d)==JXL_DEC_FULL_IMAGE);
    if (expected) check(!memcmp(got.data(),expected,got.size()*sizeof(Pixel)));
    else check(got[(h/2)*w+w/2].rgb().r==8.f);
    FN(JxlDecoderDestroy)(d);
  } else {
    Codec lib(L"avif.dll");
    auto d=FN(avifDecoderCreate)();
    auto image=FN(avifImageCreateEmpty)();
    check(FN(avifDecoderReadMemory)(d,image,data.data(),data.size())==AVIF_RESULT_OK);
    check(image->width==w && image->height==h && image->depth==10 && image->transferCharacteristics==16 &&
          image->colorPrimaries==9 && image->matrixCoefficients==9 && image->yuvFormat==AVIF_PIXEL_FORMAT_YUV444);
    if (!expected) {
      auto row=reinterpret_cast<const uint16_t*>(image->yuvPlanes[0]+(h/2)*image->yuvRowBytes[0]);
      check(std::abs(int(row[w/2])-int(pq(8.f)))<5);
    }
    FN(avifImageDestroy)(image); FN(avifDecoderDestroy)(d);
  }
}
// 对照 DXGI 输出色彩空间，同时验证真实 WGC 单帧捕获，不打印屏幕内容、不写原图。
void probe() {
  com_ptr<IDXGIFactory1> factory;
  check_hresult(CreateDXGIFactory1(IID_PPV_ARGS(factory.put())));
  printf("DisplayConfig HDR=%d\n",HasHDR());
  for(UINT i=0;;i++) {
    com_ptr<IDXGIAdapter1> adapter;
    if(FAILED(factory->EnumAdapters1(i,adapter.put()))) break;
    for(UINT j=0;;j++) {
      com_ptr<IDXGIOutput> output;
      if(FAILED(adapter->EnumOutputs(j,output.put()))) break;
      DXGI_OUTPUT_DESC1 d{};
      check_hresult(output.as<IDXGIOutput6>()->GetDesc1(&d));
      if(!d.AttachedToDesktop) continue;
      auto r=d.DesktopCoordinates;
      int w=r.right-r.left,h=r.bottom-r.top;
      auto white=whiteLevel(d.DeviceName);
      printf("DXGI %dx%d PQ=%d white=%.1f\n",w,h,d.ColorSpace==DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020,white*80);
      auto pixels=freeze(d.Monitor,w,h);
      check(pixels.size()==size_t(w)*h);
      printf("WGC FP16 frame OK\n");
    }
  }
}
// 测试用例不触碰真实桌面，覆盖负分量、暗场、孤立高光和奇数尺寸。
int main(int argc,char **argv) try {
  setbuf(stdout,nullptr);
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (argc==2 && !strcmp(argv[1],"probe")) { probe(); return 0; }
  if (argc==5) {
    std::ifstream input(argv[1],std::ios::binary);
    Bytes bytes((std::istreambuf_iterator<char>(input)),{});
    check(!bytes.empty());
    verify(atoi(argv[2]),bytes,atoi(argv[3]),atoi(argv[4]),nullptr);
    return 0;
  }
  int w=319,h=181;
  screens.push_back({0,0,w,h,0,2,std::vector<Pixel>(w*h,Pixel::from({2,2,2}))});
  auto &s=screens[0];
  const uint8_t *out=nullptr;
  check(s.preview({2,2,2})==0xffffff);
  s.compress=true;
  for(int tone=0;tone<3;tone++) {
    s.tone=tone;
    unsigned last=0;
    for(int i=0;i<=4096;i++) {
      float v=i/128.f;
      auto next=s.preview({v,v,v});
      check(next>=last); last=next;
    }
    check(last>=0xfafafa);
  }
  s.tone=0;
  s.pixels[0]=Pixel::from({8,8,8});
  check(ExportHDR(0,0,w,h,0,nullptr,&out)==1 && ExportHDR(1,0,w,h,1,nullptr,&out)==0);
  for(int y=0;y<h;y++) for(int x=w/2;x<w;x++) s.pixels[y*w+x]=Pixel::from({x/32.f,y/64.f,-.15f});
  check(ExportHDR(0,0,w,h,0,nullptr,&out)==2 && ExportHDR(0,0,120,h,0,nullptr,&out)==1);
  for(int id=1;id<=3;id++) {
    int size=ExportHDR(0,0,w,h,id,nullptr,&out);
    printf("encode %d: %d bytes\n",id,size);
    check(size>0);
    verify(id,encoded,w,h,s.pixels.data());
    printf("decode %d OK\n",id);
    ReleaseHDR();
  }
  Bytes layer(w*h*4);
  layer[0]=layer[3]=255;
  check(ExportHDR(0,0,w,h,2,layer.data(),&out)>0);
  s.pixels[0]=Pixel::from({2,0,0});
  verify(2,encoded,w,h,s.pixels.data());
  puts("annotation OK");
  return 0;
} catch (...) { puts("verification failed"); return 1; }
