#include <windows.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <d3d11.h>
#include <dxgi1_6.h>
#include <DirectXPackedVector.h>
#include <algorithm>
#include <array>
#include <vector>
#include <cmath>
#include <future>
using namespace DirectX::PackedVector;
using namespace winrt::Windows::Graphics::Capture;
using winrt::check_hresult;
using winrt::com_ptr;

// 所有异常止于本机接口，不跨越托管边界。
#ifdef HDR_VERIFY
#include <source_location>
void check(bool ok, std::source_location at=std::source_location::current()) {
  if (!ok) { printf("%s:%u error=%lu\n",at.file_name(),at.line(),GetLastError()); throw "hdr"; }
}
#else
void check(bool ok) { if (!ok) throw "hdr"; }
#endif
struct RGB { float r,g,b; };
struct Pixel {
  HALF r,g,b,a;
  // WGC 的 scRGB 为线性半精度。
  RGB rgb() const { return {channel(r),channel(g),channel(b)}; }
  // 非有限值不能用作查表下标，正常半精度位型不变。
  static float channel(HALF v) { return (v&0x7c00)==0x7c00 ? 0.f : XMConvertHalfToFloat(v); }
  // 桌面没有透明通道。
  static Pixel from(RGB c) { return {XMConvertFloatToHalf(c.r),XMConvertFloatToHalf(c.g),XMConvertFloatToHalf(c.b),0x3c00}; }
};
#include "encode.h"

// 以当前活动路径的设备名匹配屏幕，不能把支持 HDR 当作已开启 HDR。
float whiteLevel(const wchar_t *name) {
#ifdef HDR_FIXTURE
  return 2.f;
#endif
  UINT32 count=0, modes=0;
  if (GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS,&count,&modes)) return 0;
  std::vector<DISPLAYCONFIG_PATH_INFO> paths(count);
  std::vector<DISPLAYCONFIG_MODE_INFO> info(modes);
  if (QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS,&count,paths.data(),&modes,info.data(),nullptr)) return 0;
  for (UINT32 i=0;i<count;i++) {
    auto &src=paths[i].sourceInfo;
    auto &dst=paths[i].targetInfo;
    DISPLAYCONFIG_SOURCE_DEVICE_NAME device{{DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,sizeof(device),src.adapterId,src.id}};
    if (DisplayConfigGetDeviceInfo(&device.header) || (name && _wcsicmp(device.viewGdiDeviceName,name))) continue;
    DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO_2 state{{DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO_2,sizeof(state),dst.adapterId,dst.id}};
    if (!DisplayConfigGetDeviceInfo(&state.header)) {
      if (state.activeColorMode!=DISPLAYCONFIG_ADVANCED_COLOR_MODE_HDR) continue;
    } else {
      DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO legacy{{DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO,sizeof(legacy),dst.adapterId,dst.id}};
      if (DisplayConfigGetDeviceInfo(&legacy.header) || !legacy.advancedColorEnabled || legacy.wideColorEnforced) continue;
    }
    DISPLAYCONFIG_SDR_WHITE_LEVEL white{{DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL,sizeof(white),dst.adapterId,dst.id}};
    if (!DisplayConfigGetDeviceInfo(&white.header) && white.SDRWhiteLevel>=1000 && white.SDRWhiteLevel<=10000)
      return white.SDRWhiteLevel/1000.f;
    return 1.f;
  }
  return 0;
}
#define EXPORT extern "C" __declspec(dllexport)
// 设置页面只查询状态，不初始化显卡或读取画面。
EXPORT int HasHDR() try { return whiteLevel(nullptr)>0; } catch (...) { return 0; }

// 单帧读回，所有 WGC 和显卡对象在开始编辑前释放。
std::vector<Pixel> freeze(HMONITOR monitor,int w,int h) {
#ifdef HDR_FIXTURE
  std::vector<Pixel> fixture(w*h,Pixel::from({2,2,2}));
  for (int j=0;j<h;j++) std::fill_n(fixture.begin()+j*w+w/3,w/3,Pixel::from({8,8,8}));
  return fixture;
#endif
  winrt::init_apartment(winrt::apartment_type::multi_threaded);
  // 最后一个单元退出后缓存的激活工厂会失效，下一块屏幕不得复用。
  struct Apartment { ~Apartment(){winrt::clear_factory_cache(); winrt::uninit_apartment();} } apartment;
  auto factory=winrt::get_activation_factory<GraphicsCaptureItem,IGraphicsCaptureItemInterop>();
  GraphicsCaptureItem item{nullptr};
  check_hresult(factory->CreateForMonitor(monitor,winrt::guid_of<GraphicsCaptureItem>(),winrt::put_abi(item)));
  check(item.Size().Width==w && item.Size().Height==h);
  com_ptr<ID3D11Device> device;
  com_ptr<ID3D11DeviceContext> ctx;
  check_hresult(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,nullptr,0,
    D3D11_SDK_VERSION,device.put(),nullptr,ctx.put()));
  winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice interop{nullptr};
  check_hresult(CreateDirect3D11DeviceFromDXGIDevice(device.as<IDXGIDevice>().get(),reinterpret_cast<IInspectable**>(winrt::put_abi(interop))));
  auto pool=Direct3D11CaptureFramePool::CreateFreeThreaded(interop,winrt::Windows::Graphics::DirectX::DirectXPixelFormat::R16G16B16A16Float,1,item.Size());
  auto session=pool.CreateCaptureSession(item);
  session.IsCursorCaptureEnabled(false);
  session.StartCapture();
  const auto deadline=GetTickCount64()+1200;
  Direct3D11CaptureFrame frame{nullptr};
  while (!(frame=pool.TryGetNextFrame())) { check(GetTickCount64()<deadline); Sleep(2); }
  check(frame.ContentSize().Width==w && frame.ContentSize().Height==h);
  com_ptr<ID3D11Texture2D> src,stage;
  check_hresult(frame.Surface().as<Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>()->GetInterface(IID_PPV_ARGS(src.put())));
  D3D11_TEXTURE2D_DESC desc{};
  src->GetDesc(&desc);
  check(desc.Width==w && desc.Height==h && desc.Format==DXGI_FORMAT_R16G16B16A16_FLOAT);
  desc.BindFlags=desc.MiscFlags=0; desc.Usage=D3D11_USAGE_STAGING; desc.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
  check_hresult(device->CreateTexture2D(&desc,nullptr,stage.put()));
  ctx->CopyResource(stage.get(),src.get());
  frame.Close(); session.Close(); pool.Close();
  std::vector<Pixel> pixels(size_t(w)*h);
  D3D11_MAPPED_SUBRESOURCE map{};
  check_hresult(ctx->Map(stage.get(),0,D3D11_MAP_READ,0,&map));
  for (int y=0;y<h;y++) memcpy(&pixels[y*w],static_cast<BYTE*>(map.pData)+size_t(y)*map.RowPitch,w*sizeof(Pixel));
  ctx->Unmap(stage.get(),0);
  return pixels;
}

// 统一用线性光混合标注，最后才做 sRGB 编码。
float linear(int v) {
  const float x=v/255.f;
  return x<=.04045f ? x/12.92f : std::pow((x+.055f)/1.055f,2.4f);
}
// 亮度表覆盖暗部及高光压缩后的全范围。
unsigned srgb(float value) {
  static const auto lut=[] {
    std::array<uint8_t,16385> table{};
    for (int i=0;i<=16384;i++) {
      double x=i/16384.;
      table[i]=uint8_t(std::round(255*(x<=.0031308 ? 12.92*x : 1.055*std::pow(x,1/2.4)-.055)));
    }
    return table;
  }();
  return lut[unsigned(std::clamp(value,0.f,1.f)*16384+.5f)];
}
struct Screen {
  int x,y,w,h,tone;
  float white;
  std::vector<Pixel> pixels;
  bool compress=false;
  // 带容差的参考白判断，兼顾高饱和的广色域像素。
  bool bright(RGB c) const {
    return std::max({c.r,c.g,c.b})>white+5.f/80 || std::min({c.r,c.g,c.b})<-.04f*white;
  }
  // 全屏和选区采用同一映射，普通桌面保持系统参考白，影音模式提前压缩高光。
  uint32_t preview(RGB c) const {
    float peak=std::max({c.r,c.g,c.b})/white;
    float k=tone==2 ? .52f : tone==1 ? .94f : .78f;
    float scale=1/white;
    if (peak>k && (tone!=0 || compress))
      scale*=(k+(1-k)*(peak-k)/(peak-k+1-k))/peak;
    return (srgb(c.r*scale)<<16)|(srgb(c.g*scale)<<8)|srgb(c.b*scale);
  }
  // 一帧内的任意选区可反复查询，不把完整亮度图复制到网页。
  bool contains(int a,int b,int width,int height) const {
    return a>=x && b>=y && width>0 && height>0 && int64_t(a)+width<=x+w && int64_t(b)+height<=y+h;
  }
};
static std::vector<Screen> screens;
static std::vector<std::future<Screen>> pending;
// 各屏并发启动捕获，同期由托管助手读回 GDI 底图。
EXPORT int BeginHDR(const wchar_t *name,int left,int top,int w,int h,int x,int y,int stride,int height,int tone) try {
  float white=whiteLevel(name);
  if (!white) return 0;
  check(w>0 && h>0 && x>=0 && y>=0 && x+w<=stride && y+h<=height && int64_t(stride)*height<=32000000);
  auto monitor=MonitorFromPoint({left,top},MONITOR_DEFAULTTONULL);
  check(monitor);
  pending.emplace_back(std::async(std::launch::async,[=]{
    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    Screen s{x,y,w,h,tone,white,freeze(monitor,w,h)};
    // 整帧使用同一条单调曲线，避免略高于白色的像素反而更暗。
    s.compress=std::any_of(s.pixels.begin(),s.pixels.end(),[&](Pixel p){return s.bright(p.rgb());});
    return s;
  }));
  return int(pending.size());
} catch (...) { return -1; }

// 底图就绪后才写入，失败时保留同次 GDI 画面。
EXPORT int MapHDR(int token,int stride,uint32_t *dst) try {
  auto s=pending.at(token-1).get();
  for (int j=0;j<s.h;j++) for (int i=0;i<s.w;i++) dst[(s.y+j)*stride+s.x+i]=s.preview(s.pixels[j*s.w+i].rgb());
  screens.push_back(std::move(s));
  return 1;
} catch (...) { return -1; }

// 只解码标注层，透明区域不改变原始像素。隐私遮挡不走此路径。
Pixel blend(Pixel p,const uint8_t *rgba,float white) {
  if (!rgba || !rgba[3]) return p;
  float a=rgba[3]/255.f;
  RGB c=p.rgb();
  return Pixel::from({c.r*(1-a)+white*a*linear(rgba[0]),c.g*(1-a)+white*a*linear(rgba[1]),c.b*(1-a)+white*a*linear(rgba[2])});
}
static Bytes encoded;
// 格式 0 仅查询，1/2/3 分别编码 Ultra HDR、JPEG XL 和 AVIF。
EXPORT int ExportHDR(int x,int y,int w,int h,int format,const uint8_t *overlay,const uint8_t **out) try {
  for (auto &s:screens) if (s.contains(x,y,w,h)) {
    const int at=(y-s.y)*s.w+x-s.x;
    if (!format) {
      int count=0, threshold=std::max(1,(w*h+9999)/10000);
      for (int j=0;j<h;j++) for (int i=0;i<w;i++)
        if (s.bright(s.pixels[at+j*s.w+i].rgb()) && ++count>=threshold) return 2;
      return 1;
    }
    std::vector<Pixel> crop(w*h);
    std::vector<uint32_t> base(format==1 ? w*h : 0);
    for (int j=0;j<h;j++) for (int i=0;i<w;i++) {
      int idx=j*w+i;
      auto p=blend(s.pixels[at+j*s.w+i],overlay ? overlay+idx*4 : nullptr,s.white);
      crop[idx]=p;
      if (format==1) {
        auto v=s.preview(p.rgb());
        base[idx]=0xff000000|((v&255)<<16)|(v&0xff00)|(v>>16);
      }
    }
    check(format>=1 && format<=3);
    encoded=format==1 ? jpeg(w,h,crop,base) : format==2 ? jxl(w,h,crop) : avif(w,h,crop);
    *out=encoded.data();
    return int(encoded.size());
  }
  return 0;
} catch (...) { return -1; }
// 写完管道即释放压缩结果，用户仍可重试保存。
EXPORT void ReleaseHDR() { Bytes().swap(encoded); }
