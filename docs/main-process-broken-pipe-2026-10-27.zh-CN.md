# 主进程断管假死调查（2026-10-27）

## 现场结论

主进程无响应时，渲染进程仍在运行。
终端光标闪烁来自渲染进程，不能证明主进程或终端任务仍正常。

从正式版主进程内存取出的原始异常为：

```text
uncaughtException Error: write EPIPE
    at WriteWrap.onWriteComplete [as oncomplete] (node:internal/stream_base_commons:94:16)
  errno: -4047
  code: 'EPIPE'
  syscall: 'write'
```

程序已有的 `uncaughtException` 处理会关闭全部 PTY 和后台查询，停止索引，移除异常监听，
然后在 `setImmediate` 中再次抛错。内存中的致命错误输出也定位到了这个再次抛错入口。
普通诊断开关关闭时，原先不会将此错误写入 `perf.log`。

使用与安装程序匹配的 Electron 29.4.6 官方符号核对原生栈：

```text
主线程：
  TriggerUncaughtException
  Environment::Exit
  DefaultProcessExitHandler
  Environment::stop_sub_worker_contexts
  Worker::JoinThread
  uv_thread_join
  WaitForSingleObjectEx

工作线程：
  Worker::Run
  FreeEnvironment
  Environment::RunCleanup
  Environment::CleanupHandles
  uv_run
  GetQueuedCompletionStatusEx
```

Windows 等待链同样显示主线程正在等待工作线程，没有发现等待链中的循环。
这说明是断管触发全局退出，再卡在工作线程清理，并非渲染线程忙计算。
目前证据不能确定最初断开的是哪一条 Socket（套接字）管道。

## 修复范围

- 主进程仅将 `code=EPIPE` 且 `syscall=write` 的异步断管错误隔离，保留关键日志，
  不再为它关闭全部终端；其他未捕获异常仍走原退出流程。
- Codex 后台查询的标准输入流增加错误监听，与进程错误共用清理逻辑，立即拒绝待处理请求、
  清理超时器并结束故障查询进程；后续查询可以重新启动，旧流迟到的错误不能影响新进程。
- 未捕获异常日志改为不受普通诊断开关影响，避免再次丢失关键线索。
- 不自动重发失败写入，避免重复执行终端命令。

## 恢复边界与验证

进入退出流程后，进程已经执行终端清理，需要重新启动才能加载修复。

回归验证覆盖真实异步 Writable（可写流）错误穿过未捕获异常入口、其他错误仍按原逻辑退出，
以及后台查询断管后的请求失败、计时器清理、重新连接和旧流错误隔离。
不将这些验证扩大解释为已经恢复现场实例，也不推断已退出终端任务可以原地续跑。

已通过的检查：

- `npm run test -- electron/mainProcessErrors.test.ts electron/codex/bridge.test.ts`：17 项通过，
  包含前端类型检查；未运行全仓测试。
- `npm run build:electron`：主进程及历史工作进程编译通过。
- `npm run i18n:check`：语言校验通过。
- 使用正式版的 Electron 29.4.6 / Node 20.9.0，以独立 Node 模式执行构建产物中的真实异常回调，
  连续两次异步断管均被隔离，后续计时任务正常完成；此检查没有启动应用窗口或加载正式版用户配置。
