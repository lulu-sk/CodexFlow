// SPDX-License-Identifier: Apache-2.0
import { useEffect, useId, useRef, useState } from "react";
import { Check, Copy, createLucideIcon, Inbox, Paperclip, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isAbsoluteWindowsPath, isImageChip, resolveChipWindowsFullPath, toWindowsFilePreviewUrl, type PathChipsInputProps, type PathChipsValueState } from "@/components/ui/path-chips-input";
import { copyPrompt } from "@/lib/clipboard";
import { confirmAction } from "@/lib/message-dialog";
import { projectPathKey } from "@/lib/project-identity";
import type { SavedInput } from "@/lib/renderer-draft-recovery";
import { toWSLForInsert } from "@/lib/wsl";

export const promptActionClass = "inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-[10px] text-[var(--cf-text-secondary)] transition-colors hover:bg-[var(--cf-surface-muted)] hover:text-[var(--cf-text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)] disabled:opacity-50 sm:text-xs";

export type DraftAction = { type: "store" } | { type: "take" | "delete"; item: SavedInput };

const InboxFull = createLucideIcon("InboxFull", [
  ["path", { d: "M4 9l-2 4v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-2-4M2 13h6l2 3h4l2-3h6", key: "tray" }],
  ["path", { d: "M6 2h12l-6 4zM6 4.5l6 4 6-4V11H6z", fill: "currentColor", stroke: "none", key: "letter" }],
]);

/** 跨项目预览和取回时，按来源目录补全相对路径。同一项目保留原来的路径格式。 */
export function resolveDraftChips(item: SavedInput, project?: { winPath?: string; wslPath?: string } | null) {
  const root = item.projectPath;
  if (!root || !item.chips.length)
    return item.chips;

  // 旧暂存只记录了 /mnt/... 或 //wsl/... 形式的目录键。
  const winRoot = root.startsWith("//wsl/") ? root.replace("//wsl/", "//wsl.localhost/").replace(/\//g, "\\")
    : root.startsWith("/") ? resolveChipWindowsFullPath({ wslPath: root + "/" }) : root;
  const wslRoot = winRoot ? toWSLForInsert(winRoot) : root;
  if (project && projectPathKey(project) === projectPathKey({ winPath: winRoot, wslPath: wslRoot }))
    return item.chips;

  return item.chips.map((chip) => {
    const winPath = resolveChipWindowsFullPath(chip, winRoot, wslRoot);
    if (isAbsoluteWindowsPath(winPath))
      return { ...chip, winPath, wslPath: chip.wslPath?.startsWith("/") ? chip.wslPath : toWSLForInsert(winPath) };
    const relative = chip.wslPath || toWSLForInsert(winPath);
    if (relative && !relative.startsWith("/"))
      return { ...chip, winPath: undefined, wslPath: wslRoot.replace(/\/$/, "") + "/" + relative };
    return chip;
  });
}

/** 同一个入口保存或取回，右键可在编辑时直接打开列表。 */
function DraftBox({ saved, hasInput, onDraft, project, getReferenceDisplay }: {
  getReferenceDisplay?: PathChipsInputProps["getReferenceDisplay"];
  saved: SavedInput[];
  hasInput: boolean;
  onDraft: (action: DraftAction) => boolean;
  project?: { winPath?: string; wslPath?: string } | null;
}) {
  const { t } = useTranslation("terminal");
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const popup = panel.current;
    if (!popup) return;
    /** 点击外部或按 Esc 关闭时释放图片预览。 */
    const sync = () => setOpen(popup.matches(":popover-open"));
    popup.addEventListener("toggle", sync);
    return () => popup.removeEventListener("toggle", sync);
  }, []);

  /** 根据按钮上下的可用空间定位列表。 */
  function showList(trigger: HTMLButtonElement) {
    const popup = panel.current;
    if (!popup) return;
    const rect = trigger.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    const above = rect.top > below;
    popup.style.right = Math.max(8, window.innerWidth - rect.right) + "px";
    popup.style.top = above ? "auto" : (rect.bottom + 6) + "px";
    popup.style.bottom = above ? (window.innerHeight - rect.top + 6) + "px" : "auto";
    popup.style.maxHeight = Math.max(80, Math.max(rect.top, below) - 16) + "px";
    popup.showPopover();
    setOpen(true);
  }

  return <>
    <button type="button" className={promptActionClass} aria-haspopup="dialog" aria-expanded={open}
      aria-description={saved.length ? t("hasSavedDrafts") : undefined}
      {...{ popovertarget: id }} aria-keyshortcuts="Alt+ArrowDown" title={hasInput ? t("storeDraftHint") : t("viewDrafts")}
      onClick={(event) => {
        event.preventDefault();
        if (open) panel.current?.hidePopover();
        else if (hasInput) onDraft({ type: "store" });
        else showList(event.currentTarget);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        showList(event.currentTarget);
      }}
      onKeyDown={(event) => {
        if (!event.altKey || event.key !== "ArrowDown") return;
        event.preventDefault();
        showList(event.currentTarget);
      }}>
      {saved.length ? <InboxFull className="h-3.5 w-3.5 text-[var(--cf-accent)]" /> : <Inbox className="h-3.5 w-3.5" />}
      {t("savedDrafts")}
    </button>
    <div ref={panel} id={id} {...{ popover: "auto" }} role="dialog" aria-label={t("savedDrafts")}
      className="fixed inset-auto m-0 w-[min(340px,calc(100vw-16px))] overflow-y-auto rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] p-1.5 text-[var(--cf-text-primary)] shadow-apple-lg dark:shadow-apple-dark-lg">
      {open && (saved.length ? <>
        <div className="px-2 py-1.5 text-xs text-[var(--cf-text-secondary)]">{hasInput ? t("appendDraftHint") : t("savedDraftsHint")}</div>
        <div className="max-h-[45vh] overflow-y-auto overscroll-contain">
          {saved.map((item, index) => {
            const image = resolveDraftChips(item, project).find(isImageChip);
            // 来源目录缺失时仅预览绝对路径，避免误读当前项目的同名文件。
            const source = item.projectPath ? project : null;
            const path = image && resolveChipWindowsFullPath(image, source?.winPath, source?.wslPath);
            const preview = path && isAbsoluteWindowsPath(path) && toWindowsFilePreviewUrl(path);
            const files = item.chips.map((chip) => {
              const ref = chip.reference;
              return (ref && getReferenceDisplay?.(ref).label) || ref?.title || chip.fileName || chip.winPath || chip.wslPath || chip.rulePath;
            }).join(" · ");
            return <div key={item.id} className="group flex items-center rounded-apple-sm hover:bg-[var(--cf-surface-hover)] focus-within:bg-[var(--cf-surface-hover)]">
              <button type="button" autoFocus={index === 0} className="flex min-w-0 flex-1 items-center gap-2 rounded-apple-sm p-2 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--cf-accent)]"
                onClick={() => {
                  // 原生浮层位于应用提示框之上，先收起才能看到失败原因。
                  panel.current?.hidePopover();
                  onDraft({ type: "take", item });
                }}>
                {preview && <img alt="" src={preview} loading="lazy" className="h-11 w-11 shrink-0 rounded-md object-cover" onError={(event) => { event.currentTarget.hidden = true; }} />}
                <span className="min-w-0">
                  {item.draft && <span className="line-clamp-2 whitespace-pre-wrap break-all text-sm leading-5">{item.draft}</span>}
                  {files && <span className="flex items-center gap-1 text-xs leading-5" title={files}>
                    <Paperclip className="h-3 w-3 shrink-0" /><span className="truncate">{files}</span>
                  </span>}
                  <span className="block truncate text-[11px] leading-5 text-[var(--cf-text-secondary)]">
                    {item.tabName && item.tabName + " · "}{new Date(item.savedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </span>
                </span>
              </button>
              <button type="button" className="mr-1 rounded p-1.5 text-[var(--cf-text-secondary)] opacity-0 hover:text-[var(--cf-red)] group-hover:opacity-100 group-focus-within:opacity-100"
                aria-label={t("discardDraft")} title={t("discardDraft")} onClick={async () => {
                  panel.current?.hidePopover();
                  const preview = item.draft.trim() || files;
                  if (await confirmAction({
                    title: t("discardDraftConfirm"),
                    message: preview.length > 120 ? preview.slice(0, 120) + "…" : preview,
                    confirmLabel: t("common:delete"),
                  })) onDraft({ type: "delete", item });
                }}><Trash2 className="h-3.5 w-3.5" /></button>
            </div>;
          })}
        </div>
      </> : <div className="flex flex-col items-center gap-1.5 px-5 py-5 text-center">
        <Inbox className="h-6 w-6 text-[var(--cf-text-secondary)]" />
        <strong className="text-sm">{t("emptyDrafts")}</strong>
        <p className="text-xs leading-5 text-[var(--cf-text-secondary)]">{t("emptyDraftsHint")}</p>
      </div>)}
    </div>
  </>;
}

/** 普通输入、全屏编辑和工作区初始提示词共用复制操作。 */
export function PromptActions({ draft, chips, project, saved, onDraft, getReferenceDisplay }: PathChipsValueState & {
  getReferenceDisplay?: PathChipsInputProps["getReferenceDisplay"];
  project?: { winPath?: string; wslPath?: string } | null;
  saved?: SavedInput[];
  onDraft?: (action: DraftAction) => boolean;
}) {
  const { t } = useTranslation(["terminal", "common"]);
  const [feedback, setFeedback] = useState<"copied" | "copyFailed">();
  const hasInput = !!draft.trim() || chips.length > 0;
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(undefined), 1800);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  /** 使用来源目录解析相对路径，未能落盘的图片不能当作已复制。 */
  async function copyAll() {
    const paths = chips.map((chip) => resolveChipWindowsFullPath(chip, project?.winPath, project?.wslPath)
      || chip.wslPath || chip.rulePath || "");
    const ok = paths.every(Boolean) && await copyPrompt(draft, paths);
    setFeedback(ok ? "copied" : "copyFailed");
  }

  return <div className="ml-auto flex shrink-0 items-center gap-1">
    <button type="button" className={promptActionClass} disabled={!draft && !chips.length}
      title={chips.length ? t("terminal:copyPromptHint") : undefined} onClick={copyAll}>
      {feedback === "copied" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      <span aria-live="polite">{feedback === "copied" ? t("terminal:promptCopied") : feedback === "copyFailed" ? t("terminal:promptCopyFailed") : t("terminal:copyPrompt")}</span>
    </button>
    {saved && onDraft && <DraftBox saved={saved} hasInput={hasInput} onDraft={onDraft} project={project} getReferenceDisplay={getReferenceDisplay} />}
  </div>;
}
