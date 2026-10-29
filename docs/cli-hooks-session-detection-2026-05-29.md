# CLI Hook 会话结束检测调研（2026-05-29）

## 结论

CodexFlow 用 hook 判断“本轮代理是否完成”，核心目标不是判断 CLI 进程退出，而是判断一次用户请求对应的 agent turn 已经结束。

- Claude Code：继续使用 `Stop` 判断主代理完成，机制正确。
- Gemini CLI：继续使用 `AfterAgent` 判断本轮代理完成，机制正确。
- OpenAI Codex：新版应使用 `Stop` 判断主代理完成；`SubagentStop` 只能作为“子代理完成”提醒，不能结束主任务计时。旧版不支持新版 hooks 时才回退到 legacy `notify`。

## OpenAI Codex

### 当前可用 hook

本地源码 `G:\Projects\OpenAICodex\codex\codex-rs\hooks\src\lib.rs` 列出的事件：

- `PreToolUse`
- `PermissionRequest`
- `PostToolUse`
- `PreCompact`
- `PostCompact`
- `SessionStart`
- `UserPromptSubmit`
- `SubagentStart`
- `SubagentStop`
- `Stop`

配置格式在 `config.toml` 的 `[hooks]` 下，例如：

```toml
[[hooks.Stop]]
[[hooks.Stop.hooks]]
type = "command"
command = "node /path/to/codexflow_lifecycle_notify.cjs"
timeout = 5
```

### 对“会话结束”的准确性

`core/src/hook_runtime.rs` 的 `run_turn_stop_hooks` 逻辑明确区分：

- 根线程/root turn 结束：触发 `Stop`
- thread-spawned 子代理结束：触发 `SubagentStop`
- 内部/合成子代理：不暴露用户 lifecycle hook

因此 CodexFlow 的主任务完成检测应只把 `Stop` 当作结束信号。`SubagentStop` 如果当成主任务结束，会在子代理回复完成时提前中断主任务计时。

TUI 中用户按 `Esc` 主动中断属于前端中断计时场景，不应依赖 `Stop`。从 Codex 源码路径看，`Stop` 是正常 turn stop hook；主动 abort 不等价于正常完成。

### 版本策略

CodexFlow 采用保守阈值：

- `Stop`：Codex CLI `>= 0.116.0`
- `SubagentStop`：Codex CLI `>= 0.133.0`

实际运行时会执行 `codex --version`（兼容 `npx @openai/codex...` 启动命令）判断。如果探测失败或版本过低，不写新版 hooks，继续使用 legacy `notify`。

新版 hooks 支持信任状态，CodexFlow 写入 `hooks.state` 的 `trusted_hash`，避免用户每次手动确认自己的 CodexFlow lifecycle hook。

## Claude Code

### 常见 hook

本地 `G:\Projects\claude-code\plugins\plugin-dev\skills\hook-development\SKILL.md` 与校验脚本列出核心事件：

- `PreToolUse`
- `PostToolUse`
- `UserPromptSubmit`
- `Stop`
- `SubagentStop`
- `SessionStart`
- `SessionEnd`
- `PreCompact`
- `Notification`

### 对“会话结束”的准确性

Claude Code 的 `Stop` 是主代理准备停止时触发，适合作为 CodexFlow 的主任务完成信号。`SubagentStop` 是子代理停止，语义上不能结束主任务计时。

CodexFlow 当前 Claude 逻辑写 `Stop` hook 并监听 JSONL，是正确方向。

## Gemini CLI

### 当前可用 hook

本地 `G:\Projects\gemini-cli\docs\hooks\reference.md` 中包含：

- `BeforeTool`
- `AfterTool`
- `BeforeAgent`
- `AfterAgent`
- `BeforeModel`
- `AfterModel`
- `BeforeToolSelection`
- `SessionStart`
- `SessionEnd`
- `Notification`
- `PreCompress`

### 对“会话结束”的准确性

Gemini 的 `AfterAgent` 文档定义为“每轮模型生成最终响应之后触发”，适合判断本轮代理完成。`SessionEnd` 是 CLI 退出或清理会话，不适合用来判断每次任务完成。

CodexFlow 当前 Gemini 逻辑写 `AfterAgent` hook 并监听 JSONL，是正确方向。

## CodexFlow 当前实现

- Codex：根据实际 Codex CLI 版本选择新版 `Stop`/`SubagentStop` hooks 或旧 `notify`。
- Claude：使用 `Stop` hook。
- Gemini：使用 `AfterAgent` hook。
- `SubagentStop` 通知默认关闭；开启后通知内容会明确标记“子代理”，并尽量带 `agent_type` / `agent_id`。
- `SubagentStop` 不结束主任务计时、不增加主任务完成徽标、不触发自动提交。

## 终端直接提交时的开始检测（2026-10-27 补充）

直接在 CLI 终端输入请求，不会经过 CodexFlow 输入框的发送入口，因此需要准确的开始钩子来启动 working（工作中）计时。

| 引擎 | 开始钩子 | 接入条件 |
| --- | --- | --- |
| Codex | `UserPromptSubmit` | CLI `>= 0.117.0`；旧版不新增，版本探测失败时只保留已安装的钩子 |
| Claude Code | `UserPromptSubmit` | 用户提交请求；带子代理编号或类型的事件忽略 |
| Gemini CLI | `BeforeAgent` | 一轮请求开始；不使用每次模型调用或工具调用事件 |
| Grok | `UserPromptSubmit` | 接收 `user_prompt_submit`，忽略带子代理编号或类型的事件 |
| Antigravity | 不新增 | 官方已列出的事件中，没有准确的每轮用户提交事件；`SessionStart` 仅会话启动，`PreInvocation` 是每次模型调用前 |

源码依据：Codex 的 `codex-rs/core/src/hook_runtime.rs`、`codex-rs/hooks/src/events/user_prompt_submit.rs` 与 `schema.rs`；Gemini 的 `docs/hooks/reference.md`、`packages/core/src/core/client.ts`；Claude 的 `plugins/plugin-dev/skills/hook-development/SKILL.md`；Grok 的 `crates/codegen/xai-grok-hooks/src/event.rs` 与 `xai-grok-shell/src/session/acp_session_impl/turn.rs`。Codex 的引入提交为 `6fef421654`，已确认 `rust-v0.117.0` 包含该事件。

开始事件复用现有跨进程通道，使用独立的 `notificationKind: "started"`，不记录请求正文，也不触发完成通知、铃声或自动提交。重复开始保留当前计时起点；上一轮已经结束时，清理旧错误、重试次数和完成标记后开始新一轮。会话启动、子代理启动与工具调用均不作为主任务开始依据。

2026-10-29 修复新旧程序混用的兼容问题：Codex、Claude、Gemini 将开始事件写入独立的 `codexflow_start_notify.jsonl`，完成与等待输入事件继续使用原文件。旧程序不认识开始类型且会丢弃该字段，开始事件若进入旧文件，就会造成刚发送便显示完成。新程序同时监听两个文件，并兼容此前写在完成文件里的开始事件。Grok 的旧版桥接会拒绝未知事件，继续使用原文件。钩子脚本由多个版本共用，后续新增事件也必须检查旧版读取行为，不能只靠新字段隔离语义。

### Antigravity 官方文档核对

截至本次核对，[官方 Hooks 文档](https://antigravity.google/docs/hooks/) 同时覆盖 App、CLI 和 IDE，列出的事件为 `SessionStart`、`PreToolUse`、`PostToolUse`、`PreInvocation`、`PostInvocation`、`Stop`，没有列出 `UserPromptSubmit` 或 `BeforeAgent`。

`SessionStart` 明确只在新会话开始时触发一次，无法覆盖后续每轮请求。`PreInvocation` 在每次模型调用前触发，其 `invocationNum` 仅定义为从 0 开始的模型调用序号，未说明是否在每轮用户请求时归零；文档也未给出区分主任务与子代理的输入字段。因此不使用这些事件推断主任务开始，避免内部调用误触发工作中状态。

CLI 全局配置位置是 `~/.gemini/config/hooks.json`；`~/.gemini/antigravity-cli/settings.json` 中的钩子不会加载。可用 [`/hooks` 命令](https://antigravity.google/docs/cli/reference/) 检查实际加载的钩子。[官方更新日志](https://antigravity.google/docs/changelog/) 还记录过 `/btw` 侧边提问误运行用户钩子的修复，说明实际触发范围仍需按版本验证。
