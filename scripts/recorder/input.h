#pragma once
#include <imm.h>
#pragma comment(lib, "imm32.lib")
// 仅为显式启用的类别注册原始输入。
void subscribe(HWND window, bool clicks, bool keys) {
  RAWINPUTDEVICE devices[] = {{1, 2, DWORD(clicks ? RIDEV_INPUTSINK : RIDEV_REMOVE), clicks ? window : nullptr},
                              {1, 6, DWORD(keys ? RIDEV_INPUTSINK : RIDEV_REMOVE), keys ? window : nullptr}};
  require(RegisterRawInputDevices(devices, 2, sizeof(RAWINPUTDEVICE)), "input");
}
struct Hint {
  int64_t time;
  int x, y;
  std::wstring label;
};
// 普通字符、输入法、浮条、区域外操作和不确定的焦点均不产生事件。
void messages(std::deque<Hint> &hints, RECT area, const std::vector<CapturePart> &parts, HWND bar, int64_t time, bool editable, bool clicks, bool keys) {
  MSG msg;
  while (PeekMessage(&msg, nullptr, 0, 0, PM_REMOVE)) {
    RAWINPUT in{};
    UINT n = sizeof(in);
    if (msg.message != WM_INPUT || time < 0)
      continue;
    // 键盘数据包比鼠标短，不能按整个联合体的大小过滤。
    auto bytes = GetRawInputData((HRAWINPUT)msg.lParam, RID_INPUT, &in, &n, sizeof(RAWINPUTHEADER));
    if (bytes == UINT(-1) || bytes != in.header.dwSize ||
        bytes <
            offsetof(RAWINPUT, data) + (in.header.dwType == RIM_TYPEMOUSE ? sizeof(RAWMOUSE) : sizeof(RAWKEYBOARD)))
      continue;
    POINT p = msg.pt;
    std::wstring label;
    if (in.header.dwType == RIM_TYPEMOUSE && clicks) {
      auto part = std::find_if(parts.begin(), parts.end(), [&](const auto &d) { return PtInRect(&d.crop, p); });
      if (part == parts.end() || GetAncestor(WindowFromPoint(p), GA_ROOT) == bar)
        continue;
      p = {area.left + part->left + p.x - part->crop.left, area.top + part->top + p.y - part->crop.top};
      auto f = in.data.mouse.usButtonFlags;
      if (f & RI_MOUSE_LEFT_BUTTON_DOWN)
        label = L"L";
      else if (f & RI_MOUSE_RIGHT_BUTTON_DOWN)
        label = L"R";
      else if (f & RI_MOUSE_MIDDLE_BUTTON_DOWN)
        label = L"M";
      else if (f & RI_MOUSE_WHEEL)
        label = short(in.data.mouse.usButtonData) > 0 ? L"↑" : L"↓";
    } else if (in.header.dwType == RIM_TYPEKEYBOARD && keys) {
      auto k = in.data.keyboard.VKey;
      GUITHREADINFO ui{sizeof(ui)};
      RECT r;
      if ((in.data.keyboard.Flags & RI_KEY_BREAK) || !GetGUIThreadInfo(0, &ui) || !ui.hwndFocus ||
          ui.hwndActive == bar || !GetWindowRect(ui.hwndFocus, &r) || (GetWindowLong(ui.hwndFocus, GWL_STYLE) & ES_PASSWORD))
        continue;
      // 焦点窗必须完全位于采集到的物理范围，不能把拼接后的矩形当作系统坐标。
      int64_t covered = 0;
      for (const auto &part : parts) {
        RECT overlap;
        if (IntersectRect(&overlap, &r, &part.crop)) covered += int64_t(overlap.right - overlap.left) * (overlap.bottom - overlap.top);
      }
      if (!covered || covered != int64_t(r.right - r.left) * (r.bottom - r.top)) continue;
      // 跨进程无法可靠读取组合态时保守跳过输入法布局，不读取组合文本。
      auto thread = GetWindowThreadProcessId(ui.hwndFocus, nullptr);
      if (!thread || ImmIsIME(GetKeyboardLayout(thread)) || k == VK_PROCESSKEY || k == VK_PACKET)
        continue;
      bool ctrl = GetAsyncKeyState(VK_CONTROL) & 0x8000, alt = GetAsyncKeyState(VK_MENU) & 0x8000;
      if (alt || GetAsyncKeyState(VK_LWIN) & 0x8000 || GetAsyncKeyState(VK_RWIN) & 0x8000)
        continue;
      if (ctrl)
        label = L"Ctrl+";
      if (GetAsyncKeyState(VK_SHIFT) & 0x8000)
        label += L"Shift+";
      if (k >= VK_F1 && k <= VK_F12)
        label += L"F" + std::to_wstring(k - VK_F1 + 1);
      else if (ctrl && k > 0 && wcschr(L"ACVXZYSFP", k))
        label += wchar_t(k);
      else
        continue;
      p = {area.left + 16, area.bottom - 52};
    }
    if (label.empty())
      continue;
    Hint h{time, p.x - area.left, p.y - area.top, label};
    if (editable)
      printf("event %lld %d %d %s\n", time / 10000, h.x, h.y, winrt::to_string(label).c_str());
    else
      hints.push_back(h);
  }
}
// 屏幕和视频使用同一组物理像素标注，隐私遮挡最后合成。
void draw(Screen &gpu, JsonArray marks, std::deque<Hint> &hints, int64_t time, bool test, bool overlayCaptured) {
  auto g = gpu.target.Get();
  auto b = gpu.brush.Get();
  if (!test)
    gpu.ctx->CopyResource(gpu.canvas.Get(), gpu.base.Get());
  g->BeginDraw();
  if (test)
    g->Clear(D2D1::ColorF(float(time % 10000000) / 10000000, 0.5f, 0.2f));
  b->SetColor(D2D1::ColorF(0xff453a));
  while (!hints.empty() && time - hints.front().time >= 10000000)
    hints.pop_front();
  for (auto &h : hints) {
    if (h.label.size() == 1)
      g->DrawEllipse(D2D1::Ellipse(D2D1::Point2F(h.x, h.y), 20, 20), b, 4);
    g->DrawText(h.label.c_str(), UINT(h.label.size()), gpu.font.Get(), D2D1::RectF(h.x, h.y, h.x + 240, h.y + 40), b);
  }
  for (bool mask : {false, true})
    for (auto value : marks) {
      auto m = value.GetObject();
      auto kind = m.GetNamedString(L"kind");
      // 远程模式下画面已有浮层标注，隐私遮挡仍由编码前的最后一步保证。
      if ((kind == L"mask") != mask || (overlayCaptured && !mask))
        continue;
      float x = m.GetNamedNumber(L"x"), y = m.GetNamedNumber(L"y"), u = m.GetNamedNumber(L"u"),
            v = m.GetNamedNumber(L"v");
      auto box = D2D1::RectF(std::min(x, u), std::min(y, v), std::max(x, u), std::max(y, v));
      if (mask) {
        b->SetColor(D2D1::ColorF(0u));
        g->FillRectangle(box, b);
      } else if (kind == L"rect")
        g->DrawRoundedRectangle(D2D1::RoundedRect(box, 3, 3), b, 3);
      else if (kind == L"text" || kind == L"num") {
        auto s = m.GetNamedString(L"label");
        g->DrawText(s.c_str(), s.size(), gpu.font.Get(), D2D1::RectF(x, y, x + 1024, y + 48), b);
      } else {
        g->DrawLine({x, y}, {u, v}, b, 3);
        if (kind == L"arrow") {
          float a = atan2f(v - y, u - x), c = cosf(a), s = sinf(a);
          g->SetTransform(D2D1::Matrix3x2F(c, s, -s, c, u, v));
          g->FillGeometry(gpu.arrowHead.Get(), b);
          g->SetTransform(D2D1::Matrix3x2F::Identity());
        }
      }
    }
  OK(g->EndDraw());
}
