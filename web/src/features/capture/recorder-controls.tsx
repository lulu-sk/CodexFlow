import React, { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

export const RED = "#ff453a",
  AMBER = "#ff9f0a",
  GREEN = "#30d158",
  YELLOW = "#ffd60a";
export const PANEL = "border border-white/10 bg-[#1b1c20]/95 text-white shadow-apple-dark-lg backdrop-blur-apple";

type Base = { children?: React.ReactNode; className?: string; id?: string };
type TipProps = Base & { kbd?: string; up?: boolean; side?: "right" | "left" };
type Toggle = { on: boolean; onChange: (on: boolean) => void; disabled?: boolean; id?: string };

/** 悬停提示，可带快捷键。 */
export function Tip({ text, kbd, up = true, side, children, className = "" }: TipProps & { text?: React.ReactNode }) {
  return (
    <span className={`group/tip relative inline-flex ${className}`}>
      {children}
      {text && (
        <span
          data-rec-tip
          className={`pointer-events-none absolute left-1/2 z-50 hidden -translate-x-1/2 whitespace-nowrap rounded-apple-sm bg-black/90 px-2 py-1 text-[11px] leading-4 text-white shadow-apple-dark group-hover/tip:flex items-center gap-1.5 ${side === "right" ? "!left-full top-1/2 ml-2 !translate-x-0 -translate-y-1/2" : up ? "bottom-full mb-2" : "top-full mt-2"}`}
        >
          {text}
          {kbd && <Kbd>{kbd}</Kbd>}
        </span>
      )}
    </span>
  );
}

/** 键帽样式。 */
export function Kbd({ children, light }: Base & { light?: boolean }) {
  return (
    <kbd
      className={`rounded px-1 font-sans text-[10px] font-semibold leading-4 ${light ? "bg-white/90 text-black" : "bg-white/15 text-white/80"}`}
    >
      {children}
    </kbd>
  );
}

/** 工具栏按钮，tone 决定强调色。 */
export function Btn({
  tip,
  kbd,
  up = true,
  side,
  active,
  tone,
  className = "",
  children,
  ...rest
}: TipProps &
  React.ButtonHTMLAttributes<HTMLButtonElement> & { tip?: string; active?: boolean; tone?: "blue" | "red" | "off" }) {
  const look =
    tone === "red"
      ? "bg-[#ff453a] text-white hover:bg-[#ff5a50]"
      : tone === "blue"
        ? "bg-[var(--cf-accent)] text-white hover:bg-[var(--cf-accent-hover)]"
        : tone === "off"
          ? "text-white/40 hover:bg-white/10 hover:text-white/70"
          : active
            ? "bg-[var(--cf-accent)]/20 text-[#4da3ff]"
            : "text-white/80 hover:bg-white/10 hover:text-white";
  const button = (
    <button
      aria-label={typeof tip === "string" ? tip : undefined}
      aria-pressed={active}
      className={`inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-apple-sm px-1.5 text-[13px] transition-colors duration-apple-fast disabled:pointer-events-none disabled:opacity-35 ${look} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
  return tip ? (
    <Tip text={tip} kbd={kbd} up={up} side={side}>
      {button}
    </Tip>
  ) : (
    button
  );
}

/** 竖向分隔线。 */
export const Divider = () => <div className="mx-1 h-5 w-px shrink-0 bg-white/12" />;

/** 分段选择。 */
export function Seg<T extends string | number | boolean>({
  value,
  options,
  onChange,
  className = "",
  disabled,
}: Base & {
  value: T;
  options: { v: T; label: React.ReactNode; sub?: React.ReactNode; id?: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className={`inline-flex rounded-apple-sm bg-white/[0.07] p-0.5 ${disabled ? "pointer-events-none opacity-40" : ""} ${className}`}
    >
      {options.map((o) => (
        <button
          key={String(o.v)}
          data-rec={o.id}
          aria-pressed={value === o.v}
          disabled={disabled}
          onClick={() => onChange(o.v)}
          className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[5px] px-2.5 py-1 text-xs transition-all duration-apple-fast ${value === o.v ? "bg-white/[0.16] text-white shadow-apple-dark-xs" : "text-white/60 hover:text-white"}`}
        >
          {o.label}
          {o.sub && <span className={value === o.v ? "text-white/55" : "text-white/35"}>{o.sub}</span>}
        </button>
      ))}
    </div>
  );
}

/** 开关。 */
export function Switch({ on, onChange, disabled, label, id }: Toggle & { label: string }) {
  return (
    <button
      data-rec={id}
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative h-[18px] w-8 shrink-0 rounded-full transition-colors duration-apple disabled:opacity-40 ${on ? "bg-[var(--cf-accent)]" : "bg-white/20"}`}
    >
      <span
        className={`absolute top-[2px] size-[14px] rounded-full bg-white shadow transition-all duration-apple ${on ? "left-[16px]" : "left-[2px]"}`}
      />
    </button>
  );
}

/** 细轨道滑块。 */
export function Slider({
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  label,
  className = "",
  id,
}: Base & {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  label: string;
}) {
  return (
    <input
      data-rec={id}
      type="range"
      aria-label={label}
      className={`pf-range ${className}`}
      min={min}
      max={max}
      step={step}
      value={value}
      style={{ "--pf": ((value - min) / (max - min)) * 100 + "%" } as React.CSSProperties}
      onChange={(e) => onChange(+e.target.value)}
    />
  );
}

/** 横向音量电平条。 */
export function Meter({ level, className = "" }: Base & { level: number }) {
  return (
    <div className={`h-1 overflow-hidden rounded-full bg-white/10 ${className}`}>
      <div
        className="h-full rounded-full bg-gradient-to-r from-[#30d158] from-60% to-[#ffd60a] transition-[width] duration-100"
        style={{ width: level * 100 + "%" }}
      />
    </div>
  );
}

/** 图标下方的三格迷你电平。 */
export function MiniBars({ level, on }: { level: number; on: boolean }) {
  return (
    <span className="flex h-3 items-end gap-[2px]">
      {[0.35, 0.7, 1].map((k, i) => (
        <span
          key={i}
          className="w-[3px] rounded-full transition-all duration-100"
          style={{
            height: on ? 3 + Math.min(1, level / k) * 9 : 3,
            background: on && level > k * 0.5 ? GREEN : "rgba(255,255,255,.25)",
          }}
        />
      ))}
    </span>
  );
}

/** 弹层跟随触发按钮并限制在当前录制屏幕内。 */
export function Pop({
  open,
  onClose,
  up,
  align = "left",
  className = "",
  children,
}: Base & {
  open: boolean;
  onClose: () => void;
  up?: boolean;
  align?: "right" | "center" | "left";
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    /** 同时适配上下空间，避免展开后挡住自己的触发按钮。 */
    function place() {
      if (!el) return;
      const r = el.parentElement!.getBoundingClientRect();
      const above = r.top - 16,
        below = innerHeight - r.bottom - 16;
      const top = up ? above >= el.scrollHeight || above >= below : below < el.scrollHeight && above > below;
      el.style.top = top ? "auto" : "calc(100% + 8px)";
      el.style.bottom = top ? "calc(100% + 8px)" : "auto";
      el.style.maxHeight = Math.max(90, top ? above : below) + "px";
      const x =
        align === "right"
          ? r.right - el.offsetWidth
          : align === "center"
            ? (r.left + r.right - el.offsetWidth) / 2
            : r.left;
      el.style.left = Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8)) - r.left + "px";
    }
    /** 点击触发按钮由按钮本身切换，避免先关后开。 */
    function outside(e: PointerEvent) {
      if (!el?.parentElement?.contains(e.target as Node)) onClose();
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", place);
    };
  }, [open, up, align]);
  if (!open) return null;
  return (
    <div
      ref={ref}
      className={`pf-in absolute z-40 max-w-[calc(100vw-16px)] overflow-auto whitespace-normal rounded-apple-lg p-3 text-[13px] ${PANEL} ${className}`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}

/** 弹窗里的小标题。 */
export const Label = ({ children, right }: Base & { right?: React.ReactNode }) => (
  <div className="mb-1.5 mt-3 flex items-center justify-between text-[11px] font-apple-medium uppercase tracking-wide text-white/45 first:mt-0">
    <span>{children}</span>
    {right}
  </div>
);

/** 带开关的设置行。 */
export function Row({
  icon: Icon,
  title,
  desc,
  on,
  onChange,
  disabled,
  children,
  id,
}: Base & Partial<Toggle> & { icon?: React.ElementType; title: string; desc?: string }) {
  return (
    <div className={`flex items-start gap-2.5 py-1.5 ${disabled ? "opacity-45" : ""}`}>
      {Icon && <Icon size={16} className="mt-0.5 shrink-0 text-white/60" />}
      <div className="min-w-0 flex-1">
        <div className="text-[13px] leading-5 text-white/90">{title}</div>
        {desc && <div className="text-[11px] leading-4 text-white/45">{desc}</div>}
        {children}
      </div>
      {onChange && <Switch id={id} on={!!on} onChange={onChange} disabled={disabled} label={title} />}
    </div>
  );
}

/** 两个确认按钮的小卡片，替代系统 confirm。 */
export function Confirm({
  text,
  ok,
  danger = true,
  onOk,
  onCancel,
}: {
  text: string;
  ok: string;
  danger?: boolean;
  onOk: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("capture");
  return (
    <div role="alertdialog" data-cf-focus-quiet="true" aria-label={text} className="w-60">
      <div className="mb-3 text-[13px] leading-5 text-white/90">{text}</div>
      <div className="flex justify-end gap-2">
        <button
          data-rec="cancel-confirm"
          autoFocus
          onClick={onCancel}
          className="rounded-apple-sm px-3 py-1 text-xs text-white/80 hover:bg-white/10"
        >
          {t("cancel")}
        </button>
        <button
          data-rec="confirm"
          onClick={onOk}
          className={`rounded-apple-sm px-3 py-1 text-xs text-white ${danger ? "bg-[#ff453a] hover:bg-[#ff5a50]" : "bg-[var(--cf-accent)]"}`}
        >
          {ok}
        </button>
      </div>
    </div>
  );
}
