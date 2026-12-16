# 应用内更新与故障恢复

[Windows x64 绿色版](../electron/update/transfer.ts)支持原地更新。开发环境、安装版和其他平台不走绿色版的文件替换流程。

## 什么时候提示更新

- [主窗口](../web/src/App.tsx)在启动时检查，之后每 6 小时检查一次。独立标签窗口和更新预览不参加定时检查。[版本查询](../web/src/lib/about.ts)默认优先使用 24 小时内缓存的 `config9.json`，所以每次检查不一定都发出网络请求。
- [提示逻辑](../web/src/features/update/use-app-update.ts)在启动时对同一版本只主动弹一次。定时检查刷新顶栏提示。选择「跳过此版本」后，会记录跳过的版本。仍可在「关于」中手动检查。

## 下载、替换和恢复

1. [下载模块](../electron/update/download.ts)从官方 GitHub 发布页查询对应版本的 `CodexFlow-vX.Y.Z-win-x64-portable.zip`，核对附件地址、大小和 SHA-256（文件摘要）。只接受符合要求的附件。发布时要保留压缩包内的[文件清单](../electron/update/types.ts)。
2. 下载并校验后，可以稍后退出或重启完成更新。有终端任务时先保存工作。其他实例还在使用同一程序目录时，先退出这些实例。[更新调度](../electron/update/updater.ts) · [交接校验](../electron/update/transfer.ts)
3. [更新助手](../electron/update/apply.ts)按[替换记录](../electron/update/swap.ts)处理备份和回滚。更新中断后重新打开应用，[启动检查](../electron/update/startup.ts)会检查未完成的任务。
4. 如果出现「重试恢复」，保留程序目录中的 `.cf-update` 和提示中的备份。关闭占用文件的进程后重试。排查时查看 `.cf-update/apply.log` 和 `recovery-required.json`，后者记录失败文件及备份位置。

## 在本机预览更新说明

把下面的示例保存到仓库的 `.tmp/update-notes.json`，只放 `latest` 对象里的字段。`version` 和 `notes` 必填，`notesLocales` 可选。

```json
{
  "version": "1.2.3",
  "notes": "改善历史加载速度。",
  "notesLocales": { "zh": "改善历史加载速度。", "en": "History loads faster." }
}
```

在仓库根目录新开的 PowerShell 窗口中运行。关闭预览后关闭该窗口，避免下次启动继续使用预览配置。

```powershell
$env:CODEXFLOW_UPDATE_PREVIEW = (Resolve-Path -LiteralPath '.tmp/update-notes.json').Path
npm run dev
```

预览使用独立的临时配置。[预览工具条](../web/src/features/update/update-preview-bar.tsx)可切换语言、主题和更新阶段。修改草稿并保存后，[文件监听](../electron/update/preview.ts)会重新读取，格式错误时保留上一份有效内容。

[下载校验、替换、回滚和预览测试](../electron/update/update.test.ts)
