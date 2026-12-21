// SPDX-License-Identifier: Apache-2.0
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, Copy, FolderOpen, GitBranch, Sparkles, Terminal, TriangleAlert, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { copyTextCrossPlatform } from "@/lib/clipboard";
import { stripAnsiForCodexErrorScan } from "@/lib/codex-cli-error-classifier";
import { autoCommitFailureKind, type AutoCommitFailure } from "./auto-commit";

/** 通知收起后仍可从项目行或独立窗口标题栏打开详情。 */
export function AutoCommitWarning({ count, onOpen }: { count: number; onOpen: () => void }) {
  const { t } = useTranslation("projects");
  const label = t("autoCommit.warning", { count });
  return <button type="button" title={label} aria-label={label} data-cf-hover-shortcuts-ignore="true"
    className="cf-window-no-drag inline-flex shrink-0 items-center gap-0.5 rounded-md px-1 py-0.5 text-xs text-[var(--cf-warning)] hover:bg-[var(--cf-surface-hover)]"
    onClick={event => { event.stopPropagation(); onOpen(); }}>
    <TriangleAlert size={15} />{count > 1 && count}
  </button>;
}

type Props = {
  name: string;
  path: string;
  failure?: AutoCommitFailure;
  expanded: boolean;
  activeTabId: string | null;
  inputFullscreen: boolean;
  onExpand: (expanded: boolean) => void;
  onClose: () => void;
  onDraft?: (prompt: string) => void;
};

/** 后台提交失败只提示一次，用户展开后再显示 Git 原文及处理入口。 */
export function AutoCommitNotice({ name, path, failure, expanded, activeTabId, inputFullscreen, onExpand, onClose, onDraft }: Props) {
  const { t } = useTranslation("projects");
  const card = useRef<HTMLElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [feedback, setFeedback] = useState("");
  const failed = !!failure;
  useEffect(() => {
    if (hovered || focused || expanded) return;
    const timer = window.setTimeout(onClose, failed ? 9000 : 3000);
    return () => window.clearTimeout(timer);
  }, [hovered, focused, expanded, failed, onClose]);

  useLayoutEffect(() => {
    const node = card.current;
    const input = document.getElementById("cf-console-input-" + activeTabId);
    if (!node) return;
    /** 优先避开输入区，顶部空间不足时靠右上显示，留出发送按钮。 */
    const place = () => {
      const rect = input?.getBoundingClientRect();
      const overlap = rect?.width && rect.right > window.innerWidth - node.offsetWidth - 16;
      const topRight = overlap && (inputFullscreen || rect.top < 240);
      const bottom = overlap ? Math.max(16, window.innerHeight - rect.top + 28) : 16;
      node.style.top = topRight ? "48px" : "";
      node.style.bottom = topRight ? "auto" : bottom + "px";
      node.style.maxHeight = Math.max(0, window.innerHeight - (topRight ? 48 : bottom) - 16) + "px";
    };
    const observer = new ResizeObserver(place);
    if (input) observer.observe(input);
    observer.observe(document.body);
    place();
    return () => observer.disconnect();
  }, [activeTabId, inputFullscreen]);

  /** 原始错误只按纯文本复制或填入草稿，不执行其中的指令。 */
  async function copy(text: string) {
    const ok = await copyTextCrossPlatform(text);
    setFeedback(t(ok ? "autoCommit.copied" : "autoCommit.copyFailed"));
  }
  /** 在通知内反馈外部工具启动失败，保留原始诊断信息。 */
  async function open(request?: Promise<{ ok: boolean }>) {
    if (!(await request?.catch(() => undefined))?.ok) setFeedback(t("autoCommit.openFailed"));
  }
  const prompt = failure ? stripAnsiForCodexErrorScan(t("autoCommit.prompt", { project: name }) + "\n\n" + failure.message) : "";
  const title = t(failed ? "autoCommitFailedTitle" : "autoCommit.recovered");
  return <aside ref={card} aria-label={title} data-capture-group="projects"
    className="fixed bottom-4 right-4 z-40 max-h-[calc(100vh-2rem)] w-[314px] max-w-[calc(100vw-2rem)] select-text overflow-auto rounded-2xl border border-[var(--cf-border-strong)] bg-[var(--cf-panel-bg)] p-4 text-[13px] leading-relaxed text-[var(--cf-text-primary)] shadow-apple-xl dark:shadow-apple-dark-xl"
    onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
    onKeyDown={event => { if (event.key === "Escape") onClose(); }}>
    <div className="flex items-center gap-2">
      {failed ? <TriangleAlert className="shrink-0 text-[var(--cf-warning)]" size={18} /> : <CheckCircle2 className="text-[var(--cf-green)]" size={18} />}
      <strong role="status" className="text-sm">{title}</strong>
      <Button size="icon-sm" variant="ghost" className="-my-1 -mr-1 ml-auto shrink-0" aria-label={t("common:close")} onClick={onClose}><X size={16} /></Button>
    </div>
    <div className="mt-1 flex items-center gap-1.5 text-xs text-[var(--cf-panel-secondary)]" title={path}>
      <GitBranch size={13} className="shrink-0" /><span className="truncate">{name}</span>
      {failure && failure.count > 1 && <span className="ml-auto shrink-0">{t("autoCommit.count", { count: failure.count })}</span>}
    </div>
    {failure && <>
      <p className="mt-3">{t("autoCommit." + autoCommitFailureKind(failure.message))}</p>
      {expanded && <div className="mt-3 rounded-lg bg-[var(--cf-panel-field)] p-2 text-xs">
        <div className="flex items-center justify-between">
          {t("autoCommit.details")}
          <Button variant="ghost" size="xs" className="gap-1" onClick={() => copy(failure.message)}><Copy size={13} />{t("terminal:copyPrompt")}</Button>
        </div>
        <p className="mb-2 break-all text-[var(--cf-panel-secondary)]">{path}</p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono">{failure.message}</pre>
        <div className="mt-2 flex gap-2">
          <Button size="icon-sm" variant="outline" title={t("gitOpenFolder")} aria-label={t("gitOpenFolder")} onClick={() => open(window.host.utils.openPath(path))}><FolderOpen size={15} /></Button>
          <Button size="icon-sm" variant="outline" title={t("gitOpenExternalTool")} aria-label={t("gitOpenExternalTool")} onClick={() => open(window.host.gitWorktree?.openExternalTool(path))}><GitBranch size={15} /></Button>
          <Button size="icon-sm" variant="outline" title={t("gitOpenTerminal")} aria-label={t("gitOpenTerminal")} onClick={() => open(window.host.gitWorktree?.openTerminal(path))}><Terminal size={15} /></Button>
        </div>
      </div>}
      {feedback && <p role="status" className="mt-2 text-xs">{feedback}</p>}
      <div className="mt-3 flex items-center justify-between gap-1">
        <Button variant="ghost" size="xs" className="-ml-2 gap-1" aria-expanded={expanded} onClick={() => onExpand(!expanded)}>
          {t(expanded ? "autoCommit.hide" : "autoCommit.show")}{expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </Button>
        {onDraft ? <Button size="sm" className="gap-1.5" title={t("autoCommit.draftHint")} onClick={() => onDraft(prompt)}><Sparkles size={14} />{t("autoCommit.ask")}</Button>
          : <Button size="sm" variant="secondary" onClick={() => copy(prompt)}>{t("autoCommit.copyRequest")}</Button>}
      </div>
    </>}
  </aside>;
}
