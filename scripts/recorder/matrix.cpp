// 仅由 build.cmd matrix 编译。复用助手的生产过滤、时间和断流判断。
#define wmain recorderEntry
#include "main.cpp"
#undef wmain
#include <cassert>

// 使用独立、不可见的桌面和真实系统控件，不向交互桌面发送输入。
void checkKeys() {
  const auto name = L"cf-input-" + std::to_wstring(GetCurrentProcessId());
  auto prior = GetThreadDesktop(GetCurrentThreadId());
  auto desk = CreateDesktopW(name.c_str(), nullptr, nullptr, 0, GENERIC_ALL, nullptr);
  assert(desk && SetThreadDesktop(desk));
  auto host = CreateWindowW(L"Static", L"", WS_POPUP, 0, 0, 240, 100, nullptr, nullptr, nullptr, nullptr);
  auto edit = CreateWindowW(L"Edit", L"", WS_CHILD, 0, 0, 80, 30, host, nullptr, nullptr, nullptr);
  auto password = CreateWindowW(L"Edit", L"", WS_CHILD | ES_PASSWORD, 0, 40, 80, 30, host, nullptr, nullptr, nullptr);
  assert(host && edit && password);
  ShortcutState state;
  RAWKEYBOARD key{};
  HANDLE device = host;
  const auto layout = GetKeyboardLayout(0);
  DWORD clock = 10;
  // 在本线程查询实际焦点，使用与原始输入消息相同的按下、松开标记。
  auto press = [&](HWND control, WORD value, USHORT flags = 0, DWORD late = 0, bool typed = false, bool all = false) {
    SetFocus(control);
    assert(GetFocus() == control);
    clock += 100;
    state.observe(GetFocus(), clock - 1);
    key.VKey = value;
    key.Flags = flags;
    return state.take(device, key, clock, clock + late, layout, typed, all && !passwordField(control));
  };
  const USHORT up = RI_KEY_BREAK, extended = RI_KEY_E0;
  // 打字和单独的编辑键不显示，密码框内外规则相同。
  for (auto control : {edit, password})
    for (WORD value : {WORD('C'), WORD('7'), WORD(VK_OEM_1), WORD(VK_NUMPAD5), WORD(VK_RETURN), WORD(VK_BACK), WORD(VK_SPACE), WORD(VK_TAB), WORD(VK_LEFT)})
      assert(press(control, value).empty());
  assert(press(edit, VK_SHIFT).empty() && press(edit, 'C').empty());
  assert(press(edit, VK_F2) == L"Shift+F2");
  assert(press(edit, VK_SHIFT, up).empty());
  assert(press(edit, VK_F1) == L"F1" && press(host, VK_ESCAPE) == L"Esc" && press(edit, VK_F13).empty());
  // 组合键在任意窗口显示，修饰键顺序与设置中的快捷键一致。
  assert(press(host, VK_CONTROL).empty() && press(host, 'K') == L"Ctrl+K");
  assert(press(host, VK_LEFT, extended) == L"Ctrl+←" && press(host, VK_OEM_PLUS) == (L"Ctrl+" + keyName(VK_OEM_PLUS, layout)));
  assert(press(host, VK_ADD) == L"Ctrl+＋");
  assert(press(host, VK_MENU).empty() && press(host, VK_SHIFT).empty() && press(host, VK_F10) == L"Ctrl+Alt+Shift+F10");
  assert(press(host, VK_LWIN).empty() && press(host, 'S') == L"Win+Ctrl+Alt+Shift+S");
  // 切换焦点后旧修饰键失效，紧接着打的字不会显示。
  assert(press(edit, 'C').empty());
  // 右 Alt 和 Ctrl+Alt 在能打出符号时隐藏，否则正常显示。
  assert(press(edit, VK_MENU, extended).empty() && press(edit, 'Q', 0, 0, true).empty() && press(edit, 'Q') == L"Alt+Q");
  assert(press(edit, VK_CONTROL).empty() && press(edit, 'E', 0, 0, true).empty() && press(edit, 'E') == L"Ctrl+Alt+E");
  assert(press(edit, VK_CONTROL, up).empty());
  // Alt 加小键盘输入字符编码，独立方向键不受影响。
  assert(press(edit, VK_NUMPAD6).empty() && press(edit, VK_RIGHT).empty() && press(edit, VK_RIGHT, extended) == L"Alt+→");
  assert(press(edit, VK_MENU, up).empty() && press(edit, 'C').empty());
  // 全部按键模式显示打字和编辑键，单个字符带前缀，系统密码框仍按默认规则处理。
  auto typing = [&](HWND control, WORD value, USHORT flags = 0) { return press(control, value, flags, 0, true, true); };
  assert(typing(edit, 'L') == L"+L" && typing(edit, VK_UP, extended) == L"+↑" && typing(edit, VK_RETURN) == L"Enter");
  assert(typing(edit, VK_SHIFT).empty() && typing(edit, 'L') == L"Shift+L" && typing(edit, VK_SHIFT, up).empty());
  assert(typing(password, 'L').empty() && typing(password, VK_RETURN).empty() && typing(password, VK_F1) == L"F1");
  assert(typing(password, VK_CONTROL).empty() && typing(password, 'V') == L"Ctrl+V" && typing(password, VK_CONTROL, up).empty());
  SendMessageW(edit, EM_SETPASSWORDCHAR, '*', 0);
  assert(typing(edit, 'L').empty());
  SendMessageW(edit, EM_SETPASSWORDCHAR, 0, 0);
  assert(typing(host, 'L') == L"+L" && passwordField(nullptr));
  // 本机当前布局的真实查询结果。
  key.VKey = 'A';
  key.MakeCode = MapVirtualKeyExW('A', MAPVK_VK_TO_VSC, layout);
  if (PRIMARYLANGID(LOWORD(layout)) == LANG_CHINESE) assert(!typesText(key, false, layout));
  key.MakeCode = 0;
  // 延迟、换设备、丢包和无设备来源的模拟按键都使修饰键失效。
  assert(press(edit, VK_CONTROL).empty() && press(edit, 'C', 0, 90).empty() && press(edit, 'C').empty());
  assert(press(edit, VK_CONTROL).empty());
  device = edit;
  assert(press(edit, 'C').empty() && press(edit, VK_CONTROL).empty());
  // Windows 键盘队列溢出仍会给出完整长度的原始包。
  key.MakeCode = 0xff;
  assert(press(edit, 0).empty());
  key.MakeCode = 0;
  assert(press(edit, 'C').empty());
  device = nullptr;
  assert(press(edit, VK_F1).empty());
  // 窗口部分位于录制范围即可，碰到遮挡或完全在外时不显示。
  std::vector<CapturePart> parts(1);
  const auto mask = JsonArray::Parse(LR"([{"kind":"mask","x":0,"y":0,"u":20,"v":20}])");
  parts[0].crop = {100, 50, 400, 300};
  assert(keysVisible(host, parts, JsonArray()) && !keysVisible(host, parts, mask));
  assert(!keysVisible(edit, parts, JsonArray()));
  // 遮挡位于窗口以外时不影响。
  parts[0].crop = {-100, -100, 400, 300};
  assert(keysVisible(host, parts, mask));
  assert(DestroyWindow(host));
  assert(SetThreadDesktop(prior) && CloseDesktop(desk));
}

// 同一快捷键和滚轮在消失前合并计数，鼠标点击和不同内容各自独立。
void checkHints() {
  std::deque<Hint> hints;
  auto push = [&](int64_t ms, const wchar_t *label) {
    pushHint(hints, {ms * 10000, 0, 0, label});
    return hints.back().count;
  };
  assert(push(0, L"Ctrl+Z") == 1);
  assert(push(100, L"L") == 1);
  assert(push(200, L"Ctrl+Z") == 2);
  assert(push(300, L"L") == 1);
  assert(push(1700, L"Ctrl+Z") == 1);
  assert(push(1800, L"Ctrl+C") == 1);
  assert(push(1900, L"Ctrl+Z") == 1);
  assert(push(2000, L"↓") == 1);
  assert(push(2100, L"↓") == 2);
  assert(push(2200, L"↑") == 1);
  assert(push(3000, L"↑") == 1);
}

// 检查静止、断流、关闭和高帧率首尾相差一帧的组合。
int main() {
  _set_error_mode(_OUT_TO_STDERR);
  checkKeys();
  checkHints();
  assert(!refreshSource(false, 100, 90, 0));
  assert(refreshSource(false, 50000001, 1, 0));
  assert(!refreshSource(false, 50000002, 1, 50000001));
  // 静止十秒后继续复用画面，收到关闭通知则必须停止。
  assert(!refreshSource(false, 100000001, 1, 50000001));
  for (auto refreshed : {0, 50000001}) {
    try { refreshSource(true, 100000001, 100, refreshed); assert(false); }
    catch (const char *reason) { assert(!strcmp(reason, "display")); }
  }
  for (auto fps : {15, 30, 60, 120}) {
    const auto tick = 10000000 / fps, last = 10000000 - tick;
    assert(matchesEdge(false, true, 0, 10000000, last));
    assert(!matchesEdge(false, true, tick, 10000000, last));
    assert(matchesEdge(true, true, last, 10000000, last));
    assert(!matchesEdge(true, true, last - tick, 10000000, last));
  }
  puts("PASS native input, source and frame edges");
}
