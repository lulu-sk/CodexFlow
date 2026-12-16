# 启动选项与首次提醒（含 AI 会话联动和 WSL 会话历史）

**启动弹窗有 4 个可选项，历史栏另有 1 条 WSL 会话历史提醒。** 两处分别记录用户的选择。

## 启动弹窗里有哪些选项

主窗口把当前适用且还没确认的选项合在一起询问。全新配置通常显示 3 项，检查时已读到 Codex 历史则显示 4 项。升级后只缺 AI 会话联动的确认记录，就只问这一项。没有待确认项就不弹。

下表都以当前配置没有该项确认记录为前提。点击最后一列可直接看判断代码。行号变化时，在文件中搜索表里的字段名或下文的函数名。

| 弹窗里的选项 | 还要满足什么条件 | 弹窗预选 | 判断代码 |
| --- | --- | --- | --- |
| 关闭 Claude Code 的非必要联网 | 无需使用过 Claude | 推荐，沿用现有设置。新配置默认勾选，表示限制非必要联网 | [claudeNonessentialTraffic](../web/src/features/settings/startup-options.ts#L34) · [默认值](../electron/settings.ts#L292) |
| 开启 YOLO 权限模式（跳过引擎权限确认） | 旧版引导没处理过。若还没有全局默认值，但已有内置引擎在用 YOLO 预设，也会跳过 | 推荐，优先用已保存的全局值。没有全局值时通常勾选，有内置引擎自定义启动命令时不勾选 | [yolo](../web/src/features/settings/startup-options.ts#L29-L42) · [旧设置迁移](../electron/settings.ts#L466) |
| Ultrafast 兼容模式（实验性） | 检查时已加载的历史列表里至少有一条 Codex 会话。只安装 Codex 不够 | 关闭，无推荐标记 | [codexUltrafast](../web/src/features/settings/startup-options.ts#L43) · [hasCodexHistory](../web/src/App.tsx#L7682) |
| 允许 AI 在 CodexFlow 里协作（AI 会话联动） | 无需任何引擎的历史记录 | **开启、推荐。保存成功后才生效** | [aiControl](../web/src/features/settings/startup-options.ts#L45) · [生效条件](../electron/settings.ts#L633) |

**AI 联动**　保持勾选并点「保存并继续」后，新开的内置 AI 会话才可联动。取消勾选再保存会一直关闭，升级不会替你打开。旧版只写了开启值、没有确认记录时，仍先关闭并补问。关闭并保存后，已有联动也会停止。[新会话检查](../electron/main.ts#L3401-L3404) · [关闭联动](../electron/main.ts#L7917) · [17 项联动审批的默认值](../electron/aiControl/permissions.ts#L4)。这 17 项不会逐项弹首次提醒，实际操作时才按[审批设置](./session-status.zh-CN.md#为什么还会问我)判断。

**Claude Code 联网**　限制非必要联网只影响 CodexFlow 新开的 Claude Code 会话，正常对话仍需联网。使用可识别的标准启动命令时，CodexFlow 会在空闲时尝试后台更新。如果外部终端共用这套安装，下次启动也会用到新版本。[更新条件](../electron/main.ts#L1995-L2011) · [更新方式](../electron/claude/update.ts)

**YOLO**　旧版[引导记录](../electron/onboarding.ts#L57)看 `yoloPromptHandled`。只有全局默认值未设置且没有任何内置引擎使用 [YOLO 预设](../web/src/lib/providers/yolo.ts#L52)时，勾选保存才会替换现有内置引擎的启动命令。已有全局默认值时，只影响以后新增的内置引擎。取消勾选保留已有命令。[应用选择](../web/src/features/settings/startup-options.ts#L50) · [新增引擎](../electron/settings.ts#L510)

## 什么时候问，以后还会问吗

1. **启动时**　[主窗口检查](../web/src/App.tsx#L14879-L14896)会等启动检查结束、设置和更新等窗口关闭、Ultrafast 保存结束，再等约 1.8 秒。拿到确认列表且旧引导查询成功后，调用 [openStartupOptions](../web/src/App.tsx#L7754) 和 [getStartupOptions](../web/src/features/settings/startup-options.ts#L20)。独立标签窗口不弹。一次启动完成检查后，后来才加载的 Codex 历史要等下次启动再判断。
2. **保存时**　[saveStartupOptions](../web/src/App.tsx#L7798) 把开关值和本次展示项的确认记录一起保存。选开、选关都算确认。当前配置的 [settings.json（设置文件）](../electron/settings.ts#L204) 里，`confirmedStartupOptions` 保存已确认项，[更新时合并记录](../electron/settings.ts#L697)。只看到弹窗、未保存不算确认。保存失败可重试，或点「稍后再试」，下次启动再检查未保存的项。
3. **提前去设置页修改**　「设置 → 引擎与全局规则」里，[实际更改并保存](../web/src/App.tsx#L19579)全局 YOLO、AI 联动或 Ultrafast 会记为已确认。[首次从设置页开启联动](../web/src/features/settings/settings-dialog.tsx#L2986)还要点「开启并保存」。[Codex 图标的快捷开关](../web/src/App.tsx#L7773)也会记录 Ultrafast 的选择。单独改 Claude 联网设置不会写入确认记录，启动弹窗仍会按保存值询问。

## 启动时自动更新 WSL（Linux 子系统）会话历史

历史栏会显示「打开 CodexFlow 时自动更新 WSL 会话？」这条提醒。**“启动时”指自动更新的时间。** 即使已确认全部启动选项，只要以下三个条件同时满足，历史栏仍会询问。

1. 还没开启启动时自动更新 WSL 会话历史。
2. 当前配置没有保存过对这条提醒的回答。
3. 当前可见的历史列表里至少有一条会话的文件位于 WSL 共享路径。仅安装 WSL 不会触发提醒。

点「开启」会打开自动更新，点「不用了」会保持原设置。两种选择都会立即尝试保存，保存成功后不再问。之后可在 Windows 的「设置 → 数据与存储 → 会话文件」里修改「打开 CodexFlow 时就更新 WSL 会话」。单独修改设置里的开关不会改写这条提醒的回答记录。

- [显示条件 showWslHistoryPrompt](../web/src/App.tsx#L16125-L16126) · [历史栏按钮](../web/src/App.tsx#L16265-L16274) · [中文文案](../web/src/locales/zh/history.json#L2-L7)
- [保存回答 answerWslHistoryPrompt](../web/src/App.tsx#L16112-L16123) · [开关与回答记录](../electron/settings.ts#L615-L619) · [后台读取 WSL 历史的条件](../electron/wslAccessPolicy.ts#L12-L14)
- [设置页开关](../web/src/features/settings/settings-dialog.tsx#L2531-L2539) · [开关与回答互不覆盖的测试](../electron/settings-performance.test.ts#L93-L102)

## 如何核实

- [弹窗显示和推荐标记](../web/src/features/settings/startup-options-dialog.tsx#L66-L85) · [中文文案](../web/src/locales/zh/settings.json#L71-L97)
- [弹窗测试](../web/src/features/settings/startup-options.test.tsx#L14)覆盖三项和四项、升级补问、推荐标记、取消勾选、保存失败和重试。
- [设置页测试](../web/src/features/settings/settings-dialog.test.tsx#L240)核实提前开启时的确认。[主进程测试](../electron/settings.startup-options.test.ts#L54)核实没有确认记录时联动保持关闭。

在仓库根目录运行定向测试

```sh
npm run test -- web/src/features/settings/startup-options.test.tsx web/src/features/settings/settings-dialog.test.tsx electron/settings.startup-options.test.ts electron/settings-performance.test.ts
```
