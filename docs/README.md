# CodexFlow 文档目录

[使用与安装](../README.zh-CN.md) · [English](../README.md) · [贡献指南](../CONTRIBUTING.zh-CN.md) · [安全报告](../SECURITY.md) · [隐私说明](../PRIVACY.md)

## 按问题找说明

| 遇到的问题 | 先看这里 |
| --- | --- |
| 第一次打开或升级后会问哪些问题？ | [启动选项与首次提醒](./startup-options.zh-CN.md)列出 4 个弹窗选项和历史栏的 WSL（Linux 子系统）提醒，含触发条件、默认值和源码 |
| 怎样让两个 AI 传话？对方忙时会排队吗？ | [自然语言示例](./session-status.zh-CN.md) · [五个引擎的忙时处理](./session-status.zh-CN.md#对方忙时怎么办) |
| 开了联动为什么还要确认？ | [审批默认值、持续回传和代审批](./session-status.zh-CN.md#为什么还会问我) |
| 怎样安装 WSL 和 Codex？ | [中文步骤](./setup-wsl-codex.zh-CN.md) · [English instructions](./setup-wsl-codex.en.md) |
| 额度用完后能否换账号？密钥怎么处理？ | [Orca 源码调研、五个引擎对照和设置页交互预览](./orca-account-switching.zh-CN.md) |
| 任务为什么一直计时、提前完成或重复提醒？ | [五个引擎的开始、完成和异常判断](./session-status.zh-CN.md#为什么还在计时或提前显示完成) |
| 标签名从哪里来？为什么没变？ | [会话标题来源与手动改名](./cli-session-titles-2026-11-05.zh-CN.md) |
| 为什么打开长会话时先看到最近几条？搜索、复制和导出会漏内容吗？ | [历史详情、分页和搜索](./history-detail-bounded-loading-design.zh-CN.md) |
| 历史缓存占多少空间？清理会删原文吗？ | [缓存位置、迁移和清理](./history-detail-cache-design.zh-CN.md) · [Codex 压缩历史与删除边界](./codex-compressed-history.zh-CN.md) |
| 升级后如何检查项目顺序、收藏和工作区？ | [保存位置与兼容规则](./project-layout-upgrade-compatibility.zh-CN.md) |
| 更新失败怎样恢复？怎样预览更新说明？ | [应用内更新](./in-app-update-design.zh-CN.md) |
| 运行几天后打字、切标签、滚动都卡？ | [连续运行 72 小时复查与现场采样](./electron-72h-diagnosis.zh-CN.md) |
| 界面卡住，去哪里找日志？ | [诊断日志与卡顿排查](./diagnostics.md) · [Windows 画面合成补丁说明](../vendor/chromium-patches/README.zh-CN.md) |
| 怎样加一种语言？ | [多语言指南](./i18n.md) · [当前英文模板](../web/src/locales/en) |
| Git 操作怎样避免覆盖未保存的改动？ | [推送、冲突、变基和工作树安全检查](./git-upstream-history-2026-11-16.zh-CN.md) |

## 按现象查代码和测试

| 现象 | 排查要点 | 核实入口 |
| --- | --- | --- |
| 长消息没发全、换行变成了提交 | 分开检查正文粘贴和最后一次回车。Windows 上 Codex 的大文本原生粘贴失败时，输入框应保留草稿。复现时对照原文、接收内容和实际提交次数 | [换行处理](../web/src/lib/terminal-send.ts) · [发送流程](../web/src/lib/TerminalManager.ts) · [终端测试](../web/src/lib/terminal-manager-send.test.ts) · [输入框联通测试](../web/src/lib/terminal-send-app.integration.test.ts) |
| 刷新后终端没有之前的输出 | 先区分界面重载和整个应用重启。重载时检查是否重新绑定到仍在运行的终端，并回放已有输出 | [输出回放测试](../web/src/lib/terminal-manager-backlog.test.ts) · [会话生命周期](../web/src/lib/console-pty-lifecycle.integration.test.ts) |
| 输入 `@` 找不到项目文件 | 先核对当前项目根目录和排除规则，再查索引是否命中 | [搜索入口](../web/src/lib/atSearch.ts) · [文件索引查询](../electron/fileIndexSearch.ts) · [测试](../electron/fileIndexSearch.test.ts) |
| 启动慢或中文输入卡顿 | 把读取环境、创建终端、引擎就绪和输入响应分开测量 | [Windows 环境](../electron/windowsPathEnvironment.ts) · [终端启动测试](../electron/pty.test.ts) · [输入性能测试](../web/src/components/console-input-performance.test.tsx) |
| 历史列表暂时缺项 | 先确认来源文件、项目范围和 WSL 是否可访问，再看缓存恢复和增量索引 | [恢复逻辑](../electron/historyListRecovery.ts) · [列表恢复测试](../electron/historyListRecovery.test.ts) · [索引测试](../electron/indexer.test.ts) |
| Antigravity 有摘要却没有完整正文 | 检查是否有可读的会话记录。仅有加密的 `.pb` 文件时，摘要索引无法补齐原文 | [来源识别](../electron/agentSessions/antigravity/transcript.ts) · [内容解析](../electron/agentSessions/antigravity/parser.ts) · [测试](../electron/agentSessions/antigravity/transcript.test.ts) |
| 切换账号后显示旧额度 | 核对引擎、运行环境和请求顺序。缺少额度数据时不能推断额度无限 | [授权信息](../electron/providers/usageAuth.ts) · [账号测试](../electron/providers/usageAuth.test.ts) · [过期请求测试](../web/src/components/topbar/usage-request-order.test.tsx) |

运行单项测试时，在仓库根目录用 `npm run test -- <测试文件路径>`。例如，检查 AI 会话联动和首次提醒可运行

```sh
npm run test -- electron/aiControl/bridge.test.ts web/src/features/settings/startup-options.test.tsx
```
