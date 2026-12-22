# 系统托盘设计

首版面向 Windows（视窗系统）。行号以仓库版本 `c546d3b` 为准，新增符号用“拟增”标注。验收见 [系统托盘验收](system-tray-acceptance.zh-CN.md)。

## 窗口与退出

### TRAY-01 实例托盘

在 `electron/main.ts` 的单实例锁、`app.whenReady` 和 `will-quit` 之间管理 `electron/tray.ts`（拟增）的 `createTray / destroyTray`。每个正常应用实例持有一个强引用，辅助进程不创建。默认显示，不设 GUID（固定图标标识）。使用适配系统深浅色和缩放的 ICO（图标文件）。单击打开并聚焦主窗口，双击结果相同，不反向隐藏。最小化仍进任务栏。首次收起成功按通知偏好提示一次恢复方法。图标创建失败或已销毁时禁止隐藏，恢复主窗口并提示，仍可取消或退出。

### TRAY-02 设置与持久化

`electron/settings.ts` 的 `AppSettings / getSettings / updateSettings` 拟增实例字段 `trayEnabled=true`、`closeAction=ask`（仅 ask、hide、quit）、`shortcutsDisabled=false`、`trayHintShown=false`。旧配置缺项补默认。由 `electron/main.ts` 的 `settings.update` 校验、保存和同步，失败回显实际值。同步 `web/src/types/host.d.ts` 的设置接口、`web/src/App.tsx` 的 `SettingsDialog` 保存回调和 `web/src/features/settings/settings-dialog.tsx:324 SettingsDialog` 的常规分组。关闭图标前先显示已隐藏的主窗口，禁选第二档并将已选第二档持久化回第一档，重新启用不自行改回。禁用快捷键单独保存，设置页永远能恢复。

### TRAY-03 主窗口关闭三档

`electron/main.ts:2771–2804` 的主窗口 `close / closed` 和 `ptyManager.getActiveSessionCount()`，结合 `electron/recording/session.ts:401 publishStatus` 对应的主进程实际阶段判断。活动任务严格为 **活动终端数大于 0，或录屏中，或录屏已暂停**。空闲终端也计入。预约、未读、准备、保存阶段不单独触发询问。保存中真正退出仍须等待保存结果。

|关闭主窗口时|无活动任务|有活动任务|
|---|---|---|
|有活动任务时询问（默认）|退出整个实例|现有确认框显示［取消］［收起到托盘］［退出应用］和“记住选择”|
|收起到托盘|隐藏，不弹框|隐藏，不弹框|
|退出应用|沿用原退出流程，退出整个实例|沿用原退出确认条件和草稿保护，不出现收起选项，录屏按 TRAY-07 保存|

取消不改变窗口、任务和设置。记住收起或退出后分别写入第二、三档。未勾选维持原档。托盘关闭时收起按钮不可用。主窗口 × 和 Alt+F4（关闭窗口）同路。拦截普通关闭，在隐藏或整实例退出之间选择，禁止只销毁主窗口。隐藏保留主窗口引用、分离窗口与贴图，关闭分离窗口沿用原行为。取消及保存失败均中止此次关闭。

### TRAY-04 确认框与真正退出

- `electron/main.ts:1362 confirmQuitWithActiveTerminals` 和 `electron/locales/quitConfirm.ts getQuitConfirmDialogTextForLocale` 的原生回退同步支持动作及记住选项。复用 `web/src/App.tsx:9893 onQuitConfirm` 的保存草稿和失败提示。仅录屏时允许终端数为零，禁用 `electron/quitConfirmBridge.ts:86` 的最少一个终端假设。隐藏时先让确认框可见。
- 扩展 `electron/quitConfirmBridge.ts QuitConfirmRequestPayload / registerQuitConfirmIPC / requestQuitConfirmFromRenderer`、`electron/preload.ts:301,324` 与 `web/src/types/host.d.ts:1444,1446 onQuitConfirm / respondQuitConfirm`。传入触发来源、终端数、录屏阶段、可否收起，返回取消、隐藏、退出及记住选择。校验发起窗口、请求令牌、可选动作，拒绝过期和重复响应。超时按现有接管逻辑回退，不能同时出现两个有效确认框。
- `electron/main.ts:3262 before-quit` 拟增 `requestInstanceQuit`，统一处理主窗退出决议、托盘退出、应用菜单退出、更新重启。显式退出绕过关闭偏好，保留相应中断确认。分开记录正在确认、已确认、正在真正退出。先锁住重复请求，获得确认，再等录屏保存，放行前即使零终端也设置退出标记。仅放行后清理终端、通知、索引和全部窗口。取消或失败撤销退出意图，不重复确认、不留下无主窗口的实例。

### TRAY-05 特殊退出与恢复

`electron/main.ts:2774 isRendererRecoveryClosingWindow` 及 `window-all-closed` 的白屏重建保护优先，不将重建当普通关窗或退出。保留 `setupAppMenu` 中窗口关闭与应用退出区别。接入 `electron/update/updater.ts:221 requestRestart / handoff` 和 `electron/main.ts:3059 forceQuit`，保存成功前不交接更新，失败清除重启意图。Windows 正式版只通过托盘提供显式退出，不新增应用菜单退出项。

系统关机或注销时，`electron/main.ts:2661` 在 `query-session-end`（系统请求结束会话）尽早尝试停止并保存，不阻止系统结束，不等待用户确认。沿用 `session-end` 和 `electron/update/updater.ts registerUpdateIPC` 的结束标记，不转隐藏、不重启。保存失败或被系统中断时保留恢复登记和分片，下次正常启动由 `electron/main.ts:3135` 调用 `electron/recording/session.ts:54 recoverRecordings` 尝试恢复。

### TRAY-06 激活与定位

`electron/main.ts:3076 handleSecondInstance`、`electron/notifications.ts:605 focusTab` 和拟增 `electron/tray.ts openTarget` 复用 `electron/windowActivation.ts activateWindowPreservingState`。手动同实例再启动恢复主窗，保留外部打开项目参数。带 `--login-start` 的二次启动按 TRAY-23 静默返回。任务按实例、当前所属窗口、标签和本轮标识重新核对，迁移后跟随新窗口，目标已关闭则提示失效并刷新，不误选其他会话。保留最大化、全屏、草稿和焦点。点击只定位，不代答、不批准。

## 录屏与后台任务

### TRAY-07 录屏停止并保存

`electron/recording/session.ts prepareRecording` 内复用 `stop:420 → complete:539` 及子进程结束处理（约 811–826 行）。拟增 `stopAndSaveForQuit` 暴露可等待的单次结果。录制和暂停均先停止，保存中共享在途结果，避免再次发送停止、重启录制或丢弃。以校验及必要转封装后的成片成功发布（`complete` 中 `fs.link(publish, file)`）为保存成功判据。分轨或编辑工程写入失败沿用原有警告，不阻止退出。不能用图标消失、子进程结束或窗口关闭代替发布成功。普通退出或更新重启时，成片未发布成功则中止退出，提示错误并保留恢复材料。关机、注销按 TRAY-05 处理。现有 `win.on("close"):1116` 只会拦截并暂停，不能单独满足退出要求。

### TRAY-08 合并录屏控制

改 `electron/recording/session.ts controls:465 / updateTray:479 / release:502 / publishStatus:401`，复用 `pause / stop / restoreBar / send`。应用托盘存在时插入录屏区，禁用或不可用时保留临时录屏托盘。切换时先建后撤，保证始终有鼠标停止入口。状态由录制阶段决定，解除对私有托盘变量的依赖。暂停、继续、停止并保存、恢复浮条和重叠提示、目标失效时重选应用及异常提示全部保留。主页面无响应时仍可直接操作。结束只移除录屏项或销毁临时图标。

### TRAY-09 后台连续性

`electron/main.ts:2645 backgroundThrottling` 和主窗关闭分支仅隐藏窗口，保留终端、通知桥和索引。复用 `electron/main.ts:1162–1190 ScheduledMessageQueue / scheduledMessages.tick` 以及 `web/src/features/scheduled-messages/use-scheduled-messages.ts:31 dispatchDue` 的领取、发送和完成回报。按原会话发一次，保留附件、迟到和取消规则。真正退出沿用取消预约语义。对比最小化和隐藏资源消耗，不新增托盘轮询。

### TRAY-10 原始计数与会话摘要

`web/src/App.tsx:4243 syncTaskbarBadge` 发送未按显示偏好裁剪的失败、完成未读、运行数。仅 `electron/notifications.ts:441 updateBadge` 执行徽标开关和优先级。其 `onSetBadge / refreshCounts:489–515` 汇总窗口，向 `electron/historyReconciler.ts:1440 setHistoryReconcilerActiveTaskCount` 传真实运行数，保留第 435 行调度规则。托盘分类不改变原计时器的运行口径。

扩展 `electron/preload.ts` 和 `web/src/types/host.d.ts` 的 `notifications.setTaskbarBadgeState`，随状态变化同步最小摘要，包含标签、本轮、引擎、项目简称、会话简称、状态和时间。主进程从发送端确定窗口，校验来源、类型和长度，页面销毁清除贡献，迁移去重。隐藏的窗口也更新。不得传入正文、命令或完整路径。

### TRAY-11 菜单与图标

拟增 `electron/tray.ts buildMenu / updateIcon`。Windows 右键读取内存快照，现场构建原生菜单并弹出，不缓存菜单、不在展开时持续刷新、不读取历史库。显示顺序如下，空组和多余分隔线消失。

1. 打开应用和最近会话同组，中间无分隔线。最近会话按 TRAY-24 排重。录屏时在该组下方单列录屏区及已用时。
2. “需要你处理”下平铺前五条，优先审批、回答、需要关注、失败，同类按等待时间从长到短。超出项进入“更多待处理”。只展示有依据的状态。
3. 运行中、已完成各用子菜单，显示数量。已完成仅包含未读。按标签去重，每条只出现一次。运行时长现场计算。
4. 截图、贴图、恢复贴图。下一组为“禁用快捷键”或“恢复快捷键”和设置，最后单列退出应用。开关使用普通菜单项，文字表示点击后的动作，不预留勾选列。空闲时共三条分隔线。
5. 图标优先级为录屏（含暂停）、需要处理（含未确认失败）、运行中、普通。动画和静态回退按 TRAY-25。悬停显示应用名、多实例时的实例简称、非零分类数量、录屏与禁用提示，不显示正文。继续遵守现有系统通知和提示音偏好。

### TRAY-12 工具与设置入口

`electron/feedback/client.ts:71 registerCapture`、`web/src/features/capture/entry.tsx:19 useScreenshot` 复用 `start("input") / pastePin / restorePin` 和独立截图的隐私遮挡、互斥、剪贴板空值处理。鼠标命令与 `capture:shortcut` 按键来源分开，禁用快捷键仍可点菜单。设置先激活主窗口再调 `web/src/App.tsx:7968 setSettingsOpen`。拟在 `electron/preload.ts` 与 `web/src/types/host.d.ts` 增 `onTrayCommand`，限制命令枚举和接收窗口。

## 五个引擎的等待状态

### TRAY-13 等待与已读分离

在 `web/src/App.tsx:4850 handleAgentAttention` 去重后、前台免提醒返回前记录按标签和轮次的待处理状态。参考 `attentionSnapshotRef` 与 `web/src/lib/ai-control-input.ts:6 controlAttentionKind`，不能把上次提醒快照直接当作仍在等待。忽略旧轮、子代理和错绑会话。按以下表派生托盘分类，不修改计时器的四种基础状态。

|事件|等待项处理|
|---|---|
|点击通知、只展开菜单或只切换标签，未同时满足前台条件|保留|
|所属窗口可见、已聚焦且选中目标标签，三项同时满足|清除无可靠回执的“需要关注”。有可靠回执的“等待回答”和“等待审批”保留|
|输入、粘贴、方向键、数字单键、回车、向终端写入成功|保留，不推断已经回答或批准|
|已提交回答、已完成审批、恢复执行|只依据 TRAY-14 至 TRAY-18 的同轮可靠回执。解除阻塞不等于批准成功|
|同轮换成另一类阻塞|原子替换旧请求，不短暂显示运行中|
|本轮结束（含失败）、被中断、新一轮开始、会话关闭|清除旧等待，依结果进入未读、失败、运行或移除。恢复已有计时器不算新轮|

清除入口为 `web/src/App.tsx startAgentTurnTimer:3292 / completeAgentTurnTimer:3335 / interruptAgentTurnTimer:3576 / failAgentTurnTimer:3626 / cancelAgentTurnTimer:3677` 及清理标签快照处 4198。无可靠回执统一显示“需要关注”，前台查看或表中最后一行任一轮次边界均可清除。在同文件 `isAppForeground:4263 / activeTabId` 效果 9321–9329、`handleFocus:9384 / acknowledgeAgentTurnFailure:3709` 中统一要求可见、聚焦且选中目标才自动清除“需要关注”、清未读或确认失败。收到提醒时已满足三项条件则当场视为已查看，不留下提示点。只清本次提醒，不改变任务状态，不推断已回答或批准。真正的新提醒可再次出现。

### TRAY-14 Codex

`web/src/App.tsx:5853–5895 processCodexProgramStatus` 解析主会话状态，忽略带子标识的记录。回答由 `blocked/question` 进入等待回答，审批由 `blocked/permission` 进入等待审批。两者分别要求前态是对应的阻塞类型，后态由同函数 5859–5861 的 `signalControlTurn(..., "resumed")` 确认离开该阻塞或切换类型。切换时替换，结束和中断走公共规则。该信号确认请求已解除，不能区分同意、拒绝或撤销。仅收到 `electron/codex/config.ts:19 ATTENTION_NOTIFICATIONS` 对应的终端提醒、缺主会话状态时降级“需要关注”，按 TRAY-13 前台查看或轮次边界清除。

### TRAY-15 Claude

`electron/claude/notifications.ts:306–323,527 CLAUDE_HOOK_SCRIPT` 和钩子注册处。回答入口为 PreToolUse 的 AskUserQuestion 或 Notification 的 elicitation_dialog，审批入口为 permission_prompt。两者只有请求，分别均无完成回执。UserPromptSubmit 是新轮信号，不能当审批或回答确认。经 `web/src/App.tsx:9859 handleAgentAttention` 显示“需要关注”，在前台查看该标签或到达任一轮次边界时清除。

### TRAY-16 Gemini

`electron/gemini/notifications.ts:344–355 GEMINI_HOOK_SCRIPT` 中 Notification 的 ToolPermission，details.type 为 ask_user 表示提问，其他走审批。另有 `web/src/App.tsx:5917,5976 processPtyNotificationChunk` 终端提醒。回答无确认，`captureControlInput:5833` 读取题面和 14172–14178 返回 submitted 只表明本地已发送；审批无完成事件。两类均显示“需要关注”，在前台查看该标签或到达任一轮次边界时清除，BeforeAgent 仅在确认新轮时有效。

### TRAY-17 Antigravity

`electron/antigravity/notifications.ts:207–224,427 ANTIGRAVITY_HOOK_SCRIPT` 只接主会话首个 PreInvocation 与 Stop 等轮次事件。无独立提问、审批或二者的完成回执。仅当绑定标签收到 `web/src/app/app-shared.tsx:1760 isAgentAttentionMessage` 识别的终端提醒，经 `web/src/App.tsx:5976 processPtyNotificationChunk` 才显示“需要关注”。无提醒不猜测等待。工具回传后的再次调用不算新轮。在前台查看该标签或到达任一轮次边界时清除。

### TRAY-18 Grok Build

`electron/grok/notifications.ts:384–425 emitNotifyRecord` 中 pre_tool_use 或 pretooluse 的 ask_user_question、AskUserQuestion 为提问，notification 的 permission_prompt 为审批。没有回答确认，也没有审批确认。经 `web/src/App.tsx:9859 handleAgentAttention` 显示“需要关注”。在前台查看该标签或到达任一轮次边界时清除，其中 idle_prompt 已映射为中断，不能推断同意。

## 实例快捷键

### TRAY-19 全局注册与归属

- `electron/feedback/captureShortcuts.ts:23 claim` 在写入归属文件及产生新令牌前检查禁用状态。禁用者聚焦主窗、分离窗或贴图均不能抢占。第 49 行 `bind` 先调用 `release:40` 清空重试、监听和本实例已注册键，再判断禁用并返回。第 71 行注册和延迟派发再验禁用与归属。失焦、配置刷新、无响应、页面恢复均不可绕过。恢复按最新配置和现有归属规则重绑，不抢其他实例。
- `electron/recording/session.ts:465–471 controls` 同一判断只包围按键注册。切换时立即注销或重绑录屏键，分离 `release:502` 中的按键释放，不拆掉控制通道、浮条或停止菜单。两处均为应用命令。真实释放系统按键，不只忽略回调。恢复时逐键报告冲突，未冲突键可用。禁用时所有托盘项及录屏提示去掉按键文字，恢复按实际可用配置显示。`electron/tray.ts buildMenu` 和 `electron/recording/session.ts menu` 用 `accelerator` 右对齐截图、贴图、恢复贴图及录屏 F9、F10 的完整组合键，显式设置 `registerAccelerator: false`，不拼空格、不额外注册。冲突键只在冲突提示中出现。

### TRAY-20 前台快捷键判断

渲染进程只在 `web/src/features/capture/entry.tsx useScreenshot` 内读取本实例开关，通过 `electron/preload.ts` 和 `web/src/types/host.d.ts` 同步设置初值与变更。`key:59` 在拦截按键前判断，`onShortcut:84` 在处理已排队的全局事件前复查同一开关。禁用时不消费按键，不影响鼠标命令、快捷键配置录入及其他界面内按键。无需改动开发菜单或给其他页面增加判断。

### TRAY-21 禁用范围

仅控制以下六个键。反馈键只有前台处理路径，不新增全局注册。开关按实例保存，重启后保留。

|索引|文件|行号与符号|分类|分支|
|---|---|---|---|---|
|K01|`electron/feedback/captureShortcuts.ts`|71 bind|应用命令|截图 insert、贴图 pin、恢复贴图 restore|
|K02|`electron/recording/session.ts`|471 controls|应用命令|Ctrl+Alt+F9 暂停或继续、Ctrl+Alt+F10 停止保存|
|K44|`web/src/features/capture/entry.tsx`|key:59（第 74 行监听）、84 onShortcut|应用命令|配置的截图、贴图、恢复贴图、仅前台反馈键及延迟按键通知|

## TRAY-22 国际化

新增 i18n（国际化）键统一放在 `web/src/locales/en/common.json` 的 `tray` 下，同步 `web/src/locales/zh/common.json`。表中省略 `common:tray.` 前缀。拟在 `electron/tray.ts buildMenu` 按 `electron/i18n.ts getCurrentLocale / onLocaleChanged` 读取同一词表，原生回退同步 `electron/locales/quitConfirm.ts QUIT_CONFIRM_LABELS`。切换语言更新悬停及下一次菜单。

|键|en（英文基线）|zh（中文）|
|---|---|---|
|title|System tray|系统托盘|
|enabled|Show the tray icon|在系统托盘显示图标|
|closeAction|When closing the main window|关闭主窗口时|
|ask|Ask when tasks are active|有活动任务时询问|
|hide|Hide to tray|收起到托盘|
|quit|Quit application|退出应用|
|remember|Remember my choice|记住选择|
|hint|Click the tray icon to reopen the window.|点击托盘图标可恢复窗口。|
|unavailable|Tray unavailable. The window will stay open.|托盘不可用，窗口将保持打开。|
|open|Open {app}|打开 {app}|
|exit|Quit {app}|退出 {app}|
|attention|Needs your attention ({count})|需要你处理（{count}）|
|more|More pending ({count})|更多待处理（{count}）|
|approval|Waiting for approval|等待审批|
|question|Waiting for an answer|等待回答|
|notice|Needs attention|需要关注|
|failed|Failed|执行失败|
|running|Running ({count})|运行中（{count}）|
|completed|Completed ({count})|已完成（{count}）|
|expired|This session is no longer available.|该会话已失效。|
|disable|Disable shortcuts|禁用快捷键|
|disabled|Turns off capture, pin, restore, feedback and recording shortcuts for this instance.|停用当前实例的截图、贴图、恢复贴图、反馈和录屏控制快捷键。|
|restore|Restore shortcuts|恢复快捷键|
|conflict|Shortcuts unavailable: {keys}|以下快捷键不可用：{keys}|
|recording|Recording · {time}|正在录屏 · {time}|
|paused|Recording paused · {time}|录屏已暂停 · {time}|
|reselect|Reselect application|重新选择应用|
|toolbar|Restore toolbar (overlap will be recorded)|恢复浮条（重叠部分会被录制）|
|lost|Recording paused. Reselect an application or stop and save.|录屏已暂停，请重新选择应用或停止并保存。|
|saveBeforeQuit|Recording will stop and be saved before quitting.|退出前将停止并保存录屏。|
|saveFailed|Recording could not be saved. The app is still running.|录屏保存失败，应用未退出。|

复用 `common:cancel`、`common:quitConfirm.*`、`settings:title`、`capture:title / pin / restorePin / rec.stop / rec.pause / rec.resume`。仅录屏时不显示虚构终端数。

## 首版增补

### TRAY-23 按实例开机自启

- 在 `electron/settings.ts AppSettings / getSettings / updateSettings` 增加 `launchAtLogin`（登记意愿）与 `hideOnLogin`（启动后收起到托盘），默认均关闭。后者仅在前者开启且托盘启用时可选。`electron/instance.ts:118 bootstrapProfileUserData` 创建新实例时剔除复制来的自启意愿、收起选项及旧登记路径，避免继承主实例自启。已存在的实例各自保存。
- `electron/instance.ts:49 parseProfileFromArgv / :178 applyInstanceProfile` 保留请求的实例标识。`electron/main.ts:3035–3036` 在申请实例锁前判断，带 `--login-start` 且因关闭多开而忽略非默认实例请求时立即静默退出，不修改登记。重新开启多开后原登记自动恢复生效。`handleSecondInstance:3076` 对带此标记的二次启动直接返回，不激活窗口、不另开实例。
- `electron/main.ts:3036,3185` 在实例锁成功、主窗创建前接入拟增 `electron/loginItems.ts syncLoginItem / readLoginItem`。只处理 Windows 正式应用主进程，开发模式、辅助进程和未获得锁的进程不登记也不清理。以 `electron/instance.ts getActiveProfileId / normalizeProfileId` 生成独立稳定的登记名，含默认实例。每次启动已开启的实例都用当前 `process.execPath` 及参数数组 `--profile <实例标识> --login-start`（拟增登录启动标记）重新登记同名项，名称不含目录。关闭时仅移除本实例项。路径和参数由主进程确定，不接受页面传入命令行。
- 重登前读取系统原状态，搬迁时用上次成功登记路径辅助查询，写后按当前路径回读。使用 `app.getLoginItemSettings({path,args}).launchItems`，核对当前用户范围、名称、路径、参数和 `enabled`。不能用忽略参数的 `executableWillLaunchAtLogin` 代表某个实例。使用 `app.setLoginItemSettings` 修正路径时保留任务管理器的禁用决定，不自动改为启用。只有用户明确重新开启才恢复。搬迁等场景下，`electron/loginItems.ts readLoginItem` 可按登记名只读查询当前用户的 `StartupApproved`（启动批准状态）注册表项。查不到对应项按未被禁用处理，是否已登记仍独立判断。拒绝访问等查询错误显示状态未知。不得直接写入该注册表项。
- `web/src/features/settings/settings-dialog.tsx SettingsDialog` 常规区显示系统实况和子选项。打开设置、返回焦点及写入后刷新，区分未登记、已启用、已被系统禁用、状态未知。拟增 `electron/main.ts settings.loginStatus`、`electron/preload.ts` 与 `web/src/types/host.d.ts settings.getLoginStatus`，只返回本实例状态，写入走现有 `settings.update`，失败显示实际结果。
- `electron/main.ts createWindow:2615 / forceShowWindow:2164 / handleSecondInstance:3076` 仅本次系统登录启动且两项已开、应用托盘创建成功才隐藏。初始 show、最大化、全屏、ready-to-show 及 800 毫秒和 3 秒兜底均不得闪窗或抢焦点，照常加载页面。托盘关闭、创建失败或不可用时正常显示。手动启动、点击恢复及外部打开请求不受静默标记阻挡。移动绿色版后须先从新目录启动一次才能修复登记。

### TRAY-24 最近会话

- 拟在 `electron/tray.ts refreshRecent / buildMenu` 维护每实例有界摘要缓存。启动索引就绪、历史增删改、会话活动及任务分组变化时，利用 `electron/indexer.ts:1769 getIndexedSummaries` 和 TRAY-10 的活动摘要异步更新。按最近活动时间倒序，同时间按稳定键排序。沿用 `electron/agentSessions/shared/sessionPagination.ts:10 getHistoryPageCursor` 的 key，与 `web/src/App.tsx:1000 historySessionPageCursor` 对齐，使用已绑定的会话身份关联不同窗口，不以标题判断。按实例和历史可见范围过滤，不缓存正文。先排除需要你处理、运行中和已完成，再去重、取前五条。组别改变时补位，旧异步结果不得覆盖新快照。
- 右键仅从内存按最新分组再排重，不查库、不读文件、不等待索引。最近会话紧接打开应用，与其同组，底部固定“打开历史中心…”，缓存为空仍保留入口，入口不占五条。点击时 `electron/tray.ts openTarget` 重新核验。仍打开则按 TRAY-06 定位到当前所属标签，哪怕已迁移。已关闭且历史存在时用 `electron/preload.ts / web/src/types/host.d.ts onTrayCommand` 发送受限历史选择，`web/src/App.tsx setShowHistoryPanel / openHistorySidebarSession:7867 / openHistorySession:7139` 展开对应详情。只读，不创建终端、启动引擎或续聊。历史已删除则提示失效并移出。底部入口只打开历史中心，不触发会话执行。

### TRAY-25 四态图标与动画

`electron/tray.ts updateIcon` 拟增 `stopAnimation`，按以下顺序取首个匹配项。每实例最多一个播放定时器，先停旧再切换。复用按系统主题、缩放预绘并预加载的图标帧，播放时只按索引切图，不实时绘制、访问磁盘或刷新菜单。首版建议运行每秒 4 帧、16 帧一圈，提示点每秒明暗交替一轮、3 秒后常亮，作为验收基准。

|优先级|条件|允许动画|禁用动画|
|---|---|---|---|
|1 录屏|正在录制或暂停|静态录制标志|同左|
|2 需要你处理|等待、需要关注或未确认失败|进入时短闪，随后常亮提示点|常亮提示点|
|3 运行中|存在运行分组条目|缓慢旋转|静态运行帧|
|4 普通|其余，含仅有完成未读|静态品牌图标|同左|

`electron/settings.ts AppSettings` 与 `web/src/features/settings/settings-dialog.tsx SettingsDialog` 增 `trayAnimation=true`，按实例保存。参照 `web/src/lib/working-indicator-motion.ts:16,50 startWorkingIndicatorMotion` 读取并监听系统减少动态效果偏好，主窗经拟增 `electron/preload.ts / web/src/types/host.d.ts app.reportReducedMotion` 报给 `electron/main.ts app.reportReducedMotion`，校验主窗来源和布尔值。系统关动画优先，不改用户偏好。偏好未就绪时用静帧。主窗隐藏不能暂停托盘所需的状态同步。

进入静态状态、闪烁结束、应用或系统关闭动画、托盘销毁、退出时立即清除播放定时器和过期回调。状态降级重新按优先级选择帧。同态快照、主题切换、重新打开菜单不重置闪烁截止时间。恢复动画时仍在运行才恢复旋转，已常亮的同一提醒不补闪。

### 增补国际化键（沿用 TRAY-22）

继续使用 `common:tray.` 前缀和相同的中英文文件。

|键|en（英文基线）|zh（中文）|
|---|---|---|
|launchAtLogin|Start at sign-in|开机自启|
|hideOnLogin|Start in the system tray|启动后收起到托盘|
|loginOn|Enabled|已启用|
|loginOff|Not registered|未登记|
|loginDisabled|Disabled in Task Manager|已在任务管理器中禁用|
|loginUnknown|Startup status unavailable|无法确认自启状态|
|loginError|Could not update the startup entry.|更新自启登记失败。|
|recent|Recent sessions|最近会话|
|openHistory|Open history…|打开历史中心…|
|animation|Animate the tray icon|托盘图标动画|
|motionOff|Animations are disabled by the system.|系统已关闭动画效果。|
|enabledHelp|View tasks, open recent sessions, take screenshots and control recording.|可查看任务、打开最近会话、截图和控制录屏。|
|animationHelp|The icon spins while tasks run and blinks when you are needed.|任务运行时转动，需要处理时闪烁。|
|closeHelp|Tasks keep running while the window is in the tray.|收起到托盘后，任务继续运行。|
|loginHelp|Starts this instance when you sign in to Windows|登录 Windows 后自动启动当前实例|
|loginUnsupported|Not available in development mode.|开发模式下不可用。|
|hideOnLoginHelp|Keeps the main window hidden after an automatic start.|开机自启后不弹出主窗口。|

## 不在范围内

- 全局快捷键唤起、暂停通知和提示音、快速新建会话、预约消息入口、快速输入浮窗。
- 自定义菜单排序、引擎用量、多个实例共用托盘。
- 全屏游戏或指定应用时自动禁用快捷键、自定义左键、右键或中键动作。

## 待确认

无。
