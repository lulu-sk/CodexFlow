English | [简体中文](./CONTRIBUTING.zh-CN.md)

# Contributing to CodexFlow

Thank you for your interest in CodexFlow. Please read this guide to keep contributions safe, maintainable, and consistent.

- License: by contributing you agree to license your work under Apache-2.0. Any redistribution must include both `LICENSE` and `NOTICE` files.

## Communication & Triage

- Q&A and general discussion: use GitHub Discussions (categories like Q&A, Ideas, Show & Tell).
- Bugs and feature requests: open GitHub Issues using the provided templates.
- Security issues: do not open public issues. Follow SECURITY.md for private reporting.
- PR policy: for non-trivial changes, please open an Issue first to align scope. Small fixes/docs can go straight to PR.
- Branch protection & reviews: all contributions must go through Pull Requests and require maintainer review/approval before merge. The default branch is protected; do not force-push to it.
- SLA: maintainers usually respond within 3–5 days.

## Developer Workflow

- Install: `npm i` (compiles Electron main to `dist/electron` and rebuilds native deps).
- Dev: `npm run dev` (restore Electron-compatible native modules, then start Vite and Electron together).
  - A missing Electron binary downloads automatically. The default timeout is 15 minutes. Set `CODEXFLOW_ELECTRON_INSTALL_TIMEOUT_MS` to override it (minimum 1000 ms). For a slow connection, set `ELECTRON_MIRROR` temporarily. For npmmirror, also set `ELECTRON_CUSTOM_DIR={{ version }}` to preserve package verification.
- Run `npm run test -- <test-file>` for targeted tests or `npm run test` for the full suite. Both rebuild `better-sqlite3` for Node and type-check the UI before running Vitest. Avoid invoking Vitest directly.
- Run `npm run build` to build the main process and web UI, then package the app. Use `npm run build:electron` for the main process and its helpers. See the [build scripts](./package.json).
- Electron version changes or ABI issues: `npm run postinstall` to rebuild native modules such as `node-pty`.

## Repository Layout & Boundaries

- `electron/`: main (`main.ts`), preload (`preload.ts`), PTY bridge (`pty.ts`), WSL/path utils (`wsl.ts`), `settings`, `projects`, `history`, `fileIndex`, `log`.
  - Projects entry point: `electron/projects/index.ts` currently re-exports the `projects.fast.ts` implementation. To switch, only change this entry.
  - With [diagnostics enabled](./docs/diagnostics.md), look for `[BOOT] Using projects implementation` in `perf.log` after startup.
  - Import note: always `import projects from "./projects/index"` in main to avoid resolving a peer `projects.ts` file.
- `web/`: Vite + React + Tailwind. Key paths: `src/components/ui/*`, `src/adapters/TerminalAdapter.tsx`, `src/lib`, `src/types`.
- Root config: `package.json`, `tsconfig*.json`, `tailwind.config.js`, `postcss.config.js`.

## Code Style & Naming

- TypeScript strict mode; 2 spaces; double quotes; semicolons.
- Naming: functions `camelCase`, types `PascalCase`, constants `UPPER_SNAKE`.
- React: filenames lowercase (e.g. `button.tsx`), export PascalCase components (e.g. `Button`).
- Exports: prefer named exports; avoid unnecessary defaults.
- Imports (web): use alias `@` for `web/src` (e.g. `@/components/ui/button`).
- IPC: channel names `module.action` or `module:event`; return `{ ok: boolean, ... }` across processes—avoid throwing through IPC.
- Host API surface: expose the minimum in `preload.ts`, and keep `web/src/types/host.d.ts` in sync.

## Dialogs

- Use `showNotice` for messages and `await confirmAction` for decisions. Both live in `web/src/lib/message-dialog.ts`. Use `Dialog` for forms, progress and multi-select flows. Avoid native browser dialogs in the app and preview.
- Name the action in the title. Use the body for the target and consequences. Put Cancel on the left and a specific action such as Delete on the right. For destructive actions, use red and focus Cancel by default. Escape, close and backdrop clicks cancel the action.
- Preserve explicit keyboard workflows such as Delete followed by Enter in history. Only those flows may set `data-cf-dialog-enter-auto-confirm="primary"` to confirm a designated primary button. Never expand the scope, skip validation, fall back to another action or accept key repeats. Test both keyboard and pointer paths.
- Keep system file pickers and permission prompts. Reserve native messages for startup failures, standalone updater errors and quit requests when the app UI is unavailable. Run `npm run dialogs:check` before committing.

## Security Rules (must not break)

- Renderer must not access Node APIs directly; all capabilities go through `contextBridge.exposeInMainWorld`.
- Keep `contextIsolation: true` and `nodeIntegration: false`.
- Validate IPC inputs and apply least-privilege design; avoid arbitrary FS access and command injection.

## Windows + WSL Paths

- For Windows absolute paths like `C:\\Users\\you\\code\\app` and UNC like `\\\\wsl.localhost\\Distro\\path`:
  - In main: use `electron/wsl.ts` helpers `winToWsl`, `uncToWsl`, and `execInWsl` variants.
  - In web: follow existing rules in `web/src/lib/wsl.ts`, `lib/dragDrop.ts`, and `components/ui/path-chips-input.tsx` for parsing/paste/drag.

## i18n Gate (required)

- Baseline UI language is `en`. Resources live at `web/src/locales/<lng>/<namespace>.json` using i18next + ICU.
- Add new UI strings to both `en` and `zh`. Keep keys and placeholders in sync.
- Run `npm run i18n:check` to compare translation keys. The [pre-commit hook](./.husky/pre-commit) and [CI](./.github/workflows/i18n-check.yml) run the same check. See the [translation guide (Chinese)](./docs/i18n.md).

## DCO Sign-off (required)

- All commits must be signed off to affirm the Developer Certificate of Origin.
- Use: `git commit -s -m "feat: add foo"`.
- If you forgot: `git commit --amend -s` and force-push the branch.
- Enforcement: DCO checks are enabled; a PR is blocked if any of its commits lacks a valid sign-off.

## Branching & Merging Rules

- Create topic branches: `feat/*`, `fix/*`, etc. Don’t commit to `master`.
- No force-push to protected branches. For your own PR branches, prefer `--force-with-lease` only when necessary (e.g., to add missing `-s`). Avoid history rewrites after review has started.
- Merging: master only accepts linear history, so PRs are merged with Rebase and merge to keep each commit's message and DCO sign-off. Tidy your commits before opening a PR: one logical change per commit, each with a clear, signed-off message.

## PR Content & Self-check

- Branch names: `feat/<short>`, `fix/<short>`, `chore/<short>`, `docs/<short>`, `refactor/<short>`, `test/<short>`.
- Conventional commits are encouraged. Common prefixes include `feat:` (new feature), `fix:` (bug fix), `docs:` (documentation), `style:` (formatting only), `refactor:` (code restructuring), `perf:` (performance improvements), `test:` (tests), `build:` (build tooling or dependencies), `ci:` (continuous integration), `chore:` (maintenance), and `revert:` (revert a previous change).
- A good PR explains the motivation/scope, impacted modules, migration notes, UI screenshots/video (if applicable), and whether `postinstall` is needed.
- Pre-merge checklist:
  - Build/dev run pass. If `electron/*` changed, ensure it compiles to `dist/electron`.
  - i18n checks pass. Remove unused code and any debug/noise logs. You may use the `perfLogger` for local diagnosis but avoid committing noisy traces.
  - Source files include the project’s copyright header where applicable. Do not break renderer security.
  - Windows/WSL path handling is correct. If Projects entry changes, update `electron/projects/index.ts` and verify the boot log line.

## Release & Versioning

- We follow SemVer: `MAJOR.MINOR.PATCH`.
- Tags: use `vX.Y.Z` and create a GitHub Release with notes.
- Release checklist (minimum):
  - `npm ci && npm run build` on a clean workspace.
  - If Electron version changed: run `npm run postinstall` to rebuild native deps (`node-pty`, etc.).
  - Verify artifacts include `LICENSE` and `NOTICE` as configured in `package.json > build.files`.
  - Verify perf and basic flows on Windows 11 + WSL default distro.
  - Run `npm run i18n:check`; update docs/screenshots if UI changed.
  - Ensure preload surface remains minimal and type-safe; review IPC inputs.

— Thanks for contributing! Keep changes focused, testable, and reversible to speed up reviews and merges.
