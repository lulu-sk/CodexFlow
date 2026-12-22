#pragma once
#include <shellscalingapi.h>
#include <deque>
#include <sstream>
#include <utility>
#pragma comment(lib, "shcore.lib")
// 点击圆环与键帽提示。尺寸、颜色和时间须与剪辑页的 recording-hints.ts 保持一致。
struct Hint {
  int64_t time;
  int x, y;
  std::wstring label;
  int count = 1;
};
constexpr float keyLife = 1400, clickLife = 760;
// 快捷键、滚轮和鼠标按键分开处理。
enum class HintKind { button, wheel, keys };
HintKind hintKind(const std::wstring &label) {
  return label.size() > 1 ? HintKind::keys : label == L"↑" || label == L"↓" ? HintKind::wheel : HintKind::button;
}
// 返回提示已显示的毫秒数。
float hintAge(const Hint &h, int64_t time) { return (time - h.time) / 10000.f; }
// 先快后慢的进度。
float eased(float t) {
  t = 1 - std::clamp(t, 0.f, 1.f);
  return 1 - t * t * t;
}

// 图形资源只创建一次，每帧仅改变位置、比例和透明度。
struct HintArt {
  float scale = 1;
  ComPtr<ID2D1RenderTarget> g;
  ComPtr<ID2D1SolidColorBrush> brush;
  ComPtr<ID2D1LinearGradientBrush> body, face;
  ComPtr<ID2D1StrokeStyle> round;
  ComPtr<ID2D1PathGeometry> half, tip, chevron;
  ComPtr<IDWriteFactory> fonts;
  ComPtr<IDWriteTextFormat> font, badge;

  // 建立纵向渐变，坐标以整排键帽的底边为零点。
  ComPtr<ID2D1LinearGradientBrush> gradient(UINT top, UINT bottom, float from, float to) {
    const D2D1_GRADIENT_STOP stops[] = {{0, D2D1::ColorF(top)}, {1, D2D1::ColorF(bottom)}};
    ComPtr<ID2D1GradientStopCollection> list;
    OK(g->CreateGradientStopCollection(stops, 2, &list));
    ComPtr<ID2D1LinearGradientBrush> result;
    OK(g->CreateLinearGradientBrush(D2D1::LinearGradientBrushProperties({0, from}, {0, to}), list.Get(), &result));
    return result;
  }
  // 建立一段朝右、半径 19 的圆弧。
  ComPtr<ID2D1PathGeometry> arc(ID2D1Factory *factory, float angle) {
    ComPtr<ID2D1PathGeometry> shape;
    ComPtr<ID2D1GeometrySink> sink;
    OK(factory->CreatePathGeometry(&shape));
    OK(shape->Open(&sink));
    const float x = 19 * cosf(angle), y = 19 * sinf(angle);
    sink->BeginFigure({x, -y}, D2D1_FIGURE_BEGIN_HOLLOW);
    sink->AddArc(D2D1::ArcSegment({x, y}, {19, 19}, 0, D2D1_SWEEP_DIRECTION_CLOCKWISE, D2D1_ARC_SIZE_SMALL));
    sink->EndFigure(D2D1_FIGURE_END_OPEN);
    OK(sink->Close());
    return shape;
  }
  // 提示大小跟随所录屏幕的缩放比例。
  void init(ID2D1RenderTarget *target, HMONITOR monitor) {
    UINT dpi = 96, unused;
    if (SUCCEEDED(GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &dpi, &unused))) scale = dpi / 96.f;
    g = target;
    OK(g->CreateSolidColorBrush(D2D1::ColorF(0u), &brush));
    body = gradient(0xffffff, 0xe3e6ec, -54, -6);
    face = gradient(0xeceef3, 0xfdfdfe, -54, -10);
    ComPtr<ID2D1Factory> factory;
    g->GetFactory(&factory);
    OK(factory->CreateStrokeStyle(D2D1::StrokeStyleProperties(D2D1_CAP_STYLE_ROUND, D2D1_CAP_STYLE_ROUND,
                                                              D2D1_CAP_STYLE_ROUND, D2D1_LINE_JOIN_ROUND), nullptr, 0, &round));
    half = arc(factory.Get(), 1.194f);
    tip = arc(factory.Get(), .6f);
    ComPtr<ID2D1GeometrySink> sink;
    OK(factory->CreatePathGeometry(&chevron));
    OK(chevron->Open(&sink));
    sink->BeginFigure({-5, -6}, D2D1_FIGURE_BEGIN_HOLLOW);
    sink->AddLine({0, 0});
    sink->AddLine({-5, 6});
    sink->EndFigure(D2D1_FIGURE_END_OPEN);
    OK(sink->Close());
    OK(DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory), (IUnknown **)fonts.GetAddressOf()));
    auto format = [&](float size, DWRITE_FONT_WEIGHT weight) {
      ComPtr<IDWriteTextFormat> result;
      OK(fonts->CreateTextFormat(L"Segoe UI", nullptr, weight, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL,
                                 size, L"", &result));
      OK(result->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER));
      OK(result->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER));
      return result;
    };
    font = format(20, DWRITE_FONT_WEIGHT_SEMI_BOLD);
    badge = format(13, DWRITE_FONT_WEIGHT_BOLD);
  }
  // 切换纯色画笔。
  ID2D1SolidColorBrush *ink(UINT color, float alpha = 1) {
    brush->SetColor(D2D1::ColorF(color, alpha));
    return brush.Get();
  }
  // 填充圆角矩形。
  void fill(float x, float y, float w, float h, float r, ID2D1Brush *paint) {
    g->FillRoundedRectangle(D2D1::RoundedRect(D2D1::RectF(x, y, x + w, y + h), r, r), paint);
  }
  // 圆环亮起的一侧表示按下的键，滚轮在外侧加箭头。
  void click(const Hint &h, int64_t time) {
    const float age = hintAge(h, time);
    if (age >= clickLife) return;
    const float pop = h.count > 1 ? 1 : 1 + .26f * (1 - eased(age / 170));
    const float alpha = (h.count > 1 ? 1 : std::min(1.f, age / 50)) * std::min(1.f, (clickLife - age) / 260);
    const auto at = D2D1::Matrix3x2F::Scale(scale * pop, scale * pop) * D2D1::Matrix3x2F::Translation(h.x, h.y);
    const auto ring = D2D1::Ellipse({0, 0}, 19, 19);
    g->SetTransform(at);
    g->DrawEllipse(ring, ink(0, .28f * alpha), 5);
    g->DrawEllipse(ring, ink(0xffffff, .85f * alpha), 2);
    const wchar_t label = h.label[0];
    const UINT color = label == L'L' ? 0x3b9cff : label == L'R' ? 0xff9500 : 0x30c864;
    if (label == L'M') g->DrawEllipse(ring, ink(color, alpha), 5.5f);
    else {
      const bool wheel = hintKind(h.label) == HintKind::wheel;
      const auto turned = D2D1::Matrix3x2F::Rotation(label == L'L' ? 180.f : label == L'↑' ? -90.f : label == L'↓' ? 90.f : 0.f) * at;
      g->SetTransform(turned);
      g->DrawGeometry(wheel ? tip.Get() : half.Get(), ink(color, alpha), 5.5f, round.Get());
      for (int i = 0; wheel && i < 2; i++) {
        const float wave = std::clamp(float(sin(time / 10000. / 90 - i * 1.2)), 0.f, 1.f);
        g->SetTransform(D2D1::Matrix3x2F::Translation(30.f + i * 7, 0) * turned);
        g->DrawGeometry(chevron.Get(), ink(color, alpha * (.45f + .55f * wave)), 3, round.Get());
      }
    }
    g->SetTransform(D2D1::Matrix3x2F::Identity());
  }
  // 整排键帽在底部居中，先合成再统一淡出，避免透出内部图层。
  void keys(const Hint &h, int64_t time) {
    struct Key { ComPtr<IDWriteTextLayout> text; float x, w; };
    std::vector<Key> row;
    float total = -8;
    std::wstringstream names(h.label);
    for (std::wstring name; std::getline(names, name, L'+');) {
      auto &key = row.emplace_back();
      OK(fonts->CreateTextLayout(name.c_str(), UINT(name.size()), font.Get(), 1000, 40, &key.text));
      DWRITE_TEXT_METRICS size;
      OK(key.text->GetMetrics(&size));
      key.w = std::max(54.f, size.width + 40);
      OK(key.text->SetMaxWidth(key.w));
      key.x = total + 8;
      total = key.x + key.w;
    }
    const auto canvas = g->GetSize();
    // 画面很矮时同时缩小并贴近上沿，保证键帽和次数完整可见。
    const float age = hintAge(h, time), k = std::min({scale, canvas.width * .9f / total, canvas.height / 72});
    const float base = std::max(canvas.height - 36 * scale, 66 * k);
    const float enter = h.count > 1 ? 1 : eased(age / 150), dy = 4 * sinf(std::min(1.f, age / 220) * 3.14159265f);
    const float alpha = (h.count > 1 ? 1 : std::min(1.f, age / 80)) * std::min(1.f, (keyLife - age) / 240);
    const auto at = D2D1::Matrix3x2F::Scale(k, k) *
                    D2D1::Matrix3x2F::Translation(canvas.width / 2 - total / 2 * k, base + 10 * (1 - enter) * k);
    g->SetTransform(at);
    g->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
    g->PushLayer(D2D1::LayerParameters(D2D1::RectF(-24, -78, total + 24, 24), nullptr, D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
                                       D2D1::IdentityMatrix(), alpha), nullptr);
    for (auto &[text, x, w] : row) {
      for (int i = 7; i > 0; i--)
        fill(x - i, -50.f - i, w + i * 2, 54.f + i * 2, 12.f + i, ink(0, .0084375f * (8 - i)));
      fill(x, -50, w, 50, 12, ink(0xaeb4c0));
      fill(x, -54 + dy, w, 48, 12, body.Get());
      g->DrawRoundedRectangle(D2D1::RoundedRect(D2D1::RectF(x + .5f, -53.5f + dy, x + w - .5f, -6.5f + dy), 11.5f, 11.5f),
                              ink(0x5a6273, .28f), 1);
      fill(x + 5, -51 + dy, w - 10, 39, 9, face.Get());
      g->DrawTextLayout({x, -52.1f + dy}, text.Get(), ink(0x23262d));
    }
    if (h.count > 1) {
      const auto label = L"×" + std::to_wstring(h.count);
      ComPtr<IDWriteTextLayout> text;
      OK(fonts->CreateTextLayout(label.c_str(), UINT(label.size()), badge.Get(), 1000, 22, &text));
      DWRITE_TEXT_METRICS size;
      OK(text->GetMetrics(&size));
      const float w = size.width + 14, grow = 1 + .25f * (1 - eased(age / 180));
      OK(text->SetMaxWidth(w));
      g->SetTransform(D2D1::Matrix3x2F::Scale(grow, grow) * D2D1::Matrix3x2F::Translation(total - 2, -54) * at);
      fill(-w / 2, -11, w, 22, 11, ink(0x3b9cff));
      g->DrawTextLayout({-w / 2, -11.7f}, text.Get(), ink(0xffffff));
    }
    g->PopLayer();
    g->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_DEFAULT);
    g->SetTransform(D2D1::Matrix3x2F::Identity());
  }
  // 每次点击各画一个圆环，滚轮和快捷键只画最新一条。
  void draw(std::deque<Hint> &hints, int64_t time) {
    while (!hints.empty() && hintAge(hints.front(), time) >= keyLife) hints.pop_front();
    bool wheel = false, combo = false;
    for (auto h = hints.rbegin(); h != hints.rend(); ++h) {
      const auto kind = hintKind(h->label);
      if (kind == HintKind::button) click(*h, time);
      else if (kind == HintKind::wheel && !std::exchange(wheel, true)) click(*h, time);
      else if (kind == HintKind::keys && !std::exchange(combo, true)) keys(*h, time);
    }
  }
};
// 同一快捷键或滚轮在消失前再次触发时合并计数，不重放入场动画。
void pushHint(std::deque<Hint> &hints, Hint h) {
  const auto kind = hintKind(h.label);
  auto last = std::find_if(hints.rbegin(), hints.rend(), [&](const Hint &v) { return hintKind(v.label) == kind; });
  if (kind != HintKind::button && last != hints.rend() && last->label == h.label &&
      hintAge(*last, h.time) < (kind == HintKind::keys ? keyLife : clickLife))
    h.count = last->count + 1;
  hints.push_back(std::move(h));
}
