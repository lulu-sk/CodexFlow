#pragma once
#include <map>
#include <set>
// 仅为显式启用的类别注册原始输入。
void subscribe(HWND window, bool clicks, bool keys) {
  RAWINPUTDEVICE devices[] = {{1, 2, DWORD(clicks ? RIDEV_INPUTSINK : RIDEV_REMOVE), clicks ? window : nullptr},
                              {1, 6, DWORD(keys ? RIDEV_INPUTSINK | RIDEV_DEVNOTIFY : RIDEV_REMOVE), keys ? window : nullptr}};
  require(RegisterRawInputDevices(devices, 2, sizeof(RAWINPUTDEVICE)), "input");
}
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
// 当前接收按键的窗口。界面框架未报告焦点控件时使用活动窗口。
HWND inputWindow(HWND bar) {
  GUITHREADINFO ui{sizeof(ui)};
  if (!GetGUIThreadInfo(0, &ui) || ui.hwndActive == bar) return nullptr;
  return ui.hwndFocus ? ui.hwndFocus : ui.hwndActive;
}
// 窗口与录制范围有重叠，且没有碰到遮挡时才显示按键。
bool keysVisible(HWND window, const std::vector<CapturePart> &parts, const JsonArray &marks) {
  RECT r{};
  // 部分界面框架的焦点窗口没有尺寸，改用所在的顶层窗口。
  if (!GetWindowRect(window, &r) || IsRectEmpty(&r)) GetWindowRect(GetAncestor(window, GA_ROOT), &r);
  bool visible = false;
  for (const auto &part : parts) {
    RECT overlap;
    if (!IntersectRect(&overlap, &r, &part.crop)) continue;
    OffsetRect(&overlap, part.left - part.crop.left, part.top - part.crop.top);
    if (hiddenInput(marks, overlap)) return false;
    visible = true;
  }
  return visible;
}
// 键帽上的名称，没有通用名称的键返回空。
std::wstring keyName(USHORT k, HKL layout) {
  if ((k >= 'A' && k <= 'Z') || (k >= '0' && k <= '9')) return std::wstring(1, wchar_t(k));
  if (k >= VK_F1 && k <= VK_F24) return L"F" + std::to_wstring(k - VK_F1 + 1);
  static const std::map<USHORT, const wchar_t *> names{
      {VK_ESCAPE, L"Esc"}, {VK_TAB, L"Tab"}, {VK_RETURN, L"Enter"}, {VK_SPACE, L"Space"}, {VK_BACK, L"Backspace"},
      {VK_DELETE, L"Del"}, {VK_INSERT, L"Ins"}, {VK_HOME, L"Home"}, {VK_END, L"End"}, {VK_PRIOR, L"PgUp"},
      {VK_NEXT, L"PgDn"}, {VK_LEFT, L"←"}, {VK_UP, L"↑"}, {VK_RIGHT, L"→"}, {VK_DOWN, L"↓"}, {VK_SNAPSHOT, L"PrtSc"}};
  if (auto name = names.find(k); name != names.end()) return name->second;
  const auto c = MapVirtualKeyExW(k, MAPVK_VK_TO_CHAR, layout) & 0x7fffffff;
  if (c <= L' ' || c == 0x7f || c > 0xffff) return {};
  // 加号是组合的分隔符，改用全角避免拆错。
  return std::wstring(1, c == L'+' ? L'＋' : wchar_t(c));
}
// 部分键盘布局用右 Alt 或 Ctrl+Alt 输入 @、€ 等符号。查询时不改变系统的键盘状态。
bool typesText(const RAWKEYBOARD &key, bool shift, HKL layout) {
  BYTE state[256]{};
  state[VK_CONTROL] = state[VK_MENU] = 0x80;
  if (shift) state[VK_SHIFT] = 0x80;
  wchar_t text[8];
  return ToUnicodeEx(key.VKey, key.MakeCode, state, text, 8, 4, layout) != 0;
}
// 系统控件能核对密码状态，网页和自绘界面无法识别。查询失败或超时按密码框处理。
bool passwordField(HWND focus) {
  wchar_t name[64]{};
  if (!GetClassNameW(focus, name, 64)) return true;
  if (!wcsstr(CharLowerW(name), L"edit")) return false;
  DWORD_PTR mark = 0;
  return (GetWindowLongW(focus, GWL_STYLE) & ES_PASSWORD) ||
         !SendMessageTimeoutW(focus, EM_GETPASSWORDCHAR, 0, 0, SMTO_ABORTIFHUNG | SMTO_BLOCK, 10, &mark) || mark;
}

// 修饰键只从同一焦点下按顺序收到的原始按键推断，不能用出队时的状态补按键。
struct ShortcutState {
  HWND focus{};
  DWORD since{};
  HANDLE device{};
  bool ctrl{}, shift{}, alt{}, win{}, rightAlt{};
  // 失焦、暂停、延迟或设备切换都会使旧修饰键失效，避免把随后打的字误当成快捷键。
  void observe(HWND next, DWORD now) {
    if (!next || next != focus) *this = { next, now };
  }
  // 默认只放行带 Ctrl、Alt、Win 的组合和单独的 F1–F12、Esc。过滤先于写入事件和画面，打字内容不会留下记录。
  std::wstring take(HANDLE source, const RAWKEYBOARD &key, DWORD stamp, DWORD now, HKL layout, bool typed, bool all = false) {
    if (device != source) *this = { focus, since, source };
    if (!source || key.MakeCode == 0xff || key.VKey == 0xff || !focus || now - stamp > 80 || LONG(stamp - since) <= 0) {
      ctrl = shift = alt = win = rightAlt = false;
      return {};
    }
    const auto k = key.VKey;
    const bool down = !(key.Flags & RI_KEY_BREAK), extended = key.Flags & RI_KEY_E0;
    if (k == VK_CONTROL) ctrl = down;
    if (k == VK_SHIFT) shift = down;
    if (k == VK_MENU) {
      alt = down;
      rightAlt = down && extended;
    }
    if (k == VK_LWIN || k == VK_RWIN) win = down;
    const bool alone = all || (k >= VK_F1 && k <= VK_F12) || k == VK_ESCAPE;
    if (!down || (!alone && !ctrl && !alt && !win)) return {};
    if (!all && typed && alt && (ctrl || rightAlt)) return {};
    // Alt 加小键盘用来输入字符编码。关闭数字锁定时，小键盘发出不带扩展标记的方向键。
    const bool numpad = (k >= VK_NUMPAD0 && k <= VK_NUMPAD9) ||
                        (!extended && ((k >= VK_PRIOR && k <= VK_DOWN) || k == VK_INSERT));
    if (!all && numpad && alt && !ctrl && !win) return {};
    const auto name = keyName(k, layout);
    if (name.empty()) return {};
    const auto held = std::wstring(win ? L"Win+" : L"") + (ctrl ? L"Ctrl+" : L"") + (alt ? L"Alt+" : L"") + (shift ? L"Shift+" : L"");
    // 单个字符表示鼠标提示，单独按下的字符前补分隔符以便区分。
    return (held.empty() && name.size() == 1 ? L"+" : held) + name;
  }
};

// 在写入提示或绘制前统一检查遮挡。
void recordHint(std::deque<Hint> &hints, const JsonArray &marks, bool editable, const Hint &h) {
  if (hiddenInput(marks, {h.x, h.y, h.x + 1, h.y + 1})) return;
  if (editable)
    printf("event %lld %d %d %s\n", h.time / 10000, h.x, h.y, winrt::to_string(h.label).c_str());
  else
    pushHint(hints, h);
}

// 录屏自身的快捷键、浮条、区域外操作和不确定的焦点均不产生事件，打字内容按所选范围过滤。
void messages(std::deque<Hint> &hints, RECT area, const std::vector<CapturePart> &parts, const JsonArray &marks, HWND bar, int64_t time, bool editable, bool clicks, bool keys, bool allKeys, const std::set<std::wstring> &ownKeys) {
  static ShortcutState shortcut;
  shortcut.observe(keys && time >= 0 ? inputWindow(bar) : nullptr, GetTickCount());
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
      if (!shortcut.focus || inputWindow(bar) != shortcut.focus) {
        shortcut.observe(nullptr, GetTickCount());
        continue;
      }
      auto layout = GetKeyboardLayout(GetWindowThreadProcessId(shortcut.focus, nullptr));
      // 控制台窗口可能查不到布局，使用本进程的布局。
      if (!layout) layout = GetKeyboardLayout(0);
      const auto &key = in.data.keyboard;
      label = shortcut.take(in.header.hDevice, key, msg.time, GetTickCount(), layout, typesText(key, shortcut.shift, layout),
                            allKeys && !passwordField(shortcut.focus));
      if (label.empty() || ownKeys.contains(label) || !keysVisible(shortcut.focus, parts, marks)) continue;
      p = {(area.left + area.right) / 2, area.bottom - 52};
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
  gpu.art.draw(hints, time);
  b->SetColor(D2D1::ColorF(0xff453a));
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
