# CodexFlow 五个引擎的维护清单

**升级一个引擎，先试四件事**　发一条多行消息和一张图，切一次模型，连续追问两轮，恢复并搜索一条旧会话。确认正文完整、模型真的切换、每轮只提醒一次、回复回到原标签。哪一步异常，就查下表对应列。只改套餐或登录方式时，直接查“账号与额度”。

## 快速定位

表内是条目编号。先看对应引擎，再沿同一列查共用流程。**无需每次升级逐项跑完。**

| 引擎 | 启动与恢复 | 模型与档位 | 输入与终端 | 通知与协作 | 账号与额度 | 历史与清理 |
| --- | --- | --- | --- | --- | --- | --- |
| [共用流程](#共用流程) | 通01–04、通17 | 通05–06 | 通07–08、通18–20 | 通09–11 | 通16 | 通12–15 |
| [Codex](#codex) | C01–02 | C03–06 | C07–09 | C10–16 | C17–19 | C20–28 |
| [Claude Code](#claude-code) | L01–03 | L04–05 | L06 | L07–09 | L10–11 | L12–15 |
| [Gemini CLI](#gemini-cli) | G01 | G02 | G03–05 | G06–07 | G08–09 | G10–12 |
| [Antigravity CLI](#antigravity-cli) | A01 | A05–06 | A07 | A12–13 | A02–04 | A08–11、A14 |
| [Grok Build](#grok-build) | X01 | X04–05 | X06 | X07–08 | X02–03 | X09–12 |

### 什么时候查

| 触发 | 什么时候需要维护 | 先查什么 |
| --- | --- | --- |
| **升级**（39 项） | 终端画面、提示语、快捷键、模型查询或事件变了 | 对照新旧版本的原始输出，先查按文字、按键、字段或版本号判断的地方。 |
| **命令**（9 项） | 命令名、启动参数、权限默认值或恢复方式变了 | 新建和恢复分别试，检查是否误开新会话、跳过确认或把参数当成提问。 |
| **格式**（36 项） | 目录、配置、会话记录或数据库变了 | 对照新旧记录。先查能否认出会话，再查搜索、续接与删除范围。 |
| **服务**（12 项） | 模型上下架、套餐、登录或额度接口变了 | 本机没升级也可能出问题。核对实际账号、服务商、请求与返回字段。 |
| **环境**（5 项） | 安装渠道、程序位置、终端宿主或代理变了 | 只查受影响的安装和平台。 |

**只做联动验证**　定时发送、项目默认模型、跨窗口移交、自动提交、收藏和缓存，随它们依赖的输入或信号变化再[按影响复查](#按影响复查)。布局、图标、截图、翻译、反馈、版本发布及通用 Git（版本管理）操作不列入引擎清单。

**核对基线**　CodexFlow 1.1.0，初始代码快照 `e819ec5`，安装与启动核对至 `91d65ba`，WinGet 代理参数核对至 2026-12-30 [`49b1e94`](https://github.com/lulu-sk/CodexFlow/commit/49b1e94b75bd2306b178a9a3ca2e19ea2be08e89)，输入菜单核对至 2026-12-21 [`ae16e29`](https://github.com/lulu-sk/CodexFlow/commit/ae16e29eb904d1f7947f61367d584aa4993b2d5f)，技能发现核对至 2026-12-21 [`0ca6e45`](https://github.com/lulu-sk/CodexFlow/commit/0ca6e45e072e0df0f1e29b672c1a6ae8b7561b72)，技能补全与附件顺序核对至 2026-12-22 [`546ac77`](https://github.com/lulu-sk/CodexFlow/commit/546ac77db2dfda1165c032e67156973f3a0ff0c1)，终端选区核对至 2026-12-22 [`180e8ea`](https://github.com/lulu-sk/CodexFlow/commit/180e8eaf6fb2e03ea0b5a1c80012097a7b577195)，会话关联核对至 2026-12-21 [`e3375b4`](https://github.com/lulu-sk/CodexFlow/commit/e3375b4eec77e9084c5838e683f15b78b5f1b964)，模型查询与切换核对至 2026-12-29 [`72b49f3`](https://github.com/lulu-sk/CodexFlow/commit/72b49f31e7b3cfcdd2e9a9c5eaefece3dc5c1fdd)，Antigravity 密钥核对至 [`764149a`](https://github.com/lulu-sk/CodexFlow/commit/764149aa4caf3ad306cecfc8d4cde2466639e8cb)，Codex 和 Claude Code 通知钩子核对至 [`dadcba7`](https://github.com/lulu-sk/CodexFlow/commit/dadcba73af10a49ad9683d6f0bae614ab83ce8d8)，Gemini 和 Antigravity 通知钩子核对至 [`4ceb402`](https://github.com/lulu-sk/CodexFlow/commit/4ceb402a7534608133e7649468e5efb15a17ee16)，长文、预约和完成信号核对至 2026-12-25 [`5f2e8c4`](https://github.com/lulu-sk/CodexFlow/commit/5f2e8c4594cf4f637440c7e5d57d3bf9e6c3f7da)。共 101 项，其中 20 项共用、81 项为引擎专属。每行只标主要触发条件。日期为该行为的相关提交日（`%cs`），可能是首次接入或一次修复。变基会改变日期，不能据此推断上游发版日或最后实测时间。版本号和型号来自初始快照。

### 五个引擎的启动和完成信号

应用输入框发出回车只登记提交时间。无论从输入框还是直接从终端发送，都要等引擎的工作或完成信号才能计时。表中“编号”指引擎的会话编号，OSC（终端控制消息）和回调可能同时到达。

| 引擎 | 默认命令 · 恢复时追加 | 开始信号 | 如何区分完成和等待 |
| --- | --- | --- | --- |
| Codex | `codex` · `resume 编号` | `UserPromptSubmit` 或主任务 `working` | 有程序状态时看 `done`，`blocked` 仍在等待。另查 `Stop`、旧版 `notify` 和读屏，排除子任务及目标续跑。 |
| Claude Code | `claude` · `--resume 编号` | `UserPromptSubmit` 只登记候选。等提交钩子结束后的 `working`，或本轮稳定的 `done` | 主任务 `done` 稳定 2.5 秒才完成。若漏过工作状态，从提交时刻补计。无程序状态时核对 `Stop` 和终端空闲画面。 |
| Gemini CLI | `gemini` · `--resume 编号` | `BeforeAgent` | `AfterAgent` 对应整轮结束，工具退出、等待回答和审批都不能停表。 |
| Antigravity CLI | `agy` · `--conversation 编号` | 带标签的主会话首次 `PreInvocation` | `invocationNum` 为 0 才开始计时，`Stop` 还要看退出原因。 |
| Grok Build | `grok` · `--resume 编号` | `UserPromptSubmit` | 分开处理 `Stop`、`StopFailure`、`StopCancelled`、`SubagentStop`。 |

相关入口有[内置命令](../web/src/lib/providers/builtins.ts#L64)、[恢复参数](../web/src/App.tsx#L16870)、[程序状态解析](../web/src/lib/terminal-program-status.ts)和[任务状态说明](./session-status.zh-CN.md)。

### 从历史看，哪些地方反复出问题

| 反复变化的地方 | 仓库里的例子 | 下次一起检查 |
| --- | --- | --- |
| 完成通知 | `18fb4c5` 子任务误报 → `ed9ecce` 追问后漏报 → `00bca50` 连续任务漏报或缺正文 | 直接在终端提交、子任务、连续两轮、计时、回信、工作树自动提交 |
| 模型与速度 | `f9490c5` 适配 Codex 0.173.0 → `bff6377` 第三方清单刷新 → `6794a44` 菜单与终端不一致 | 普通终端、工作树和协作终端，用同一型号实际切换后再发消息 |
| 长文本 | `aaede7a` 超长文本 → `f93c074` Windows 多行 → `c3f05c0` 原生粘贴 | 输入框、定时发送和自动回信复用发送流程，检查实际收到的正文与次数 |
| 历史内容 | `120d30c` Gemini 逐行记录 → `18ecaf3` Antigravity 新版历史 → `4e52707` Claude 补充消息 → `e819ec5` Codex 超大记录 | 同一份记录同时看列表、详情、搜索、恢复、空会话判定和删除范围 |
| 登录与额度 | `c411c7b` Codex 账号协议、`7c41427` Claude 凭据缓存、`f93e622` Gemini 令牌续期、`b2521f8` Grok 计费字段 | 区分未登录、授权过期、套餐不支持和接口不可用，换账号后不沿用旧额度 |

## 共用流程

### 启动、权限和恢复

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [通01 找到正确的引擎](../electron/runtimeEnv.ts) | 环境 | 新建和恢复时，核对本机和指定 WSL（Linux 子系统）实际找到的程序。模拟 [Windows 环境查询](../electron/windowsPathEnvironment.ts#L69)超时后仍不返回。约 3 秒后，普通终端应沿用原环境继续启动，必须确认环境的账号操作应报错。再次新建时应重新查询。[执行 WSL 脚本](../electron/wsl.ts#L207)时，确认目录变量只由目标 `sh`（命令解释器）展开一次。在安装卡片中[切换或刷新发行版](../web/src/features/engine-install/use-engine-install.ts#L118)只读注册表，主动检测、安装或新建时才访问所选发行版。检测失败不能当作未安装，新建时沿用原启动流程，发行版消失时重新选择。 | 2026-12-30 [`ede9f50`](https://github.com/lulu-sk/CodexFlow/commit/ede9f50dd7e7dcc61c6f822fa74ad5029be2c8c3) |
| [通02 免确认模式](../electron/providers/yolo-presets.ts) | 命令 | 检查 YOLO（跳过权限确认）预设和关闭后的命令。Codex、Gemini、Grok 用 `--yolo`，Claude、Antigravity 用 `--dangerously-skip-permissions`。关闭后不应再带免确认参数。 | 2026-12-02 `5379f23` |
| [通03 全局规则与配置](../electron/providers/engineRules.ts) | 格式 | Codex 与 Grok 用 `AGENTS.md`、`config.toml`。Claude 用 `CLAUDE.md`、`settings.json`。Gemini 与 Antigravity 共用 `GEMINI.md`，配置分别在 `settings.json` 和 `antigravity-cli/settings.json`。改名时同步检查[规则补建](../web/src/features/settings/engine-files.tsx)及[工作树复制](../electron/git/worktreePostSetup.ts#L433)。 | 2026-12-14 `5bfce01` |
| [通04 带任务新建工作树](../web/src/App.tsx#L12756) | 命令 | AI 联动一律先启动引擎，首条任务排队，核对信任和输入框后才发送。手动创建时查[启动参数](../web/src/app/app-shared.tsx#L1372)，Codex 加 `--`，Claude 和 Grok 用位置参数，Gemini 和 Antigravity 用 `-i`。检查中文、引号、短横线和多行，CMD（命令提示符）换行转空格后按实际正文登记，空白不登记。Windows 五引擎和 WSL Gemini 的普通纯文本达到 1000 个 UTF-16 码元时先开终端再发送，Grok 带图也先开再发。核对[附件与斜杠命令顺序](../web/src/app/app-shared.tsx#L1346)。 | 2026-12-29 [`e7c1591`](https://github.com/lulu-sk/CodexFlow/commit/e7c1591a0866df874338f50315fdb8cb348c3109) |
| [通17 安装与复检](../electron/providers/installPlan.ts) | 环境 | 核对五个引擎的安装来源、命令和依赖。Windows 安装 PowerShell 7、Git 或 Node.js 时，核对 [WinGet 代理参数](../electron/proxyEnvironment.ts#L11)。只有管理员允许时才传 `--proxy`（指定代理）或 `--no-proxy`（直连）。未启用或读取失败时，安装日志应提示沿用 WinGet 自身的网络设置，安装只执行一次。带凭据的地址不得进入命令行。在 WSL 安装 Codex 要求 WSL 2，安装 Gemini 需要 Node.js 20 及以上和 npm（包管理器）。[安装后在原目标复检](../electron/providers/install.ts#L237)，重试跳过已装项。安装期间切换终端或发行版，完成后应保留新选择。 | 2026-12-30 [`49b1e94`](https://github.com/lulu-sk/CodexFlow/commit/49b1e94b75bd2306b178a9a3ca2e19ea2be08e89) |

### 模型选择和消息发送

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [通05 型号与推理档位](../electron/providers/modelCatalog.ts) | 服务 | 普通新型号能随清单自动出现时，无需逐个添加。改了别名、隐藏标记、默认值、强度或速度字段时，核对[清单来源](../electron/providers/modelDiscovery.ts)与旧书签，防止下架后误选。Windows 下五个引擎都试一次仅有 `.cmd` 的安装，核对[接收端实收参数](../electron/providers/modelDiscovery.test.ts)，确认使用系统命令解释器且不会优先执行项目中的同名程序。对照当前引擎菜单，固定推理档位的型号也要检查可选速度。冷启动时先打开[列表](../web/src/components/model-picker.tsx)，当前型号晚到也不能打断点选。 | 2026-12-29 [`72b49f3`](https://github.com/lulu-sk/CodexFlow/commit/72b49f31e7b3cfcdd2e9a9c5eaefece3dc5c1fdd) |
| [通06 切换命令与回执](../web/src/lib/providers/model-selection.ts) | 升级 | 新开看启动参数，运行中看[实际回显](../electron/providers/modelReceipt.ts#L36)、状态栏和会话文件。冷启动、失焦、窄屏和补全时，等重绘解析完再[识别输入框](../web/src/lib/providers/model-terminal.ts)。区分灰字建议与真草稿。草稿、审批页和退出后的命令行不能自动回车。未确认生效前不能发出待发正文。切走标签后再回传。分别试 Claude 的后台任务栏、Codex 普通档与 Ultra 档切换、Gemini 窄屏和 Vim 插入模式、Grok 全屏与简约模式、Antigravity 截短的灰字提示。主任务结束且输入框为空时，回信应只提交一次。另试忙时插话，确认审批、已有草稿和 Vim 命令模式不会触发自动回车。 | 2026-12-29 [`6907bd8`](https://github.com/lulu-sk/CodexFlow/commit/6907bd80b907c28a122b6a84037eaf70715b6083) |
| [通07 编辑、粘贴和提交](../web/src/lib/TerminalManager.ts#L2503) | 升级 | 普通、首条、预约和联动分别核对终端归属、空框、回显和原文。Windows 无附件、非 `/` 或 `!` 开头的普通正文达到 1000 个 UTF-16 码元时优先用[编辑助手](../web/src/lib/prompt-editor.ts)，Gemini 和 Antigravity 另见 G04、A07。预约和联动发给 Codex、Claude 的多行正文，不论长短都优先用助手。以引用结尾的正文（Codex 为 `@`、`$`，Claude 为 `@`），无论人工还是自动发送都改用粘贴。[选择菜单](../web/src/lib/providers/model-terminal.ts#L13)打开时，发送和只填都保留原稿。预约和联动遇到审批、提问或菜单时等待或停止。写入前和回车前都查审批，联动另查授权和错误。试[回车前授权](../web/src/lib/TerminalManager.ts#L2565)返回时恰有新输出，8 秒内等解析后重新授权，只粘贴一次、回车一次。持续有待解析输出直到超时，或重试期间撤权、弹出菜单时，不回车。发送途中打字时停止发送并交还按键，不代按回车。另试窗口在后台时发送。只填不提交，提交只发一次回车。试多行、长中文、末尾换行和撤销。核对[带空格和跨系统的附件路径](../web/src/App.tsx#L11127)，保留开头的斜杠命令与参数，普通正文和 Codex 仍按[原顺序拼接附件](../web/src/lib/providers/input-actions.ts#L39)。手动提交后查[最近发送](../web/src/features/send-recovery/records.ts#L50)的原文、附件路径、项目与标签信息和引用是否齐全，预约和联动不应入列。默认保留 10 条、3 天，超量先移除最早的，手动暂存不受影响。按附件拼接后的实际正文识别[斜杠命令和 Codex 以 `!` 开头的命令](../web/src/features/send-recovery/use-send-recovery.ts#L114)，手动提交后照常记录原文，跳过送达核对。 | 2026-12-27 [`8f63978`](https://github.com/lulu-sk/CodexFlow/commit/8f63978735d0e917b6c4f12265c2e08b684d35a8)、[`8b92a18`](https://github.com/lulu-sk/CodexFlow/commit/8b92a18ac2e52088e7facabb84529590e7ae9a81) |
| [通08 全屏历史与选区](../web/src/adapters/TerminalAdapter.tsx#L2501) | 升级 | 终端接管滚动或鼠标时，检查 Codex、Claude、Gemini、Antigravity 首尾跳转。五个引擎都要正反向拖选跨行中文，分别用右键和 `Ctrl+C` 复制，粘贴核对原文。检查[选区底色或反色变化](../web/src/adapters/TerminalAdapter.tsx#L240)，已有高亮不能算选区，右键重绘不能丢字。无选区时 `Ctrl+C` 仍能中断。Grok 更新说明页用 `Shift` 拖选。 | 2026-12-22 [`180e8ea`](https://github.com/lulu-sk/CodexFlow/commit/180e8eaf6fb2e03ea0b5a1c80012097a7b577195) |
| [通18 技能发现与调用](../electron/providers/skillSources.ts) | 格式 | 分别在 Windows 和 WSL 核对项目、个人及插件来源，检查[同名优先级和手动调用限制](../electron/providers/skillFiles.ts)。Codex 对照 `agents/openai.yaml` 的显示名、简介及内置插件分类，Claude 查关联工作树和嵌套命令，Gemini 查扩展开关，Antigravity 查版本和清单继承，Grok 查配置目录和重名别名。[选中技能](../web/src/lib/providers/input-actions.ts#L24)只改草稿，加载候选时按回车不能误发。Codex 用 `$调用名`，Claude、Antigravity 和 Grok 用 `/调用名`，检查正文中和已有技能后都能原位补全。Gemini 只解析开头的一条命令，已有命令时保留草稿并提示。 | 2026-12-22 [`546ac77`](https://github.com/lulu-sk/CodexFlow/commit/546ac77db2dfda1165c032e67156973f3a0ff0c1) |
| [通19 会话操作](../web/src/lib/providers/input-actions.ts) | 命令 | 分别试状态、压缩、工具连接和技能管理。注意 Gemini 用 `/stats` 和 `/compress`，Grok 用 `/mcps`。仅在终端输入为空时写入命令，确认完整回显后才回车。原生菜单未关闭时不得追加待发正文。 | 2026-12-21 [`ae16e29`](https://github.com/lulu-sk/CodexFlow/commit/ae16e29eb904d1f7947f61367d584aa4993b2d5f) |
| [通20 计划模式](../web/src/lib/providers/model-terminal.ts) | 升级 | 核对输入框旁的模式提示。未知时禁用，切换前后都要复核。Antigravity 进入时按 `Shift+Tab` 逐步检查中间模式，其他引擎用 `/plan`。退出时只切换一次，核对 Claude 和 Grok 的权限提示与退出后的实际模式。 | 2026-12-21 [`ae16e29`](https://github.com/lulu-sk/CodexFlow/commit/ae16e29eb904d1f7947f61367d584aa4993b2d5f) |

### 通知、计时和会话联动

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [通09 回调和终端通知](../web/src/App.tsx#L4996) | 升级 | 核对[回调配置](../electron/main.ts#L3455)、脚本参数和[事件文件](../electron/notifyLines.ts)，保留用户已有配置。Windows 优先找到旧版 Node.js 时，确认 Codex、Claude Code、Gemini 和 Antigravity 的[通知钩子](../electron/notificationHook.ts#L8)仍用内置 Node.js，应用路径失效时跳过执行，WSL 仍用发行版内的 Node.js。区分已提交、工作中、失败和取消。事件分片、换行或多源重复时，[区分待答与完成](../web/src/app/app-shared.tsx#L1768)，一轮只报一次完成。 | 2026-12-24 [`05163a8`](https://github.com/lulu-sk/CodexFlow/commit/05163a83c7ab7d64f4b06594d2cb2fe788cacf9f) |
| [通10 消息属于哪个标签](../web/src/lib/agent-completion-routing.ts) | 格式 | 核对会话号、轮次、标签、时间和目录。历史能打开也要查[本轮输入匹配](../electron/historyTurnInput.ts)与[会话归属](../electron/sessionOwnership.ts)。五引擎在同一标签连发两轮，再在引擎内新开对话发第三轮。前两轮应绑定同一会话，第三轮核对主进程确认、标签保存、历史定位和恢复均换成新编号。原生开始先到也要核对本轮正文，同目录双开输入相同，哪怕一方在另一方等待开始时已完成并关闭，也不能串台。前一个标签已绑定但任务未结束时，后开的标签发相同内容，也应绑到自己的会话。还有同文标签没开始执行时可以不绑定，但不能绑错。旧事件不得覆盖新会话。Claude 同轮迟到的提交钩子不能推后起点，本地命令后分别在 5 秒内和 30 秒后直接在终端提问，计时都应从本次回车开始。在应用和终端各试一次 `/model`，即使轮询撞上短暂工作又空闲的过程，也不应提前起表。持续执行的斜杠命令仍从回车起算。核对首问后附有大段请求记录时仍能定位，早到的本轮 `Stop` 正文也不能丢。 | 2026-12-27 [`b2e885d`](https://github.com/lulu-sk/CodexFlow/commit/b2e885d22654d5acc709920a65bed5a561966260) |
| [通11 忙时补充、代答和中断](../electron/aiControl/bridge.ts#L568) | 升级 | 核对各引擎的[排队和代答能力](./session-status.zh-CN.md#对方忙时怎么办)。Claude 审批和提问只允许[手动补充](../web/src/lib/providers/model-terminal.ts#L56)。确认已切到消息框或自定义回答才回车。窄屏另试长文件名让审批标题折行。审批长文折叠时核对新标记和换行数，旧标记、行数不符或混有旧稿都不能放行。Windows 下 Codex 忙时，普通档 `›` 和 Ultra 档 `»` 都要在 110 列和 48 列下分别发送「继续」、`!ls`（显示为 `! ls`）和含制表符、连续空格的短句，另试 `@`、`$` 引用结尾补空格。核对[光标所在输入框](../web/src/lib/send-echo.ts#L38)新增的完整短句（去掉首尾空白后不足 8 个 UTF-16 码元的单行正文），无边线也要核对。输入框里每个制表符按一个空格比对，连续空格逐个核对。内容不符时不回车，仅在[无法识别输入框](../web/src/lib/TerminalManager.ts#L1195)时沿用静默等待，回车前新画面只显示 `! l` 时不能提交 `!ls`。确认每条只回车一次。空闲和忙时分别试 `!sleep 6`、`!ls` 和折行的长 `!echo`，原文记入最近发送，执行中和结束后都不提示「暂未确认送达」。普通消息在两档下都应核对送达，缺少回执时仍应提示。核对历史和排队项时忽略画面未显示的制表符，最近发送里仍保留原文。连续排入两条相同正文时，[逐条核对新增回显](../web/src/features/send-recovery/use-send-recovery.ts#L20)。队列标题、旧条目重新折行或移入历史都不能算作新回执。[窗口领取投递后](../electron/aiControl/bridge.ts#L869)，普通消息等待 60 秒，带启动检查的首条任务等待 41 分钟。到期仍无结果时返回 `unknown`（未确认），迟到的回执可更新原结果。排队、已提交和未确认的消息都不重发。返回 `Not sent`（未发送）表示正文确定没有写入，检查标签后可以重发。代为中断只支持 Codex 和 Claude，按 Esc（退出键）可能只关菜单。[确认任务状态](../web/src/App.tsx#L14739)后再回报。提问或审批菜单识别不清就交给用户。 | 2026-12-30 [`9d6de8a`](https://github.com/lulu-sk/CodexFlow/commit/9d6de8ad5657560ffc315d1265460f928d41606b)、2026-12-27 [`8f63978`](https://github.com/lulu-sk/CodexFlow/commit/8f63978735d0e917b6c4f12265c2e08b684d35a8)、[`8b92a18`](https://github.com/lulu-sk/CodexFlow/commit/8b92a18ac2e52088e7facabb84529590e7ae9a81) |

### 历史、搜索和数据安全

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [通12 会话发现与项目列表](../electron/projects.fast.ts#L370) | 格式 | 改了目录、扩展名或工作目录字段，分别验证[历史索引](../electron/indexer.ts)、[增量刷新](../electron/historyReconciler.ts)和项目列表。项目快速扫描单独枚举 Codex、Claude、Gemini、Grok，未单独枚举 Antigravity。子任务不能替主会话决定项目。 | 2026-12-14 `362e901` |
| [通13 标题、问答与图片](../electron/agentSessions/shared/questions.ts) | 格式 | 核对用户输入、上下文、问题与工具结果的配对。检查[图片和路径](../electron/history-detail/relative-paths.ts)、预览和[自动标题](../electron/agentSessions/titles.ts)。手动标签名优先，其余标签和项目历史都先取[历史别名](../electron/agentSessions/shared/sessionLabel.ts)，再取引擎标题。标题晚到时列表要同步更新，排序和正文不变。Antigravity 只同步别名。 | 2026-12-24 [`d74c861`](https://github.com/lulu-sk/CodexFlow/commit/d74c86122a3c8b21ff2ba658c1130e3800975a22) |
| [通14 正文搜索和详情缓存](../electron/historySessionSearchText.ts#L25) | 格式 | 解析规则改变时分别评估[列表索引版本](../electron/indexer.ts#L500)、正文格式标识和[Codex 与 Claude 详情版本](../electron/history-detail/store.ts#L28)。用旧缓存、半行、超大记录和仅辅助文件变化的样本复查。核对[联动搜索](../electron/historySessionSearchWorker.ts)能组合标题和不同消息中的关键词。关闭正文搜索后只查摘要，界面搜索仍按原短语匹配。 | 2026-12-29 [`20db2dd`](https://github.com/lulu-sk/CodexFlow/commit/20db2dd8f3ecc7e4020d70d41f499774c27ec971) |
| [通15 判空和删除范围](../electron/main.ts#L6207) | 格式 | [扫描和删除前复查](../electron/historyEmptyCheck.ts)都要区分仅含上下文和仅含路径的记录，保留纯图片、工具交互和损坏记录。在两次确认之间追加正文，确认原文件保留。另测 Codex 网络图片、同名压缩文件，Claude 排队输入、命令和压缩摘要。按[父子关系](../electron/agentSessions/shared/relations.ts)核对分支、跨目录子项、孤立项及新增记录。**读不全或归属不明时停止清理，只用副本验证。** | 2026-12-25 [`c3a7bee`](https://github.com/lulu-sk/CodexFlow/commit/c3a7bee6a2bea1beb520ca92b95c5e775d6fcb2c) |

### 登录与额度

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [通16 订阅与密钥模式](../electron/providers/usageAuth.ts) | 服务 | 登录方式或服务商改变后，核对配置目录、环境变量和凭据优先级。密钥模式应隐藏订阅额度。Antigravity 另测启用 `gateway.enabled` 或设置 `AGY_LLM_GATEWAY_URL` 的情况。Grok 走[独立判断](../electron/grok/usage.ts)，其余四个引擎共用入口。 | 2026-12-21 [`764149a`](https://github.com/lulu-sk/CodexFlow/commit/764149aa4caf3ad306cecfc8d4cde2466639e8cb) |

## Codex

### 启动、模型与速度

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [C01 新版和旧版恢复](../web/src/App.tsx#L16244) | 命令 | 按[记录类型和会话号](../web/src/App.tsx#L16481)决定。新版按 `resume` 加会话号，旧记录按 `experimental_resume` 加路径。确认用旧版恢复时固定调用 `@openai/codex@0.31.0`，核对确认提示、压缩记录、带空格路径和意外退出恢复。 | 2026-12-16 `1d682a0` |
| [C02 后台程序定位与调试](../electron/codex/bridge.ts#L266) | 环境 | 终端可用但账号查询失败时，检查 `CODEXFLOW_CODEX_BIN`、Windows 安装包内的 `vendor` 和编辑器扩展中的备用程序。调试开关另查[日志变量](../web/src/providers/codex/commands.ts) `RUST_LOG=codex_tui=trace`。 | 2026-10-18 `c411c7b` |
| [C03 发现可用模型](../electron/providers/modelDiscovery.ts) | 升级 | 核对 `app-server --stdio`（本地服务）、初始化、`model/list` 分页与内置清单回退。对照 `serviceTiers`（服务档位）与旧字段，区分空列表和缺失字段。分别关闭 `fast_mode` 和 `ultrafast_mode`，检查[速度选项](../electron/providers/modelCatalog.ts#L68)。开关查询不响应时仍要显示模型，不能拖慢终端启动。会话指定清单时，用带空格和 `&` 的路径核对 `.cmd` 收到的 `-c` 参数。查询失败不能混入终端选不到的模型。 | 2026-12-29 [`72b49f3`](https://github.com/lulu-sk/CodexFlow/commit/72b49f31e7b3cfcdd2e9a9c5eaefece3dc5c1fdd) |
| [C04 切模型、强度和速度](../electron/codex/modelReceipt.ts) | 升级 | 新开用 `--model` 和 `model_reasoning_effort`，运行中用 `/model … --reasoning=` 和 `/model --speed=`。核对 `Model changed to`（切换提示）、状态栏及 `thread_settings_applied` 记录。`service_tier=priority` 对应快速档。AI 新开 Codex 会话和工作区时，核对 `service_tier`（速度档位）。未指定时不继承父会话速度，指定后须核实型号、强度和速度再发任务，核对失败不发送。书签或只调强度的回执缺少速度时，保留可用的[闪电菜单](../web/src/components/model-speed.tsx)，速度未知时不勾选。换型号后不能沿用原速度。对照新旧[状态栏](../web/src/lib/providers/model-selection.ts) `GPT-6.3 Astra xhigh ·` 和 `GPT-6.3-Astra xhigh ·`，最新行缺档位或为 `default` 时不能采信上方旧值。慢启动时核对第 40、60 秒的补查。 | 2026-12-29 [`afc7bc5`](https://github.com/lulu-sk/CodexFlow/commit/afc7bc5d3994a25ee79d680aa8ccf9bc1826ed0d) |
| [C05 Ultrafast 极速档名单](../electron/codex/ultrafastCatalog.ts#L16) | 服务 | 内置补档逻辑逐个匹配 `gpt-6.2-sol`、`gpt-6.2-astra`、`gpt-6.3-astra`。新型号、改名及官方已提供档位时检查 `service_tiers` 和默认档，防止漏加或重复。 | 2026-12-18 `6794a44` |
| [C06 第三方模型清单与开关](../electron/codex/ultrafastCatalog.ts#L96) | 升级 | 仓库用 `0.174.0-alpha.6` 判断第三方 HTTPS（加密连接）清单能否自动发现。核对 `config/read`、`debug models`、[可注入的启动命令](../electron/codex/ultrafastCatalog.ts#L66)、自定义清单优先级、刷新失效和 `model_catalog_json` 注入。启动和查询须用[同一规则](../electron/codex/config.ts#L754)拒绝含引号、换行或变量展开符的路径。普通、工作树、协作终端与顶栏开关应一致。 | 2026-12-29 [`72b49f3`](https://github.com/lulu-sk/CodexFlow/commit/72b49f31e7b3cfcdd2e9a9c5eaefece3dc5c1fdd) |

### 输入、通知与异常恢复

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [C07 Windows 多行和超长文](../web/src/lib/TerminalManager.ts#L2765) | 升级 | 编辑回读只允许去掉末尾空白。试在[回读](../web/src/lib/prompt-editor.ts#L217)时打字、缩放窗口或撤销联动授权。正文核对一致时，助手应正常退出，保留草稿，不报打开编辑器失败，也不自动回车。正文不符仍撤销。打字接手后，若快捷键发出约 3 秒仍未让出终端，应交还按键。已让出时先等终端恢复。回退时核对 Alt+Enter（插入换行）、短文防连击和 `Pasted Content`（已粘贴字符数）。正文以 `@路径` 或 `$技能` 结尾时，选择菜单会吃掉回车，提交前补一个空格关闭菜单，核对引擎收到的原文没有多出空格。超过 4096 个 UTF-16 码元并走原生粘贴时，用两个终端同时发送不同长文，逐条核对正文和[剪贴板恢复](../electron/terminalClipboardPaste.ts)。等待期间撤权或切换目标不能继续粘贴。用户复制了新文本时保留新内容，检测到变化后不回车。仅对[实测版本](../electron/codex/config.ts#L930)启用 1,048,576 个 Unicode 码点上限，去尾空白后计数。Windows 和 WSL 分开核对版本，试普通、忙时、表情和未知版本。超限保留草稿，不发回车。 | 2026-12-30 [`9d6de8a`](https://github.com/lulu-sk/CodexFlow/commit/9d6de8ad5657560ffc315d1265460f928d41606b)、2026-12-30 [`c400aa3`](https://github.com/lulu-sk/CodexFlow/commit/c400aa31ced5894de1ce1e3e04be70486ce0c228) |
| [C08 全屏历史与答题按键](../web/src/lib/codex-tui-screen.ts) | 升级 | 首尾跳转[按 `0.156.0` 分界](../electron/codex/config.ts#L932)，再看是否由引擎接管屏幕。检查普通提示框、历史视图、窄窗口和问答菜单，Alt 加方向键不能被终端改码。 | 2026-12-13 `912fb83` |
| [C09 长会话重放与接管](../electron/codex/terminalReplay.ts) | 升级 | 全屏或鼠标控制序列变化时，恢复长会话再移窗，检查粘贴、光标和颜色状态。更换[终端宿主](../electron/pty.ts#L331)时另查 Windows 10 的缩放和颜色应答，不能把应答当成输入。 | 2026-12-18 `e78153b` |
| [C10 回调能力与旧通知配置](../electron/codex/config.ts#L37) | 升级 | 按 `--version` 判断 `Stop`（0.116.0）、`UserPromptSubmit`（0.117.0）、`SubagentStop`（0.133.0）。未知版本和已知旧版分别测。检查 `notify`、`[tui]` 的 `osc9`、审批和异步提问开关。用 `node` 和绝对路径重复注册同一默认脚本，[迁移后](../electron/codex/config.ts#L1893)每个事件只保留一次，保留禁用状态和自定义组。核对[信任记录](../electron/codex/config.ts#L1858)的来源、索引与 `trusted_hash`。三个事件都要同步执行，[默认超时](../electron/codex/config.ts#L41) 15 秒，旧的 5 秒默认项自动迁移，自定义超时不变。让钩子慢 5 秒以上，确认不报超时，正文先于完成信号送达，回信只有一次。 | 2026-12-27 [`724bcff`](https://github.com/lulu-sk/CodexFlow/commit/724bcff2f3c15493b4f45d577612796074225122) |
| [C11 主任务、子代理与持续目标](../electron/codex/notifyState.ts#L243) | 格式 | 检查 `state` 和 `goals` 数据库版本选择、`thread_spawn_edges` 和 `thread_goals`。子任务停止、目标处于 `active` 或 `budget_limited` 时不能误报主任务完成。另测 [WSL 跳过同步查库的路径](../electron/codex/notifications.ts#L261)。 | 2026-07-19 `1486598` |
| [C12 通知来源与归属](../web/src/App.tsx#L5975) | 升级 | [桌面客户端也会读取同一份配置](../electron/codex/notifications.ts#L129)。无标签、旧文件和迟到事件不能误绑。共享服务下，当前终端的 OSC 7501 状态按 `app=codex` 且无子任务 `id` 判断。核对开始、阻塞、完成、中断、报错以及 `clear`（清空状态）。审批和错误状态只保存在应用层，测试发送保护时要[经应用层注入](../web/src/lib/terminal-send-app.integration.test.ts)，不能伪造终端返回值。 | 2026-12-25 [`5f2e8c4`](https://github.com/lulu-sk/CodexFlow/commit/5f2e8c4594cf4f637440c7e5d57d3bf9e6c3f7da) |
| [C13 最终回答与连续任务](../web/src/App.tsx#L4437) | 升级 | 核对 OSC 9 正文与 7501 状态的先后顺序。正文缺失时，[系统通知](../web/src/App.tsx#L4463)只取已绑定会话、同轮 `turnId` 的末条 `final_answer` 中的 `output_text`，不能拿进度消息代替。[读屏兜底](../web/src/lib/codex-turn-completion.ts#L78)另查 `Worked for`（耗时）、折叠行、输入提示和重连，确认属于本轮且画面稳定至少一秒。 | 2026-12-20 `00bca50` |
| [C14 报错识别与重连](../web/src/lib/codex-cli-error-classifier.ts) | 升级 | 核对限流、并发、额度、请求过大、网络中断和上下文压缩的文案。对照[历史重绘保护](../web/src/lib/codex-error-replay-guard.ts)，缩放、翻页和局部刷新不重复报错，下一轮同样错误仍生效。 | 2026-12-02 `792bc37` |
| [C15 自动继续](../web/src/lib/codex-error-handling-settings.ts) | 升级 | 仅在错误分类、重连行为或继续指令变化时复查。默认关闭，另查重试次数、延迟和取消条件。请求过大（413）可另选。恢复工作、用户已提交新消息或正在换模型时，不能再自动发送 `continue`（继续）。 | 2026-06-13 `0ce4edd` |
| [C16 联动提示及代操作](../electron/aiControl/codex.ts) | 升级 | 检查 `-c developer_instructions` 不覆盖系统、用户或项目已有指令。只在主任务明确阻塞且[提问或命令审批菜单](../web/src/lib/ai-control-input.ts)完整时操作，核对单次同意和拒绝按键。 | 2026-12-16 `188c70a` |

### 登录与用量

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [C17 登录和切换账号](../electron/codex/authBackups.ts#L819) | 格式 | 核对[账号目录](../electron/codex/authPath.ts#L15)、`CODEX_HOME`、`auth.json`、账号与工作区标识。备份列表全局共享，切换前核实目标环境和备份身份。登录有效但令牌不可导出时，要区分能否查询账号与能否备份。核对 [Windows](../scripts/windows-environment.cs#L118) 和 [WSL](../electron/providers/authReplace.ts#L16) 使用的官方锁文件名 `auth.lock` 和 `auth.json.lock`。确认[备份已加密](../electron/codex/authBackups.ts#L116)，切换验证失败时[只回滚本次写入](../electron/codex/authBackups.ts#L916)，WSL 中[登录文件权限](../electron/providers/authFile.ts#L29)为 `600`。 | 2026-10-18 `c411c7b` |
| [C18 账号服务和额度窗口](../electron/codex/bridge.ts) | 服务 | 检查 `app-server`（本地服务）的 `initialize`、`initialized` 握手。账号走 `account/read`，旧 `getAuthStatus` 可补身份编号。额度走 `account/rateLimits/read`，仅方法不支持时回退 `/wham/usage`。核对 `rateLimitsByLimitId.codex`、主次窗口、分钟和重置时间。 | 2026-10-18 `c411c7b` |
| [C19 服务商密钥识别](../electron/providers/usageAuth.ts#L72) | 服务 | 根据当前模型供应商核对 `env_key`、`experimental_bearer_token`、密钥变量和登录文件的优先级。未选中的供应商配置不得影响订阅显示。 | 2026-12-02 `140fb93` |

### 历史、改动审核与清理

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [C20 快速列表与状态库](../electron/codexStateSnapshot.ts) | 格式 | 检查 `sessions` 的年月日目录、`rollout` 文件名，以及本地数据库 `threads` 表的路径、目录、标题和首句话。旧库或列缺失时核对磁盘补查，不能混用账号根与历史根。 | 2026-12-02 `a4a4a12` |
| [C21 续写、回退与压缩记录](../electron/codexRollout.ts) | 格式 | 区分会话号和文件号。检查 `history_base` 的原文字节与记录序号、跨 `archived_sessions` 拼接、[`.jsonl` 与 `.jsonl.zst` 共存](../electron/codexHistoryStorage.ts#L24)、损坏和截断。超过 1 MB 的未压缩普通会话追加内容后，会[从上次的位置续读](../electron/codexHistoryStorage.ts)。Codex 若改写旧记录而不只是追加，要确认能认出变化并从头解析。同一会话只出现一次，旧分支依赖仍可读。 | 2026-12-26 [`42bc805`](https://github.com/lulu-sk/CodexFlow/commit/42bc80504041029dcf1669c789cf42292143363e) |
| [C22 预览和自动标题](../electron/agentSessions/titles.ts#L36) | 格式 | 标签从 `session_index.jsonl` 取 `thread_name`。历史还要识别[改名事件](../electron/history.ts#L411)、首条实际输入、目标描述，过滤规则文件、环境说明和文件引用前缀。[列表预览](../electron/indexer.ts)跳过插件推荐和图片占位，缺少提问时才用其他会话发来的任务或路径。确认旧主会话的空预览、插件推荐和图片占位预览只重算一次，保留别名和引擎标题。 | 2026-12-25 [`487637e`](https://github.com/lulu-sk/CodexFlow/commit/487637eb0f8c5199626979a58b98f1bd9a3fa872) |
| [C23 对话、工具和问答](../electron/history.ts#L2399) | 格式 | 核对 `event_msg.user_message` 与 `response_item` 的用户输入去重、思考、工具和压缩标志。[绑定本轮](../electron/historyTurnInput.ts#L11)还读 `item_completed` 的 `UserMessage`。首轮用 `$` 调用技能时，核对含 `skill`（技能引用）的消息仍保留原文和轮次号，自动展开的技能说明不会覆盖原文。文件修改时间停在首轮、工具输出超过 128 KiB 时，检查[索引](../electron/indexer.ts#L1058)能否用带轮次号的完整输入关联正确标签，并保留列表排序。检查 `request_user_input` 及异步变种的提问、回答和取消。检查 `:codex-file-citation`[文件标记](../web/src/features/history/file-citations.ts#L38)的 `path`、`purpose`、`label` 和起止行号。成品应显示为可点的文件名并列入“生成的文件”，来源能跳到对应行，代码示例保留原文。正文直接露出标记时，先查字段是否改名。 | 2026-12-26 [`8d0ce22`](https://github.com/lulu-sk/CodexFlow/commit/8d0ce22a8fb5eda7a7426487606f51f018f80939) |
| [C24 历史图片配对](../electron/history.ts#L2340) | 格式 | 检查 `local_images`、`images` 和 `view_image`（查看图片）结果的调用号、文件名和嵌入图。多图顺序、同名文件及本地图删除后仍要对应正确。 | 2026-12-02 `36289be` |
| [C25 每轮文件改动和撤销](../electron/history/revertTurnDiff.ts) | 格式 | [同轮差异](../electron/history.ts#L2051)依次优先 `turn_diff`、`FileChange`、`apply_patch`，核对重命名、增删、重复补丁及文件后续变化。只有完整且目标仍匹配的差异才允许撤销或重做。 | 2026-10-18 `d815c06` |
| [C26 大图和超长工具输出](../electron/history-detail/store.ts) | 格式 | 单条记录变大或字段内嵌方式改变时，检查前后消息仍能打开，正文搜索能标明缺失部分。读到一半和确实没有消息要分开处理。 | 2026-12-20 `e819ec5` |
| [C27 分支、子代理和删除范围](../electron/codexSessionRelations.ts) | 格式 | 检查 `thread_spawn`、`forked_from_id`、回退基线、内部代理及跨目录关系。只删当前、连子项删除、清孤立项时复查归档、树外引用和[同名压缩文件](../electron/codexHistoryStorage.ts)。 | 2026-12-14 `362e901` |
| [C28 删除后的数据库清理](../electron/codexStateCleanup.ts) | 格式 | 核对 `sqlite_home`、`CODEX_SQLITE_HOME` 和状态、目标、记忆、任务关联表。只清理已确认历史缺失的记录，WSL 不可达不能当作文件已删。 | 2026-12-11 `ea81de8` |

## Claude Code

### 启动、模型和交互

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [L01 恢复与新会话编号](../electron/claude/modelReceipt.ts#L49) | 命令 | [恢复入口](../web/src/App.tsx#L16922)先取记录编号，再从文件名提取，都没有才用 `--continue`。有编号用 [`--resume`（按号恢复）](../web/src/providers/claude/commands.ts)。只有支持的内置新会话才追加 `--session-id` 并绑定标签。用 `--model "sonnet[1m]"`（长上下文型号）检查编号绑定和回执。子任务需回到主会话继续。 | 2026-12-29 [`72b49f3`](https://github.com/lulu-sk/CodexFlow/commit/72b49f31e7b3cfcdd2e9a9c5eaefece3dc5c1fdd) |
| [L02 后台自动更新](../electron/claude/update.ts) | 环境 | 核对 `claude update`、WinGet 与 Homebrew（系统包管理器）的包名、路径、已是最新版的返回码。WinGet 版按通17 的代理规则[核对升级参数](../electron/claude/update.test.ts)，没有可用升级时仍应返回成功。检查 `DISABLE_UPDATES`、`DISABLE_AUTOUPDATER`（禁用更新）、限制联网开关、进程占用和各发行版的更新调度。 | 2026-12-30 [`49b1e94`](https://github.com/lulu-sk/CodexFlow/commit/49b1e94b75bd2306b178a9a3ca2e19ea2be08e89) |
| [L03 代理和隐私设置](../electron/claude/launch.ts) | 环境 | 分别检查启动、后台更新及 WSL 用量兜底的系统代理、直连、自定义服务地址和 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`（关闭非必要联网）。避免把其他引擎的代理带入 Claude。 | 2026-12-02 `283a755` |
| [L04 发现可用模型](../electron/providers/modelDiscovery.ts#L217) | 升级 | 查询用 `-p` 和 `stream-json`（逐行消息），通过 `claude.cmd` 查询时，确认 `--settings` 的 `{"disableAllHooks":true}` 和 `--tools` 后的空参数完整送达。核对初始化请求、`control_response`、`resolvedModel`（实际型号）、默认别名和[型号校验](../electron/providers/modelCatalog.ts#L41)。仅 Claude 允许单个 `[1m]` 后缀，普通与长上下文选项应同时保留。仅在[命令列表](../electron/providers/modelCatalog.ts#L131)含内置 `fast` 时显示闪电，排除同名技能。模型探测不能执行用户回调或新增历史。 | 2026-12-29 [`72b49f3`](https://github.com/lulu-sk/CodexFlow/commit/72b49f31e7b3cfcdd2e9a9c5eaefece3dc5c1fdd) |
| [L05 切换强度、型号与快速模式](../electron/claude/modelReceipt.ts) | 升级 | 新开用 `--model` 和 `--effort`，运行中核对 `/model`、`/effort`。提交前忙碌或等待审批时不发命令，回车后短暂忙碌只等回显，不重复提交。从 `local-command-stdout`、来源和父命令确认结果，用 `[1m]` 和 `(1M context)` 两种回显核对[型号与版本](../web/src/lib/providers/model-selection.ts)，覆盖别名、日期和云平台编号。恢复时看主会话最近回复的实际型号和上下文标记。跟随默认、手动选同款、旧命令和子代理回执要分开。点闪电只发送 `/fast`，由用户在原生菜单确认。 | 2026-12-29 [`72b49f3`](https://github.com/lulu-sk/CodexFlow/commit/72b49f31e7b3cfcdd2e9a9c5eaefece3dc5c1fdd) |
| [L06 Windows 长文本](../web/src/lib/providers/model-terminal.ts#L217) | 升级 | 示例和下一句建议要同时核对灰字、光标、边框和页脚。试把真草稿光标移到开头，不能覆盖或拼接。助手拒写非空文件，写入核对后只等终端恢复，再次打开会引入粘贴标签。回退时核对 `Pasted text`（已粘贴）编号、增加行数、尾部和回显稳定时间。2.1.358 在正文超过 3 行或 800 字时折叠，终端只有约 11 行高时 3 行就折叠。N 行显示 `+N-1 lines`，两行显示 `+1 line`，单行不带行数。升级后重测[折叠界线](../web/src/lib/send-echo.ts#L16)和文案。短预约和 WSL 也要区分灰字与草稿。 | 2026-12-25 [`a2a6d6a`](https://github.com/lulu-sk/CodexFlow/commit/a2a6d6a1e89a0017a0b9644fcae61cf83eb0edc5) |
| [L07 开始、停止和权限提醒](../electron/claude/notifications.ts#L518) | 升级 | 核对 `settings.json` 内 `UserPromptSubmit`、`Stop`、`StopFailure`、`PreToolUse`、`Notification` 及权限、提问类型。重复安装后，五个事件各有一条默认通知命令，保留其他目录的同名脚本和带自定义参数的命令。按 `agent_id` 区分子任务，查最后回答与记录回退。 | 2026-12-21 [`dadcba7`](https://github.com/lulu-sk/CodexFlow/commit/dadcba73af10a49ad9683d6f0bae614ab83ce8d8) |
| [L08 主任务完成判断](../web/src/App.tsx#L4134) | 升级 | 核对 [OSC 7501 能力应答](../web/src/adapters/TerminalAdapter.tsx#L2910)和 `app=claude-code`。提交钩子不能覆盖回车时间，拒绝时显示原因，不计时、不通知。快回或连续重绘错过 `working` 时，凭提交后稳定 2.5 秒的 `done` 补起并完成一次。任务中途补充后，页面要跟随主进程换到新一轮，不能一直显示进行中。核对连续回复正文、迟到的旧信号、权限等待、中断、工具调用和目标续跑。无程序状态时检查 [`Stop` 候选和空闲画面](../web/src/lib/claude-turn-state.ts)。 | 2026-12-25 [`3a957fc`](https://github.com/lulu-sk/CodexFlow/commit/3a957fca105fbde8c370fed775c9a60d46f4cb6d) |
| [L09 联动与专用审批](../electron/aiControl/interaction.ts) | 升级 | 核对 `--append-system-prompt`、`--settings` 与[随包脚本](../scripts/claude-input.cjs)。已有 `--settings` 时不重复注入。检查 `PermissionRequest` 单次决策、`AskUserQuestion` 多题、敏感项、超时与用户已有设置。回调不可用时保留原生交互。 | 2026-12-16 `188c70a` |

### 登录、额度和历史

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [L10 登录与订阅额度](../electron/claude/usage.ts#L99) | 服务 | 核对 `CLAUDE_CONFIG_DIR`、`CLAUDE_HOME`、`.credentials.json`、`CLAUDE_CODE_OAUTH_TOKEN` 和 `apiKeyHelper`。检查 `/api/oauth/usage` 的 `anthropic-beta` 版本头、五小时、七天和 Opus 专属窗口，授权失败时丢弃旧缓存。 | 2026-10-18 `7c41427` |
| [L11 WSL 用量兜底](../build/bin/claude_usage_capture.sh#L64) | 升级 | [用量接口](../electron/claude/usage.ts#L257)返回 401 或 403 时清缓存并报错。其他请求失败先查同凭据五分钟内的缓存。仍无结果时在 WSL 核对 `tmux`（终端复用工具）的 `/usage` 页面、登录提示、百分比和重置文案。[未安装 `tmux` 时](../electron/claude/usage.ts#L217)，分别验证未登录、登录已过期和被限流，确认显示真实原因，不能只提示安装。 | 2026-10-18 `7c41427` |
| [L12 项目目录和子代理](../electron/agentSessions/claude/discovery.ts) | 格式 | 核对 `projects` 下的路径编码和 `.jsonl`、`.ndjson`。历史会扫描 `CLAUDE_HOME` 和 `CLAUDE_CONFIG_DIR`，[切模型读回执](../electron/claude/modelReceipt.ts#L68)按后者或默认目录定位。标准 `父编号/subagents/agent-*.jsonl` 自动纳入，散落文件受读取开关控制。 | 2026-12-13 `60d18c3` |
| [L13 中途补充和上下文](../electron/agentSessions/claude/parser.ts) | 格式 | 还原已投递的 `attachment.queued_command`，跳过排队和请求快照。[系统上下文](../electron/agentSessions/claude/user-context.ts)单独保留供筛选。核对本地命令、压缩摘要、工具结果、预览、正文搜索和用户输入定位。新版真人技能命令只有 `origin.kind=human`、没有 `rowSource` 时，首轮仍可见，详情重放和正文搜索应完整保留多行输入且不重复。[绑定技能命令](../electron/historyTurnInput.ts)仍须配对同轮命令和说明，覆盖旧版、分批写入、插件触发和手写同形标签。 | 2026-12-25 [`730737e`](https://github.com/lulu-sk/CodexFlow/commit/730737e6c6cd055c362cfe4108f041ab1229be4b) |
| [L14 历史问答与图片](../electron/agentSessions/claude/parser.ts) | 格式 | 按 `tool_use_id` 配对问题、答案、批注与工具结果。检查 `Read`（读取文件）返回的图片、内嵌图回退及[跨仓库路径](../electron/history-detail/store.ts#L419)，防止串到上次调用。 | 2026-12-13 `1b50400` |
| [L15 自动标题缺失](../electron/agentSessions/titles.ts#L170) | 格式 | 先取 `custom-title`，再取 `ai-title`。两者都缺时沿用已索引的引擎标题，仍没有才用该会话的历史预览。压缩摘要不能覆盖手动名称。 | 2026-12-20 `ae88692` |

## Gemini CLI

### 启动和交互

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [G01 带任务启动与恢复](../web/src/providers/gemini/commands.ts) | 命令 | 检查 `-i` 或 `--interactive`（交互模式）不重复，恢复优先用 `--resume` 加完整会话号，缺号才走 `latest`。在有多条同目录记录时核对实际打开的会话。内置和外部 [PowerShell（命令行）](../electron/shells.ts#L41) 都要试。用 npm 安装的 Gemini 应由 Node.js 直接运行包清单指定的入口。引号、末尾反斜杠和环境变量占位符应原样传入，自定义路径保持不变。 | 2026-12-20 `db286ab` |
| [G02 获取模型与切换](../web/src/lib/providers/model-terminal.ts#L390) | 升级 | 核对 `models list --output-format json`（列出模型）、`--model` 和 `/model set`。不追加通用强度参数。分别测试无彩色边框、长候选列表和光标移到模型值行。分步输入后等原生补全，检查 `Model set to`、宽窄屏显示及实际路由型号。 | 2026-12-21 [`5ddd76a`](https://github.com/lulu-sk/CodexFlow/commit/5ddd76a679860578f30de8eb851e88cf2f5a997c) |
| [G03 外部编辑器快捷键](../electron/gemini/version.ts#L213) | 升级 | 版本至少 `0.38.0` 用 Ctrl+G，更早用 Ctrl+X。核对缓存和 Windows 冷启动探测的 12 秒上限。版本未知时 Windows 回退粘贴，WSL 默认 Ctrl+G。旧版反色输入框在 Windows 走粘贴。改键或超时不能再试另一个快捷键。 | 2026-12-24 [`05163a8`](https://github.com/lulu-sk/CodexFlow/commit/05163a83c7ab7d64f4b06594d2cb2fe788cacf9f) |
| [G04 长消息编辑和粘贴回退](../web/src/lib/TerminalManager.ts#L1738) | 升级 | Windows 普通纯文本不分长短，检查[助手](../electron/promptEditor.ts)写入、恢复及第二次导出全文比对。已接入 [WSL 编辑器](../electron/gemini/wslEditor.ts)时，只有提交且正文达到 12000 个码元或分块预计耗时达到 2500 毫秒才走编辑器。请求独立，未领取满 15 秒后可发新请求，迟到不补交。WSL 只填走粘贴。检查 `Pasted Text`（行数或字符数）和回车延迟，防止提交变成换行。 | 2026-12-24 [`05163a8`](https://github.com/lulu-sk/CodexFlow/commit/05163a83c7ab7d64f4b06594d2cb2fe788cacf9f) |
| [G05 图片保存与引用](../electron/gemini/projectTemp.ts) | 格式 | 用 `projects.json`、`.project_root` 识别临时目录，检查项目重名、`tmp/项目/images` 和 [`@路径` 转义](../web/src/lib/gemini-attachments.ts)。核对 WSL、空格和历史 `inlineData` 内嵌图。 | 2026-12-10 `b854263` |
| [G06 回调配置和通知](../electron/gemini/notifications.ts) | 升级 | 核对 `hooksConfig.enabled` 和旧字段迁移。Windows 用 PowerShell 调用内置 Node.js。合并重复命令后，按命令禁用的钩子应保持禁用，自定义组、参数和超时不变。`BeforeAgent` 开始，`AfterAgent` 结束。两种事件分文件记录，[同次轮询的新增事件](../electron/gemini/notifications.ts#L849)按原生时间排序，试两轮连续快回。优先读取当轮历史，检查 `prompt_response` 回退。历史以错误结束且返回空或 `[no response text]` 时应报失败。 | 2026-12-24 [`05163a8`](https://github.com/lulu-sk/CodexFlow/commit/05163a83c7ab7d64f4b06594d2cb2fe788cacf9f) |
| [G07 提问与工具审批](../web/src/lib/ai-control-input.ts#L43) | 升级 | `Notification` 中 `ToolPermission` 的 `details.type=ask_user` 表示提问。另核对 [OSC 9 与 777](../web/src/App.tsx#L5922) 的 `Gemini CLI needs your attention`（等待处理）及分片。只代答完整、稳定的单选菜单，审批只提醒。 | 2026-12-16 `188c70a` |

### 登录、额度和历史

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [G08 登录来源与令牌续期](../electron/gemini/oauthClient.ts) | 服务 | [登录方式](../electron/providers/usageAuth.ts#L128)看 `security.auth.selectedType`、`.env`、网关和云平台。续期检查 `oauth_creds.json`、手动配置与安装包中的 `oauth2.js`、`bundle/gemini.js` 或 `chunk-*.js`。即使登录仍有效，也要核对安装版本生成的 `User-Agent`（客户端标识）和 401 后的一次重试。 | 2026-10-18 `f93e622` |
| [G09 项目初始化与模型额度](../electron/gemini/usage.ts) | 服务 | 按顺序核对 `loadCodeAssist`、必要时 `onboardUser` 和轮询、`retrieveUserQuota`。区分账号待验证、项目缺失与不符合资格。[顶栏](../web/src/components/topbar/gemini-status.tsx#L176)按 `1 − remainingFraction` 换算，取各组最高已用比例，分组核对重置时间。 | 2026-10-18 `f93e622` |
| [G10 项目目录和会话发现](../electron/agentSessions/gemini/discovery.ts) | 格式 | 核对 `.gemini/tmp`、可读目录或哈希名、可选 `chats`、`session-*` 和 [`projectHash` 映射](../web/src/lib/gemini-hash.ts)。在 Windows 设置 `GEMINI_CLI_HOME` 时，历史直接在其下找 `tmp`，[图片](../electron/gemini/projectTemp.ts#L282)用该目录，[用量](../electron/gemini/usage.ts#L149)在未设 `GEMINI_HOME` 时还会附加 `.gemini`。三处分别验证。 | 2026-12-13 `60d18c3` |
| [G11 新旧记录与空会话](../electron/agentSessions/gemini/parser.ts) | 格式 | 同时覆盖旧 JSON（整份记录）、新 JSONL（逐行记录）、大文件、重复编号、`$set` 更新和 `$rewindTo` 回退。逐行记录超出读取上限时应标记不完整，不能把已读部分的末条回复当成最新回复。只有能确认全是 `session_context` 上下文才隐藏。[清理](../electron/agentSessions/gemini/empty.ts)单独核对原始记录，覆盖启动上下文加系统通知、图片和回退前的正文。[绑定技能命令](../electron/historyTurnInput.ts#L121)优先读 `displayContent`（输入原文），测试另一标签只输入相同参数时不会串绑。 | 2026-12-29 [`20db2dd`](https://github.com/lulu-sk/CodexFlow/commit/20db2dd8f3ecc7e4020d70d41f499774c27ec971) |
| [G12 子任务、摘要和历史问答](../electron/agentSessions/gemini/parser.ts) | 格式 | 子目录按完整父编号、`kind=subagent` 和项目核对。标题看 `summary` 或 `$set.summary`。按 `ask_user` 与 `functionResponse` 还原问答并核对用户输入位置。 | 2026-12-13 `1b50400` |

## Antigravity CLI

### 启动、模型与用量

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [A01 账号目录与恢复](../web/src/providers/antigravity/commands.ts) | 命令 | 核对 `agy -i` 和 `--conversation`。缺号时只启动引擎。Windows 私有账号目录需补 `--gemini_dir`，WSL 不能直接套用这个路径。与 Gemini 共用规则时配置仍各自独立。恢复私有会话时检查[密钥隔离目录](../electron/antigravity/keyDirectory.ts)，历史、规则和工具仍可用，原网关配置保持不变。 | 2026-12-21 [`764149a`](https://github.com/lulu-sk/CodexFlow/commit/764149aa4caf3ad306cecfc8d4cde2466639e8cb) |
| [A02 密钥切换与注入](../electron/antigravity/keyProfiles.ts#L140) | 服务 | 新增密钥应置顶并启用，编辑不切换，删除当前项后跟随 CLI（命令行）配置。自定义密钥优先于 CC Switch 网关。检查 `modelProvider=gemini`、`GEMINI_API_KEY`、`GOOGLE_GEMINI_BASE_URL` 和模型覆盖。`--settings` 在 Windows 传文件，WSL 传配置文本。切换只影响新终端，目录准备或解密失败应停止启动，密钥不得进入命令行。 | 2026-12-21 [`764149a`](https://github.com/lulu-sk/CodexFlow/commit/764149aa4caf3ad306cecfc8d4cde2466639e8cb) |
| [A03 本地用量服务发现](../electron/antigravity/usage.ts#L405) | 升级 | 核对应用、运行中的 `agy` 和 IDE（开发工具）进程、监听端口、`--csrf_token` 与扩展服务参数。实测 `agy` 1.6.4 要求校验令牌，登记在 `~/.gemini/antigravity-cli/daemon/cli_<端口>.json`。升级后核对[登记文件](../electron/antigravity/usage.ts#L389)的 `pid`、`httpPort`、`httpsPort` 和 `csrfToken`。验证连接时不要记录令牌。提示“未检测到 Antigravity 本地服务”时，先查[本机请求](../electron/antigravity/usage.ts#L416)是否返回 401，再检查[临时启动程序](../electron/antigravity/usage.ts#L856)的路径、就绪、超时和退出。 | 2026-12-02 `183e7a7` |
| [A04 额度接口与分组](../electron/antigravity/usage.ts) | 服务 | 核对 `RetrieveUserQuotaSummary`、`GetUserStatus`、`GetCommandModelConfigs` 的回退顺序、套餐、剩余比例和重置时间。检查 Gemini 与 Claude/GPT 的归组及图像、补全模型过滤。 | 2026-12-02 `183e7a7` |
| [A05 模型清单与强度变体](../electron/providers/modelCatalog.ts#L90) | 升级 | `agy models` 按制表符分列，强度可能藏在型号后缀中。检查 `--model` 传完整编号、旧书签对应正确变体。[刷新清单](../electron/providers/modelDiscovery.ts#L182)要沿用各终端启动时的配置。自定义密钥查询用占位值，企业网关的固定档位按完整型号区分。 | 2026-12-21 [`764149a`](https://github.com/lulu-sk/CodexFlow/commit/764149aa4caf3ad306cecfc8d4cde2466639e8cb) |
| [A06 原生切换菜单](../web/src/lib/providers/model-terminal.ts#L416) | 升级 | `/model` 后直接加文本可能变成提问。核对 `Switch Model` 菜单、搜索框、选中圆点、左右键和 `/effort`。只在支持变体的型号上调档。编排模式应显示 `Orchestrator`，不能误选规划或执行型号。检查 `⎿ Model set to` 与 `⎿ Effort set to`（切换提示），恢复历史刷屏时不能丢回执。 | 2026-12-21 [`5ddd76a`](https://github.com/lulu-sk/CodexFlow/commit/5ddd76a679860578f30de8eb851e88cf2f5a997c) |
| [A07 长文本与图片](../web/src/lib/prompt-editor.ts#L35) | 升级 | Windows 普通纯文本含表情等非基本平面字符时，短文也走编辑器，不能安全编辑就保留原文。按 CRLF 转 LF、制表符展开为四个空格后计算 UTF-8 字节数，加 31 字节超过 192000 或正文超过 10000 行时拦截。回退粘贴核对分块、占位和回车延迟。图片用 `@路径`，验证转义和文件可读性。 | 2026-12-24 [`05163a8`](https://github.com/lulu-sk/CodexFlow/commit/05163a83c7ab7d64f4b06594d2cb2fe788cacf9f) |

### 会话、通知与删除

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [A08 多来源历史去重](../electron/agentSessions/antigravity/transcript.ts#L116) | 格式 | 核对[数据目录](../electron/agentSessions/antigravity/discovery.ts#L88)、`ANTIGRAVITY_HOME`、`GEMINI_HOME`、`.cc-switch/agy` 私有账号及 WSL。历史扫描根和回调配置根分开。相同会话依次选数据库、完整记录、加密 `.pb`、残留 `transcript.jsonl`。 | 2026-12-02 `183e7a7` |
| [A09 旧版会话数据库](../electron/agentSessions/antigravity/parser.ts) | 格式 | 核对 `steps`、`trajectory_meta` 和 `step_payload` 的二进制字段编号、步骤类型、工具文本和工作目录。共享盘读锁冲突时检查只读副本、未合并写入和中文路径。 | 2026-12-13 `b0c4a8b` |
| [A10 新版正文与父子关系](../electron/agentSessions/antigravity/transcript.ts) | 格式 | 检查 `brain/编号/.system_generated/logs/transcript_full.jsonl`。同一步取最后记录，提取 `USER_REQUEST`，按调用号配对问答，核对 `parent_conversation_id` 与 `parent_cascade_id`。 | 2026-12-13 `1b50400` |
| [A11 摘要、活动时间与开发工具记录](../electron/agentSessions/antigravity/transcript.ts#L159) | 格式 | 核对 `conversation_summaries.db` 里的 `last_modified_time`、`workspace_uris`、标题和摘要。开发工具仅存加密记录时只能显示可读摘要，不能据此推定已有正文或支持标签自动改名。 | 2026-12-10 `42e8edb` |
| [A12 计时与完成正文](../electron/antigravity/notifications.ts) | 升级 | 核对 `.gemini/config/hooks.json`。Windows 从配置目录用相对路径启动 PowerShell 脚本，验证带空格的路径和密钥隔离目录。只合并本目录的默认命令，保留禁用状态和自定义命令。`rootConversationId` 排除子任务，`PreInvocation` 只计主会话首调，按[引擎事件时间](../web/src/App.tsx#L10053)起算。`Stop` 看 `terminationReason` 和 `error`，区分取消、失败和成功。缺正文只尝试不超过 4 MiB 的本机会话库，跳过网络路径，新版逐行记录只触发历史刷新。 | 2026-12-24 [`05163a8`](https://github.com/lulu-sk/CodexFlow/commit/05163a83c7ab7d64f4b06594d2cb2fe788cacf9f) |
| [A13 归属与协作](../electron/historyTurnInput.ts#L128) | 格式 | 核对主会话 `USER_INPUT` 中的 `USER_REQUEST` 正文、时间精度和工作区地址。附加的技能说明不能混入输入原文。同目录并发时不能因为时间接近就绑定。忙时等空闲，联动暂不接管原生问答和审批。 | 2026-12-19 `da66d44` |
| [A14 整组历史删除](../electron/antigravity/deleteConversation.ts#L74) | 格式 | [清理空会话](../electron/agentSessions/antigravity/empty.ts)前检查同编号的全部文件，缺步骤表、有步骤、有附件或有未清空的事务日志都要保留。复核 `brain/编号`、会话库、辅助文件和摘要、全文索引行。拒绝删除开发工具记录及占用中的会话。**回收站失败会直接删除**，用副本验证新增附件和失败后的残留。 | 2026-12-25 [`c3a7bee`](https://github.com/lulu-sk/CodexFlow/commit/c3a7bee6a2bea1beb520ca92b95c5e775d6fcb2c) |

## Grok Build

### 启动、用量与交互

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [X01 启动、续接和编号](../electron/grok/modelReceipt.ts#L11) | 命令 | 检查[按号恢复和无号继续](../web/src/providers/grok/commands.ts)的 `--resume`、`--continue`。支持的直接启动命令才追加 `--session-id`。项目路径编码后超过 255 个字符时，新开不追加编号，也不靠摘要确认切换，改看终端切换结果。 | 2026-12-19 `da66d44` |
| [X02 账号和服务商优先级](../electron/grok/usage.ts#L130) | 服务 | 检查 `GROK_HOME`、`GROK_AUTH_PATH`、`auth.json`、当前模型的 `api_key` 或 `env_key` 与 `XAI_API_KEY`。旧版只查个人登录额度，团队和密钥模式不支持。不要跨发行版借用身份。Grok 2.x 只认 `auth.json` 中的 `cursor::session`，仅有旧 xAI 条目时[不能算已登录](../electron/grok/accounts.ts#L108)。核对 `grok --help` 的[命令列表](../electron/grok/cli.ts#L47)是否列出 `whoami`，以及[未登录时返回的字段](../electron/grok/cli.ts#L103)，包括 `status` 和 `isAuthenticated`。程序无法启动、帮助超时或登录目录在[共享位置](../electron/grok/cli.ts#L66)时，旧登录仍应能查额度。 | 2026-12-02 `be4298d` |
| [X03 计费、余额与缓存](../electron/grok/usage.ts#L450) | 服务 | Cursor 登录改用 [`grok usage --json`](../electron/grok/cli.ts#L57)，核对[返回字段](../electron/grok/usage.ts#L436) `status`、`usedPercent`、`period`、`plan` 和 `resetsAt`。不得把 Cursor 令牌发给 [xAI 计费接口](../electron/grok/usage.ts#L372)。旧 xAI 登录查 `GROK_CLI_CHAT_PROXY_BASE_URL`、`/billing?format=credits` 与客户端请求头。核对新百分比、旧金额（分）、周期、预付和按需额度。普通失败只复用同身份五分钟内的结果，401 或 403 清缓存。 | 2026-10-18 `b2521f8` |
| [X04 模型目录与服务商别名](../electron/providers/modelDiscovery.ts#L190) | 升级 | 检查 `grok agent stdio` 初始化的 `_meta` 或 `meta` 中的 `modelState.availableModels`，无数据时检查 `_x.ai/models/list`。核对 `config.toml` 里的本地别名、实际编号、强度和默认型号。[推理档位](../electron/providers/modelCatalog.ts#L113)以 `value` 为准。`supportsReasoningEffort` 为假时隐藏档位，旧版只声明可调时核对四个内置档位。 | 2026-12-26 [`d6e888f`](https://github.com/lulu-sk/CodexFlow/commit/d6e888faac4f803129ca0fa8624ea0c41f3be07e) |
| [X05 切换模型与强度](../electron/grok/modelReceipt.ts) | 升级 | 新开传 `--model` 和 `--effort`，会话用 `/model 型号 档位`。分别在方角和圆角边框下核对 `Switched to`（切换提示）和 `summary.json` 中 `current_model_id`、`reasoning_effort`、`updated_at`，避免旧回执误判。[启动与恢复](../web/src/components/model-picker.tsx)时分别检查有效和失效的默认选择、同档位的不同型号、缺少别名映射的摘要。状态栏短暂显示旧型号或空屏时，等结果稳定再采用。切走标签或主动切换后，旧探测不能覆盖新选择。 | 2026-12-25 [`edfe5af`](https://github.com/lulu-sk/CodexFlow/commit/edfe5afe8aa2b6e3315a32b7fbd0aef22d87214e) |
| [X06 长文、单图和多图](../web/src/lib/prompt-editor.ts#L143) | 升级 | Windows 全屏只选 `Edit Prompt in External Editor`（在外部编辑器编辑），简洁模式用 Ctrl+G。制表符按四空格计算，UTF-8 字节数加 27 后除以 4 向下取整，超过 25000 时防止转存。带图多行正文超过 1000 个码元时保留原文并提示分开发送。每张图独立粘贴，再发正文。检查超过 10000 字节或至少四行时的 `Pasted`（粘贴提示）。纯图、定时和[带图首发](../web/src/App.tsx#L12663)都要等正确输入框。 | 2026-12-24 [`05163a8`](https://github.com/lulu-sk/CodexFlow/commit/05163a83c7ab7d64f4b06594d2cb2fe788cacf9f) |
| [X07 完成、失败与取消](../electron/grok/notifications.ts) | 升级 | 核对 `UserPromptSubmit` 和各种 `Stop` 事件，按 `promptId` 区分轮次。核对快速回复的结束时间早于页面收到开始回调时仍能正常停表。`idle_prompt` 算中断，`permission_prompt` 算审批，`PreToolUse` 中 `ask_user_question` 或 `AskUserQuestion` 算提问。检查损坏正文回退，无标签事件只刷新历史。 | 2026-12-24 [`05163a8`](https://github.com/lulu-sk/CodexFlow/commit/05163a83c7ab7d64f4b06594d2cb2fe788cacf9f) |
| [X08 授权协作](../electron/aiControl/hint.ts) | 命令 | 检查 [`hooks/codexflow-notifications.json` 回调配置](../electron/grok/notifications.ts#L180)、`--rules`（追加联动提示）和忙时原生排队。提问、审批只提醒，不能误作已授权或已答复。 | 2026-12-16 `188c70a` |

### 历史和删除

| 维护项（点击查看依据） | 触发 | 具体查什么 | 相关提交 |
| --- | --- | --- | --- |
| [X09 会话发现和可见性](../electron/agentSessions/grok/discovery.ts) | 格式 | 核对 `sessions/编码项目/编号/summary.json`、`hidden`、`info.id` 和 `session_kind`。只更新 `updates.jsonl` 时也应刷新正文和搜索。 | 2026-12-13 `60d18c3` |
| [X10 活动时间与标题](../electron/agentSessions/grok/parser.ts#L448) | 格式 | 原生时间依次看 `last_active_at`、`updated_at`、`created_at`，再与文件有效修改时间取较晚者。[自动标签](../electron/agentSessions/titles.ts#L45)先读 `generated_title`，再试 `session_summary`。 | 2026-12-02 `bcaafb6` |
| [X11 分块、回退和问答](../electron/agentSessions/grok/parser.ts) | 格式 | 兼容 `params.update` 与旧 `update`。按 `promptIndex` 划分输入轮次和回退范围，分别核对助手分块、思考、图片、工具和用量。[绑定本轮](../electron/historyTurnInput.ts#L145)时检查中途补充的 `displayText`（输入原文），旧版分块的技能说明不能拼进命令。按 `toolCallId` 配对问答，检查 `rewind_marker`、`hostTurn` 和隐藏记录。 | 2026-12-22 [`df72aba`](https://github.com/lulu-sk/CodexFlow/commit/df72abaf3d3191118d8d9eabcdc2e2f20cf5014e) |
| [X12 子会话与整目录删除](../electron/main.ts#L6263) | 格式 | 核对 `subagents/编号/meta.json` 的双向关系。标准根内按[会话目录](../electron/historyDelete.ts)处理。普通删除入口先判断路径是否含 `.grok`，自定义 `GROK_HOME` 不含该段时要单测范围，避免误删或漏删。[清理空会话](../electron/agentSessions/grok/empty.ts)按索引根定位目录。缺少 `updates.jsonl` 时核对零轮次、系统提示和 `chat_history.jsonl` 中的自动提醒，保留含子目录、真实消息或未知文件的记录。 | 2026-12-25 [`c3a7bee`](https://github.com/lulu-sk/CodexFlow/commit/c3a7bee6a2bea1beb520ca92b95c5e775d6fcb2c) |

## 如何验证

**先保留对照**　记下应用提交号、引擎实际版本、系统、终端、发行版和登录方式。保留脱敏的旧会话与新样本，去掉密钥、令牌、个人路径和敏感正文。用测试项目完成开头的四项操作，分别从应用输入框和原生终端提交一次。

### 按影响复查

下列功能复用上面的结果。只有左列发生变化，才需要额外验证右列。

| 哪处变了 | 顺带验证什么 |
| --- | --- |
| 命令、权限或安装包 | 核对[内置、外部和管理员终端](../electron/main.ts#L3661)的执行目录与权限。在 Windows 装好引擎后，检查能否直接启动，无需重启应用。使用代理时核对绕过名单和日志脱敏。[异常退出恢复](../web/src/lib/console-session.ts)应保留草稿和原会话。Windows 10 的 Codex 和 Windows 的 Claude 另查[终端宿主](../electron/pty.ts#L331)。 |
| 型号或回执 | 试[项目默认与多实例](../web/src/components/worktree-model-picker.tsx)、[忙时预约切换](../web/src/components/model-picker.tsx)和协作终端。用 Claude 长上下文型号核对书签、按实例预选和 AI 新建会话时传入的完整编号。切换超时保留正文，恢复会话不套新默认值，自定义命令不乱加参数。 |
| 终端字体或字号 | 调整字号后先取消再保存，核对[预览和保存值](../web/src/features/settings/settings-dialog.test.tsx)。新标签继承字号，已有终端[同步行列](../web/src/lib/terminal-manager-backlog.test.ts)。进程退出后只在标签可见时重排本地输出。见 2026-12-29 [`6e8da79`](https://github.com/lulu-sk/CodexFlow/commit/6e8da798ff775f0e49e0520ea1628f9c6a75f33e)。 |
| 发送或粘贴 | 对照普通、只填、带图首问和自动回信。用独立文本试 999、1000、1001、4095、4096、4097 和各引擎上限。对比本地接收器的主请求正文、图片和次数，区分已知转换、截断与转存。移窗、终端退出或用户接管时不能补交或串台。 |
| Windows 编辑助手 | 核对 [EDITOR、VISUAL 和原编辑器透传](../scripts/prompt-editor.cs#L180)，试手动 Ctrl+G、Git 编辑、脚本命令、空格和退出码。短路径和联接根目录可用，草稿文件的重解析点、硬链接、备用数据流及越界路径必须拒绝。助手启动前确定未发键，复核空框后可当次粘贴。快捷键发出后撤销时，助手要留下来[拒绝领取](../electron/promptEditor.ts#L105)，否则引擎会打开用户的编辑器。[退出码 5](../electron/promptEditor.ts#L123) 表示已拒绝，之后仍可用助手。按键后失败不重试，下一条须空闲且空框，成功后恢复忙时补发。见 [`b6d5ae7`](https://github.com/lulu-sk/CodexFlow/commit/b6d5ae7f3fe9cb5c455e49563dcba9e7c0250b51) 和 [`02e4b25`](https://github.com/lulu-sk/CodexFlow/commit/02e4b25ee01b166c63502395400adb12f286d60c)。 |
| 定时与循环 | [领取前](../web/src/features/scheduled-messages/use-scheduled-messages.ts#L40)检查归属和输入框，菜单占用、Codex 或 Claude 停在审批、助手尚未退出时继续等待，超过预定时间 5 分钟按错过处理。遇到错误状态时 Codex 仍可续发，Claude 走助手时会拒绝发送，循环也会停止。核对[超时和迟到回执](../electron/scheduledMessages.ts#L238)。领取满 120 秒仍未确认时保留该条原文，下一条不覆盖，移除不回填。迟到成功只结算本轮，循环按原间隔跳过错过的时点，用新编号继续。失败和未确认均不补投。见 [`0d710d5`](https://github.com/lulu-sk/CodexFlow/commit/0d710d5fdeb724ea02b44ed6e79853a81cb1a52e) 和 [`5f2e8c4`](https://github.com/lulu-sk/CodexFlow/commit/5f2e8c4594cf4f637440c7e5d57d3bf9e6c3f7da)。 |
| WSL Gemini | 在已接入编辑器的终端比较 11999、12000、12001 和 47533 个码元，覆盖慢机、只填、首条、过期、迟到和下一条独立请求。见 [`cb65761`](https://github.com/lulu-sk/CodexFlow/commit/cb65761799b9c628b935516d2a5639fca5766c20)。 |
| 开始、等待、结束信号 | 两条同目录会话同时工作，再移窗、追问、中断。分别试立即回复和持续 10 秒以上的回复，逐条核对一次开始、一次完成、一次通知，以及用量刷新、回信和托盘分组。Claude 分有无提交钩子两组，另试钩子拒绝。若开启[非主工作树自动提交](../web/src/App.tsx#L14845)，只在测试工作树验证主任务完成与[第二次起的用户提交](../web/src/App.tsx#L11499)，排除子任务结束、只填和代理代发。 |
| 联动指令或原生菜单 | 仅 Codex、Claude、Grok 有专用[启动提示](../electron/aiControl/hint.ts)参数。未注入时检查[简短提示](../web/src/lib/ai-control.ts)按需追加。让 AI 用 Git 查看差异并请另一引擎复审，核对 Git 正常运行、复审通过 CodexFlow 会话发出。指定已有标签时复用该标签，只有明确要求通过引擎命令行委派时才直接调用。见 2026-12-30 [`b0e6d2c`](https://github.com/lulu-sk/CodexFlow/commit/b0e6d2cbe54272632a17b04b3d74f0b8d2112ead)。远程排查不应误用当前应用的命令。原样传话要保留标题和编号、不夹带附注，要求回信时再核对[首行过滤](../electron/aiControl/bridge.ts#L57)和正文。检查[代答按键](../web/src/lib/ai-control-input.ts)，试拒绝、超时与菜单消失。对照排队、已提交和结果未知，确认回执迟到不会触发第二次投递。 |
| 联动并发与回信 | 保留一个待确认的请求，让同一会话和其他会话分别给不同目标发消息，均应能送达。再让两个会话给同一目标发普通任务并要求回信，延迟 25 秒才报告开始，下一条应等本轮结束，各自只收到自己的回复。点击和滚动不应取消回信。另试[回车后 30 秒仍未确认开始](../electron/aiControl/bridge.ts#L638)，旧订阅应解除，未发送的排队任务应提示发起方。见 2026-12-30 [`9d6de8a`](https://github.com/lulu-sk/CodexFlow/commit/9d6de8ad5657560ffc315d1265460f928d41606b)。 |
| AI 新会话首次信任 | 用陌生目录逐个核对五个引擎的[信任菜单](../web/src/lib/providers/project-trust.ts)、路径、选项和按键。Codex 需有启动信号，Claude 默认选否，外置工作树还要核对并展示主仓库范围。Gemini 不选父目录且重启后才发送。测单次同意、拒绝、全局自动信任和撤销，登录、受限、用户接手时保留待发任务。[首发检查](../web/src/lib/ai-control-startup.ts)通过后正文只交一次。 |
| AI 继续历史会话 | 核对[历史权限和项目范围](./session-status.zh-CN.md#怎样继续历史会话)。重名时只给候选，索引未完成时仍可用[已核对的短编号](../web/src/lib/ai-resume.ts)。[只读回复](../web/src/lib/ai-resume-read.ts)不打开标签。恢复时不切项目、不抢焦点。已打开时复用原标签，忙时等空闲再发一次。同时恢复同一条历史，最多新开一个终端。原编号缺失、绑定变化或引擎已退出时停止，不能改用最近会话。见 2026-12-29 [`20db2dd`](https://github.com/lulu-sk/CodexFlow/commit/20db2dd8f3ecc7e4020d70d41f499774c27ec971)。 |
| 联动设置或权限 | 核对[默认权限和升级后的选择](./session-status.zh-CN.md#为什么还会问我)，拒绝后设置不变。让 AI 用[内置命令](../electron/aiControl/protocol.ts)修改和清空工作区备注。按名称查到多个目标或用户正在编辑时应停止。界面和 AI 交替保存工作区、构建和运行设置，下次读取应得到新值且不显示环境变量值，旧草稿不能覆盖新设置。保存不执行命令。用带引号的初始化命令验证新建执行一次、复用不执行。关闭有草稿的会话仍需确认。允许删除后，让 AI 删除开着空闲会话的工作区，应先关闭会话再删除。忙碌、有草稿、开着普通终端或被外部程序占用时都要保留。[子目录终端启动中](../electron/git/worktreeAccess.test.ts)不能删除或重置该工作区，其他工作区仍可开终端。会丢内容时先回报，核对后才能强制删除。 |
| 账号或目录 | 换账号或发行版后让旧请求最后返回，确认[顶栏](../web/src/components/topbar/provider-switcher.tsx)、设置页和新终端的模型清单都属于新账号。Antigravity 已开终端刷新清单时仍应使用原登录方式。未登录、不可用、缓存、已用与剩余要分清。 |
| 会话或工具记录 | 对照列表、[归属与补查](../electron/historyListRecovery.ts)、正文搜索、图片、跨页子任务、改名与收藏。WSL 不可达时保留已有记录。撤销、判空、删除只用临时副本，保留一条相邻会话作对照，核实误删风险和索引残留。 |

### 账号与额度的模拟测试

没有真实账号也能测。测试使用本机安装的真实引擎，配假账号、临时目录和本地模拟后端，覆盖查额度、换号、续期、登录失效、限流、断网和登录文件损坏。

```bash
npm run test:engines -- --list        # 只看哪些引擎换了版本，需要重测
npm run test:engines                  # 测全部已安装的引擎
npm run test:engines -- grok claude   # 只测指定引擎
npm run test:engines -- --wsl         # 加测 WSL
npm run test:engines -- codex:renew   # 排查时只跑一个场景，不更新通过记录
```

- **什么时候跑**　引擎升级后，改到登录、额度或换号的代码时，以及每次发版前。只能在 Windows 上启动，需要 Git for Windows 和系统自带的 .NET Framework 4。测的是工作区当前代码，不用先构建。
- **通过记录**　一个引擎的全部场景通过后，版本号写入 [`versions.json`](../scripts/engine-sim/versions.json)，随本次改动提交。引擎已安装却启动不了或看不懂版本号，算失败。没安装的会跳过，但点名要测的引擎没安装，或一个场景也跑不了，也算失败。
- **提前测新版**　把新版程序所在目录放到 `PATH` 最前面。WSL 用环境变量 `SIM_WSL_PATH` 指定目录。Windows 上测 Grok 2.x 时，如果 `PATH` 里还有 1.x 的 `grok.exe`，会加测升级和退回。
- **WSL 条件**　默认发行版是 Ubuntu 24.04，网络模式是 mirrored。测试会新建一次性发行版 `cf-engine-sim`，只从默认发行版复制引擎、Node、Python 和依赖库，结束后删除。首次运行要联网下载 Ubuntu 基础系统。Antigravity 只测 Windows。
- **安全边界**　不读真实登录和注册表里的环境变量，不写系统凭据库，不装系统证书。经过代理的请求都在本机作答，没有模拟过的请求返回 404。引擎若绕过代理直连则拦不住，但它只拿得到假令牌。只用来测可信的官方程序。
- **失败怎么看**　场景失败时，终端会列出失败项、最近的请求和完整输出的位置。显示超时的，先等电脑空闲后重跑，被强制结束的场景可能没有最近的请求。其余先找返回 404 的新网址，这通常说明引擎换了接口。对照官方新版行为后，再改应用和[对应脚本](../scripts/engine-sim)。
- **清理**　通过或按 Ctrl+C 中断后会自动清理，已有场景失败时保留输出目录。测试发行版删不掉时，会保留它的磁盘文件，并给出手动清理的命令。
- **测不到什么**　模拟后端只会按已知行为作答，发现不了官方服务器改接口。真实账号、macOS 和界面操作也不在内。

### 按变化选现有测试

在仓库根目录运行 `npm run test -- 文件路径`（执行指定测试），只选受影响的文件。例如 `npm run test -- web/src/lib/terminal-program-status.test.ts web/src/lib/codex-error-runtime.integration.test.ts`（检查终端状态和任务联动）。模拟测试只能覆盖已有样本。

| 变动范围 | 测试入口 |
| --- | --- |
| 安装与复检 | [安装命令、依赖和代理](../electron/providers/install.test.ts) · [发行版枚举](../electron/wsl.test.ts) · [目标选择和重试](../web/src/features/engine-install/install-card.test.tsx) |
| 新开和继续 | [命令探测](../electron/runtimeEnv.test.ts) · [Windows 环境查询超时](../electron/windowsPathEnvironment.test.ts#L122) · [启动预设](../web/src/lib/providers/yolo.test.ts) · [工作树首问](../web/src/app/app-shared.worktree.test.ts) · [退出恢复](../web/src/lib/console-pty-lifecycle.integration.test.ts) |
| 模型和输入 | [发现模型](../electron/providers/modelDiscovery.test.ts) · [解析清单](../electron/providers/modelCatalog.test.ts) · [回执](../electron/providers/modelReceipt.test.ts) · [启动参数与读屏](../web/src/lib/providers/model-selection.test.ts) · [切换](../web/src/components/model-picker.test.tsx) · [技能元数据](../electron/inputTools.test.ts) · [会话命令与计划模式](../web/src/lib/providers/input-actions.test.ts) · [输入菜单](../web/src/components/ui/path-chips-input.test.tsx) · [技能补全端到端验证](../scripts/input-search/e2e.cjs) · [带附件发送](../web/src/lib/terminal-send-app.integration.test.ts) · [长文与图片](../web/src/lib/terminal-manager-send.test.ts) · [预约](../electron/scheduledMessages.test.ts) · [领取](../web/src/features/scheduled-messages/use-scheduled-messages.test.tsx) · [回执显示](../web/src/features/scheduled-messages/scheduled-message-list.test.tsx) |
| 编辑助手 | [Windows 原生程序和 Git](../electron/promptEditor.windows.test.ts) · [会话和回读](../electron/promptEditor.test.ts) · [终端恢复](../web/src/lib/prompt-editor.test.ts) · [Codex 回读中断](../web/src/lib/terminal-manager-send.test.ts#L890) · [原生粘贴排队](../electron/terminalClipboardPaste.test.ts) · [WSL 请求](../electron/gemini/wslEditor.test.ts) |
| 程序状态与提醒 | [Gemini 回调时序](../electron/gemini/notifications.test.ts) · [状态字段](../web/src/lib/terminal-program-status.test.ts) · [终端握手和按键](../web/src/adapters/terminal-adapter-keyboard.test.ts) · [待答文案](../web/src/app/app-shared.notify.test.ts) · [事件路由](../web/src/lib/agent-completion-routing.test.ts) · [跨轮次与代答](../web/src/lib/codex-error-runtime.integration.test.ts) |
| 任务归属和协作 | [会话归属](../electron/sessionOwnership.test.ts) · [托盘状态](../electron/trayMatrix.test.ts) · [终端输入匹配](../electron/historyTurnInput.test.ts) · [通知绑定](../electron/notifications.session-binding.test.ts) · [代答与回传](../electron/aiControl/bridge.test.ts) · [输入框联动](../web/src/lib/terminal-send-app.integration.test.ts) · [后台恢复](../web/src/features/history/history-actions.integration.test.ts) · [读取末条回复](../web/src/lib/ai-resume-read.test.ts) |
| 历史和清理 | [项目扫描](../electron/projects.fast.test.ts) · [索引](../electron/indexer.test.ts) · [父子关系](../web/src/features/history/session-tree.test.ts) · [自动标题](../electron/agentSessions/titles.test.ts) · [搜索](../electron/historySessionSearchWorker.test.ts) · [详情](../electron/history-detail/store.test.ts) · [空会话](../electron/historyEmptySessions.test.ts) · [删除](../electron/historyDelete.test.ts) |
| 账号切换 | [密钥识别](../electron/providers/usageAuth.test.ts) · [过期响应](../web/src/components/topbar/usage-request-order.test.tsx) |
| Codex | [配置](../electron/codex/config.test.ts) · [额度](../electron/codex/bridge.test.ts) · [备份](../electron/codex/authBackups.test.ts) · [极速档](../electron/codex/ultrafastCatalog.test.ts) · [通知](../electron/codex/notifications.test.ts) · [结束标志](../web/src/lib/codex-turn-completion.test.ts) · [错误重放](../web/src/lib/codex-error-screen.integration.test.ts) · [续写与回退](../electron/codexRollout.test.ts) · [压缩记录](../electron/codexCompressedHistory.test.ts) · [状态清理](../electron/codexStateCleanup.test.ts) |
| Claude Code | [更新](../electron/claude/update.test.ts) · [回执](../electron/claude/modelReceipt.test.ts) · [通知](../electron/claude/notifications.test.ts) · [完成判断](../web/src/lib/claude-turn-state.test.ts) · [用量](../electron/claude/usage.test.ts) · [历史](../electron/agentSessions/claude/parser.test.ts) |
| Gemini CLI | [PowerShell 参数](../electron/shells.test.ts) · [内置终端启动](../electron/pty.test.ts) · [快捷键](../electron/gemini/version.test.ts) · [图片目录](../electron/gemini/projectTemp.test.ts) · [通知](../electron/gemini/notifications.test.ts) · [授权](../electron/gemini/oauthClient.test.ts) · [额度](../electron/gemini/usage.test.ts) · [历史](../electron/agentSessions/gemini/parser.test.ts) |
| Antigravity CLI | [恢复参数](../web/src/providers/antigravity/commands.test.ts) · [密钥](../electron/antigravity/keyProfiles.test.ts) · [用量](../electron/antigravity/usage.test.ts) · [通知](../electron/antigravity/notifications.test.ts) · [新版记录](../electron/agentSessions/antigravity/transcript.test.ts) · [旧版记录](../electron/agentSessions/antigravity/parser.test.ts) · [删除](../electron/antigravity/deleteConversation.test.ts) |
| Grok Build | [命令](../web/src/providers/grok/commands.test.ts) · [模型回执](../electron/grok/modelReceipt.test.ts) · [计费](../electron/grok/usage.test.ts) · [通知](../electron/grok/notifications.test.ts) · [发现](../electron/agentSessions/grok/discovery.test.ts) · [历史](../electron/agentSessions/grok/parser.test.ts) |

### 下次怎样更新这份清单

- **行为改了**　更新对应行的检查内容、源码链接、日期和提交号。用 `git show 提交号`（查看改动）确认改到了该行为，避免用整个文件的最新改动时间替代。
- **只做了验证**　保留原有提交日，另记“验证日期、条目编号、引擎版本、环境、结果、未覆盖项”。出现新格式时，补一份脱敏样本和对应测试。
- **本次范围**　已对照工作区实现、相关测试样本和本地提交记录。未连接实际账号、逐版本运行五个引擎或执行删除。服务是否仍可用、特定版本是否兼容，需以实测为准。
- **2026-12-27 验证记录**　用假账号和本地模拟后端验证 C17、L11、A03、X02、X03，所测场景均通过。Windows 使用 Codex 0.180.0、Claude 2.1.358、Gemini 0.74.1、agy 1.6.4、Grok 1.0.116 和 2.0.25。WSL 使用 Codex 0.177.3、Claude 2.1.284、Grok 1.0.116 和 2.0.25，另测了 Gemini 登录读取（G08）。未覆盖真实账号、macOS 和完整应用操作。
- **2026-12-29 验证记录**　Windows 下用批处理脚本和模拟响应核对五个引擎的查询参数（通05、C03、L04）。另用 Claude 2.1.112 和 2.1.358 在三种终端配置下分别查询，均成功，分别返回 4 项和 5 项。L05 的云平台编号和长上下文回执用样本验证，未用真实付费账号。
- **2026-12-29 首次信任验证**　Windows 隔离环境用假凭据测试通04、通07。Codex 0.180.0、Claude 2.1.358（含外置工作树）、Gemini 0.74.1、Antigravity 1.6.4 和 Grok Build 1.0.116 均只确认一次信任、写入一次正文、提交一次回车。未验证在线回复、WSL 和 macOS。
