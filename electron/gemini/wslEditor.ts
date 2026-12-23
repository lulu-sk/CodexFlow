// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { getDistroHomeSubPathUNCAsync, uncToWsl } from "../wsl";

export const GEMINI_WSL_EDITOR_ENV_KEYS = {
  source: "CF_GEMINI_WSL_EDITOR_SOURCE",
  status: "CF_GEMINI_WSL_EDITOR_STATUS",
  helperScript: "CF_GEMINI_WSL_EDITOR_HELPER",
  wrapperScript: "CF_GEMINI_WSL_EDITOR_WRAP",
} as const;

export type GeminiWslEditorStatus = {
  state?: "idle" | "pending" | "done" | "error";
  requestId?: string;
  bufferPath?: string;
  message?: string;
  updatedAt?: string;
};

type GeminiWslEditorTabOptions = {
  tabId: string;
  distro: string;
};

type GeminiWslEditorWriteOptions = GeminiWslEditorTabOptions & {
  content: string;
};

type GeminiWslEditorRoots = {
  winRoot: string;
  wslRoot: string;
};

type GeminiWslEditorResolvedPaths = {
  sessionDirWin: string;
  sourcePathWin: string;
  statusPathWin: string;
  helperPathWin: string;
  wrapperPathWin: string;
  sourcePathWsl: string;
  statusPathWsl: string;
  helperPathWsl: string;
  wrapperPathWsl: string;
};

const geminiWslEditorRootByDistro = new Map<string, GeminiWslEditorRoots>();
const pendingLifetimeMs = 15_000;
const writingSessions = new Set<string>();

/**
 * 中文说明：将 tabId 归一化为安全目录名，避免出现非法路径字符。
 * @param tabId 标签页标识
 * @returns 安全目录名
 */
function sanitizeTabId(tabId: string): string {
  const normalized = String(tabId || "").trim().replace(/[^a-zA-Z0-9._-]+/g, "_");
  return normalized || "default";
}

/**
 * 中文说明：确保目录存在；若目录已存在则忽略异常。
 * @param dir 目录路径
 */
function ensureDirSync(dir: string): void {
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
}

/**
 * 中文说明：以 UTF-8 无 BOM 方式原子写入文本文件，避免 helper 读取到半写入状态。
 * @param targetPath 目标文件
 * @param content 文本内容
 */
async function writeTextFileAtomic(targetPath: string, content: string): Promise<void> {
  const tempPath = `${targetPath}.tmp-${Math.random().toString(36).slice(2, 8)}`;
  const encoding = new TextEncoder();
  await fsp.writeFile(tempPath, encoding.encode(content));
  await fsp.rename(tempPath, targetPath);
}

/**
 * 中文说明：将状态对象规范化为渲染层易消费的最小结构。
 * @param value 原始状态对象
 * @returns 规范化状态
 */
function normalizeGeminiWslEditorStatus(value: unknown): GeminiWslEditorStatus {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const state = String(source.state || "").trim();
  return {
    state: state === "pending" || state === "done" || state === "error" || state === "idle" ? state : undefined,
    requestId: String(source.requestId || "").trim() || undefined,
    bufferPath: String(source.bufferPath || "").trim() || undefined,
    message: String(source.message || "").trim() || undefined,
    updatedAt: String(source.updatedAt || "").trim() || undefined,
  };
}

/**
 * 中文说明：解析指定 distro 对应的 WSL 编辑器根目录。
 * - Windows 主进程通过 UNC 路径读写；
 * - Gemini / helper 在 WSL 内通过 POSIX 路径访问同一组文件。
 *
 * @param distro WSL 发行版名称
 * @returns Windows UNC 与 WSL POSIX 双路径
 */
async function resolveGeminiWslEditorRoots(distro: string): Promise<GeminiWslEditorRoots> {
  const normalizedDistro = String(distro || "").trim();
  if (!normalizedDistro)
    throw new Error("missing distro");
  const cached = geminiWslEditorRootByDistro.get(normalizedDistro);
  if (cached) return cached;

  const winRoot = String(
    await getDistroHomeSubPathUNCAsync(normalizedDistro, ".codexflow/gemini-wsl-editor"),
  ).trim();
  if (!winRoot)
    throw new Error(`failed to resolve WSL editor root for distro: ${normalizedDistro}`);

  const parsed = uncToWsl(winRoot);
  const wslRoot = String(parsed?.wslPath || "").trim();
  if (!wslRoot)
    throw new Error(`failed to convert WSL editor root to POSIX path: ${winRoot}`);

  const roots = { winRoot, wslRoot };
  geminiWslEditorRootByDistro.set(normalizedDistro, roots);
  return roots;
}

/**
 * 中文说明：解析指定 tab 在 WSL 编辑器桥接中的全部路径。
 * @param options 会话参数
 * @returns Windows/WSL 双路径集合
 */
async function resolveGeminiWslEditorPaths(
  options: GeminiWslEditorTabOptions,
): Promise<GeminiWslEditorResolvedPaths> {
  const roots = await resolveGeminiWslEditorRoots(options.distro);
  const sessionName = sanitizeTabId(options.tabId);
  return {
    sessionDirWin: path.win32.join(roots.winRoot, sessionName),
    sourcePathWin: path.win32.join(roots.winRoot, sessionName, "source.txt"),
    statusPathWin: path.win32.join(roots.winRoot, sessionName, "status.json"),
    helperPathWin: path.win32.join(roots.winRoot, "gemini-editor-helper.sh"),
    wrapperPathWin: path.win32.join(roots.winRoot, "gemini-editor-wrapper.sh"),
    sourcePathWsl: path.posix.join(roots.wslRoot, sessionName, "source.txt"),
    statusPathWsl: path.posix.join(roots.wslRoot, sessionName, "status.json"),
    helperPathWsl: path.posix.join(roots.wslRoot, "gemini-editor-helper.sh"),
    wrapperPathWsl: path.posix.join(roots.wslRoot, "gemini-editor-wrapper.sh"),
  };
}

/**
 * 中文说明：返回 Gemini WSL 外部编辑器 helper 的 Shell 脚本内容。
 * - 用 WSL 的标准工具按请求号领取来源并复核空草稿；
 * - 不依赖脚本可执行位，由 wrapper 显式使用 `sh` 调起。
 *
 * @returns helper 脚本文本
 */
function getGeminiWslEditorHelperScriptContent(): string {
  return [
    "#!/bin/sh",
    "set -eu",
    "",
    "json_escape() {",
    "  printf '%s' \"${1:-}\" | sed ':a;N;$!ba;s/\\\\r/ /g;s/\\\\n/ /g;s/\\\\/\\\\\\\\/g;s/\"/\\\\\"/g'",
    "}",
    "",
    "read_request_id() {",
    "  status_path=\"$1\"",
    "  if [ -z \"$status_path\" ] || [ ! -f \"$status_path\" ]; then",
    "    return 0",
    "  fi",
    "  sed -n 's/.*\"requestId\":\"\\([^\"]*\\)\".*/\\1/p' \"$status_path\" | head -n 1",
    "}",
    "",
    "write_status() {",
    "  status_path=\"$1\"",
    "  state=\"$2\"",
    "  request_id=\"$3\"",
    "  buffer_path=\"$4\"",
    "  message=\"$5\"",
    "  if [ -z \"$status_path\" ]; then",
    "    return 0",
    "  fi",
    "  mkdir -p \"$(dirname \"$status_path\")\"",
    "  escaped_request_id=$(json_escape \"$request_id\")",
    "  escaped_buffer_path=$(json_escape \"$buffer_path\")",
    "  escaped_message=$(json_escape \"$message\")",
    "  updated_at=$(date -u +\"%Y-%m-%dT%H:%M:%SZ\")",
    // Windows 会同时轮询，先在同一目录写完再替换，避免读到半条回执。
    "  status_tmp=$(mktemp \"$status_path.XXXXXX\")",
    "  printf '{\"state\":\"%s\",\"requestId\":\"%s\",\"bufferPath\":\"%s\",\"message\":\"%s\",\"updatedAt\":\"%s\"}' \\",
    "    \"$state\" \"$escaped_request_id\" \"$escaped_buffer_path\" \"$escaped_message\" \"$updated_at\" > \"$status_tmp\" &&",
    // 旧助手写完临时文件后，再核对当前请求号。
    "    [ \"$(read_request_id \"$status_path\")\" = \"$request_id\" ] &&",
    "    mv -f -- \"$status_tmp\" \"$status_path\" || { rm -f -- \"$status_tmp\"; exit 1; }",
    "}",
    "",
    "resolve_buffer_path() {",
    "  last_existing=\"\"",
    "  last_non_flag=\"\"",
    "  for candidate in \"$@\"; do",
    "    if [ -z \"$candidate\" ]; then",
    "      continue",
    "    fi",
    "    if [ -e \"$candidate\" ]; then",
    "      last_existing=\"$candidate\"",
    "    fi",
    "    case \"$candidate\" in",
    "      -*) ;;",
    "      *) last_non_flag=\"$candidate\" ;;",
    "    esac",
    "  done",
    "  if [ -n \"$last_existing\" ]; then",
    "    printf '%s' \"$last_existing\"",
    "    return 0",
    "  fi",
    "  printf '%s' \"$last_non_flag\"",
    "}",
    "",
    `source_path="${"${"}${GEMINI_WSL_EDITOR_ENV_KEYS.source}:-}"`,
    `status_path="${"${"}${GEMINI_WSL_EDITOR_ENV_KEYS.status}:-}"`,
    "buffer_path=\"\"",
    "request_id=\"\"",
    "",
    "if [ -z \"$source_path\" ]; then",
    "  write_status \"$status_path\" \"error\" \"$request_id\" \"$buffer_path\" \"missing source path\"",
    "  exit 1",
    "fi",
    "",
    "buffer_path=$(resolve_buffer_path \"$@\")",
    "request_id=$(read_request_id \"$status_path\")",
    "",
    "if [ -z \"$buffer_path\" ]; then",
    "  write_status \"$status_path\" \"error\" \"$request_id\" \"$buffer_path\" \"missing buffer path\"",
    "  exit 1",
    "fi",
    "# 只有 Gemini 当前请求能领取原文。Git 和手动编辑不能消费来源文件。",
    "case \"$buffer_path\" in",
    "  */gemini-edit-*/buffer.txt) ;;",
    "  *) request_id=\"\" ;;",
    "esac",
    "if [ -z \"$request_id\" ] || ! grep -q '\"state\":\"pending\"' \"$status_path\"; then",
    "  unset EDITOR VISUAL",
    "  if command -v editor >/dev/null 2>&1; then exec editor \"$@\"; fi",
    "  exec vi \"$@\"",
    "fi",
    "case \"$request_id\" in *[!a-z0-9-]*) exit 1 ;; esac",
    "source_path=\"$source_path.$request_id\"",
    "issued=\"${request_id#req-}\"",
    "issued=${issued%%-*}",
    "case \"$issued\" in ''|*[!0-9]*) exit 1 ;; esac",
    "age=$(($(date +%s%3N) - issued))",
    // 两侧时钟有小幅偏差，允许 WSL 略慢。提交期限另由发送端单调时钟把关。
    `if [ "$age" -lt -2000 ] || [ "$age" -ge ${pendingLifetimeMs} ]; then`,
    "  write_status \"$status_path\" \"error\" \"$request_id\" \"$buffer_path\" \"expired: $age ms\"",
    "  exit 1",
    "fi",
    "if [ ! -f \"$buffer_path\" ] || [ -L \"$buffer_path\" ] || [ -s \"$buffer_path\" ] || [ ! -s \"$source_path\" ]; then",
    "  write_status \"$status_path\" \"error\" \"$request_id\" \"$buffer_path\" \"missing source or occupied buffer\"",
    "  exit 1",
    "fi",
    "claimed=\"$source_path.claimed.$$\"",
    "mv \"$source_path\" \"$claimed\" || exit 1",
    "trap 'rm -f -- \"$claimed\"' EXIT",
    "if [ \"$(read_request_id \"$status_path\")\" != \"$request_id\" ] || [ -s \"$buffer_path\" ] || ! cat \"$claimed\" > \"$buffer_path\" || ! cmp -s \"$claimed\" \"$buffer_path\"; then",
    "  write_status \"$status_path\" \"error\" \"$request_id\" \"$buffer_path\" \"draft mismatch\"",
    "  exit 1",
    "fi",
    "",
    "write_status \"$status_path\" \"done\" \"$request_id\" \"$buffer_path\" \"\"",
    "exit 0",
    "",
  ].join("\n");
}

/**
 * 中文说明：返回 Gemini WSL 外部编辑器 wrapper 的 Shell 脚本内容。
 * - `EDITOR/VISUAL` 统一设置为 `sh <wrapper>`；
 * - wrapper 再显式用 `sh` 执行 helper，避免依赖可执行位。
 *
 * @returns wrapper 脚本文本
 */
function getGeminiWslEditorWrapperScriptContent(): string {
  return [
    "#!/bin/sh",
    "set -eu",
    `exec sh "${"${"}${GEMINI_WSL_EDITOR_ENV_KEYS.helperScript}}" "$@"`,
    "",
  ].join("\n");
}

/**
 * 中文说明：写入 JSON 状态文件。
 * @param statusPath 状态文件路径
 * @param status 状态内容
 */
async function writeGeminiWslEditorStatusFile(
  statusPath: string,
  status: GeminiWslEditorStatus,
): Promise<void> {
  await writeTextFileAtomic(statusPath, JSON.stringify(status));
}

/**
 * 中文说明：确保指定 tab 的 source/status 文件存在。
 * @param options 会话参数
 * @returns 已准备好的路径集合
 */
async function ensureGeminiWslEditorSessionFiles(
  options: GeminiWslEditorTabOptions,
): Promise<GeminiWslEditorResolvedPaths> {
  const paths = await resolveGeminiWslEditorPaths(options);
  ensureDirSync(paths.sessionDirWin);

  if (!fs.existsSync(paths.sourcePathWin))
    await writeTextFileAtomic(paths.sourcePathWin, "");

  if (!fs.existsSync(paths.statusPathWin)) {
    await writeGeminiWslEditorStatusFile(paths.statusPathWin, {
      state: "idle",
      updatedAt: new Date().toISOString(),
    });
  }

  return paths;
}

/**
 * 中文说明：确保 Gemini WSL 外部编辑器脚本已写入对应 distro 的 `$HOME/.codexflow`。
 * @param options 会话参数
 * @returns 已准备好的路径集合
 */
async function ensureGeminiWslEditorScripts(
  options: GeminiWslEditorTabOptions,
): Promise<GeminiWslEditorResolvedPaths> {
  const paths = await resolveGeminiWslEditorPaths(options);
  ensureDirSync(path.win32.dirname(paths.helperPathWin));
  await writeTextFileAtomic(paths.helperPathWin, getGeminiWslEditorHelperScriptContent());
  await writeTextFileAtomic(paths.wrapperPathWin, getGeminiWslEditorWrapperScriptContent());
  return paths;
}

/**
 * 中文说明：为指定 WSL Gemini tab 预创建外部编辑器桥接环境，并返回 PTY 启动 env。
 * @param options 会话参数
 * @returns 供 PTY 注入的环境变量与文件路径
 */
export async function prepareGeminiWslEditorEnv(
  options: GeminiWslEditorTabOptions,
): Promise<{ ok: true; env: Record<string, string>; sourcePath: string; statusPath: string } | { ok: false; error: string }> {
  try {
    const paths = await ensureGeminiWslEditorSessionFiles(options);
    await ensureGeminiWslEditorScripts(options);
    const command = `sh ${paths.wrapperPathWsl}`;
    return {
      ok: true,
      env: {
        EDITOR: command,
        VISUAL: command,
        [GEMINI_WSL_EDITOR_ENV_KEYS.helperScript]: paths.helperPathWsl,
        [GEMINI_WSL_EDITOR_ENV_KEYS.wrapperScript]: paths.wrapperPathWsl,
        [GEMINI_WSL_EDITOR_ENV_KEYS.source]: paths.sourcePathWsl,
        [GEMINI_WSL_EDITOR_ENV_KEYS.status]: paths.statusPathWsl,
      },
      sourcePath: paths.sourcePathWin,
      statusPath: paths.statusPathWin,
    };
  } catch (error: any) {
    return { ok: false, error: String(error) };
  }
}

/**
 * 中文说明：为下一次 Gemini WSL 外部编辑器发送写入 source/status 文件。
 * @param options 写入参数
 * @returns 本次发送的 requestId 与会话文件路径
 */
export async function writeGeminiWslEditorSource(
  options: GeminiWslEditorWriteOptions,
): Promise<{ ok: true; requestId: string; sourcePath: string; statusPath: string } | { ok: false; error: string }> {
  const busy = { ok: false, error: "editor-busy" } as const;
  const session = JSON.stringify([options.distro.trim(), sanitizeTabId(options.tabId)]);
  if (writingSessions.has(session)) return busy;
  writingSessions.add(session);
  let sourcePath: string | undefined;
  try {
    const paths = await ensureGeminiWslEditorSessionFiles(options);
    const previous = normalizeGeminiWslEditorStatus(JSON.parse(await fsp.readFile(paths.statusPathWin, "utf8")));
    const issued = /^req-(\d{13})-[a-z0-9]+$/.exec(previous.requestId ?? "");
    if (previous.state === "pending" && (!issued || Date.now() - Number(issued[1]) < pendingLifetimeMs)) return busy;
    // 来源按编号隔离，旧助手即使已读过请求号，也无法移动或写入新正文。
    if (issued && previous.state !== "done") await fsp.rm(`${paths.sourcePathWin}.${previous.requestId}`, { force: true });
    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8) || "0"}`;
    sourcePath = `${paths.sourcePathWin}.${requestId}`;
    await writeTextFileAtomic(sourcePath, String(options.content ?? ""));
    await writeGeminiWslEditorStatusFile(paths.statusPathWin, {
      state: "pending",
      requestId,
      updatedAt: new Date().toISOString(),
    });
    return { ok: true, requestId, sourcePath, statusPath: paths.statusPathWin };
  } catch (error: any) {
    if (sourcePath) await fsp.rm(sourcePath, { force: true }).catch(() => {});
    return { ok: false, error: String(error) };
  } finally {
    writingSessions.delete(session);
  }
}

/**
 * 中文说明：读取指定 WSL tab 的 Gemini 外部编辑器状态文件。
 * @param options 会话参数
 * @returns 规范化状态
 */
export async function readGeminiWslEditorStatus(
  options: GeminiWslEditorTabOptions,
): Promise<{ ok: true; status: GeminiWslEditorStatus | null } | { ok: false; error: string }> {
  try {
    const paths = await resolveGeminiWslEditorPaths(options);
    if (!fs.existsSync(paths.statusPathWin))
      return { ok: true, status: null };
    const raw = await fsp.readFile(paths.statusPathWin, "utf8");
    if (!String(raw || "").trim())
      return { ok: true, status: null };
    const parsed = JSON.parse(raw) as unknown;
    return { ok: true, status: normalizeGeminiWslEditorStatus(parsed) };
  } catch (error: any) {
    return { ok: false, error: String(error) };
  }
}

export default {
  prepareGeminiWslEditorEnv,
  writeGeminiWslEditorSource,
  readGeminiWslEditorStatus,
};
