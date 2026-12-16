# AI 会话联动、审批与任务状态

## 怎样让两个会话传话

先在[启动选项](./startup-options.zh-CN.md)勾选「允许 AI 操作 CodexFlow」并保存，再开内置 AI 会话。说清楚用哪个项目、找谁、要不要回信就行。

- **还没开会话**　「在当前项目新开一个 Claude 会话，只发给它『请给登录页起个标题』，把回答带回来。」Claude 收到的任务正文是「请给登录页起个标题」。
- **已有会话**　「等刚才那个 Claude 忙完，再问它『还有更短的吗？』，把回答带回来。」重名时可以指定项目和标签编号。「2 号」指标签上显示的固定编号，拖动或换窗口后不变。「从左数第二个标签」才按当前位置查找。
- **马上补充**　「现在就跟刚才那个 Claude 说『标题最多六个字』。」AI 可以尝试插话，原任务会继续。

普通传话和回信复用输入框的发送流程，默认不加标签编号、进度或下一步指令。

取消计时只收起秒表，任务完成后仍会回信。按 Esc 也可能只是关掉菜单，CodexFlow 会等引擎确认中断。收到中断回信时，你会看到「【示例项目 · Claude #3】本轮任务已中断。」这样的提示，不会带上会话标题。

- **只提醒我**　完成时显示通知。
- **把回答带回来**　只把这轮回答发回原会话。
- **持续回传**　继续转发后续各轮的回复，并允许原会话继续发消息给同一个 AI。勾选审批设置只是允许这项操作，需要发起联动才会开始。

想来回两次，可以说「在当前项目新开一个 Claude 会话，让它给登录页起个标题。你看完后再请它缩到六个字以内，最后只给我定稿。」这样由当前会话收到回复后再追问。不要让两边互相自动回传，CodexFlow 会[阻止循环唤醒](../electron/aiControl/bridge.ts#L219-L226)。

## 对方忙时怎么办

默认等对方空闲后另起一轮。立即补充时，由接收方引擎决定何时读到。如果对方有待回答的问题或审批，或这次发送还要新设回传、提醒，联动会等到下一轮，避免把上轮结果当成新回复。

| 接收方 | 忙时要求立即补充 | 能否代答问题或代审批 |
| --- | --- | --- |
| Codex | 可补充到当前任务，也可能排队 | 仅支持能识别的提问和命令审批菜单 |
| Claude Code | 可在两次工具调用之间读到，也可能排队 | 专用回调可用时支持两者，否则只提醒 |
| Gemini CLI | 通常排队，开启中途补充功能后可插话 | 只支持单选问题，审批只提醒 |
| Grok Build | 引擎排队 | 两者都只提醒 |
| Antigravity | CodexFlow 等它空闲 | 不转发提问和审批 |

**已排队**表示还在等。**已提交**表示已交给引擎，无法据此判断对方已读。两种情况都不用重复发。联动队列已有 [32 条待处理项](../electron/aiControl/bridge.ts#L490-L493)时，新的排队请求会被拒绝。这个限制按条数计算，联动层没有给普通消息正文设固定字数上限。

[传话规则](../electron/aiControl/hint.ts) · [正文校验](../electron/aiControl/protocol.ts#L83-L88) · [忙时处理](../electron/aiControl/bridge.ts#L29-L38) · [排队和回传测试](../electron/aiControl/bridge.test.ts)

## 为什么还会问我

「设置 → 引擎与全局规则 → AI 操作权限」里有 17 项。勾选表示自动允许。一次请求涉及多项时，没放行的合在一起问。默认允许发起任务的 AI 替你回答问题、逐项批准或拒绝操作。只有接收方引擎支持、发起方请求了对应权限时，AI 才能代你决定。

| 默认选择 | 操作 |
| --- | --- |
| 自动允许（11 项） | 同组开会话或建工作区、同项目联系、只保存构建或运行命令、跨项目联系、跨组启动、让新开的 AI 会话继续创建会话或工作区、单独读取回复、持续转发消息、发回结果时附上下一步指令、代答问题、代审批 |
| 先问我（6 项） | 添加新项目、发送 `/` 或 `!` 开头的命令、运行工作区初始化命令、管理员操作、中断任务、关闭会话 |

随任务收一次回复和主动读取其他会话的回复可以分别设置。持续跟进也可能转发你后来亲自发起的任务。跨项目联系不会自动放行管理员操作。

确认时不勾选只允许这一次。勾选并确认后，今后所有项目都自动允许勾选的操作。升级保留已保存的选择。要使用上表的配置，在「AI 操作权限」里点「恢复默认」再保存，这会重置全部 17 项。也可以只勾选你需要的操作。

修改审批只影响新授权。要停止已有回传或代审批，取消对应联动或关闭联动总开关。系统、引擎和删除工作区仍有自己的确认。

[默认值](../electron/aiControl/permissions.ts#L4-L22) · [哪些操作要问](../web/src/lib/ai-control.ts#L24-L60) · [记住选择](../web/src/App.tsx#L13725-L13742) · [输入框与审批测试](../web/src/lib/terminal-send-app.integration.test.ts)

## 为什么还在计时或提前显示完成

先看消息从哪里发出。用 CodexFlow 输入框发送时，应用知道发送时机。直接在终端输入时，要等引擎报告开始。终端仍然开着，主任务也可能已经完成。

### 各引擎从哪里判断开始和结束

| 引擎 | 开始信号 | 完成条件和例外 | 核实入口 |
| --- | --- | --- | --- |
| Codex | `UserPromptSubmit` | `Stop` 表示主任务结束，旧版兼容 `notify`。`SubagentStop` 只代表子任务结束。各项分别按版本判断支持情况 | [版本判断](../electron/codex/config.ts) · [事件归属](../electron/codex/notifications.ts) · [测试](../electron/codex/notifications.test.ts) |
| Claude Code | `UserPromptSubmit` | `Stop` 是候选信号，还要确认终端稳定空闲。权限等待、工具调用和自动续跑要分别判断 | [事件](../electron/claude/notifications.ts) · [空闲判断](../web/src/lib/claude-turn-state.ts) · [测试](../web/src/lib/claude-turn-state.test.ts) |
| Gemini CLI | `BeforeAgent` | `AfterAgent` 对应一轮请求结束。一次工具调用结束不能当成整轮完成 | [事件](../electron/gemini/notifications.ts) · [测试](../electron/gemini/notifications.test.ts) |
| Grok Build | `UserPromptSubmit` | `Stop`、`StopFailure`、`StopCancelled` 分别处理完成、失败和取消。子任务单独判断 | [事件](../electron/grok/notifications.ts) · [测试](../electron/grok/notifications.test.ts) |
| Antigravity | `PreInvocation` | 只在主会话有标签编号且 `invocationNum === 0` 时启动计时，避免工具回传后重复开始。`Stop` 还要检查退出原因 | [事件](../electron/antigravity/notifications.ts) · [测试](../electron/antigravity/notifications.test.ts) |

Codex、Claude 和 Gemini 把开始事件单独写进 `codexflow_start_notify.jsonl`，避免旧版程序误报完成。改事件格式时要检查新旧版本共用脚本的情况。

## 按现象排查

- **完成通知落在错误标签**。先核实会话编号、标签绑定和事件来源。子任务完成不能结束主任务计时。见[通知归属测试](../electron/codex/notifications.test.ts)和[完成判断](../web/src/lib/codex-turn-completion.ts)。
- **看旧记录又提示失败**。终端缩放、历史翻页或局部重绘会再次输出旧错误。核对当前轮次、屏幕状态和同轮去重，下一轮新错误仍应生效。见[回放判断](../web/src/lib/codex-error-replay-guard.ts)和[屏幕测试](../web/src/lib/codex-error-screen.integration.test.ts)。
- **一直显示重连**。检查最新画面是否已恢复工作、压缩上下文或真正失败。恢复时保留本轮起始时间。见[终端画面](../web/src/lib/codex-tui-screen.ts)和[运行测试](../web/src/lib/codex-error-runtime.integration.test.ts)。
- **收到通知却没自动回传**。先确认请求了回传，联动仍有效。原会话忙时会等，输入框有草稿时不会替你按回车。空回复或以 `/`、`!` 开头的回复只提醒。见[回传与输入框检查](../web/src/App.tsx#L13499-L13540)。
