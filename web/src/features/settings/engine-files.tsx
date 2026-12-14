// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

import { showNotice } from "@/lib/message-dialog";
import React from "react";
import { FileCode2, FileText, FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BuiltInSessionProviderId } from "@/lib/providers/builtins";
import {
  getGlobalConfigFilePath,
  getGlobalRuleFilePath,
  getPathBaseName,
  joinNativePath,
  normalizeEngineRootPaths,
  trimTrailingPathSeparators,
} from "@/lib/engine-rules";

export type EngineRoots = { files: string[]; sessions: string[] };

/**
 * 规范只读会话根路径列表，保留原始目录语义并去除重复项。
 */
function normalizeReadOnlySessionRootPaths(recordedPaths: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(recordedPaths) ? recordedPaths : []) {
    const normalized = trimTrailingPathSeparators(String(item || ""));
    if (!normalized) continue;
    const key = normalized.replace(/\\/g, "/").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

/** 从会话位置定位用户文件。尚无会话时也允许打开已有的本机配置目录。 */
export async function loadEngineRoots(providerId: BuiltInSessionProviderId): Promise<EngineRoots> {
  let recorded: string[] = [];
  try {
    const settings = window.host.settings;
    if (settings.sessionRoots) recorded = await settings.sessionRoots({ providerId });
    else if (providerId === "codex") recorded = await settings.codexRoots();
  } catch { /* 继续检查默认目录 */ }
  const files = normalizeEngineRootPaths(providerId, recorded);
  const sessions = providerId === "antigravity" || providerId === "grok"
    ? normalizeReadOnlySessionRootPaths(recorded) : files;
  if (files.length) return { files, sessions };
  try {
    const home = await window.host.utils.getHomeDir();
    if (home.ok && home.homeDir) {
      const root = joinNativePath(home.homeDir, providerId === "antigravity" ? ".gemini" : `.${providerId}`);
      const stat = await window.host.utils.pathExists(root, true);
      if (stat.ok && stat.isDirectory) return { files: [root], sessions };
    }
  } catch { /* 没有可用目录时显示空状态 */ }
  return { files, sessions };
}

type EngineFilesProps = {
  providerId: BuiltInSessionProviderId;
  roots?: EngineRoots;
  onOpenRoot: (path: string) => void;
  storage?: boolean;
};

/** 引擎页列出引擎根目录，存储页列出会话目录；两处都提供同一组规则与配置入口。 */
export function EngineFiles({ providerId, roots, onOpenRoot, storage }: EngineFilesProps) {
  const { t } = useTranslation(["settings", "common"]);

  /** 仅打开已有文件，优先使用用户选定的编辑器，失败时由主进程回退到系统关联。 */
  async function editFile(path: string, kind: "rule" | "config") {
    try {
      const stat = await window.host.utils.pathExists(path);
      if (!stat.ok) throw new Error(stat.error);
      if (!stat.exists || !stat.isFile) {
        showNotice(t(kind === "rule" ? "engineRoots.ruleMissing" : "engineRoots.configMissing", { file: path }));
        return;
      }
      const result = await window.host.utils.openPathAtPosition(path, { line: 1 });
      if (!result.ok) showNotice(t(result.editorUnavailable ? "ideOpen.failed" : "common:files.cannotOpenPath"));
    } catch {
      showNotice(t("common:files.cannotOpenPath"));
    }
  }

  /** 规则与配置各占一列，和下方表单的两列对齐；只指向标准引擎目录，不触碰第三方账号目录。目录未知时仅占位。 */
  const renderFileActions = (root: string) => {
    const rule = getGlobalRuleFilePath(providerId, root);
    const config = getGlobalConfigFilePath(providerId, root);
    return (
      <div key={`files:${root}`} className="settings-file-actions">
        <button type="button" disabled={!root} title={root ? rule : undefined} onClick={() => void editFile(rule, "rule")}>
          <FileText className="h-4 w-4 shrink-0" />
          <span className="truncate">{t("engineRoots.actions.editRule")}</span>
          <span className="ml-auto shrink-0 pl-2 font-mono">{getPathBaseName(rule)}</span>
        </button>
        <button type="button" disabled={!root} title={root ? config : undefined} onClick={() => void editFile(config, "config")}>
          <FileCode2 className="h-4 w-4 shrink-0" />
          <span className="truncate">{t("engineRoots.actions.editConfig")}</span>
          <span className="ml-auto shrink-0 pl-2 font-mono">{getPathBaseName(config)}</span>
        </button>
      </div>
    );
  };

  const hint = !storage && (providerId === "gemini" || providerId === "antigravity" || providerId === "grok") && (
    <p className="mt-1.5">
      {t(providerId === "grok" ? "engineRoots.grokHint" : "engineRoots.sharedHint")}
    </p>
  );
  if (!roots && storage)
    return <p className="text-xs text-[var(--cf-text-secondary)]">{t("loading")}</p>;
  // 引擎页在目录返回前先按一个目录的版式占位，切换引擎时下方表单不再上下跳动
  if (!roots) return (
    <div className="settings-files text-xs" aria-busy="true">
      <div className="settings-file-path">
        <FolderOpen className="h-4 w-4 shrink-0" />
        <span>{t("loading")}</span>
      </div>
      {renderFileActions("")}
      {hint}
    </div>
  );
  const dirs = storage ? roots.sessions : roots.files;
  const emptyText = t(storage ? `${providerId}Roots.empty` : "engineRoots.empty");
  if (!dirs.length && !(storage && roots.files.length))
    return <p className={`text-xs text-[var(--cf-text-secondary)] ${storage ? "" : "settings-files-empty"}`}>{emptyText}</p>;

  return (
    <div className="settings-files text-xs">
      {!dirs.length && <p>{emptyText}</p>}
      {dirs.map((root) => (
        <React.Fragment key={root}>
          <button type="button" className="settings-file-path" title={t("engineRoots.actions.openRoot") + " · " + root} onClick={() => onOpenRoot(root)}>
            <FolderOpen className="h-4 w-4 shrink-0" />
            <span className="sr-only">{t("engineRoots.actions.openRoot")}</span>
            <span className="break-all font-mono">{root}</span>
          </button>
          {roots.files.includes(root) && renderFileActions(root)}
        </React.Fragment>
      ))}
      {/* 会话目录与引擎根目录不同的引擎，编辑入口统一排在目录列表之后 */}
      {roots.files.filter((root) => !dirs.includes(root)).map(renderFileActions)}
      {hint}
    </div>
  );
}
