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

> 在 CodexFlow 里按项目管理 AI 会话。可以让不同 AI 互相传话，在独立工作区并行改代码，最后一起看改动、做提交。

[下载应用](https://github.com/lulu-sk/CodexFlow/releases) · [快速开始](#-快速开始) · [启动选项与首次提醒](./docs/startup-options.zh-CN.md) · [文档目录](./docs/README.md)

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

- **按项目切换引擎**　支持 Codex、Claude Code、Gemini CLI、Antigravity CLI、Grok Build、普通终端和自定义引擎。各引擎可分别设置启动命令和运行环境。
- **让 AI 互相传话**　开启[会话联动](./docs/session-status.zh-CN.md)后，可以让当前 AI 新开会话、把任务交给另一个 AI，再把回答带回来。
- **并行开发和审查**　用 Git worktree（独立工作区）同时做几件事，分别选择模型和推理强度。在 Git 面板对比改动、暂存、提交、推送或查看分支历史。
- **输入和草稿**　粘贴图片、拖入文件或用 `@` 引用文件和规则。长消息可以全屏编辑、暂存或定时发送。
- **查找过去的对话**　按项目搜索历史正文、收藏或改名。任务完成后，可从通知跳回对应标签。

---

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
- 在要使用的环境里装好至少一个 AI 命令行工具，例如 `codex` 或 `claude`。使用 WSL（Linux 子系统）可参考[安装教程](./docs/setup-wsl-codex.zh-CN.md)。

### 安装
- 前往[发布页](https://github.com/lulu-sk/CodexFlow/releases)下载对应版本，或按下文「开发与构建」在本地打包。
- Windows x64 绿色版从 1.0 起支持[应用内更新](./docs/in-app-update-design.zh-CN.md)。从 0.x 升级需手动下载一次。

### 初次使用
1. 首次打开时，选择适用的[启动选项](./docs/startup-options.zh-CN.md)并保存。要让 AI 互相发消息，请勾选「允许 AI 在 CodexFlow 里协作」。
2. 在右上角「设置」里为引擎选好运行环境。使用 WSL 时，选择安装了该引擎的发行版。
3. 在顶栏选择引擎，选择或添加项目目录，点 **+** 新建会话。
4. 按终端提示登录，然后在输入框里写下要做的事。

---

## 🧪 使用小贴士
- **继续对话**　在历史里对可恢复的会话点「继续」。Claude 子任务没有独立的恢复编号，请回到主会话继续。
- **新建工作区**　仓库至少要有一次提交。默认从已提交的版本开始，当前没提交的改动不会自动带过去。
- **标签没有自动改名**　手动起的名字会保留。其他情况见[会话标题来源](./docs/cli-session-titles-2026-11-05.zh-CN.md)。
- **多开** 在设置的「实验性功能」中开启「允许多开（实验性）」，保存并重启。再次打开应用会分配独立环境，也可用 `CodexFlow.exe --profile work` 指定环境。

---

## 🛠️ 开发与构建

### 开发环境
- Node.js 20 或更高版本。仅使用 WSL（Linux 子系统）时需要安装对应发行版。

### 启动开发
```bash
# 安装依赖(会编译 Electron 主进程并重建原生模块)
npm i

# 同时启动 Vite(web)与 Electron(主进程)
npm run dev
# 默认自动选择可用端口，可用 npm run dev -- --port 5188 指定
```

下载 Electron 超时或原生模块版本不匹配时，见[贡献指南](./CONTRIBUTING.zh-CN.md#开发流程)。

### 生产构建

```bash
# 编译主进程和前端，再打包桌面应用
npm run build
```

* Windows 可执行 `build-release.bat`(传入 `skip-install` 可跳过重新安装依赖)。

### 常用脚本

```bash
npm run test        # 准备原生模块、检查前端类型并运行测试
npm run i18n:check  # 对照英文资源检查翻译键，缺少键时失败
```

---

## 🌐 多语言(i18n)

在设置中切换界面语言。新增语言时，复制[英文资源](./web/src/locales/en)并翻译文件中的值。外置语言包的放置位置和校验方法见[多语言指南](./docs/i18n.md)。

---

## 📁 目录结构(摘要)

| 要找什么 | 入口 |
| --- | --- |
| 应用启动、主进程和界面通信 | [启动入口](./electron/entry.ts) · [主进程](./electron/main.ts) · [预加载桥接](./electron/preload.ts) |
| 界面与设置 | [主窗口](./web/src/App.tsx) · [功能模块](./web/src/features) · [设置存储](./electron/settings.ts) |
| 终端与 AI 会话联动 | [终端进程](./electron/pty.ts) · [终端管理](./web/src/lib/TerminalManager.ts) · [联动与权限](./electron/aiControl) |
| 会话历史与项目 | [会话解析](./electron/agentSessions) · [详情加载](./electron/history-detail) · [项目](./electron/projects/index.ts) |
| Git 与工作区 | [主进程操作](./electron/git) · [界面](./web/src/features/git) · [本地存储](./electron/stores) |
| 构建与排查 | [构建命令](./package.json) · [前端配置](./web/vite.config.mts) · [文档目录](./docs/README.md) |

---

## ⚙️ 运行时要点与索引

- [运行环境](./electron/settings.ts)按引擎保存，支持 WSL、PowerShell 7、Windows PowerShell 和 CMD。在 Windows 运行 `wsl -l -v` 核对发行版名称，实际名称可能与默认的 `Ubuntu-24.04` 不同。
- [会话索引](./electron/indexer.ts)在后台更新历史记录。[文件索引](./electron/fileIndex.ts)用于搜索项目文件，两者分开排查。
- [工作区操作](./electron/git/worktreeOps.ts)负责创建和移除工作区，[工作区记录](./electron/stores/worktreeMetaStore.ts)保存关联信息。

---

## ✅ 验证步骤(建议自检)

1. 选择 Terminal（终端）并新建会话，确认出现命令提示符。
2. 在 PowerShell 或 WSL 中输入 `pwd`，在 CMD 中输入 `cd`，确认显示当前目录。
3. 调整窗口大小，确认终端跟随变化。切换引擎，确认新会话可以启动。
4. 如需并行开发，创建工作区，核对新会话目录，再打开 Git 面板查看改动、分支和历史。

---

## 🔐 安全与路径

* 渲染进程安全：`contextIsolation: true`、`nodeIntegration: false`；所有能力经 `electron/preload.ts` 暴露的最小 API(类型定义见 `web/src/types/host.d.ts`)
* 内容安全策略(CSP)：通过 meta 标签与响应头(`electron/security/rendererHeaders.ts`)双重执行严格资源加载策略,包括 `frame-ancestors 'none'` 与 `X-Frame-Options: DENY`
* Windows/WSL 路径互转：见 `electron/wsl.ts`,支持 Windows 盘符与 `\\wsl.localhost\Distro\...` ↔ WSL 路径

---

## 🩺 诊断与日志

在当前配置目录的 `debug.config.jsonc` 中把 `global.diagLog` 设为 `true`，复现后查看同目录的 `perf.log`。详见[日志开关与故障排查](./docs/diagnostics.md)。

---

## 🤝 交流与贡献

在 [GitHub 讨论区](https://github.com/lulu-sk/CodexFlow/discussions)提问。报告故障或提出需求请用[问题模板](https://github.com/lulu-sk/CodexFlow/issues/new/choose)，提交代码或翻译前请看[贡献指南](./CONTRIBUTING.zh-CN.md)。

安全问题请按[安全报告指南](./SECURITY.md)私下提交。数据处理方式见[隐私说明](./PRIVACY.md)。

---

## 📄 许可证

项目采用 [Apache License 2.0](./LICENSE) 开源。再分发时请保留 [NOTICE](./NOTICE) 中的附加声明。

---

## 🧾 资源与约定(可直接复制)

- [应用截图](./assets/screenshots)使用 `assets/screenshots/<功能名>.(gif|png)`。
- 品牌名称统一写作 **CodexFlow**，不缩写。
