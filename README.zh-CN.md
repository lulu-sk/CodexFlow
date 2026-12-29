<div align="center">
<br/>

<!-- Badges -->
<a href="https://github.com/lulu-sk/CodexFlow/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/lulu-sk/CodexFlow?style=for-the-badge&logo=undertale&logoColor=red&color=orange"/></a>
<a href="https://github.com/lulu-sk/CodexFlow/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/lulu-sk/CodexFlow/total?style=for-the-badge&label=Downloads"/></a>
<img alt="Platform" src="https://img.shields.io/badge/Windows%2011-WSL%20%2F%20PowerShell%207%20Recommended-blue?style=for-the-badge&logo=windows"/>
<img alt="Electron" src="https://img.shields.io/badge/Electron-App-informational?style=for-the-badge&logo=electron"/>
<img alt="React" src="https://img.shields.io/badge/React-18-informational?style=for-the-badge&logo=react"/>
<a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-success?style=for-the-badge"/></a>

</div>

<br/>

| 简体中文 | [English](./README.md) |
| --- | --- |

# CodexFlow

> 为 **AI 编程代理** 打造的"统一工作台"——一键切换 **Codex / Claude / Gemini / Antigravity CLI / Grok Build**（及自定义引擎），按**项目目录**组织会话与历史，通过 **Git Worktree** 并行多任务，用完整 **Git 面板**审查代码，Markdown 渲染浏览与继续历史对话，并为 CLI 提供图形输入框，支持**粘贴图片 / 拖拽文件 / @项目文件 / 全屏输入**，让 Prompt 编写更高效。

- 平台建议：**Windows 11 + WSL** 与 **Windows 11 + PowerShell 7** 都推荐。
- 项目结构：**UI 宿主与最小终端桥接**(Electron + React + Vite + node-pty + xterm)。

---

## 目录

- [核心特性](#-核心特性)
- [界面一览](#-界面一览)
- [快速开始](#-快速开始)
- [使用小贴士](#-使用小贴士)
- [开发与构建](#-开发与构建)
- [多语言(i18n)](#-多语言i18n)
- [目录结构(摘要)](#-目录结构摘要)
- [运行时要点与索引](#-运行时要点与索引)
- [验证步骤](#-验证步骤建议自检)
- [安全与路径](#-安全与路径)
- [诊断与日志](#-诊断与日志)
- [交流与贡献](#-交流与贡献)
- [许可证](#-许可证)
- [资源与约定](#-资源与约定可直接复制)

---

## ✨ 核心特性

1. **多引擎统一工作台（Codex / Claude / Gemini / Antigravity CLI / Grok Build / Terminal + 自定义引擎）**
   顶栏一键切换引擎；内置引擎支持**用量展示**与**完成通知**（任务栏徽标/系统通知/提示音）。每个引擎可独立配置**启动命令**（`codex`、`claude`、`gemini`、`agy`、`grok` 或自定义命令）、**亮/暗图标**与**运行环境**（WSL / PowerShell 7 / Windows PowerShell / CMD / 指定 WSL 发行版），并支持自定义引擎扩展。

   在顶栏的 Antigravity 菜单里选择“保存并启用”，新终端会优先使用刚添加的密钥。选择“跟随 CLI 配置”可恢复 CC Switch 或原有登录方式。已打开的终端保持原设置。
2. **AI 互相协作，也能替你操作 CodexFlow**
   AI 会话之间可以互相提问、分派任务，等对方回复后接着做。你也可以直接吩咐 AI 开会话、建工作区、改标签名，或查看其他会话的进展。例如：“让 Codex 审查这次改动，再按意见修改。”

   你也可以让 AI 按标题或关键词找回历史会话，只读最后一条回复，或在后台接着聊。CodexFlow 默认先征求你的同意。开启「搜索消息正文」后，还能按聊天内容查找。

   在「设置 → 引擎与全局规则」开启“允许 AI 操作 CodexFlow”，之后新开的会话即可使用。删除工作区等高风险操作默认先问你。
   AI 新开会话遇到目录信任提示时，任务会先排队。可单次确认，也可勾选以后自动信任所有项目和工作树。信任后引擎可能运行项目脚本，请谨慎开启。[查看适用范围和撤销方法](docs/session-status.zh-CN.md#为什么还会问我)
3. **跨引擎历史中心**
   只读增量索引多引擎（Codex / Claude / Gemini / Antigravity CLI / Grok Build）原生会话记录（Windows + WSL 路径全读取），按项目目录聚合展示，可一键新增会话；支持筛选、**摘要与正文全文搜索、收藏与改名**，以及时间分组预览。详情页支持 **Markdown 渲染**（代码高亮）与**页内查找高亮**，可预览公式和流程图，也能打开 Codex 交付的文件。选中多条会话后，可以一起收藏、复制路径或引用。
4. **原生 Git worktree 并行工作流（为并行 Agent 设计，推荐用法）**
   以分支为入口（分支徽标 `⎇`）一键创建/复用 worktree：支持**单**或**多引擎（Codex / Claude / Gemini / Antigravity CLI / Grok Build）混合并行工作**（并发进度面板、取消、回滚清理），创建时可为每个实例单独选择模型与推理强度。完成后支持一键回收，形成“创建 → 运行 → 合并 → 清理”的闭环。
5. **完整 Git 面板：审查、提交与历史**
   不离开 CodexFlow 就能处理本地改动：查看左右对比差异、精确暂存、编写提交、拉取/获取/推送、检查分支与 worktree、浏览提交图谱，并查看提交详情中的变更文件和补丁上下文。它能把 Agent 产出的改动变成清晰的“审查 → 提交”流程，而不是一堆终端命令。
6. **为 CLI 提供图形输入框：@文件 / @规则 / 图片 / 拖拽**
   输入框支持**粘贴图片（内联预览）**、拖拽**或粘贴系统复制的**文件/目录、`@` 快速选择项目文件/目录；支持全屏展开编辑，适配长 Prompt；提供定时/循环发送功能；可**暂存草稿**（跨项目、重启后可取回），从**最近发送**找回手动发送的原文（默认保留 3 天、最多 10 条），并在输入框里**切换模型与推理强度**。

   点击 `+` 添加附件或窗口信息，也可以拖动准星选取屏幕上的窗口。用 `@` 引用文件、项目规则、历史消息或工作树，用 `@/` 只搜文件夹。五个内置引擎还支持用 `$` 将技能插入草稿，用 `/` 查看会话状态、管理技能或切换计划模式。切换前请留意引擎的审批权限提示。
7. **截图与录屏**
   截取区域、窗口或滚动长图，直接标注、贴图、识别文字和翻译。录屏支持剪辑和中断恢复，保留 HDR 为实验性功能，需要英伟达显卡。
8. **一键继续历史会话**
   兼容不同 CLI 的继续策略；处理 WSL/Windows 路径差异；支持在应用内或外部控制台一键继续对话；Windows 下可按需以管理员身份新建或继续会话。
9. **引擎完成通知**
   系统通知、提示音、任务栏徽标与项目定位打通：引擎完成后可直接回到对应项目与标签页，不错过完成消息。
10. **用量与账号管理**
   顶栏实时监控各引擎配额/用量；支持多账号配置与快速切换（按引擎维度独立管理历史与会话）。
11. **高完成度体验与深度可定制**
   支持亮色、暗色和跟随系统主题。可实时预览并调整终端字体和字号，自定义主题与滚动条。项目支持排序、隐藏、拖拽分组和设置备注名。支持网络代理，可设置新终端是否继承代理。

------

## 🖼️ 界面一览

### 1) 总览（引擎切换 + 项目标签 + 历史入口）
![总览界面](assets/screenshots/overview-engine-switcher.gif)

### 2) Git worktree 工作流（创建 / 并行 / 合并回收）
![Git Worktree 工作流](assets/screenshots/git-worktree-workflow.gif)

### 3) 历史中心（分页 + Markdown 渲染 + 搜索高亮）
![历史中心](assets/screenshots/history-center-search.gif)

### 4) 一键继续 + 输入增强（@文件/@规则 + 拖拽 + 粘贴图片）
![继续会话与输入增强](assets/screenshots/resume-input-enhancement.gif)

### 5) Git 面板（改动、差异、分支、提交日志、提交详情）
![Git 面板](assets/screenshots/git-panel.png)

### 6) 设置与引擎（Codex、Claude、Gemini、Antigravity CLI、Grok Build、自定义引擎）
![设置与引擎](assets/screenshots/settings-engines.png)

---

## 🚀 快速开始

### 环境准备
- 推荐 **Windows 11 + WSL** 或 **Windows 11 + PowerShell 7**。
- 还没安装引擎时，在顶栏点击缺少的内置引擎，确认安装位置和依赖后点 **一键安装**。已安装的引擎可以直接使用。

### WSL 环境准备教程
- [在 Windows 准备 WSL（Linux 子系统）并安装 AI 引擎](./docs/setup-wsl-codex.zh-CN.md)

### 安装
- 若仓库已有发布版本,请前往 **[Releases](https://github.com/lulu-sk/CodexFlow/releases)** 下载最新绿色版，解压后运行 `CodexFlow.exe`。
- Windows x64 绿色版从 1.0 起支持**在应用内下载并安装更新**。从 0.x 升级需手动下载一次。
- 若暂无发布,可按下文"开发与构建"在本地打包。

### 初次使用
1. 点击界面右上角的 **设置**（齿轮）配置执行环境：选择 **WSL / PowerShell 7 / Windows PowerShell / CMD**，需要 WSL 时指定正确的发行版后保存。
2. 在顶部栏选择所需引擎（Codex / Claude / Gemini / Antigravity CLI / Grok Build / Terminal / 自定义）。
3. 选择(或添加)一个项目目录,点击 **+** 新建会话。
4. 在终端中登录或使用 API 凭据,按需完成初始设置。
5. 在输入框中粘贴图片、@项目文件、@规则文件、拖拽文件,开始你的对话与协作。

---

## 🧪 使用小贴士
- **历史一键继续**　在历史列表中选择可恢复的会话，点击「继续对话」。如需继续 Claude 子任务，请回到主会话。
- **历史筛选与复制**：支持筛选并直接复制所见内容,历史支持 Markdown 渲染方便阅读。
- **输入增强**：粘贴图片自动内联预览；使用全屏模式编写长 Prompt。
- **Git 面板**：Agent 改了什么先看清楚，再选择要提交的内容；分支历史、提交信息和推送都能在同一个面板里完成。
- **Worktree 工作流**：从项目侧边栏创建 worktree,并行运行 Agent,然后将成果合并回基分支。仓库至少要有一次提交才能创建 worktree。
- **多项目切换**：左侧项目区显示活跃会话数,利于多任务掌控。
- **多实例（独立配置）**　在设置中开启「允许多开（实验性）」，保存并重启。再次启动应用即可多开。要固定使用某个配置，可用 `--profile <name>`，例如 `CodexFlow.exe --profile work`。
- **系统托盘**　关闭主窗口时可以收起到托盘，任务会继续运行。右键托盘图标可查看任务、打开最近会话、截图或控制录屏。关闭方式和开机自启可在设置中调整。
- **键盘快捷键**：悬停列表项可查看可用快捷键；弹窗支持键盘操作。

---

## 🛠️ 开发与构建

### 开发环境
- Electron（桌面运行框架）需要 Node.js 22.12 或更高版本，推荐使用与持续集成环境一致的 Node.js 24。
- 仅在使用 WSL 开发时需要安装 Linux 发行版，默认为 `Ubuntu-24.04`。

### 启动开发
```bash
# 安装依赖(会编译 Electron 主进程并重建原生模块)
npm i

# 同时启动 Vite(web)与 Electron(主进程)
npm run dev
# 开发服务器会自动选择空闲端口，也可用 npm run dev -- --port 5188 指定端口
```

* Electron 二进制缺失时会自动下载，默认最多等待 15 分钟；可通过 `CODEXFLOW_ELECTRON_INSTALL_TIMEOUT_MS` 设置等待毫秒数（至少 1000）。下载慢时可临时配置 `ELECTRON_MIRROR`；使用 npmmirror 时同时设置 `ELECTRON_CUSTOM_DIR={{ version }}`，保留安装包校验。

### 生产构建

```bash
# 编译 Electron 主进程和前端，再打包桌面应用
npm run build
```

* 构建前的 `postinstall` 会将主进程编译到 `dist/electron`,并重建原生模块(如 `node-pty`)。
* Windows 可执行 `build-release.bat`(传入 `skip-install` 可跳过重新安装依赖)。
* 修改 `/electron/*` 下的源码后，运行 `npm run build:electron` 更新 `dist/electron` 中的主进程和辅助程序。若 `node-pty` 报 ABI（原生模块接口）版本不匹配，运行 `npm run postinstall` 重建原生依赖。
* 原生模块 ABI 会自动切换：`npm run test` 会为 Node 准备 `better-sqlite3`，Electron 开发命令会恢复 Electron 兼容的原生模块。

### 常用脚本

```bash
npm run test        # 准备 Node ABI 并使用 Vitest 执行单元测试
npm run i18n:report # 检查与英文基线的语言键差异
npm run i18n:check  # CI 使用的严格语言键校验
```

---

## 🌐 多语言(i18n)

* 多语言功能使用 **i18next + react-i18next + ICU**，模块命名空间包括 `common`、`settings`、`projects`、`terminal`、`history`、`at` 等。
* 组件内示例：

```ts
import { useTranslation } from 'react-i18next'
const { t } = useTranslation('settings')
t('settings:language.label')
```
* 资源目录：`web/src/locales/<lng>/<namespace>.json`
* 在设置的「界面语言」中切换语言，也可以在开发者工具中执行 `await window.host.i18n.setLocale('zh')`。

### 扫描与校验

```bash
# 报告与英文基线(en)的键差异
npm run i18n:report

# 严格校验缺失键(CI 使用)
npm run i18n:check
```

* 通过环境变量 `BASE_LNG=xx` 指定基线语言(默认 `en`)。
* 若某键缺失,会回退到 `en`,且避免渲染空字符串(`returnNull/returnEmptyString=false`)。

### 外置语言包(无需改代码亦可自定义)

* Windows：`%APPDATA%/codexflow/locales/<lng>/<namespace>.json`
例：`C:\Users\you\AppData\Roaming\codexflow\locales\ja\common.json`
* WSL：`/mnt/c/Users/you/AppData/Roaming/codexflow/locales/ja/common.json`

> 设置页语言列表会自动合并"打包内语言"与"用户目录语言"；用户目录优先级更高,可用于本地覆盖。

---

## 📁 目录结构(摘要)

```
/electron/
  main.ts
  preload.ts
  pty.ts
  wsl.ts                        # Windows/WSL 路径与发行版工具
  i18n.ts                       # 主进程语言状态与 IPC 桥
  history.ts                    # 历史读取(JSONL)
  indexer.ts                    # 历史索引器(增量缓存 + 监听)
  fileIndex.ts                  # 文件/目录索引(ripgrep + chokidar)
  notifications.ts              # 系统通知管理
  storage.ts                    # 应用数据与缓存管理
  debugConfig.ts                # 统一调试配置(debug.config.jsonc)
  security/
    rendererHeaders.ts          # CSP 与安全响应头
  git/
    exec.ts                     # Git 命令执行封装
    worktreeOps.ts              # Worktree 创建/回收/删除
    worktreeCreateTasks.ts      # 并发创建任务
    worktreeRecycleTasks.ts     # 合并回收任务
    worktreeStateSnapshot.ts    # 事务化状态快照
  codex/
    bridge.ts                   # Codex CLI 桥接(认证、用量、频率限制)
    authBackups.ts              # 多账号备份与切换
    config.ts                   # Codex config.toml 管理
  antigravity/
    usage.ts                    # Antigravity CLI 用量快照探测
    notifications.ts            # Antigravity 完成通知支持
  grok/
    usage.ts                    # Grok Build 账号用量
    notifications.ts            # Grok Build 完成通知支持
  agentSessions/
    antigravity/                # Antigravity CLI 会话发现与解析
    claude/                     # Claude 会话发现与解析
    gemini/                     # Gemini 会话发现与解析
    grok/                       # Grok Build 会话发现与解析
  providers/
    runtime.ts                  # 引擎运行时解析
  projects/
    index.ts                    # 统一入口(默认 fast 实现)
  stores/
    dirTreeStore.ts             # 目录树持久化
    worktreeMetaStore.ts        # Worktree 元数据持久化
    buildRunStore.ts            # Build/Run 配置持久化
/web/
  index.html
  src/
    App.tsx
    main.tsx
    index.css
    boot/theme-bootstrap.ts     # 主题预加载(消除首帧闪烁)
    i18n/setup.ts
    adapters/TerminalAdapter.tsx
    features/
      git/                      # Git 面板：改动、分支、提交图谱、更新流程
      settings/settings-dialog.tsx
      history/
        renderers/history-markdown.tsx   # Markdown + Shiki 渲染
        find/history-find.ts             # 页内搜索高亮
    components/
      topbar/
        provider-switcher.tsx            # 引擎切换器
        codex-status.tsx                 # Codex 用量面板
        claude-status.tsx                # Claude 用量面板
        gemini-status.tsx                # Gemini 用量面板
        antigravity-status.tsx           # Antigravity 用量面板
        grok-status.tsx                  # Grok Build 用量面板
      ui/*
    lib/
      providers/                # 引擎定义与 YOLO 预设
      theme.ts                  # 主题管理
      font-utils.ts             # 字体枚举与检测
      engine-rules.ts           # 规则文件路径解析
      shell.ts                  # Shell 命令构建器
      dir-tree-dnd.ts           # 目录树拖拽排序
    providers/
      antigravity/commands.ts
      codex/commands.ts
      claude/commands.ts
      gemini/commands.ts
      grok/commands.ts
    types/host.d.ts
  vite.config.mts
/tailwind.config.js
/postcss.config.js
/package.json
/tsconfig.json
/.gitignore
/docs/
  i18n.md
  diagnostics.md
```

---

## ⚙️ 运行时要点与索引

* 发行版默认：`distro = 'Ubuntu-24.04'`
* 终端模式：`terminal = 'wsl' | 'pwsh' | 'windows' | 'cmd'`（WSL、PowerShell 7、Windows PowerShell 5 或 CMD）
* 引擎命令：每个引擎独立存储启动命令（如 `codex`、`claude`、`gemini`、`agy`、`grok`），可选 YOLO 预设

* WSL：`bash -lc "<engineCmd>"`
* PowerShell 7：可用时通过 `pwsh` 执行
* Windows PowerShell / CMD：用于兼容已有 Windows 环境
* 项目路径示例：`wslPath = '/mnt/c/Users/you/code/demo'`
* 历史索引：`electron/indexer.ts` 后台增量索引所有引擎的会话并写入本地缓存；渲染端经 IPC 访问,支持分页加载
* 文件索引：`electron/fileIndex.ts` 使用 **ripgrep** 进行初次全量扫描,配合 **chokidar** 增量更新(建议将 ripgrep 放至 `vendor/bin/rg.exe`)。搜索在主进程执行以避免大仓库卡顿
* Git Worktree：`electron/git/worktreeOps.ts` 管理 worktree 生命周期并使用事务化状态快照。元数据存储在 `electron/stores/worktreeMetaStore.ts`
* 项目模块通过 `electron/projects/index.ts` 统一加载，默认使用 `projects.fast.ts`。开启诊断后，应用启动时会将实际使用的实现写入 `perf.log`。

---

## ✅ 验证步骤(建议自检)

1. 选择 Terminal（终端），点击「新建终端」，确认出现命令提示符。
2. 在 WSL 或 PowerShell 中运行 `pwd`，在 CMD 中运行 `cd`，确认显示当前目录。
3. 窗口缩放：终端内容自动铺满(FitAddon 生效)
4. 切换引擎：在顶部栏选择不同引擎,验证新会话正常启动
5. 可选：从侧边栏创建 worktree,验证 Agent 在新 worktree 目录中启动
6. 可选：打开 Git 面板，确认所选项目的本地改动、差异、分支和提交历史可正常加载
7. 可选：若已安装相应的命令行工具，运行 `codex` 或 `agy`，确认能正常启动并接受输入。

---

## 🔐 安全与路径

* 渲染进程安全：`contextIsolation: true`、`nodeIntegration: false`；所有能力经 `electron/preload.ts` 暴露的最小 API(类型定义见 `web/src/types/host.d.ts`)
* 内容安全策略(CSP)：通过 meta 标签与响应头(`electron/security/rendererHeaders.ts`)双重执行严格资源加载策略,包括 `frame-ancestors 'none'` 与 `X-Frame-Options: DENY`
* Windows/WSL 路径互转：见 `electron/wsl.ts`,支持 Windows 盘符与 `\\wsl.localhost\Distro\...` ↔ WSL 路径

---

## 🩺 诊断与日志

* 详见 `docs/diagnostics.md`

* 统一调试配置：在应用数据目录放置 `debug.config.jsonc` 即可启用逐模块诊断
* 在 `debug.config.jsonc` 中把 `global.diagLog` 设为 `true`，主进程和渲染进程都会将日志写入同目录的 `perf.log`，默认路径为 `%APPDATA%/codexflow/perf.log`。

---

## 🤝 交流与贡献

* 💬 Q&A / 讨论：GitHub Discussions
* 🐞 Bug / 功能请求：在应用内点「反馈与建议」，或提交 GitHub Issues(请附带系统信息与复现步骤,并使用模板)
* 🤲 贡献流程：详见 `CONTRIBUTING.md` 或 `CONTRIBUTING.zh-CN.md`
* 🔐 安全问题：请见 `SECURITY.md`(勿在公开 Issue 披露)
* 🔏 隐私政策：参阅 `PRIVACY.md`

欢迎 Star ⭐、PR 与翻译语言包。

---

## 📄 许可证

项目基于 **Apache License 2.0** 开源,详见仓库根目录的 `LICENSE`; 若再分发,请保留 `NOTICE` 中的附加声明。

---

## 🧾 资源与约定(可直接复制)

- 应用截图：`assets/screenshots/<feature-name>.(gif|png)`
- 品牌命名：统一使用 **CodexFlow**，不做缩写
- 引用链接：
  - 仓库：https://github.com/lulu-sk/CodexFlow
  - 发布页：https://github.com/lulu-sk/CodexFlow/releases
