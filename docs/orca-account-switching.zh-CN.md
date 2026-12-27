# CodexFlow 账号与额度 · 第一版

**实验性功能。仅通过模拟测试，尚未使用真实账号验证。使用风险由你自行承担。**

进入账号页前会显示风险提示。等 3 秒后可以确认进入，取消会留在原栏目。「不再提醒」默认不勾选，勾选并确认后才会记住，页内提示仍会显示。

进入 **设置 → 账号与额度**，选引擎，比较剩余额度和恢复时间。换号后列表不挪行。**API Key（接口密钥）沿用原设置。**

没装引擎时点「一键安装」，可看每一步的进度和日志，能取消或失败后重试。验证通过后回到账号页。

## 五个引擎怎么换号

| 引擎 | 其他账号的额度 | 换号操作 |
| --- | --- | --- |
| Codex | 用各自的有效备份查询，区分工作区 | 点「切换」并确认。共享后台可能需要重启。 |
| Grok Build | xAI 个人账号分开查。Cursor 登录只显示后台额度 | 已保存的 xAI 个人账号可直接切换。Cursor 登录或两种登录并存时走官方登录。 |
| Claude Code | 上次查看的时段及 Opus 额度 | 点「切换登录」，在[官方登录页](https://code.claude.com/docs/en/cli-reference)确认预填邮箱。 |
| Gemini | 企业项目上次查看的模型额度 | 企业授权保留 [/auth](https://geminicli.com/docs/reference/commands/#auth)，个人账号请用 Antigravity。 |
| Antigravity | 本机服务上次返回的模型组额度 | 点「切换登录」，完成[官方授权](https://antigravity.google/docs/install/?tab=cli)，到新终端核对账号和 [/usage（用量）](https://antigravity.google/docs/cli/commands/usage/)。 |

**只有一个账号？** 点「打开登录」使用另一个账号。Codex 登录生效后会自动更新当前账号和旧备份。其他引擎走官方登录时，回到应用会自动核对一次。若提前返回、读不到身份或限流，可点「已登录，刷新」重试。查不到或已过恢复时间的额度留空。

**为什么有些账号要重新登录？** Claude、Gemini 和 Antigravity 的身份、授权或后台可能分开保存。直接改写可能导致账号与额度错配。应用只在本机加密记录能核实的邮箱和用量，标明上次查看时间，不保存这三个引擎的登录凭据。

**后续能否做到一键切换？** 每个账号首次仍需官方授权。复用现有授权时，可优先验证下面的做法。

| 引擎 | 可验证的方向 |
| --- | --- |
| Claude Code | 官方支持用 [`CLAUDE_CONFIG_DIR`（配置目录）](https://code.claude.com/docs/en/authentication#credential-management) 隔离登录，适合让新会话按账号启动。设置和会话历史也随目录分开，接入时要明确说明。 |
| Gemini CLI | [`GEMINI_CLI_HOME`（主目录）](https://geminicli.com/docs/reference/configuration/#environment-variables) 可隔离文件。上游也支持用系统钥匙串保存授权。接入前需要验证企业项目、账号和凭据在不同目录下能否一起隔离。 |
| Antigravity | [官方登录](https://github.com/google-antigravity/antigravity-cli#authentication)和[共享后台](https://antigravity.google/docs/cli/agent-view/#shared-local-cli-server)都有公开说明。暂未确认官方的多账号隔离入口，继续走官方登录，并在新终端核对。 |
| Grok Build | 已保存的 xAI 个人登录支持切换。上游有[可指定认证文件](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-login/src/storage.rs)的逻辑，可验证新版 Cursor 登录是否能用独立目录启动。还要验证官方身份、续期和后台额度能否一一对应。 |

## 换号前要知道什么

1. **先备份。** 账号页会在换号前加密备份 Codex 和 Grok 的 xAI 个人登录，失败即停止。退出后可从有效备份恢复。关闭「自动记录账号」也会保护当前登录。Codex 旧明文备份在同步或切换时逐条加密。
2. **再确认是否重启。** Codex 共享后台可能还在用旧账号。先保存任务，查看可能断开的终端，再决定是否重启。外部工具也可能受影响。
3. **核对新终端。** 新开 Codex 终端，用 `/status`（状态）核对账号，尤其是跳过重启或后台状态未知时。取消设置不会撤销换号。

**Codex 授权失效时**，如果本机登录文件仍能确认个人账号和工作区，账号页会保留列表。可点「切换」使用其他账号，或点「打开登录」重新授权。应用会先加密备份原文件。同一账号已有其他登录凭据时，失效的登录会单独保存。备份无法恢复已被吊销的授权。

**Codex 切换受限时**，先检查登录方式和允许的工作区。全局配置和当前配置档都要允许目标账号。

**Codex 或 Grok 换号时**，如果其他工具同时更新了登录文件，应用会停止本次操作。请先刷新并核对当前账号，再决定是否重试。Linux 和 WSL（Linux 子系统）需要系统的 `/usr/bin/python3`（Python 3 解释器），替换已有登录时还需要文件系统支持原子交换文件名。

切换过程中如果断电或强制结束进程，登录目录中的临时文件或私有临时登录目录可能残留凭据。请先核对当前登录，勿分享这些文件。

**Grok 要看登录方式。** 旧版 xAI 个人账号只在确认切换时尝试续期备用登录，失败可重试。新版 Cursor 登录返回后自动核对一次邮箱。后台可能仍在用旧账号，额度和邮箱分开显示，请在新终端核对。

**Antigravity 也要核对。** [共享模式](https://antigravity.google/docs/cli/agent-view/)可能沿用旧登录。应用不会代停后台。选择 WSL（Linux 子系统）时，不显示 Windows 用量。顶栏仍可手选密钥档案。

## 借鉴什么，舍弃什么

- **借鉴 [T3 Code](https://github.com/pingdotgg/t3code/blob/d79492653acde68d23e3949cd38c5c22fe6ec84d/docs/user/providers-codex.md) 的凭据隔离思路。** CodexFlow 添加 Codex 账号时只临时隔离授权过程。授权完成后核对原登录和备份，再应用新登录。
- **借鉴 Orca 的[账号筛选](https://github.com/stablyai/orca/blob/d0ea8932dcc60124d16507afa9c7b3b31a541d27/src/main/providers/accounts/next-account-resolution.ts#L118-L276)和 [Grok 续期](https://github.com/stablyai/orca/blob/5482a0aef611c6b13d3f38ba1b3e9e4bdbb5f7d4/src/main/rate-limits/providers/grok/grok-cli-usage.ts)思路。** 由官方工具更新登录，合并重复请求，限制失败重试。备份和切换由 CodexFlow 独立实现。
- **暂不提供多账号并行运行。** 日常终端仍共享登录，换号可能影响已打开的终端。
- **不增加配置。** 下一个账号由你选（轮换顺序），额度用尽才建议换号（阈值），查询失败可手动刷新（重试次数）。旧对话不迁移，任务不重发。

## 设计预览

打开[账号与额度场景选择页](http://127.0.0.1:5197/preview/accounts/)，选择引擎和情景。首次风险提醒情景可测试倒计时、取消和「不再提醒」。

[五引擎多账号](http://127.0.0.1:5197/preview/?accounts&v1) · [额度耗尽](http://127.0.0.1:5197/preview/?accounts&v1&empty) · [安装进度](http://127.0.0.1:5197/preview/?accounts&v1&missing) · [失败重试](http://127.0.0.1:5197/preview/?accounts&v1&missing=fail) · [退出后恢复](http://127.0.0.1:5197/preview/?accounts&v1&signedOut) · [密钥模式](http://127.0.0.1:5197/preview/?accounts=antigravity&v1&key)

预览使用真实设置页和示例数据，刷新即可重置。不会安装软件、修改真实账号或重启服务。

预览服务未运行时，在仓库根目录执行 `npm run dev:web -- --host 127.0.0.1 --port 5197`（启动本机预览）。
