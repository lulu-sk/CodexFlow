# 启动选项与首次提醒（含 AI 会话联动和 WSL 项目与会话）

**启动弹窗有 4 个可选项，历史栏另有 1 条 WSL 项目和会话更新提醒。** 两处分别记录用户的选择。

## 启动弹窗里有哪些选项

主窗口把当前适用且还没确认的选项合在一起询问。全新配置通常显示 3 项，检查时已读到 Codex 历史则显示 4 项。升级后只缺 AI 会话联动的确认记录，就只问这一项。没有待确认项就不弹。

下表都以当前配置没有该项确认记录为前提。点击最后一列可直接看判断代码。行号变化时，在文件中搜索表里的字段名或下文的函数名。

| 弹窗里的选项 | 还要满足什么条件 | 弹窗预选 | 判断代码 |
| --- | --- | --- | --- |
| 关闭 Claude Code 的非必要联网 | 无需使用过 Claude | 推荐，沿用现有设置。新配置默认勾选，表示限制非必要联网 | [claudeNonessentialTraffic](../web/src/features/settings/startup-options.ts#L34) · [默认值](../electron/settings.ts#L292) |
| 开启 YOLO 权限模式（跳过引擎权限确认） | 旧版引导没处理过。若还没有全局默认值，但已有内置引擎在用 YOLO 预设，也会跳过 | 推荐，优先用已保存的全局值。没有全局值时通常勾选，有内置引擎自定义启动命令时不勾选 | [yolo](../web/src/features/settings/startup-options.ts#L29-L42) · [旧设置迁移](../electron/settings.ts#L466) |
| Ultrafast 兼容模式（实验性） | 检查时已加载的历史列表里至少有一条 Codex 会话。只安装 Codex 不够 | 关闭，无推荐标记 | [codexUltrafast](../web/src/features/settings/startup-options.ts#L43) · [hasCodexHistory](../web/src/App.tsx#L8162) |
| 允许 AI 操作 CodexFlow | 无需任何引擎的历史记录 | **开启、推荐。保存成功后才生效** | [aiControl](../web/src/features/settings/startup-options.ts#L45) · [生效条件](../electron/settings.ts#L633) |

**AI 联动**　保持勾选并点「保存并继续」后，新开的内置 AI 会话才可联动。默认允许跨项目分派任务、读取回复、继续跟进，以及在引擎支持时替你回答问题、批准或拒绝操作。查看 [权限的默认设置](./session-status.zh-CN.md#为什么还会问我)。取消勾选再保存会停止所有窗口的联动，升级不会替你打开。旧版只写了开启值、没有确认记录时，仍先关闭并补问。[新会话检查](../electron/main.ts#L3473-L3478) · [关闭联动](../electron/main.ts#L8111)

**Claude Code 联网**　限制非必要联网只影响 CodexFlow 新开的 Claude Code 会话，正常对话仍需联网。使用可识别的标准启动命令时，CodexFlow 会在空闲时尝试后台更新。如果外部终端共用这套安装，下次启动也会用到新版本。[更新条件](../electron/main.ts#L1995-L2011) · [更新方式](../electron/claude/update.ts)

**YOLO**　旧版[引导记录](../electron/onboarding.ts#L57)看 `yoloPromptHandled`。只有全局默认值未设置且没有任何内置引擎使用 [YOLO 预设](../web/src/lib/providers/yolo.ts#L52)时，勾选保存才会替换现有内置引擎的启动命令。已有全局默认值时，只影响以后新增的内置引擎。取消勾选保留已有命令。[应用选择](../web/src/features/settings/startup-options.ts#L50) · [新增引擎](../electron/settings.ts#L510)

## 什么时候问，以后还会问吗

1. **启动时**　[主窗口检查](../web/src/App.tsx#L15738-L15755)会等启动检查结束、设置和更新等窗口关闭、Ultrafast 保存结束，再等约 1.8 秒。拿到确认列表且旧引导查询成功后，调用 [openStartupOptions](../web/src/App.tsx#L8234) 和 [getStartupOptions](../web/src/features/settings/startup-options.ts#L20)。独立标签窗口不弹。一次启动完成检查后，后来才加载的 Codex 历史要等下次启动再判断。
2. **保存时**　[saveStartupOptions](../web/src/App.tsx#L8278) 把开关值和本次展示项的确认记录一起保存。选开、选关都算确认。当前配置的 [settings.json（设置文件）](../electron/settings.ts#L204) 里，`confirmedStartupOptions` 保存已确认项，[更新时合并记录](../electron/settings.ts#L697)。只看到弹窗、未保存不算确认。保存失败可重试，或点「稍后再试」，下次启动再检查未保存的项。
3. **提前去设置页修改**　「设置 → 引擎与全局规则」里，[实际更改并保存](../web/src/App.tsx#L20521-L20525)全局 YOLO、AI 联动或 Ultrafast 会记为已确认。[首次从设置页开启联动](../web/src/features/settings/settings-dialog.tsx#L2986)还要点「开启并保存」。[Codex 图标的快捷开关](../web/src/App.tsx#L8253)也会记录 Ultrafast 的选择。单独改 Claude 联网设置不会写入确认记录，启动弹窗仍会按保存值询问。

## 启动时自动更新 WSL（Linux 子系统）项目和会话

历史栏和 Windows「设置 → 数据与存储 → 会话文件」共用「打开 CodexFlow 时自动更新 WSL 项目和会话」开关，沿用之前的历史更新偏好。

- **开启**后，每次打开 CodexFlow 都会自动读取 WSL 项目的分支、工作树和最新会话，可能会启动 WSL。
- **关闭**后，启动时保留已有历史。点击 WSL 项目或旁边的「WSL」按钮，会读取此仓库和同一发行版内已加入项目列表的关联工作树。通过 CodexFlow 启动 WSL 会话后，历史会自动更新。

开关关闭且还没有确认过偏好时，只要可见项目或历史列表中有 WSL 共享路径，历史栏就会询问一次。仅安装 WSL 不会触发提醒。点「开启」会立即启用自动更新，点「不用了」会保留当前设置。回答提醒或在设置页实际更改开关并保存后，不再询问。

- [提示条件和保存回答](../web/src/App.tsx#L17034-L17049) · [历史栏按钮](../web/src/App.tsx#L17188-L17197) · [中文文案](../web/src/locales/zh/history.json#L2-L7)
- [设置页开关](../web/src/features/settings/settings-dialog.tsx#L2570-L2579) · [开关与回答记录](../electron/settings.ts#L623-L625) · [后台读取 WSL 历史的条件](../electron/wslAccessPolicy.ts#L12-L14)
- [启动检查和按需补齐工作树](../web/src/lib/worktree-management.ts) · [关联工作树测试](../web/src/lib/worktree-management.test.ts)

## 如何核实

- [弹窗显示和推荐标记](../web/src/features/settings/startup-options-dialog.tsx#L66-L85) · [中文文案](../web/src/locales/zh/settings.json#L71-L97)
- [弹窗测试](../web/src/features/settings/startup-options.test.tsx#L14)覆盖三项和四项、升级补问、推荐标记、取消勾选、保存失败和重试。
- [设置页测试](../web/src/features/settings/settings-dialog.test.tsx#L240)核实提前开启时的确认。[主进程测试](../electron/settings.startup-options.test.ts#L54)核实没有确认记录时联动保持关闭。

在仓库根目录运行定向测试

```sh
npm run test -- web/src/features/settings/startup-options.test.tsx web/src/features/settings/settings-dialog.test.tsx electron/settings.startup-options.test.ts electron/settings-performance.test.ts
```
