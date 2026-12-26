// SPDX-License-Identifier: Apache-2.0
import { useEffect, useId, useRef, useState } from "react";
import { ArrowDownToLine, Check, Copy, createLucideIcon, Inbox, Paperclip, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isAbsoluteWindowsPath, isImageChip, resolveChipWindowsFullPath, toWindowsFilePreviewUrl, type PathChipsInputProps, type PathChipsValueState } from "@/components/ui/path-chips-input";
import { copyPrompt } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { confirmAction } from "@/lib/message-dialog";
import { projectPathKey } from "@/lib/project-identity";
import type { SavedInput } from "@/lib/renderer-draft-recovery";
import { toWSLForInsert } from "@/lib/wsl";
import { Panel, Tools } from "@/features/send-recovery/panel";
import { take as takeRecent } from "@/features/send-recovery/records";
import "@/features/send-recovery/style.css";

export const promptActionClass = "inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-[10px] text-[var(--cf-text-secondary)] transition-colors hover:bg-[var(--cf-surface-muted)] hover:text-[var(--cf-text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)] disabled:opacity-50 sm:text-xs";

export type DraftAction = { type: "store" } | { type: "take" | "delete"; item: SavedInput; transfer?: (restore: boolean) => void };

/** 只有开发预览宿主能提供模拟会话和体验引导。 */
export function getRecoveryPreview(): typeof import("../../preview/recovery") | undefined {
  return (import.meta as any).env?.DEV ? (window as any).host?.recoveryPreview : undefined;
}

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

const primaryButtonClass = "rounded-md bg-[var(--cf-accent)] px-3 py-1 text-xs font-medium text-white hover:bg-[var(--cf-accent-hover)] focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)] focus-visible:ring-offset-1";

/** 附件名单行展示。 */
function DraftFiles({ files }: { files: string }) {
  return <span className="mt-1 flex items-center gap-1 text-xs leading-5 text-[var(--cf-text-secondary)]" title={files}>
    <Paperclip className="h-3 w-3 shrink-0" /><span className="truncate">{files}</span>
  </span>;
}

/** 打开暂存列表，预览并取回草稿。 */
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
  const [activeId, setActiveId] = useState<string>();
  useEffect(() => {
    const popup = panel.current;
    if (!popup) return;
    /** 点击外部或按 Esc 关闭时释放图片预览。 */
    const sync = () => setOpen(popup.matches(":popover-open"));
    popup.addEventListener("toggle", sync);
    return () => popup.removeEventListener("toggle", sync);
  }, []);

  /** 根据按钮上下的可用空间定位列表。 */
  function showList(trigger: HTMLElement) {
    const popup = panel.current;
    if (!popup) return;
    const rect = trigger.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    const above = rect.top > below;
    const width = 640;
    popup.style.right = Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - width - 8)) + "px";
    popup.style.top = above ? "auto" : (rect.bottom + 6) + "px";
    popup.style.bottom = above ? (window.innerHeight - rect.top + 6) + "px" : "auto";
    popup.style.maxHeight = Math.max(80, Math.max(rect.top, below) - 16) + "px";
    setActiveId(undefined);
    popup.showPopover();
    setOpen(true);
  }

  /** 汇总暂存的图片、附件名和来源时间。 */
  function describe(item: SavedInput) {
    const image = resolveDraftChips(item, project).find(isImageChip);
    // 来源目录缺失时仅预览绝对路径，避免误读当前项目的同名文件。
    const source = item.projectPath ? project : null;
    const path = image && resolveChipWindowsFullPath(image, source?.winPath, source?.wslPath);
    const preview = path && isAbsoluteWindowsPath(path) ? toWindowsFilePreviewUrl(path) : "";
    const files = item.chips.map((chip) => {
      const ref = chip.reference;
      return (ref && getReferenceDisplay?.(ref).label) || ref?.title || chip.fileName || chip.winPath || chip.wslPath || chip.rulePath;
    }).join(" · ");
    const time = new Date(item.savedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    return { preview, files, meta: (item.tabName ? item.tabName + " · " : "") + time };
  }

  /** 删除按钮，确认后才真正删除。 */
  function discardButton(item: SavedInput, files: string) {
    return <button type="button" className="rounded p-1.5 text-[var(--cf-text-secondary)] hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-red)]"
      aria-label={t("discardDraft")} title={t("discardDraft")} onClick={async () => {
        panel.current?.hidePopover();
        const preview = item.draft.trim() || files;
        if (await confirmAction({
          title: t("discardDraftConfirm"),
          message: preview.length > 120 ? preview.slice(0, 120) + "…" : preview,
          confirmLabel: t("common:delete"),
        })) onDraft({ type: "delete", item });
      }}><Trash2 className="h-3.5 w-3.5" /></button>;
  }

  return <>
    <button type="button" {...{ popovertarget: id }} aria-haspopup="dialog" aria-expanded={open}
      aria-description={saved.length ? t("hasSavedDrafts") : undefined} aria-keyshortcuts="Alt+ArrowDown"
      className={cn(promptActionClass, "enabled:hover:bg-transparent")} title={t("viewDrafts")}
      onClick={(event) => {
        event.preventDefault();
        if (open) panel.current?.hidePopover();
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
      className="fixed inset-auto m-0 w-[min(640px,calc(100vw-16px))] overflow-y-auto rounded-apple-lg border text-[var(--cf-text-primary)] shadow-apple-lg dark:shadow-apple-dark-lg">
      {open && <Panel saved={saved} hasInput={hasInput} renderList={renderList} />}
    </div>
  </>;

  /** 两个列表共用正文、图片、附件和键盘操作。 */
  function renderList(items: SavedInput[], recent = false) {
    const active = items.find((item) => item.id === activeId) || items[0];
    const detail = active && describe(active);
    /** 原生浮层位于应用提示框之上，先收起才能看到失败原因。 */
    function take(item: SavedInput) {
      panel.current?.hidePopover();
      onDraft(recent ? takeRecent(item) : { type: "take", item });
    }
    return detail ? <>
        <div className="grid h-[min(52vh,440px)] grid-cols-[min(34%,210px)_minmax(0,1fr)] gap-1.5">
          <div className="overflow-y-auto overscroll-contain" onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const row = event.target as HTMLElement;
            const next = event.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling;
            if (next instanceof HTMLButtonElement) next.focus();
          }}>
            {items.map((item, index) => {
              const info = item === active ? detail : describe(item);
              return <button key={item.id} type="button" autoFocus={index === 0} aria-current={item === active}
                onFocus={() => setActiveId(item.id)} onClick={() => setActiveId(item.id)}
                className={cn("block w-full rounded-apple-sm px-2.5 py-2 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--cf-accent)]", item === active && "bg-[var(--cf-accent-light)]")}>
                <span className="line-clamp-2 break-words text-[13px] leading-5">{item.draft || info.files}</span>
                <span className="mt-0.5 block truncate text-[11px] leading-4 text-[var(--cf-text-secondary)]">{info.meta}</span>
              </button>;
            })}
          </div>
          <div className="flex min-h-0 flex-col rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)]">
            <div key={active.id} className="min-h-0 flex-1 select-text overflow-y-auto overscroll-contain p-3">
              <div className="mb-2 truncate text-[11px] leading-4 text-[var(--cf-text-secondary)]">{detail.meta}</div>
              {detail.preview && <img alt="" src={detail.preview} loading="lazy" className="mb-2 max-h-40 max-w-full rounded-md object-contain" onError={(event) => { event.currentTarget.hidden = true; }} />}
              {active.draft && <p className="whitespace-pre-wrap break-words text-[13px] leading-[1.7]">{active.draft}</p>}
              {detail.files && <DraftFiles files={detail.files} />}
            </div>
            <div className="flex items-center justify-end gap-1.5 border-t border-[var(--cf-border)] p-2">
              {!recent && discardButton(active, detail.files)}
              <Tools key={active.id} item={active} recent={recent} project={project} chips={resolveDraftChips(active, project)} />
              <button type="button" className={primaryButtonClass} onClick={() => take(active)}>{t("takeDraft")}</button>
            </div>
          </div>
        </div>
      </> : <div className="flex flex-col items-center gap-1.5 px-5 py-5 text-center">
        <Inbox className="h-6 w-6 text-[var(--cf-text-secondary)]" />
        <strong className="text-sm">{t("emptyDrafts")}</strong>
        <p className="text-xs leading-5 text-[var(--cf-text-secondary)]">{t("emptyDraftsHint")}</p>
      </div>;
  }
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
    <button type="button" disabled={!hasInput} className={cn(promptActionClass, "disabled:pointer-events-none")}
      title={chips.length ? t("terminal:copyPromptHint") : undefined} onClick={copyAll}>
      {feedback === "copied" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      <span aria-live="polite">{feedback === "copied" ? t("terminal:promptCopied") : feedback === "copyFailed" ? t("terminal:promptCopyFailed") : t("terminal:copyPrompt")}</span>
    </button>
    {saved && onDraft && <div role="group" aria-label={t("savedDrafts")} className="inline-flex items-center">
      <button type="button" disabled={!hasInput} aria-label={t("storeDraft")} title={t("storeDraftHint")}
        className={cn(promptActionClass, "disabled:pointer-events-none enabled:hover:bg-transparent enabled:hover:text-[var(--cf-accent)]")}
        onClick={() => onDraft({ type: "store" })}>
        <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <span className="h-3 w-px bg-[var(--cf-border)]" />
      <DraftBox saved={saved} hasInput={hasInput} onDraft={onDraft} project={project} getReferenceDisplay={getReferenceDisplay} />
    </div>}
  </div>;
}
