#pragma once
#include <imm.h>
#pragma comment(lib, "imm32.lib")
// 仅为显式启用的类别注册原始输入。
void subscribe(HWND window, bool clicks, bool keys) {
  RAWINPUTDEVICE devices[] = {{1, 2, DWORD(clicks ? RIDEV_INPUTSINK : RIDEV_REMOVE), clicks ? window : nullptr},
                              {1, 6, DWORD(keys ? RIDEV_INPUTSINK | RIDEV_DEVNOTIFY : RIDEV_REMOVE), keys ? window : nullptr}};
  require(RegisterRawInputDevices(devices, 2, sizeof(RAWINPUTDEVICE)), "input");
}
struct Hint {
  int64_t time;
  int x, y;
  std::wstring label;
};
// 把点击点和焦点窗口统一投影到成片坐标，拒绝与遮挡相交的输入。
bool hiddenInput(const JsonArray &marks, RECT area) {
  for (auto value : marks) {
    auto mark = value.GetObject();
    if (mark.GetNamedString(L"kind") != L"mask") continue;
    auto x = mark.GetNamedNumber(L"x"), y = mark.GetNamedNumber(L"y");
    auto u = mark.GetNamedNumber(L"u"), v = mark.GetNamedNumber(L"v");
    if (area.right > std::min(x,u) && area.left <= std::max(x,u) &&
        area.bottom > std::min(y,v) && area.top <= std::max(y,v)) return true;
  }
  return false;
}
// 只接受能核对密码状态的原生控件。浏览器和自绘焦点无法证明输入安全时跳过。
bool trustedFocus(HWND focus) {
  wchar_t name[64]{};
  if (!focus || !GetClassNameW(focus, name, 64)) return false;
  if (!_wcsicmp(name, L"Button") || !_wcsicmp(name, L"ListBox") || !_wcsicmp(name, L"SysListView32") ||
      !_wcsicmp(name, L"SysTreeView32")) return true;
  if (_wcsicmp(name, L"Edit") && _wcsicmp(name, L"RichEdit20W") && _wcsicmp(name, L"RICHEDIT50W")) return false;
  DWORD_PTR password = 0;
  return !(GetWindowLongW(focus, GWL_STYLE) & ES_PASSWORD) &&
         SendMessageTimeoutW(focus, EM_GETPASSWORDCHAR, 0, 0, SMTO_ABORTIFHUNG | SMTO_BLOCK, 10, &password) && !password;
}

// 修饰键只从同一焦点下按顺序收到的原始按键推断，不能用出队时的状态补按键。
struct ShortcutState {
  HWND focus{};
  DWORD since{};
  HANDLE device{};
  bool ctrl{}, shift{}, alt{}, win{};
  // 失焦、暂停、延迟或设备切换都会使旧修饰键失效。
  void observe(HWND next, DWORD now) {
    if (!next || next != focus) *this = { next, now };
  }
  // 过滤先于写入事件和画面，永不把普通键转换成文字。
  std::wstring take(HANDLE source, const RAWKEYBOARD &key, DWORD stamp, DWORD now, bool ime) {
    if (device != source) *this = { focus, since, source };
    if (!source || key.MakeCode == 0xff || key.VKey == 0xff || !focus || ime || !trustedFocus(focus) || now - stamp > 80 || LONG(stamp - since) <= 0) {
      ctrl = shift = alt = win = false;
      return {};
    }
    const auto k = key.VKey;
    const bool down = !(key.Flags & RI_KEY_BREAK);
    if (k == VK_CONTROL) ctrl = down;
    if (k == VK_SHIFT) shift = down;
    if (k == VK_MENU) alt = down;
    if (k == VK_LWIN || k == VK_RWIN) win = down;
    if (!down || alt || win) return {};
    std::wstring label = ctrl ? L"Ctrl+" : L"";
    if (shift) label += L"Shift+";
    if (k >= VK_F1 && k <= VK_F12) label += L"F" + std::to_wstring(k - VK_F1 + 1);
    else if (ctrl && k && wcschr(L"ACVXZYSFP", k)) label += wchar_t(k);
    else return {};
    return label;
  }
};

// 在写入提示或绘制前统一检查遮挡。
void recordHint(std::deque<Hint> &hints, const JsonArray &marks, bool editable, const Hint &h) {
  if (hiddenInput(marks, {h.x, h.y, h.x + 1, h.y + 1})) return;
  if (editable)
    printf("event %lld %d %d %s\n", h.time / 10000, h.x, h.y, winrt::to_string(h.label).c_str());
  else
    hints.push_back(h);
}

// 普通字符、输入法、浮条、区域外操作和不确定的焦点均不产生事件。
void messages(std::deque<Hint> &hints, RECT area, const std::vector<CapturePart> &parts, const JsonArray &marks, HWND bar, int64_t time, bool editable, bool clicks, bool keys) {
  static ShortcutState shortcut;
  GUITHREADINFO ui{sizeof(ui)};
  shortcut.observe(keys && time >= 0 && GetGUIThreadInfo(0, &ui) && ui.hwndActive != bar ? ui.hwndFocus : nullptr, GetTickCount());
  MSG msg;
  while (PeekMessage(&msg, nullptr, 0, 0, PM_REMOVE)) {
    RAWINPUT in{};
    UINT n = sizeof(in);
    if (msg.message == WM_INPUT_DEVICE_CHANGE) shortcut = {};
    if (msg.message != WM_INPUT || time < 0)
      continue;
    // 键盘数据包比鼠标短，不能按整个联合体的大小过滤。
    auto bytes = GetRawInputData((HRAWINPUT)msg.lParam, RID_INPUT, &in, &n, sizeof(RAWINPUTHEADER));
    if (bytes == UINT(-1) || bytes != in.header.dwSize ||
        bytes <
            offsetof(RAWINPUT, data) + (in.header.dwType == RIM_TYPEMOUSE ? sizeof(RAWMOUSE) : sizeof(RAWKEYBOARD))) {
      shortcut = {};
      continue;
    }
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
      GUITHREADINFO current{sizeof(current)};
      const auto thread = GetWindowThreadProcessId(shortcut.focus, nullptr);
      if (!thread || !GetGUIThreadInfo(0, &current) || current.hwndFocus != shortcut.focus || current.hwndActive == bar) {
        shortcut.observe(nullptr, GetTickCount());
        continue;
      }
      label = shortcut.take(in.header.hDevice, in.data.keyboard, msg.time, GetTickCount(), ImmIsIME(GetKeyboardLayout(thread)));
      RECT r;
      if (label.empty() || !GetWindowRect(shortcut.focus, &r)) continue;
      // 焦点窗必须完全位于采集到的物理范围，不能把拼接后的矩形当作系统坐标。
      int64_t covered = 0;
      for (const auto &part : parts) {
        RECT overlap;
        if (IntersectRect(&overlap, &r, &part.crop)) {
          OffsetRect(&overlap, part.left - part.crop.left, part.top - part.crop.top);
          if (hiddenInput(marks, overlap)) { covered = 0; break; }
          covered += int64_t(overlap.right - overlap.left) * (overlap.bottom - overlap.top);
        }
      }
      if (!covered || covered != int64_t(r.right - r.left) * (r.bottom - r.top)) continue;
      p = {area.left + 16, area.bottom - 52};
    }
    if (label.empty())
      continue;
    recordHint(hints, marks, editable, {time, p.x - area.left, p.y - area.top, label});
  }
}
// 屏幕和视频使用同一组物理像素标注，隐私遮挡最后合成。
void draw(Screen &gpu, JsonArray marks, std::deque<Hint> &hints, int64_t time, bool test, bool overlayCaptured) {
  auto g = gpu.target.Get();
  auto b = gpu.brush.Get();
  if (!test && !route)
    gpu.ctx->CopyResource(gpu.canvas.Get(), gpu.base.Get());
  g->BeginDraw();
  if (route == 2) g->Clear(D2D1::ColorF(0u, 0.f));
  else if (test && !route) {
    g->Clear(D2D1::ColorF(float(time % 10000000) / 10000000, 0.5f, 0.2f));
    const auto size = g->GetSize();
    for (int i = 0; i < 3; i++) {
      b->SetColor(D2D1::ColorF(0xff0000u >> (8 * i)));
      g->FillRectangle(D2D1::RectF(i * size.width / 3, .26f * size.height, (i+1) * size.width / 3, .38f * size.height), b);
    }
  }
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
