# 诊断日志与卡顿排查

运行几天后打字、切标签、滚动一起变慢时，先按[连续运行 72 小时复查](./electron-72h-diagnosis.zh-CN.md)保留现场并只读采样。提前卡顿可以立即查。

在当前配置目录打开 `debug.config.jsonc`。Windows 默认位置为 `%APPDATA%/codexflow/debug.config.jsonc`。保留其他设置，按需调整以下两项。

- 把 `global` 下的 `diagLog` 设为 `true`，主进程和界面会开始记录详细日志。保存后生效。
- 如需在启动时打开开发者工具，把 `global` 下的 `openDevtools` 设为 `true`，再重启应用。

## 日志位置

- 日志保存在配置文件旁的 `perf.log`。默认路径为 `%APPDATA%/codexflow/perf.log`。
- 写入方式：主进程按小批次异步追加，避免高频诊断日志阻塞 Electron 事件循环。
- 文件上限：单个日志约 16 MB，超过后轮换为 `perf.log.1`；待写队列异常积压时会保留最新记录并写入 `reason=pending-overflow` 摘要。
- 内容（示例）：
  - `[WIN] loadURL ...` / `[WIN] loadFile ...`
  - `[WC] did-fail-load ...` / `[WC] did-finish-load`
  - `[WC.console] ...`（渲染端 console 输出）
  - `[renderer:error]` / `[renderer:unhandledrejection]`
  - `[main.eventLoop.blocked]`：主进程事件循环被阻塞，通常指向同步 I/O、CPU 密集任务或原生调用卡住
  - `[main.ipc.slow]`：某个主进程 IPC handler 执行超过阈值，可直接看 `channel=...`
  - `[ipc.invoke.slow]`：渲染侧等待某个 IPC 返回超过阈值，用于和 `[main.ipc.slow]` 对齐
  - `[renderer.runtime] eventLoop.blocked` / `longTask`：渲染进程主线程卡住，通常指向 React 渲染、布局、xterm 写入或同步 JS 任务

## 排查短暂停顿

1. 在当前配置的 `debug.config.jsonc` 中开启 `global.diagLog`。
2. 保存配置后复现卡顿，记下时间。
3. 在对应的 `perf.log` 中查找同一时间段的标签。
   - 只有 `[renderer.runtime]`：优先排查前端同步计算、DOM/布局、终端渲染。
   - 有 `[main.eventLoop.blocked]`：优先排查主进程同步任务。
   - 有 `[main.ipc.slow]` 且 `channel=...` 明确：优先排查对应 IPC handler。
   - 只有 `[ipc.invoke.slow]`：说明渲染侧等待 IPC 很久，但主进程 handler 本身未记录慢日志，需继续看主进程是否事件循环阻塞或外部进程/系统调用等待。
4. 将 `global.diagLog` 改回 `false`。对外提供日志时，只截取相关片段，先遮掉个人路径、会话内容和密钥。

详细日志默认关闭。部分异常仍会写入日志。例如 `[PROC] brokenPipe.write` 表示主进程向已关闭的管道写入，排查时可结合[主进程异常处理](../electron/main.ts)及[断管测试](../electron/mainProcessErrors.test.ts)核实。仅凭终端光标闪烁无法判断主进程是否正常。

[调试配置](../electron/debugConfig.ts) · [日志轮换](../electron/log.ts) · [界面卡顿检测](../web/src/lib/runtime-diagnostics.ts) · [按现象查源码和测试](./README.md)
