import { t as translate } from "i18next";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Bug, Check, Crop, Lightbulb, Loader2, MessageCircleMore, Pencil, RefreshCw, Send, ShieldCheck, Trash2, X, ChevronDown, Eye, EyeOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { compose, encode, manualCount, type Capture } from "../capture/image";
import { MASK_GROUPS as GROUPS, intersect, isMasked, toggleGroup, type Group } from "../capture/privacy";
type Category = "bug" | "idea" | "other";
const CATEGORIES: Array<{ id: Category; icon: React.ElementType; label: string; hint: string }> = [
  { id: "bug", icon: Bug, get label() { return translate("capture:bug"); }, get hint() { return translate("capture:bugHint"); } },
  { id: "idea", icon: Lightbulb, get label() { return translate("capture:idea"); }, get hint() { return translate("capture:ideaHint"); } },
  { id: "other", icon: MessageCircleMore, get label() { return translate("capture:other"); }, get hint() { return translate("capture:otherHint"); } },
];
const textareaCls = "w-full resize-none rounded-apple border border-[var(--cf-border)] bg-[var(--cf-panel-field)] px-3 py-2 text-[13px] leading-relaxed text-[var(--cf-text-primary)] outline-none transition-colors placeholder:text-[var(--cf-text-muted)] focus:border-[var(--cf-accent)]";
const cardCls = "rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-panel-bg)] shadow-apple-dark-xl";
/** 三类反馈的分段选择，紧凑版用于卡片，宽版用于对话框。 */
function CategoryPicker({ value, onChange }: { value: Category; onChange: (v: Category) => void }) {

    return (
      <div className="grid grid-cols-3 gap-2">
        {CATEGORIES.map(c => (
          <button key={c.id} onClick={() => onChange(c.id)}
            className={`flex flex-col items-start gap-1 rounded-apple border px-3 py-2.5 text-left transition-colors ${value === c.id ? "border-[var(--cf-accent)] bg-[var(--cf-accent-light)]" : "border-[var(--cf-border)] bg-[var(--cf-panel-field)] hover:border-[var(--cf-border-strong)]"}`}>
            <c.icon className={`h-4 w-4 ${value === c.id ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-secondary)]"}`} />
            <span className="text-[13px] font-apple-medium text-[var(--cf-text-primary)]">{c.label}</span>
            <span className="text-[11px] text-[var(--cf-text-muted)]">{c.hint}</span>
          </button>
        ))}
      </div>
    );
}
/** “附带诊断信息”开关，悬停或展开可看到将发送的内容。 */
function DiagToggle({ checked, onChange, info }: { checked: boolean; onChange: (v: boolean) => void; info: Info }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-xs text-[var(--cf-text-secondary)]">
        <label className="inline-flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--cf-accent)]" />
          {translate("capture:diag")}
        </label>
        <button onClick={() => setOpen(!open)} className="inline-flex items-center text-[var(--cf-text-muted)] hover:text-[var(--cf-text-primary)]">
          {translate("capture:view")}<ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </div>
      {open && (
        <div className={`mt-2 space-y-1 rounded-apple bg-[var(--cf-panel-field)] px-2.5 py-2 text-[11px] ${checked ? "" : "opacity-50"}`}>
          {[{ id: "version", label: translate("capture:version"), value: info.version }, { id: "system", label: translate("capture:system"), value: info.system }].map(d => (
            <div key={d.id} className="flex gap-2"><span className="w-14 shrink-0 text-[var(--cf-text-muted)]">{d.label}</span><span className="text-[var(--cf-text-secondary)]">{d.value}</span></div>
          ))}
          <div className="flex items-center gap-1 pt-0.5 text-[var(--cf-text-muted)]"><ShieldCheck className="h-3 w-3" />{translate("capture:fields")}</div>
        </div>
      )}
    </div>
  );
}

/** 截图缩略图，悬停露出“标注”和“移除”。 */
function Thumb({ capture, onEdit, onRemove, onError }: { capture: Capture; onEdit: () => void; onRemove: () => void; onError: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    try {
      const preview = compose(capture);
      canvas.width = preview.width;
      canvas.height = preview.height;
      canvas.getContext("bitmaprenderer")!.transferFromImageBitmap(preview.transferToImageBitmap());
    } catch { onError(); }
    return () => { canvas.width = canvas.height = 1; };
  }, [capture]);
  return (
    <div className="group relative max-h-[36vh] w-full overflow-hidden rounded-apple border border-[var(--cf-border)] bg-black/30"
      style={{ aspectRatio: capture.rect.w / capture.rect.h }}>
      <canvas ref={ref} className="h-full w-full object-contain" />
      <div className="absolute inset-0 flex items-center justify-center gap-1 bg-black/55 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        <button onClick={onEdit} title={translate("capture:edit")} className="inline-flex h-7 items-center gap-1 rounded-apple-sm bg-white/15 px-2 text-xs text-white hover:bg-white/25"><Pencil className="h-3.5 w-3.5" />{translate("capture:edit")}</button>
        <button onClick={onRemove} title={translate("capture:remove")} className="inline-flex h-7 items-center gap-1 rounded-apple-sm bg-white/15 px-2 text-xs text-white hover:bg-white/25"><Trash2 className="h-3.5 w-3.5" />{translate("capture:remove")}</button>
      </div>
    </div>
  );
}

/** 发送按钮，带快捷键提示与发送中状态。 */
function SendButton({ disabled, busy, onClick, label }: { disabled?: boolean; busy?: boolean; onClick: () => void; label: string }) {
  return (
    <button onClick={onClick} disabled={disabled || busy}
      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-apple bg-[var(--cf-accent)] px-3 text-xs font-apple-medium text-white shadow-apple-dark transition-all hover:bg-[var(--cf-accent-hover)] active:scale-[0.98] disabled:opacity-40">
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
      {label}<span className="text-[10px] text-white/60">Ctrl ↵</span>
    </button>
  );
}
type Info = Awaited<ReturnType<typeof window.host.capture.info>>;
type Receipt = { id: number; category: Category; at: number; title?: string };
const KEY = "cf-feedback-receipts";
/** 保留最近二十条回执，旧记录没有标题。 */
function loadSent(): Receipt[] {
  try {
    const items = JSON.parse(localStorage.getItem(KEY) || "[]");
    return items.filter((item: Receipt) => Number.isSafeInteger(item?.id) && item.id > 0).slice(0, 20);
  } catch { return []; }
}
/** 打开已确认的单号。 */
function SentList({ onOpen }: { onOpen: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(loadSent);
  const [failed, setFailed] = useState(false);
  /** 移除前重新读取，保留其他窗口刚提交的记录。 */
  function remove(id: number) {
    try {
      const next = loadSent().filter(item => item.id !== id);
      localStorage.setItem(KEY, JSON.stringify(next));
      setList(next);
      setFailed(false);
    } catch { setFailed(true); }
  }
  if (!list.length) return null;
  return (
    <div className="relative">
      <button aria-expanded={open} onClick={() => { setList(loadSent()); setOpen(!open); }} className="inline-flex h-7 items-center gap-1 rounded-apple-sm px-2 text-xs text-[var(--cf-text-secondary)] hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-text-primary)]">
        {translate("capture:mine")} <span className="text-[var(--cf-text-muted)]">{list.length}</span><ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className={`absolute right-0 top-8 z-10 w-[300px] max-h-48 overflow-auto p-1 ${cardCls}`}>
          {failed && <p role="alert" className="px-2 text-xs text-[var(--cf-red)]">{translate("common:failed")}</p>}
          {list.map(r => (
            <div key={r.id} className="group flex items-center rounded-apple-sm pr-1 hover:bg-[var(--cf-surface-hover)]">
              <button onClick={() => onOpen(r.id)} className="min-w-0 flex-1 px-2 py-1.5 text-left text-xs">
                {typeof r.title === "string" && r.title && <span title={r.title} className="mb-1 block truncate text-[var(--cf-text-primary)]">{r.title}</span>}
                <span className="flex items-center gap-2 text-[var(--cf-text-muted)]">
                  <span className="font-mono text-[var(--cf-accent)]">#{r.id}</span>
                  <span className="flex-1 truncate">{CATEGORIES.find(item => item.id === r.category)?.label}</span>
                  {new Date(r.at).toLocaleDateString()}
                  <ArrowUpRight className="h-3 w-3 shrink-0" />
                </span>
              </button>
              <button type="button" onClick={() => remove(r.id)} title={translate("capture:removeReceipt")} aria-label={translate("capture:removeReceipt") + " #" + r.id}
                className="rounded p-1.5 text-[var(--cf-text-muted)] opacity-0 hover:text-[var(--cf-red)] group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
/** 表单只更新遮挡数据，预览不编码。 */
function DialogPrivacy({ capture, onChange }: { capture: Capture; onChange: (c: Capture) => void }) {
  const units = capture.shot.units.filter(u => !u.blank && intersect(u.box, capture.rect));
  const groups = GROUPS.filter(g => units.some(u => u.group === g.id));
  const masked = units.filter(u => isMasked(u, capture.privacy)).length + manualCount(capture);
  const toggle = (g: Group) => onChange({ ...capture, privacy: toggleGroup(capture.privacy, units, g) });
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-[11px] text-[var(--cf-text-secondary)]">
        <ShieldCheck className={`h-3.5 w-3.5 ${masked ? "text-[var(--cf-green)]" : "text-[var(--cf-text-muted)]"}`} />
        {masked ? translate("capture:masked", { count: masked }) : translate("capture:noMask")}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {groups.map(g => {
          const list = units.filter(u => u.group === g.id);
          const n = list.filter(u => isMasked(u, capture.privacy)).length;
          const on = n > 0;
          return (
            <button key={g.id} onClick={() => toggle(g.id)} title={n === list.length ? translate("capture:reveal") : translate("capture:mask")}
              className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] transition-colors ${on ? "border-[var(--cf-border)] bg-[var(--cf-panel-field)] text-[var(--cf-text-primary)]" : "border-dashed border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:text-[var(--cf-text-primary)]"}`}>
              {on ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              {g.label}{n > 0 && n < list.length && <span className="text-[var(--cf-text-muted)]">{n}/{list.length}</span>}
            </button>
          );
        })}
      </div>
      <div className="text-[11px] leading-relaxed text-[var(--cf-text-muted)]">{translate("capture:maskHint")}</div>
    </div>
  );
}

type Props = {
  capture: Capture | null;
  setCapture: (value: Capture | null) => void;
  onClose: () => void;
  retake: () => void;
  editShot: () => void;
  onImage: (blob: Blob) => void;
  loading: boolean;
  error: string;
  visible: boolean;
};
/** 绑定真实回执，超时重试复用相同请求号。 */
export function FeedbackCenter({ capture, setCapture, onClose, retake, editShot, onImage, loading, error, visible }: Props) {
  const { t } = useTranslation("capture");
  const [info, setInfo] = useState<Info>();
  const ref = useRef<HTMLDialogElement>(null);
  const [checked, setChecked] = useState(false);
  const [category, setCategory] = useState<Category>("bug");
  const [text, setText] = useState("");
  const [contact, setContact] = useState("");
  const [diag, setDiag] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [sent, setSent] = useState<number | null>(null);
  const [hint, setHint] = useState("");
  const sensitive = /(?:[A-Za-z]:[\\/]|\/(?:home|Users)\/|(?:token|secret|password|api[_-]?key)\s*[:=]|sk-[a-z0-9_-]{10,}|ghp_)/i.test(text);
  const id = useMemo(() => crypto.randomUUID(), [category, text, contact, diag, capture]);
  const cache = useMemo<{ png?: Uint8Array }>(() => ({}), [capture]);
  useEffect(() => { void window.host.capture.info().then(setInfo).catch(() => setHint(t("offline"))); }, []);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (visible) dialog.showModal();
    return () => dialog.close();
  }, [visible]);
  const disabled = !text.trim() || busy || loading || !info?.enabled || (sensitive && !checked);
  /** 只在发送时编码，失败时保留当前表单。 */
  async function send() {
    if (disabled || !info || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      if (capture && !cache.png) cache.png = new Uint8Array(await (await encode(capture)).arrayBuffer());
      if (cache.png && cache.png.length > 5 * 1024 ** 2) {
        setHint((cache.png.length / 1024 ** 2).toFixed(2) + " MiB · " + t("size"));
        return;
      }
      const issue = await window.host.capture.submit({ id, text: text.trim(), contact, category,
        png: cache.png, diagnostics: diag && category === "bug" ? { version: info.version, system: info.system } : undefined });
      const title = Array.from(text.trim().split(/[\r\n]/, 1)[0]).slice(0, 40).join("");
      try { localStorage.setItem(KEY, JSON.stringify([{ id: issue, at: Date.now(), category, title }, ...loadSent()].slice(0, 20))); } catch { /* 回执已确认 */ }
      setSent(issue);
      setHint("");
      setCapture(null);
    } catch (error) { setHint(t(String(error).includes("feedback.quota") ? "quota" : "sendError")); }
    finally { submitting.current = false; setBusy(false); }
  }
  /** 重置已完成的表单。 */
  function onAgain() {
    setCategory("bug"); setText(""); setContact(""); setDiag(false); setSent(null); setHint(""); setChecked(false);
    retake();
  }
  /** 网页跳转仅接受编号。 */
  function openIssue(issue: number) {
    void window.host.capture.issue(issue).catch(() => setHint(t("failed")));
  }
  return (
    <dialog ref={ref} data-feedback className={cardCls + " m-auto w-[960px] max-w-[94vw] overflow-hidden p-0 text-[var(--cf-text-primary)] backdrop:bg-black/40 backdrop:backdrop-blur-sm"}
      onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}
      onPaste={e => { const file = e.clipboardData.files[0]; if (file && !busy && !loading && !sent) { e.preventDefault(); onImage(file); } }}
      onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!sent && !busy && !loading && e.dataTransfer.files[0]) onImage(e.dataTransfer.files[0]); }}
      onKeyDown={e => { e.stopPropagation(); if (!sent && e.ctrlKey && e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}>
      {sent ? (
        <div className="flex flex-col items-center px-10 py-12 text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--cf-green-light)]"><Check className="h-6 w-6 text-[var(--cf-green)]" /></div>
          <div className="text-lg font-apple-semibold text-[var(--cf-text-primary)]">{translate("capture:created")} <span className="font-mono text-[var(--cf-accent)]">{sent}</span></div>
          <div className="mt-1.5 text-sm text-[var(--cf-text-secondary)]">{translate("capture:progress")}</div>
          <div className="mt-6 flex items-center gap-2">
            <button onClick={onAgain} className="h-9 rounded-apple px-4 text-sm text-[var(--cf-text-secondary)] hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-text-primary)]">{translate("capture:again")}</button>
            <button onClick={onClose} className="h-9 rounded-apple border border-[var(--cf-border)] px-4 text-sm text-[var(--cf-text-primary)] hover:bg-[var(--cf-surface-hover)]">{translate("capture:done")}</button>
            <button onClick={() => openIssue(sent)}
              className="inline-flex h-9 items-center gap-1.5 rounded-apple bg-[var(--cf-accent)] px-4 text-sm font-apple-medium text-white hover:bg-[var(--cf-accent-hover)]">
              {translate("capture:web")}<ArrowUpRight className="h-4 w-4" />
            </button>
          </div>
          {hint && <div className="mt-3 text-xs text-[var(--cf-text-muted)]">{hint}</div>}
        </div>
      ) : (
        <fieldset disabled={busy} className="flex h-[560px] min-w-0 max-h-[86vh] overflow-y-auto max-[860px]:flex-col">
          <div className="flex w-[54%] max-[860px]:w-full shrink-0 flex-col gap-3 border-r border-[var(--cf-border)] bg-[var(--cf-panel-side)] p-4">
            <div className="flex items-center justify-between text-xs text-[var(--cf-text-secondary)]">
              <span>{loading ? t("busy") : capture?.shot.external ? t("external") : t("title")}</span>
              <button disabled={loading || busy} onClick={retake} className="inline-flex items-center gap-1 hover:text-[var(--cf-text-primary)]"><RefreshCw className="h-3 w-3" />{translate("capture:retake")}</button>
            </div>
            <div className={capture ? "" : "min-h-0 flex-1"}>
              {capture ? (
                <Thumb onError={() => { setCapture(null); setHint(t("failed")); }} capture={capture} onEdit={editShot} onRemove={() => setCapture(null)} />
              ) : (
                <button disabled={loading || busy} onClick={retake}
                  className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-apple border border-dashed border-[var(--cf-border-strong)] text-xs text-[var(--cf-text-secondary)] hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)]">
                  <Crop className="h-5 w-5" />{translate("capture:take")}
                </button>
              )}
            </div>
            {capture && <DialogPrivacy capture={capture} onChange={setCapture} />}
          </div>
          <div className="flex min-w-0 min-h-[430px] flex-1 flex-col p-5">
            <div className="mb-3 flex items-start justify-between">
              <div>
                <div className="text-base font-apple-semibold text-[var(--cf-text-primary)]">{translate("capture:feedback")}</div>
                <div className="mt-0.5 text-xs text-[var(--cf-text-secondary)]">{translate("capture:issue")}</div>
              </div>
              <div className="flex items-center gap-1">
                <SentList onOpen={openIssue} />
                <button onClick={onClose} className="rounded p-1 text-[var(--cf-text-muted)] hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-text-primary)]"><X className="h-4 w-4" /></button>
              </div>
            </div>
            {hint && <div className="-mt-1 mb-2 text-[11px] text-[var(--cf-text-muted)]">{hint}</div>}
            {(error || (info && !info.enabled)) && <p role="alert" className="mb-2 text-xs text-[var(--cf-red)]">{error || t("offline")}</p>}
            {sensitive && <label className="text-xs"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)}/> {t("sensitive")}</label>}
            <CategoryPicker value={category} onChange={setCategory} />
            <textarea autoFocus value={text} maxLength={4000} onChange={e => { setText(e.target.value); setChecked(false); }}
              placeholder={category === "idea" ? translate("capture:improve") : translate("capture:what")}
              className={`${textareaCls} mt-3 min-h-[64px] flex-1`} />
            <input maxLength={200} value={contact} onChange={e => setContact(e.target.value)} placeholder={translate("capture:contact")}
              className={`${textareaCls} mt-2 h-9 py-0`} />
            <div className="mt-3 max-h-[150px] overflow-auto">{info && category === "bug" && <DiagToggle checked={diag} onChange={setDiag} info={info} />}</div>
            <div className="sticky bottom-0 mt-4 flex items-center justify-end gap-2 bg-[var(--cf-panel-bg)] py-1">
              <div className="mr-auto flex min-w-0 items-center gap-1 text-[11px] text-[var(--cf-text-muted)]"><ShieldCheck className="h-3 w-3 shrink-0" />{translate("capture:public")}</div>
              <button onClick={onClose} className="h-8 shrink-0 whitespace-nowrap rounded-apple px-3 text-xs text-[var(--cf-text-secondary)] hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-text-primary)]">{translate("capture:cancel")}</button>
              <SendButton disabled={disabled} busy={busy} onClick={send} label={translate("capture:submit")} />
            </div>
          </div>
        </fieldset>
      )}
    </dialog>
  );
}
