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
  // 在本线程查询实际焦点，使用与原始输入消息相同的按下、松开标记。
  auto press = [&](HWND control, WORD value, DWORD stamp, DWORD now, bool ime = false) {
    SetFocus(control);
    assert(GetFocus() == control);
    state.observe(GetFocus(), now - 1);
    key.VKey = value;
    return state.take(device, key, stamp, now, ime);
  };
  assert(press(edit, 'C', 10, 10).empty());
  assert(press(edit, VK_CONTROL, 11, 11).empty());
  assert(press(edit, 'C', 12, 12) == L"Ctrl+C");
  assert(press(password, VK_CONTROL, 13, 13).empty());
  assert(press(password, 'C', 14, 14).empty());
  assert(press(password, VK_F2, 15, 15).empty());
  assert(press(edit, 'C', 16, 16).empty());
  assert(press(edit, VK_F1, 16, 200).empty());
  assert(press(edit, VK_F1, 201, 201, true).empty());
  assert(press(host, VK_F1, 202, 202).empty());
  assert(press(edit, VK_F1, 201, 205).empty());
  assert(press(edit, VK_F1, 206, 206) == L"F1");
  // 拔出或丢包时不会再收到旧设备的松开消息。
  assert(press(edit, VK_CONTROL, 206, 206).empty());
  device = edit;
  assert(press(edit, 'C', 206, 206).empty());
  assert(press(edit, VK_CONTROL, 206, 206).empty());
  // Windows 键盘队列溢出仍会给出完整长度的原始包。
  key.MakeCode = 0xff;
  assert(press(edit, 0, 206, 206).empty());
  key.MakeCode = 0;
  assert(press(edit, 'C', 206, 206).empty());
  assert(press(edit, VK_CONTROL, 206, 206).empty());
  key.Flags = RI_KEY_BREAK;
  assert(press(edit, VK_CONTROL, 206, 206).empty());
  key.Flags = 0;
  assert(press(edit, 'C', 206, 206).empty());
  device = nullptr;
  assert(press(edit, VK_F1, 206, 206).empty());
  device = host;
  SendMessageW(edit, EM_SETPASSWORDCHAR, '*', 0);
  assert(press(edit, VK_F1, 207, 207).empty());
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
