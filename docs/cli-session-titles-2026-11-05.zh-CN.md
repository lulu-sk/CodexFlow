# CLI 会话标题接入调查

以下提交记录了各工具使用的会话标题字段。

| 工具 | 提交 | 明确标题来源 | 生成时机与限制 |
| --- | --- | --- | --- |
| Codex | `ede589336e` | `session_index.jsonl` 的 `id`、`thread_name` | 交互界面可自动生成标题，生成后才保存；云端由服务端负责，具体是否生成取决于运行模式与请求成功情况。 |
| Claude Code | `26382c0` | 会话 JSONL 中 `ai-title/aiTitle`、`custom-title/customTitle` | 更新记录确认自动命名；公开仓库没有完整核心实现，记录格式用 Codex 官方迁移解析交叉核对。部分非交互运行不生成标题。 |
| Gemini CLI | `89e9d25d6` | 会话 JSON 的 `summary`；JSONL 元信息或 `$set.summary` | 生成最多 80 字符的短摘要，通常在后续启动或列出历史时补充上一会话，不能承诺当前会话立即有标题。 |
| Grok Build | `2bdd1d6a` | `summary.json` 的 `generated_title`，兼容 `session_summary` | 自动生成后持久化；CLI 内手动改名也写入标题字段。 |

## 源码证据

- [Codex 标题生成](https://github.com/openai/codex/blob/ede589336e/codex-rs/tui/src/app/thread_title.rs)、[名称索引](https://github.com/openai/codex/blob/ede589336e/codex-rs/rollout/src/session_index.rs)、[新版元信息写入](https://github.com/openai/codex/blob/ede589336e/codex-rs/thread-store/src/local/update_thread_metadata.rs)。新版标题可独立于聊天文件更新，只监听聊天文件会漏更新。
- [Claude Code 更新记录](https://github.com/anthropics/claude-code/blob/26382c0/CHANGELOG.md)、[Codex 官方 Claude 迁移解析](https://github.com/openai/codex/blob/ede589336e/codex-rs/external-agent-migration/src/sessions/records_cla.rs)。`summary` 压缩记录不属于标题。
- [Gemini 摘要提示词](https://github.com/google-gemini/gemini-cli/blob/89e9d25d6/packages/core/src/services/sessionSummaryService.ts)、[摘要写入与触发规则](https://github.com/google-gemini/gemini-cli/blob/89e9d25d6/packages/core/src/services/sessionSummaryUtils.ts)、[启动后补充上一会话摘要](https://github.com/google-gemini/gemini-cli/blob/89e9d25d6/packages/cli/src/ui/AppContainer.tsx)。
- [Grok 标题持久化](https://github.com/xai-org/grok-build/blob/2bdd1d6a/crates/codegen/xai-grok-shell/src/session/persistence.rs)、[自动与手动改名优先级](https://github.com/xai-org/grok-build/blob/2bdd1d6a/crates/codegen/xai-grok-shell/src/session/storage/summary_write.rs)。

## CodexFlow 的实现边界

- 复用既有历史索引与会话绑定。只按引擎、会话编号精确匹配，不按最近时间猜标题，不接受渲染进程传入文件路径。
- 当前窗口有可自动命名的已绑定标签时，每 5 秒串行查询一次；文件签名未变时复用标题缓存。不额外调用模型，也不修改 CLI 数据。
- 标签名来源记录为 `default`（默认）、`agent`（代理）、`manual`（手动）。手动名称优先，编辑中不更新，异步响应必须仍匹配同一个会话。
- 来源标记随刷新、窗口移动持久保存。旧快照没有来源标记时一律保留旧名，避免覆盖此前的手动命名。用户指定名称的辅助终端也不自动改名。
- 标题缺失、损坏、无权限或生成失败时保持原名；不使用首条消息、终端窗口标题或压缩摘要兜底。
- 读取 JSON 最多 8 MiB；JSONL 最多读取末尾 8 MiB。超大旧会话的标题若落在范围外，本次不会采用，以免每次刷新扫描完整聊天记录。标题展示最多 160 个 UTF-16 代码单元，清理控制字符和换行。
- 参考源码更新不代表本机安装的 CLI 已升级；旧版未写出上述字段时不自动命名。

验证范围：文件夹具覆盖四家格式、独立索引更新、损坏文件、超大 JSONL 和请求校验；React 测试覆盖轮询、手动改名竞态、持久化与会话隔离。未通过真实在线 CLI 调用逐一验收。
