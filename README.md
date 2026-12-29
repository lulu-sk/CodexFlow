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

| English | [简体中文](./README.zh-CN.md) |
| --- | --- |

# CodexFlow

> A "Unified Workbench" crafted for **AI Coding Agents** — switch between **Codex / Claude / Gemini / Antigravity CLI / Grok Build** (and custom engines) in one click, organize sessions and history by **project directories**, run parallel tasks with **Git Worktree**, review code in a full **Git panel**, browse and resume conversations with Markdown rendering, and provide a graphical input box for CLI with **pasted images / dragged files / @project files / full-screen input** for more efficient prompting.

- **Platform Recommendation**: **Windows 11 + WSL** and **Windows 11 + PowerShell 7** are both recommended.
- **Project Structure**: **UI Host with a Minimal Terminal Bridge** (Electron + React + Vite + node-pty + xterm).

---

## Table of Contents

- [Core Features](#-core-features)
- [Interface Overview](#-interface-overview)
- [Quick Start](#-quick-start)
- [Usage Tips](#-usage-tips)
- [Development & Build](#-development--build)
- [Internationalization (i18n)](#-internationalization-i18n)
- [Directory Structure (Summary)](#-directory-structure-summary)
- [Runtime Notes & Indexes](#-runtime-notes--indexes)
- [Verification Steps](#-verification-steps-recommended-self-check)
- [Security & Paths](#-security--paths)
- [Diagnostics & Logs](#-diagnostics--logs)
- [Community & Contributions](#-community--contributions)
- [License](#-license)
- [Resources & Conventions](#-resources--conventions-copy-ready)

---

## ✨ Core Features

1. **Unified Multi-Engine Workbench (Codex / Claude / Gemini / Antigravity CLI / Grok Build / Terminal + Custom)**
   Switch engines instantly via the top bar. Built-in engines support **usage monitoring** and **completion notifications** (taskbar badges/system notifications/alert sounds). Each engine can be independently configured with **startup commands** (`codex`, `claude`, `gemini`, `agy`, `grok`, or your own command), **light/dark icons**, and **execution environments** (WSL / PowerShell 7 / Windows PowerShell / CMD / specific WSL distro), with support for custom engine extensions.

   In the Antigravity menu, choose **Save and activate** to use the new key for future terminals. Choose **Use CLI configuration** to switch back to CC Switch or your existing sign-in. Open terminals keep their original settings.
2. **AI That Works Together and Runs CodexFlow for You**
   AI sessions can ask each other questions, hand off work and continue when a reply comes back. You can also tell an AI to open sessions, create worktrees, rename tabs or check on other sessions. Try "Ask Codex to review this change, then fix what it finds."

   You can also ask AI to find a past chat by title or keywords, read the last reply without reopening it, or resume the conversation in the background. CodexFlow asks for permission by default. Enable **Search message text** to include message content.

   Turn on **Allow AI to control CodexFlow** in Settings → Engines & rules, then open a new session. Risky actions such as deleting a worktree ask first by default.
   If a new AI-controlled session asks for folder trust, the first task waits. You can approve once or opt in to automatic trust for all current and future projects and worktrees across built-in engines. Trusted folders can run project scripts. Turning this off in AI control permissions leaves existing engine trust records intact.
3. **Cross-Engine History Center**
   Read-only incremental indexing of native session records across multiple engines (Codex / Claude / Gemini / Antigravity CLI / Grok Build) with full support for both Windows and WSL paths. Sessions are aggregated by project directory with one-click creation of new sessions. Features include filtering, **summary and full-text search, favorites and renaming**, and time-grouped previews. The detail view supports **Markdown rendering** (with syntax highlighting), **in-page search highlighting**, and formula and diagram previews. You can also open files delivered by Codex. Select multiple sessions to favorite them, copy their paths or reference them together.
4. **Native Git Worktree Parallel Workflow (Designed for Parallel Agents, Recommended)**
   Create or reuse worktrees directly from branches (branch badge `⎇`). Supports **single or hybrid parallel workflows** across multiple engines (Codex / Claude / Gemini / Antigravity CLI / Grok Build) with a concurrent progress panel, cancellation, and rollback cleanup. Each instance can have its own model and reasoning effort. Provides a seamless loop of "Create → Run → Merge → Clean" after task completion.
5. **Complete Git Panel for Review, Commit, and History**
   Work with local changes without leaving CodexFlow: review side-by-side diffs, stage precise changes, write commits, pull/fetch/push, inspect branches and worktrees, browse the commit graph, and open commit details with changed files and patch context. It turns agent output into a clean review-to-commit workflow instead of a pile of terminal commands.
6. **GUI Input for CLI: @Files / @Rules / Images / Drag-and-Drop**
   The input box supports **pasting images (with inline previews)**, dragging **or pasting copied** files/directories, and `@` quick selection for project files/directories. Supports full-screen expansion for crafting long and complex prompts, along with scheduled and repeating messages. **Stash drafts** to pick up in any project, even after a restart, recover what you sent from **Recently sent** (up to 10 messages from the past 3 days by default), and **switch models and reasoning effort** right in the input box.

   Click `+` to attach files or window details, or drag the crosshair to pick any window on screen. Type `@` to reference files, project rules, past messages or worktrees, or `@/` to search folders only. With the five built-in agents, use `$` to insert a skill into your draft and `/` to check session status, manage skills or toggle plan mode. Review any changes to approval permissions before switching modes.
7. **Screenshots and Screen Recording**
   Capture an area, a window or a scrolling page, then annotate, pin, extract text or translate. Recordings can be trimmed and recovered after an interruption. HDR recording is experimental and requires an NVIDIA GPU.
8. **One-Click Resume for History Sessions**
   Compatible with various CLI resume strategies; handles WSL/Windows path differences gracefully. Allows resuming conversations within the app or in an external console with one click. On Windows, new or resumed sessions can run as administrator when needed.
9. **Engine Completion Notifications**
   Integrated system notifications, alert sounds, and taskbar badges with project-level navigation. When an engine finishes its task, you can jump directly back to the corresponding project and tab, ensuring you never miss a completion message.
10. **Usage & Account Management**
   Real-time monitoring of quotas and usage for each engine in the top bar. Supports multi-account configuration and quick switching (independent management of history and sessions per engine).
11. **Polished Experience & Deep Customization**
   Supports Light/Dark/System-matching themes. Preview and adjust the terminal font and size, and customize themes and scrollbars. Project management includes sorting, hiding, drag-and-drop grouping, and custom nicknames. Full network proxy support is included, with a switch to decide whether new terminals inherit the proxy.

------

## 🖼️ Interface Overview

### 1) Overview (Engine Switcher + Project Tabs + History Entry)
![Overview Interface](assets/screenshots/overview-engine-switcher.gif)

### 2) Git Worktree Workflow (Create / Parallel / Merge & Recycle)
![Git Worktree Workflow](assets/screenshots/git-worktree-workflow.gif)

### 3) History Center (Pagination + Markdown Rendering + Search Highlighting)
![History Center](assets/screenshots/history-center-search.gif)

### 4) One-Click Resume + Input Enhancement (@Files/@Rules + Drag + Paste Image)
![Resume and Input Enhancement](assets/screenshots/resume-input-enhancement.gif)

### 5) Git Panel (Changes, Diffs, Branches, Commit Log, Commit Details)
![Git Panel](assets/screenshots/git-panel.png)

### 6) Settings & Engines (Codex, Claude, Gemini, Antigravity CLI, Grok Build, Custom Engines)
![Settings and Engines](assets/screenshots/settings-engines.png)

---

## 🚀 Quick Start

### Environment Preparation
- Recommended: **Windows 11 + WSL** or **Windows 11 + PowerShell 7**.
- To install a missing built-in engine, select it in the top bar, review the target and dependencies, then click **Install**. You can use an existing installation right away.

### WSL Setup Tutorial
- [Set up WSL on Windows and install an AI engine](./docs/setup-wsl-codex.en.md)

### Installation
- If a release version is available, download the latest portable build from **[Releases](https://github.com/lulu-sk/CodexFlow/releases)**, extract it and run `CodexFlow.exe`.
- Starting with 1.0, the Windows x64 portable build can **download and install updates in-app**. Upgrading from 0.x requires one manual download.
- Otherwise, follow the "Development & Build" section below to package it locally.

### First-Time Use
1. Click the **Settings** (gear icon) in the top right to configure the environment: Select **WSL / PowerShell 7 / Windows PowerShell / CMD**, specify the correct WSL distro when needed, and save.
2. Choose your desired engine from the top bar (Codex / Claude / Gemini / Antigravity CLI / Grok Build / Terminal / Custom).
3. Select (or add) a project directory and click **+** to start a new session.
4. Log in or provide API credentials in the terminal as required.
5. Paste images, use `@` for project files or rules, drag files in, and start your collaborative coding journey.

---

## 🧪 Usage Tips
- **One-Click Resume**: Select a resumable conversation from the history list and click "Continue Conversation". For Claude subtasks, resume the parent session.
- **Filter & Copy History**: Supports filtering and direct copying of rendered content; Markdown rendering makes history easy to read.
- **Input Boosters**: Pasted images automatically show inline previews; use full-screen mode for composing long prompts.
- **Git Panel**: See exactly what the agent changed, choose what to commit, and handle branch history, commit messages, and pushes from one panel.
- **Worktree Workflow**: Create worktrees from the project sidebar to run agents in parallel, then merge results back to the base branch. The repository needs at least one commit before a worktree can be created.
- **Multi-Project Management**: The left sidebar shows active session counts, helping you keep track of multiple tasks.
- **Multiple Instances (Profiles)**: Enable "Allow multiple instances (Experimental)" in settings (requires restart) to open multiple application instances. For a persistent profile, use `--profile <name>` (e.g., `CodexFlow.exe --profile work`).
- **System Tray**: Close the main window to the tray and your tasks keep running. Right-click the tray icon to view tasks, open recent sessions, take screenshots, or control screen recording. Change the close behavior or launch at login in settings.
- **Keyboard Shortcuts**: Hover over list items to see available shortcuts; dialogs support keyboard navigation.

---

## 🛠️ Development & Build

### Development Environment
- Node.js 22.12 or later required for Electron. Node.js 24 is recommended and used in CI.
- For WSL development only, install a distro (default: `Ubuntu-24.04`)

### Start Development
```bash
# Install dependencies (compiles Electron main process and rebuilds native modules)
npm i

# Launch Vite (web) and Electron (main process) concurrently
npm run dev
# The dev server picks a free port. To specify one, use npm run dev -- --port 5188
```

* If the Electron binary is missing, it is downloaded automatically (waits up to 15 minutes by default). Override the wait with `CODEXFLOW_ELECTRON_INSTALL_TIMEOUT_MS` (milliseconds, at least 1000). For slow downloads, set `ELECTRON_MIRROR`; when using npmmirror, also set `ELECTRON_CUSTOM_DIR={{ version }}` to keep package verification.

### Production Build
```bash
# Build the Electron main process and web UI, then package the app
npm run build
```

* The `postinstall` script compiles the main process to `dist/electron` and rebuilds native modules (like `node-pty`) before packaging.
* On Windows, you can run `build-release.bat` (passing `skip-install` to skip reinstalling dependencies).
* If you modify `/electron/*` source code, run `npm run build:electron` to refresh `dist/electron` and its helpers. If `node-pty` reports an ABI mismatch, run `npm run postinstall` to rebuild native dependencies.
* Native module ABIs switch automatically: `npm run test` prepares `better-sqlite3` for Node, while Electron development commands restore Electron-compatible native modules.

### Common Scripts
```bash
npm run test        # Prepare the Node ABI and run unit tests with Vitest
npm run i18n:report # Check key differences against the English baseline
npm run i18n:check  # Strict key validation used in CI
```

---

## 🌐 Internationalization (i18n)

* Tech Stack: **i18next + react-i18next + ICU**. Module namespaces include `common`, `settings`, `projects`, `terminal`, `history`, `at`.
* Component Usage Example:
```ts
import { useTranslation } from 'react-i18next'
const { t } = useTranslation('settings')
t('settings:language.label')
```
* Resource Directory: `web/src/locales/<lng>/<namespace>.json`
* Switch Language: Settings page → "UI Language", or via DevTools: `await window.host.i18n.setLocale('zh')`

### Scanning & Validation
```bash
# Report key differences against the English baseline (en)
npm run i18n:report

# Strict check for missing keys (used in CI)
npm run i18n:check
```
* Set the baseline language via the `BASE_LNG=xx` environment variable (defaults to `en`).
* Missing keys fall back to `en`, avoiding empty string rendering (`returnNull/returnEmptyString=false`).

### External Language Packs (Customizable without code changes)
* **Windows**: `%APPDATA%/codexflow/locales/<lng>/<namespace>.json`
  Example: `C:\Users\you\AppData\Roaming\codexflow\locales\ja\common.json`
* **WSL**: `/mnt/c/Users/you/AppData/Roaming/codexflow/locales/ja/common.json`
> The settings page language list automatically merges "built-in locales" with "user directory locales"; user directory files have higher priority for local overrides.

---

## 📁 Directory Structure (Summary)

```
/electron/
  main.ts
  preload.ts
  pty.ts
  wsl.ts                        # Windows/WSL path & distro utilities
  i18n.ts                       # Main process language state & IPC bridge
  history.ts                    # History reader (JSONL)
  indexer.ts                    # History indexer (incremental cache + watchers)
  fileIndex.ts                  # File/Directory index (ripgrep + chokidar)
  notifications.ts              # System notification management
  storage.ts                    # App data & cache management
  debugConfig.ts                # Unified debug config (debug.config.jsonc)
  security/
    rendererHeaders.ts          # CSP & Security response headers
  git/
    exec.ts                     # Git command execution wrapper
    worktreeOps.ts              # Worktree create/recycle/delete
    worktreeCreateTasks.ts      # Concurrent creation tasks
    worktreeRecycleTasks.ts     # Merge & recycle tasks
    worktreeStateSnapshot.ts    # Transactional state snapshots
  codex/
    bridge.ts                   # Codex CLI bridge (auth, usage, rate limits)
    authBackups.ts              # Multi-account backup & switching
    config.ts                   # Codex config.toml management
  antigravity/
    usage.ts                    # Antigravity CLI usage snapshot detection
    notifications.ts            # Antigravity completion notification support
  grok/
    usage.ts                    # Grok Build account usage
    notifications.ts            # Grok Build completion notification support
  agentSessions/
    antigravity/                # Antigravity CLI session discovery & parsing
    claude/                     # Claude session discovery & parsing
    gemini/                     # Gemini session discovery & parsing
    grok/                       # Grok Build session discovery & parsing
  providers/
    runtime.ts                  # Engine runtime resolution
  projects/
    index.ts                    # Unified entry point (default fast implementation)
  stores/
    dirTreeStore.ts             # Directory tree persistence
    worktreeMetaStore.ts        # Worktree metadata persistence
    buildRunStore.ts            # Build/Run config persistence
/web/
  index.html
  src/
    App.tsx
    main.tsx
    index.css
    boot/theme-bootstrap.ts     # Theme pre-loading (prevents flickering)
    i18n/setup.ts
    adapters/TerminalAdapter.tsx
    features/
      git/                      # Git panel: changes, branches, log graph, update flows
      settings/settings-dialog.tsx
      history/
        renderers/history-markdown.tsx   # Markdown + Shiki rendering
        find/history-find.ts             # In-page search highlighting
    components/
      topbar/
        provider-switcher.tsx            # Engine switcher
        codex-status.tsx                 # Codex usage panel
        claude-status.tsx                # Claude usage panel
        gemini-status.tsx                # Gemini usage panel
        antigravity-status.tsx           # Antigravity usage panel
        grok-status.tsx                  # Grok Build usage panel
      ui/*
    lib/
      providers/                # Engine definitions & YOLO presets
      theme.ts                  # Theme management
      font-utils.ts             # Font enumeration & detection
      engine-rules.ts           # Rule file path resolution
      shell.ts                  # Shell command builder
      dir-tree-dnd.ts           # Directory tree drag-and-drop sorting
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

## ⚙️ Runtime Notes & Indexes

* **Default Distro**: `distro = 'Ubuntu-24.04'`
* **Terminal Mode**: `terminal = 'wsl' | 'pwsh' | 'windows' | 'cmd'` (WSL, PowerShell 7, Windows PowerShell 5, or CMD).
* **Engine Commands**: Each engine independently stores its startup command (e.g., `codex`, `claude`, `gemini`, `agy`, `grok`), with optional YOLO presets.
* **Execution**:
  * **WSL**: `bash -lc "<engineCmd>"`
  * **PowerShell 7**: Executed with `pwsh` when available.
  * **Windows PowerShell / CMD**: Compatibility modes for existing Windows setups.
* **Project Path Example**: `wslPath = '/mnt/c/Users/you/code/demo'`
* **History Indexing**: `electron/indexer.ts` performs background incremental indexing of all engine sessions and writes to a local cache; accessible via IPC with support for paginated loading.
* **File Indexing**: `electron/fileIndex.ts` uses **ripgrep** for initial full scans and **chokidar** for incremental updates (recommended to place ripgrep in `vendor/bin/rg.exe`). Search is performed in the main process to avoid UI lag.
* **Git Worktree**: `electron/git/worktreeOps.ts` manages the worktree lifecycle using transactional state snapshots. Metadata is stored in `electron/stores/worktreeMetaStore.ts`.
* **Projects Module**: Unified entry point via `electron/projects/index.ts`, defaulting to the `projects.fast.ts` implementation. With diagnostics enabled, the active implementation is logged in `perf.log` at startup.

---

## ✅ Verification Steps (Recommended Self-Check)

1. Select Terminal and click "New Terminal". Verify that the shell prompt appears.
2. Run `pwd` in WSL or PowerShell, or `cd` in CMD. Verify the current directory.
3. Window Scaling: Verify terminal content automatically fits the window (FitAddon active).
4. Switch Engines: Select different engines from the top bar and verify new sessions start correctly.
5. (Optional) Create a worktree from the sidebar and verify the agent starts in the new worktree directory.
6. (Optional) Open the Git panel and verify local changes, diffs, branches, and commit history load for the selected project.
7. (Optional) If a CLI is installed, run `codex` or `agy` and verify it starts and accepts input.

---

## 🔐 Security & Paths

* **Renderer Security**: `contextIsolation: true`, `nodeIntegration: false`; all capabilities exposed via a minimal API in `electron/preload.ts` (Type definitions in `web/src/types/host.d.ts`).
* **Content Security Policy (CSP)**: Strict resource loading policies enforced via both meta tags and response headers (`electron/security/rendererHeaders.ts`), including `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
* **Path Conversion**: See `electron/wsl.ts` for conversion between Windows drive letters/`\\wsl.localhost\Distro\...` and WSL paths.

---

## 🩺 Diagnostics & Logs

* See `docs/diagnostics.md` for details.
* **Unified Debug Config**: Place `debug.config.jsonc` in the app data directory to enable per-module diagnostics.
* **Main Process and Renderer**: Set `global.diagLog` to `true` in `debug.config.jsonc`. Both write to `perf.log` in the same directory (default: `%APPDATA%/codexflow/perf.log`).

---

## 🤝 Community & Contributions

* 💬 **Q&A / Discussions**: GitHub Discussions
* 🐞 **Bugs / Feature Requests**: Use Feedback in the app or GitHub Issues (please use the template and include system info/reproduction steps)
* 🤲 **Contribution Workflow**: See `CONTRIBUTING.md` or `CONTRIBUTING.zh-CN.md`
* 🔐 **Security Issues**: See `SECURITY.md` (do not disclose in public issues)
* 🔏 **Privacy Policy**: See `PRIVACY.md`

Stars ⭐, Pull Requests, and Language Pack translations are all welcome.

---

## 📄 License

This project is open-source under the **Apache License 2.0**. See the `LICENSE` file for details. For redistribution, please retain the additional notices in the `NOTICE` file.

---

## 🧾 Resources & Conventions (Copy Ready)

- **App Screenshots**: `assets/screenshots/<feature-name>.(gif|png)`
- **Branding**: Always use **CodexFlow**; do not abbreviate.
- **Reference Links**:
  - Repository: https://github.com/lulu-sk/CodexFlow
  - Releases: https://github.com/lulu-sk/CodexFlow/releases
