namespace kernels {
#include "vertex.h"
#include "tone.h"
#include "luma.h"
#include "chroma.h"
#include "scene.h"
}
// 助手进程只处理一个会话。0 普通，1 映射，2 保留十位。
int route = 0;
float sdrWhite = 0;
struct ColorPass {
  ComPtr<ID3D11VertexShader> vs;
  ComPtr<ID3D11PixelShader> tone,luma,chroma,scene;
  ComPtr<ID3D11ShaderResourceView> original,mask;
  ComPtr<ID3D11RenderTargetView> bg,y,uv,src;
  std::vector<ComPtr<ID3D11RenderTargetView>> ys,uvs;
  ComPtr<ID3D11Buffer> uniforms;
  ID3D11DeviceContext *ctx{};
  UINT w,h;
  // 仅在颜色路径初始化时创建视图与着色器。
  void init(ID3D11Device *dev,ID3D11DeviceContext *context,ID3D11Texture2D *base,ID3D11Texture2D *canvas,UINT width,UINT height, bool synthetic){
    ctx=context; w=width; h=height;
    OK(dev->CreateVertexShader(kernels::vertex,sizeof(kernels::vertex),nullptr,&vs));
    OK(dev->CreateShaderResourceView(base,nullptr,&original));
    D3D11_BUFFER_DESC desc{16,D3D11_USAGE_DEFAULT,D3D11_BIND_CONSTANT_BUFFER};
    OK(dev->CreateBuffer(&desc,nullptr,&uniforms));
    if(route==2){
      OK(dev->CreateShaderResourceView(canvas,nullptr,&mask));
      OK(dev->CreatePixelShader(kernels::luma,sizeof(kernels::luma),nullptr,&luma));
      OK(dev->CreatePixelShader(kernels::chroma,sizeof(kernels::chroma),nullptr,&chroma));
    }else{
      OK(dev->CreateRenderTargetView(canvas,nullptr,&bg));
      OK(dev->CreatePixelShader(kernels::tone,sizeof(kernels::tone),nullptr,&tone));
    }
    if(synthetic){
      OK(dev->CreateRenderTargetView(base,nullptr,&src));
      OK(dev->CreatePixelShader(kernels::scene,sizeof(kernels::scene),nullptr,&scene));
    }
  }
  // 两个平面共用编码器纹理。
  void bind(ID3D11Device *dev,ID3D11Texture2D *out){
    D3D11_RENDER_TARGET_VIEW_DESC p{DXGI_FORMAT_R16_UNORM,D3D11_RTV_DIMENSION_TEXTURE2D};
    OK(dev->CreateRenderTargetView(out,&p,&y));
    p.Format=DXGI_FORMAT_R16G16_UNORM;
    OK(dev->CreateRenderTargetView(out,&p,&uv));
    ys.push_back(std::move(y));uvs.push_back(std::move(uv));
  }
  // 保持单独视口，释放输入与输出绑定后再交给编码器。
  void draw(ID3D11PixelShader *shader, ID3D11RenderTargetView *target, unsigned step=1){
    D3D11_VIEWPORT vp{0,0,float(w/step),float(h/step),0,1};
    ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
    ctx->RSSetViewports(1,&vp);
    ctx->VSSetShader(vs.Get(),nullptr,0);
    ctx->PSSetShader(shader,nullptr,0);
    ctx->PSSetConstantBuffers(0,1,uniforms.GetAddressOf());
    ID3D11ShaderResourceView *inputs[2]{original.Get(),mask.Get()};
    if(target!=src.Get())ctx->PSSetShaderResources(0,2,inputs);
    ctx->OMSetRenderTargets(1,&target,nullptr);
    ctx->Draw(3,0);
    ctx->OMSetRenderTargets(0,nullptr,nullptr);
    inputs[0]=inputs[1]=nullptr;
    ctx->PSSetShaderResources(0,2,inputs);
  }
  // 映射模式先绘入普通色画布，保留模式单独绘制透明标注。
  void prepare(float frame,bool synthetic){
    float p[4]{sdrWhite,frame,float(w),float(h)};
    ctx->UpdateSubresource(uniforms.Get(),0,nullptr,p,0,0);
    if(synthetic)draw(scene.Get(),src.Get());
    if(route==1)draw(tone.Get(),bg.Get());
  }
};
