// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { copyTextCrossPlatform } from "@/lib/clipboard";
import type { WorktreeDirectoryUse } from "@/types/host";

type Props = {
  dir: string;
  onClose: () => void;
  findTerminalTab: (terminalId: string) => string | undefined;
  onFocusTerminal: (tabId: string) => void;
};

/** 显示 Windows 目录占用来源，解除后仍由用户发起删除。 */
export function WorktreeDirectoryUseDialog({ dir, onClose, findTerminalTab, onFocusTerminal }: Props) {
  const { t } = useTranslation("common");
  const titleId = useId();
  const statusId = useId();
  const [result, setResult] = useState<WorktreeDirectoryUse | null>();
  const [checkCount, setCheckCount] = useState(0);
  const [actionFeedback, setActionFeedback] = useState("");

  useEffect(() => {
    let active = true;
    /** 忽略弹窗关闭或目录切换前发出的检查。 */
    async function inspect() {
      const next = await window.host?.gitWorktree?.inspectDirectoryUse?.(dir).catch(() => null);
      if (active) setResult(next ?? null);
    }
    void inspect();
    return () => { active = false; };
  }, [dir, checkCount]);

  /** 重新读取占用信息，不触发删除。 */
  function recheck() {
    setResult(undefined);
    setActionFeedback("");
    setCheckCount((count) => count + 1);
  }

  /** 复制用户选中的路径或进程号，并显示结果。 */
  async function copy(value: string) {
    const ok = await copyTextCrossPlatform(value);
    setActionFeedback(t(ok ? "worktreeDirectoryUse.copied" : "worktreeDirectoryUse.copyFailed"));
  }

  /** 打开系统工具，方便按进程号或路径查找。 */
  async function openTool(tool: "taskManager" | "resourceMonitor") {
    const opened = await window.host?.gitWorktree?.openDirectoryUseTool?.(tool).catch(() => null);
    setActionFeedback(opened?.ok ? "" : t("worktreeDirectoryUse.openToolFailed"));
  }

  const ready = result?.inUse === false;
  const loading = result === undefined;
  const processes = (result?.processes ?? []).map((row) => ({
    ...row, tabId: row.terminalId ? findTerminalTab(row.terminalId) : undefined,
  }));
  const showTaskManager = processes.some((row) => !row.tabId);
  const blockedPath = result?.blockedPath || dir;
  const status = loading ? t("worktreeDirectoryUse.checking")
    : ready ? t("worktreeDirectoryUse.released")
    : result === null ? t("worktreeDirectoryUse.checkFailed")
    : processes.length ? t("worktreeDirectoryUse.processHint") : t("worktreeDirectoryUse.unknownHint");

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={statusId} className="max-w-[34rem] border border-[var(--cf-border)] bg-[var(--cf-surface)]">
        <DialogHeader>
          <DialogTitle id={titleId}>{t(ready ? "worktreeDirectoryUse.releasedTitle" : "worktreeDirectoryUse.title")}</DialogTitle>
          <DialogDescription id={statusId} aria-live="polite">{status}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] py-2 pl-3 pr-2">
          <span className="min-w-0 flex-1 break-all font-mono text-xs text-[var(--cf-text-secondary)]">{blockedPath}</span>
          <Button variant="ghost" size="xs" className="shrink-0" onClick={() => { void copy(blockedPath); }}>
            {t("worktreeDirectoryUse.copyPath")}
          </Button>
        </div>
        {processes.length > 0 && (
          <ul className="mt-3 max-h-48 divide-y divide-[var(--cf-border)] overflow-y-auto rounded-lg border border-[var(--cf-border)]">
            {processes.map(({ pid, name, tabId }) => (
              <li key={pid} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="break-all text-sm font-semibold text-[var(--cf-text-primary)]">{name}</div>
                  <div className="text-xs text-[var(--cf-text-secondary)]">{t("worktreeDirectoryUse.processId", { pid: String(pid) })}</div>
                </div>
                <Button variant="secondary" size="sm" onClick={tabId ? () => onFocusTerminal(tabId) : () => { void copy(String(pid)); }}>
                  {t(tabId ? "worktreeDirectoryUse.locateTerminal" : "worktreeDirectoryUse.copyPid")}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {!ready && !loading && (
            <Button variant="ghost" size="sm" className="mr-auto" onClick={() => { void openTool(showTaskManager ? "taskManager" : "resourceMonitor"); }}>
              {t(showTaskManager ? "worktreeDirectoryUse.taskManager" : "worktreeDirectoryUse.resourceMonitor")}
            </Button>
          )}
          <Button variant={ready ? "default" : "outline"} size="sm" onClick={onClose}>{t("close")}</Button>
          {!ready && (
            <Button size="sm" data-cf-dialog-primary="true" disabled={loading} onClick={recheck}>
              {t("worktreeDirectoryUse.recheck")}
            </Button>
          )}
        </div>
        {actionFeedback && <div role="status" className="text-right text-xs text-[var(--cf-text-secondary)]">{actionFeedback}</div>}
      </DialogContent>
    </Dialog>
  );
}
