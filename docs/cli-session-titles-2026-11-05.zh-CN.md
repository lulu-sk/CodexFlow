# 会话标签为什么没有自动改名

**手动起的名字会保留。** 从历史恢复的标签沿用历史列表里的显示名。只有默认命名或已由引擎命名的标签，才会跟随引擎更新。编辑标签名时会暂停更新。

如果标签名没变，按顺序检查下面三项。

1. **引擎是否支持**　目前读取 Codex、Claude Code、Gemini CLI 和 Grok Build 的标题。Antigravity 不在[自动改名范围](../web/src/features/history/use-agent-tab-titles.ts#L42-L46)内。
2. **会话是否已经绑定**　当前窗口按引擎和会话编号匹配，约每 5 秒检查一次。不会用最近的对话猜标题，也不会另调模型生成标题。
3. **工具是否写出了标题**　写入可能滞后。文件缺失、损坏、无权读取或旧版本没写相应字段时，保持原名。首条消息、终端标题和压缩摘要都不会拿来补位。

## 各引擎读取什么

下表的链接指向调查时的版本。当前识别规则见[标题解析](../electron/agentSessions/titles.ts#L33-L47)。

| 引擎 | 标题来源和容易忽略的情况 | 上游依据 |
| --- | --- | --- |
| Codex | 按 `id` 读取 `session_index.jsonl` 的 `thread_name`。标题可以独立于聊天文件更新 | [Codex 标题生成](https://github.com/openai/codex/blob/ede589336e/codex-rs/tui/src/app/thread_title.rs) · [名称索引](https://github.com/openai/codex/blob/ede589336e/codex-rs/rollout/src/session_index.rs) · [新版元信息写入](https://github.com/openai/codex/blob/ede589336e/codex-rs/thread-store/src/local/update_thread_metadata.rs) |
| Claude Code | 读取 `custom-title/customTitle` 和 `ai-title/aiTitle`，优先采用自定义标题。`summary` 压缩记录不算标题 | [Claude Code 更新记录](https://github.com/anthropics/claude-code/blob/26382c0/CHANGELOG.md) · [Codex 官方 Claude 迁移解析](https://github.com/openai/codex/blob/ede589336e/codex-rs/external-agent-migration/src/sessions/records_cla.rs) |
| Gemini CLI | 读取 `summary` 或 `$set.summary`。有时下次启动或列出历史才补写上轮摘要 | [Gemini 摘要提示词](https://github.com/google-gemini/gemini-cli/blob/89e9d25d6/packages/core/src/services/sessionSummaryService.ts) · [摘要写入与触发规则](https://github.com/google-gemini/gemini-cli/blob/89e9d25d6/packages/core/src/services/sessionSummaryUtils.ts) · [启动后补充上一会话摘要](https://github.com/google-gemini/gemini-cli/blob/89e9d25d6/packages/cli/src/ui/AppContainer.tsx) |
| Grok Build | 读取 `summary.json` 的 `generated_title`，兼容 `session_summary` | [Grok 标题持久化](https://github.com/xai-org/grok-build/blob/2bdd1d6a/crates/codegen/xai-grok-shell/src/session/persistence.rs) · [自动与手动改名优先级](https://github.com/xai-org/grok-build/blob/2bdd1d6a/crates/codegen/xai-grok-shell/src/session/storage/summary_write.rs) |

## 排查读取和刷新

- **名称被覆盖**　核对 `default`（默认）、`agent`（引擎）、`history`（历史）或 `manual`（手动）。旧快照缺少来源时保留原名。历史改名只同步到仍绑定同一会话且使用历史名的标签，异步结果也要复核会话编号。
- **大文件读不到标题**　JSON 文件超过 8 MiB 时跳过。JSONL（逐行记录）首次或增量过大时只读末尾 8 MiB，较早的标题可能落在范围外。标题清理换行和控制字符后，最多保留 160 个 UTF-16 代码单元。
- **反复读取**　未变文件只查状态。追加时核对文件身份和原末尾 64 字节，重读未写完的末行。截断、替换或同大小重写会重新读取。并发读取同一文件时共享结果，最多缓存 128 个文件，每个保留最近更新的 50,000 条标题。

## 在 CodexFlow 中核实

[读取标题](../electron/agentSessions/titles.ts) · [刷新和应用标题](../web/src/features/history/use-agent-tab-titles.ts) · [各引擎格式测试](../electron/agentSessions/titles.test.ts) · [标签联通测试](../web/src/features/history/agent-tab-titles.integration.test.tsx)
