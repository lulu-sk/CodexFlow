// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, Check, ChevronRight, Copy, ExternalLink, GitBranch, Globe, Hexagon, KeyRound, Plus, RotateCw, ShieldCheck, TerminalSquare, X } from "lucide-react";
import { Button, FlatButtonContext } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { copyTextCrossPlatform } from "@/lib/clipboard";
import { INSTALL_NAMES, installBlocker, type EngineId, type InstallStep } from "../../../../electron/providers/installPlan";
import { getBuiltInProviders } from "@/lib/providers/builtins";
import { resolveProvider } from "@/lib/providers/resolve";
import type { ThemeMode } from "@/lib/theme";
import type { ProviderEnv, ProviderItem } from "@/types/host";
import { jobProgress, useEngineInstall, type Installer, type InstallOptions } from "./use-engine-install";

const card = "max-h-[inherit] overflow-y-auto rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] backdrop-blur-apple-lg text-sm text-[var(--cf-text-primary)] shadow-apple-xl dark:shadow-apple-dark-xl";
const textBtn = "inline-flex items-center gap-1 rounded-md text-xs text-[var(--cf-text-secondary)] transition-colors hover:text-[var(--cf-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)]";

/** 环形进度，套在图标外圈。 */
export function Ring({ value, size }: { value: number; size: number }) {
  const r = size / 2 - 1.5, c = 2 * Math.PI * r;
  return (
    <svg className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 -rotate-90" width={size} height={size} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--cf-border-strong)" strokeWidth="1.5" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--cf-accent)" strokeWidth="1.5" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - value / 100)} style={{ transition: "stroke-dashoffset 160ms linear" }} />
    </svg>
  );
}

/** 浮层定位：贴在锚点下方，左对齐并限制在窗口内；Esc 或点外部关闭。 */
function Floating({ anchor, width, onClose, label, children }: { anchor: () => HTMLElement | undefined; width: number; onClose: () => void; label: string; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    /** 按锚点当前位置重新计算。 */
    const place = () => {
      const rect = anchor()?.getBoundingClientRect();
      if (!rect) return;
      const next = { top: Math.floor(Math.min(rect.bottom + 8, Math.max(12, window.innerHeight - 160))), left: Math.round(Math.max(12, Math.min(rect.left - 6, window.innerWidth - width - 12))) };
      setPos((prev) => prev?.top === next.top && prev.left === next.left ? prev : next);
    };
    place();
    const raf = requestAnimationFrame(place);
    window.addEventListener("resize", place);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", place); };
  });
  useEffect(() => { const raf = requestAnimationFrame(() => setShown(true)); return () => cancelAnimationFrame(raf); }, []);
  useEffect(() => {
    /** 按 Escape 关闭后将焦点还给触发按钮。 */
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
      const trigger = anchor();
      (trigger?.querySelector("button") ?? trigger)?.focus({ preventScroll: true });
    };
    /** 点击浮层以外关闭，触发按钮自行处理切换。 */
    const down = (e: MouseEvent) => {
      const target = e.target as Node;
      if (box.current?.contains(target) || anchor()?.contains(target)) return;
      onClose();
    };
    window.addEventListener("keydown", key);
    document.addEventListener("mousedown", down);
    return () => { window.removeEventListener("keydown", key); document.removeEventListener("mousedown", down); };
  }, [onClose, anchor]);
  if (!pos) return null;
  return createPortal(
    <div ref={box} role="dialog" aria-label={label} data-cf-install data-cf-focus-quiet="true" style={{ top: pos.top, left: pos.left, width, maxWidth: "calc(100vw - 24px)", maxHeight: "calc(100vh - " + (pos.top + 12) + "px)" }}
      className={cn("fixed z-[70] origin-top transition-[opacity,transform] duration-apple ease-apple motion-reduce:transition-none",
        shown ? "translate-y-0 scale-100 opacity-100" : "-translate-y-1 scale-[0.985] opacity-0")}>
      <FlatButtonContext.Provider value={true}>{children}</FlatButtonContext.Provider>
    </div>,
    document.body,
  );
}

const ITEM_ICON: Record<string, React.ComponentType<{ className?: string }>> = { pwsh: TerminalSquare, git: GitBranch, node: Hexagon };

type Step = InstallStep & {
  name: string; detail: string; note: string; progress: number; icon: string;
  state: "present" | "running" | "pending" | "done" | "off" | "failed";
};

/** 清单里每一项左侧的标记：安装前显示项目图标，开始后换成状态。 */
function StepMark({ st, idle }: { st: Step; idle: boolean }) {
  const base = "relative mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded-full";
  if (idle && st.state !== "present") {
    const Icon = ITEM_ICON[st.id];
    return <span className={cn(base, st.state === "off" && "opacity-40 grayscale")}>{Icon ? <Icon className="h-4 w-4 text-[var(--cf-text-secondary)]" /> : <img src={st.icon} alt="" className="h-4 w-4" />}</span>;
  }
  if (st.state === "done") return <span className={cn(base, "cf-install-pop bg-[var(--cf-green)] text-white")}><Check className="h-2.5 w-2.5" strokeWidth={3.5} /></span>;
  if (st.state === "present") return <span className={cn(base, "text-[var(--cf-green)]")}><Check className="h-3.5 w-3.5" strokeWidth={2.5} /></span>;
  if (st.state === "failed") return <span className={cn(base, "bg-[var(--cf-red)] text-white")}><span className="text-[10px] font-bold leading-none">!</span></span>;
  if (st.state === "running") return <span className={base}><Ring value={st.progress} size={16} /></span>;
  return <span className={cn(base, "border-[1.5px]", st.state === "off" ? "border-dashed border-[var(--cf-border-strong)]" : "border-[var(--cf-border-strong)]")} />;
}

/** 小号开关，和应用设置页的开关同一种手感。 */
function MiniSwitch({ on, onToggle, label }: { on: boolean; onToggle: () => void; label: string }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} onClick={onToggle}
      className={cn("relative mt-0.5 inline-flex h-[18px] w-[30px] shrink-0 rounded-full transition-colors duration-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)]",
        on ? "bg-[var(--cf-accent)]" : "bg-[var(--cf-border-strong)]")}>
      <span className={cn("absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow-apple-sm transition-transform duration-apple ease-apple", on ? "translate-x-[14px]" : "translate-x-[2px]")} />
    </button>
  );
}

/** 清单的一行：名称、说明或进度，以及右侧的状态。 */
function StepRow({ st, idle, first, toggle }: { st: Step; idle: boolean; first: boolean; toggle: () => void }) {
  const { t } = useTranslation("install");
  const muted = st.state === "off" || st.state === "present";
  return (
    <li className={cn("flex items-start gap-2.5 px-3 py-2.5", !first && "border-t border-[var(--cf-border)]")}>
      <StepMark st={st} idle={idle} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className={cn("truncate text-[13px] font-apple-medium", muted ? "text-[var(--cf-text-secondary)]" : "text-[var(--cf-text-primary)]")}>{st.name}</span>
          {st.optional && idle && st.state !== "present" && <span className="shrink-0 rounded-full bg-[var(--cf-accent-light)] px-1.5 text-[10px] leading-4 text-[var(--cf-accent)]">{t("recommended")}</span>}
        </div>
        {st.state === "running" ? (
          <div className="mt-1.5 flex items-center gap-2">
            <div role="progressbar" aria-label={st.name} aria-valuenow={st.progress} className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--cf-surface-hover)]">
              <div className="h-full rounded-full bg-[var(--cf-accent)] transition-[width] duration-150" style={{ width: `${st.progress}%` }} />
            </div>
            <span className="shrink-0 whitespace-nowrap text-right text-[11px] tabular-nums text-[var(--cf-text-muted)]">{st.note} {st.progress}%</span>
          </div>
        ) : st.state === "failed" ? (
          <div className="mt-0.5 break-words text-xs text-[var(--cf-red)]">{st.note}</div>
        ) : (st.state !== "present" && st.state !== "done") || idle ? (
          <div className={cn("mt-0.5 text-xs leading-[18px]", st.state === "off" ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-text-secondary)]")}>{st.detail}</div>
        ) : null}
      </div>
      {st.state === "present" && <span className="mt-0.5 shrink-0 text-[11px] tabular-nums text-[var(--cf-text-muted)]">{st.note}</span>}
      {st.state === "done" && <span className="shrink-0 text-xs text-[var(--cf-green)]">{t("completed")}</span>}
      {st.optional && idle && !st.present && <MiniSwitch on={st.state !== "off"} onToggle={toggle} label={t("install", { name: st.name })} />}
    </li>
  );
}

const vendor = { codex: "OpenAI", claude: "Anthropic", gemini: "Google", antigravity: "Google", grok: "xAI" };
type Props = { s: Installer; icon: (id: EngineId) => string; select: (id: EngineId) => void };

/** 分离窗口没有引擎顶栏，只托管账号页的安装清单和后台进度。 */
export function DetachedAccountInstaller({ providers, envs, themeMode, gate, proxy }: Pick<InstallOptions, "gate" | "proxy"> & {
  providers: ProviderItem[]; envs: Record<string, ProviderEnv>; themeMode: ThemeMode;
}) {
  const builtIns = React.useMemo(() => getBuiltInProviders().map(({ id }) =>
    resolveProvider(providers.find(item => item.id === id) ?? { id }, { themeMode })), [providers, themeMode]);
  const s = useEngineInstall(builtIns, envs, { gate, proxy });
  if (!s.card?.account) return null;
  return <InstallCard key={s.card.id} s={s} icon={id => builtIns.find(item => item.id === id)?.iconSrc || ""} select={s.pick} />;
}

/** 只展示注册过的名称，选发行版和真正启动检测是两个独立操作。 */
function WslTarget({ s, distro, checked }: { s: Installer; distro: string | null; checked: boolean }) {
  const { t } = useTranslation("install");
  const single = distro && s.distros.length === 1;
  const missing = !distro && s.configuredDistro;
  return (
    <div className="flex items-start gap-2.5 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] px-3 py-2.5">
      <TerminalSquare className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cf-accent)]" />
      <div className="min-w-0 flex-1 space-y-1 text-xs leading-[18px]">
        {s.checking && !distro ? t("checking") : s.distroListFailed ? t("errors.probe") : <>
          {missing && <p className="break-words">{t("distroMissing", { name: missing })}</p>}
          {single ? <div className="break-words text-[13px] font-apple-medium">{distro}</div> : s.distros.length ? (
            <select value={distro ?? ""} aria-label={t("settings:wslDistro")} disabled={s.checking} onChange={event => s.target(event.target.value)}
              className="h-7 w-full rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] px-1.5 text-xs">
              <option value="" disabled>{t("chooseDistro")}</option>
              {s.distros.map(name => <option key={name}>{name}</option>)}
            </select>
          ) : !missing && <div className="font-apple-medium">{t("noWsl")}</div>}
          {!checked && <p className="text-[var(--cf-text-secondary)]">{t(!s.distros.length ? "setupWsl" : s.checking ? "checking" : "beforeCheck")}</p>}
        </>}
      </div>
    </div>
  );
}

/** 根据同一份真实清单渲染待安装、执行中、失败及就绪状态。 */
export function InstallCard({ s, icon, select }: Props) {
  const { t, i18n } = useTranslation("install");
  const origin = s.card!;
  const { id, anchor, distro, done, account } = origin;
  const name = INSTALL_NAMES[id];
  const job = s.cardJob;
  const status = done ? "done" : job?.error ? "failed" : job ? "running" : "idle";
  const idle = status === "idle";
  const progress = job ? jobProgress(job) : 0;
  const active = job?.progress ? Math.max(0, job.items.indexOf(job.progress.item)) : 0;
  const wsl = distro !== "";
  const result = distro === null ? undefined : s.checks[distro];
  const inventory = result?.ok ? result.inventory : job?.inventory;
  const existing = inventory?.versions[id];
  const alternate = !account && wsl && s.host?.versions[id] ? s.host : undefined;
  const [showLog, setShowLog] = useState(false);
  const [copied, setCopied] = useState<boolean>();
  const [geminiAnyway, setGeminiAnyway] = useState(false);
  const steer = !account && idle && id === "gemini" && !geminiAnyway && !existing;
  const primary = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (account) return;
    const frame = requestAnimationFrame(() => primary.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [status, steer, account]);
  useEffect(() => {
    setCopied(undefined);
  }, [distro]);
  useEffect(() => {
    if (copied === undefined) return;
    const timer = setTimeout(() => setCopied(undefined), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const error = job?.error || (result && !result.ok ? result.error : !existing && inventory && installBlocker(id, inventory));
  const refreshList = !account && wsl && idle && (distro === null || error === "invalid");
  const help = wsl && idle && (!s.distros.length || !!error);
  const needsCheck = wsl && idle && !result && !help;
  const log = job?.progress?.log || "";
  const failedHost = /(?:ENOTFOUND|ECONNREFUSED|Could not resolve host:|Failed to connect to)\s+([\w.-]+)/i.exec(log)?.[1];
  // 失败时保留本次清单，避免复检后已装好的 PowerShell 行突然消失。
  const steps: Step[] = (inventory ? s.stepsFor(id, job?.inventory ?? inventory) : []).map(step => {
    const current = job?.progress;
    const index = job?.items.indexOf(step.id) ?? -1;
    const off = job ? index < 0 : step.off;
    const noWinget = step.optional && !inventory?.winget;
    const state = step.present ? "present" : off ? "off" : !job ? "pending" : index < active ? "done"
      : index !== active ? "pending" : job.error ? "failed" : current?.progress === 100 ? "done" : "running";
    const detailKey = step.id === "node" && inventory?.platform !== "windows" ? "nvm"
      : step.id === "codex" && distro ? "wslCodex" : step.id;
    const detail = off && !step.present ? t(noWinget ? "noWinget" : "skip") : t(`detail.${detailKey}`);
    const note = state === "failed" ? failedHost ? t("unreachable", { host: failedHost }) : t(`errors.${error}`)
      : state === "present" ? t("present", { version: step.present === "yes" ? "" : step.present })
      : !current ? t("checking") : current.verifying ? t("verifying") : step.elevation ? t("authorize") : t("working");
    return { ...step, optional: step.optional && !noWinget, name: INSTALL_NAMES[step.id], detail, state, note, progress: current?.progress || 0, icon: icon(id) };
  });
  const todo = steps.filter(step => !["done", "off", "present"].includes(step.state));
  const targetLabel = distro ? "WSL · " + distro : inventory?.platform === "native" ? t("local") : origin.pwsh ? "PowerShell 7" : "Windows";
  const sub = {
    idle: account ? t("missing") + " · " + targetLabel : anchor && !steer ? t("before") : vendor[id] + " · " + t(`description.${id}`),
    running: t("running", { progress }), failed: t("failed"), done: t("installed", { target: targetLabel }),
  }[status];
  const position = job && job.items.length > 1 && t("step", { current: active + 1, total: job.items.length });
  /** 手动执行的命令与当前勾选完全相同。 */
  const copy = async () => setCopied(await copyTextCrossPlatform(todo.map(step => step.command).join("\n")));
  /** 转到应用已有的网络设置，保留后台任务。 */
  function proxy() { s.close(); (account?.openProxy ?? s.options!.openProxy)(); }
  /** 复用仓库中英文环境准备教程，不在应用中更改系统配置。 */
  function guide() {
    const lang = i18n.language.startsWith("zh") ? "zh-CN" : "en";
    void window.host.utils.openExternalUrl("https://github.com/lulu-sk/CodexFlow/blob/master/docs/setup-wsl-codex." + lang + ".md");
  }
  /** 继续用户的原操作，使用原有的项目和权限选择。 */
  function newAgent() { s.close(); s.options!.newAgent(id, origin.admin); }

  const content = (
      <div className={account ? "settings-group text-sm" : card}>
        <div className="relative flex items-start gap-3 px-4 pb-3.5 pt-4">
          <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] shadow-apple-xs dark:shadow-apple-dark-xs">
            <img src={icon(id)} alt="" className="h-5 w-5" />
            {done && <span className="cf-install-pop absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--cf-green)] text-white ring-2 ring-[var(--cf-surface-solid)]"><Check className="h-2.5 w-2.5" strokeWidth={3.5} /></span>}
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <div className="text-[15px] font-apple-semibold leading-5">{done ? t("ready", { name }) : name}</div>
            <div className={cn("mt-0.5 text-xs", status === "failed" ? "text-[var(--cf-red)]" : "text-[var(--cf-text-secondary)]")} aria-live="polite">
              {position && <span className="mr-2 tabular-nums">{position}</span>}{sub}
            </div>
          </div>
          {!account && <button className="-mr-1 -mt-1 flex h-6 w-6 items-center justify-center rounded-md text-[var(--cf-text-muted)] transition-colors hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-text-primary)]" onClick={s.close} aria-label={t("common:close")}>
            <X className="h-3.5 w-3.5" />
          </button>}
          {status === "running" && (
            <div role="progressbar" aria-label={t("install", { name })} aria-valuenow={progress} className="absolute inset-x-0 bottom-0 h-[3px] bg-[var(--cf-border)]">
              <div className="h-full bg-[var(--cf-accent)] transition-[width] duration-200" style={{ width: `${progress}%` }} />
            </div>
          )}
        </div>

        {status !== "done" && <div className="space-y-3 border-t border-[var(--cf-border)] px-4 pb-4 pt-3">
          {idle && alternate && !existing && (
            <div className="flex items-center gap-2.5 rounded-apple bg-[var(--cf-accent-light)] px-3 py-2.5">
              <TerminalSquare className="h-4 w-4 shrink-0 text-[var(--cf-accent)]" />
              <div className="min-w-0 flex-1 text-xs leading-[18px]">
                <div className="font-apple-medium text-[var(--cf-text-primary)]">{t("found", { name, target: "Windows" })}</div>
                <div className="text-[var(--cf-text-secondary)]">{t("reuse")}</div>
              </div>
              <Button size="xs" className="h-7 shrink-0 px-2.5" onClick={() => s.finish(origin, alternate)}>{t("use", { target: "Windows" })}</Button>
            </div>
          )}
          {steer && <>
            <button onClick={() => select("antigravity")}
              className="group flex w-full items-center gap-3 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] px-3 py-3 text-left shadow-apple-xs transition-colors hover:border-[var(--cf-border-strong)] dark:shadow-apple-dark-xs">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-surface-muted)]">
                <img src={icon("antigravity")} alt="" className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[13px] font-apple-medium text-[var(--cf-text-primary)]">
                  {t("switchAgy")}<span className="rounded-full bg-[var(--cf-accent-light)] px-1.5 text-[10px] leading-4 text-[var(--cf-accent)]">{t("recommended")}</span>
                </span>
                <span className="mt-0.5 block text-xs leading-[18px] text-[var(--cf-text-secondary)]">{t("whyAgy")}</span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--cf-text-muted)] transition-transform duration-apple group-hover:translate-x-0.5" />
            </button>
            <p className="px-0.5 text-[11px] leading-4 text-[var(--cf-text-muted)]">{t("whyGemini")}</p>
          </>}

          {idle && !account && !steer && (s.host?.platform === "windows" || wsl) && (
            <div className="flex items-center justify-between">
              <span className="text-xs text-[var(--cf-text-secondary)]">{t("target")}</span>
              <div className="grid grid-cols-2 rounded-[8px] bg-[var(--cf-surface-hover)] p-0.5 text-xs" role="radiogroup" aria-label={t("target")}>
                {(["win", "wsl"] as const).map((key) => {
                  const on = key === "wsl" ? wsl : !wsl;
                  return (
                    <button key={key} role="radio" aria-checked={on} disabled={s.checking}
                      onClick={() => !on && s.target(key === "wsl" ? null : "")}
                      className={cn("h-6 disabled:opacity-40 rounded-[6px] px-3 transition-all duration-apple", on ? "bg-[var(--cf-surface-solid)] font-apple-medium text-[var(--cf-text-primary)] shadow-apple-xs dark:shadow-apple-dark-xs" : "text-[var(--cf-text-secondary)] hover:text-[var(--cf-text-primary)]")}>
                      {key === "wsl" ? "WSL" : "Windows"}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {idle && !account && !steer && wsl && <WslTarget s={s} distro={distro} checked={!!result} />}
          {!steer && existing && <p className="text-xs text-[var(--cf-text-secondary)]">{t("found", { name, target: targetLabel })}</p>}
          {!steer && !help && !existing && steps.length > 0 && <ul className="overflow-hidden rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] shadow-apple-xs dark:shadow-apple-dark-xs">
            {steps.map((st, i) => <StepRow key={st.id} st={st} idle={idle} first={i === 0} toggle={() => s.toggle(st.id)} />)}
          </ul>}
          {!steer && idle && error && <p role="alert" className="text-xs text-[var(--cf-red)]">{t("errors." + error)}</p>}
          {!steer && idle && id === "gemini" && inventory?.build && inventory.build < 26100 && (
            <p className="text-xs text-[var(--cf-text-secondary)]">{t("windowsHint")}</p>
          )}
          {!steer && idle && !wsl && !result && <span className="text-xs text-[var(--cf-text-secondary)]">{t("checking")}</span>}
          {idle && !steer && !help && inventory && !existing && (
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-4 text-[var(--cf-text-muted)]">
              <ShieldCheck className="h-3 w-3" />
              <span>{t("official")}</span><span>·</span>
              <span>{t(todo.some(step => step.elevation) ? "permission" : "userOnly")}</span><span>·</span>
              <button onClick={proxy} className="underline-offset-2 hover:text-[var(--cf-text-secondary)] hover:underline">{t("proxy." + s.proxy)}</button>
            </div>
          )}

          {status === "failed" && (
            <div role="alert" className="flex gap-2 rounded-apple border border-[color-mix(in_srgb,var(--cf-red)_28%,transparent)] bg-[var(--cf-red-light)] px-3 py-2.5 text-xs leading-[18px]">
              <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0 text-[var(--cf-red)]" />
              <div className="text-[var(--cf-text-primary)]">
                {result && !result.ok ? t("errors." + result.error) : wsl ? <>{t("wslFailed")} <button onClick={guide} className="font-apple-medium text-[var(--cf-accent)] hover:underline">{t("guide")}</button></> :
                  <>{t("checkNetwork")}<button onClick={proxy} className="mx-0.5 font-apple-medium text-[var(--cf-accent)] hover:underline">{t("proxySettings")}</button>{t("retryHint")}</>}
              </div>
            </div>
          )}

          {(status === "running" || status === "failed") && (
            <div>
              <button className={textBtn} onClick={() => setShowLog(!showLog)} aria-expanded={showLog}>
                <ChevronRight className={cn("h-3 w-3 transition-transform duration-apple", showLog && "rotate-90")} />{t("log")}
              </button>
              {showLog && <pre className="mt-1.5 max-h-28 whitespace-pre-wrap break-all overflow-auto rounded-apple bg-black/[0.04] px-2.5 py-2 font-mono text-[11px] leading-[17px] text-[var(--cf-text-secondary)] dark:bg-white/[0.04]">{log || t("checking")}</pre>}
            </div>
          )}
        </div>}

        {status === "done" && (
          <div className="space-y-2 border-t border-[var(--cf-border)] px-4 pb-4 pt-3">
            <div className="flex gap-2.5 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] px-3 py-2.5 shadow-apple-xs dark:shadow-apple-dark-xs">
              <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--cf-accent)]" />
              <div className="text-xs leading-[18px]">
                <div className="text-[var(--cf-text-primary)]">{t("login." + id)}</div>
                {id !== "antigravity" && <div className="text-[var(--cf-text-muted)]">{t("plan." + id)}</div>}
              </div>
            </div>
            <button onClick={() => void window.host.utils.openExternalUrl("https://github.com/farion1231/cc-switch")} className="flex w-full items-center gap-2.5 rounded-apple px-3 py-2 text-left text-xs leading-[18px] text-[var(--cf-text-secondary)] transition-colors hover:bg-[var(--cf-surface-hover)]">
              <KeyRound className="h-3.5 w-3.5 shrink-0" />
              <span className="flex-1">{t("ccSwitch")}</span>
              <ExternalLink className="h-3 w-3 shrink-0 text-[var(--cf-text-muted)]" />
            </button>
            {origin.pwsh && <div className="px-3 text-[11px] text-[var(--cf-text-muted)]">{t("switched")}</div>}
          </div>
        )}

        <div className="flex items-center justify-between flex-wrap gap-2 px-4 pb-4">
          <div className="flex items-center gap-3">
            {steer && <button className={textBtn} onClick={() => setGeminiAnyway(true)}>{t("anyway")}</button>}
            {((idle && !steer) || job?.error) && (refreshList ? (
              <button className={textBtn} disabled={s.checking} onClick={() => s.target(null)}><RotateCw className="h-3 w-3" />{t("refreshDistros")}</button>
            ) : needsCheck ? (
              <button className={textBtn} onClick={guide}>{t("guide")}<ExternalLink className="h-3 w-3" /></button>
            ) : <button className={textBtn} disabled={s.checking} onClick={s.recheck}><RotateCw className={cn("h-3 w-3", s.checking && "animate-spin")} />{t("recheck")}</button>)}
            {((idle && !steer && !help) || job?.error) && todo.length > 0 && <button className={textBtn} onClick={copy}>{copied ? <Check className="h-3 w-3 text-[var(--cf-green)]" /> : <Copy className="h-3 w-3" />}{t(copied === undefined ? "copy" : copied ? "copied" : "copyFailed")}</button>}
            {status === "running" && <span className="text-xs text-[var(--cf-text-muted)]">{t("background")}</span>}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {steer && <Button ref={primary} size="sm" className="h-8 px-4" onClick={() => select("antigravity")}>{t("installAgy")}</Button>}
            {!steer && help && !s.checking && <Button ref={primary} size="sm" className="h-8 gap-1.5 px-4" onClick={guide}>{t("guide")}<ExternalLink className="h-3.5 w-3.5" /></Button>}
            {!steer && needsCheck && <Button ref={primary} size="sm" className="h-8 px-4" disabled={!distro || s.checking} onClick={s.recheck}>{t(s.checking ? "checking" : "checkWsl")}</Button>}
            {!steer && !help && (idle || job?.error) && inventory && (
              <Button ref={primary} size="sm" className="h-8 gap-1.5 px-4" disabled={s.checking || (!existing && (s.busy || !!installBlocker(id, inventory)))}
                onClick={() => existing ? s.finish(origin, inventory) : void s.start(inventory, todo.map(step => step.id))}>
                {job?.error && <RotateCw className="h-3.5 w-3.5" />}
                {existing ? t("use", { target: wsl ? "WSL" : targetLabel }) : t(s.busy ? "busy" : job?.error ? "retry" : "start")}
              </Button>
            )}
            {status === "running" && <Button size="sm" variant="ghost" className="h-8" onClick={s.cancel}>{t("common:cancel")}</Button>}
            {status === "done" && <>
              <Button size="sm" variant="ghost" className="h-8" onClick={s.close}>{t("later")}</Button>
              <Button ref={primary} size="sm" className="h-8 gap-1.5 px-4" onClick={newAgent}><Plus className="h-3.5 w-3.5" />{t(origin.admin ? "terminal:adminAgent" : "terminal:newConsole")}</Button>
            </>}
          </div>
        </div>
      </div>
  );
  // 账号页直接嵌入清单，不显示与新建代理相关的目标切换和浮层操作。
  if (account) return createPortal(<div data-cf-install>{content}</div>, account.container);
  return (
    <Floating anchor={() => anchor?.isConnected ? anchor : s.anchors.current.get(id)} width={368} onClose={s.close} label={t("install", { name })}>
      {content}
    </Floating>
  );
}

/** 卡片关着时装完，在顶栏下方给一条轻提示。 */
export function ReadyToast({ s, icon }: Pick<Props, "s" | "icon">) {
  const { t } = useTranslation("install");
  const { id, admin } = s.ready!;
  const title = t("ready", { name: INSTALL_NAMES[id] });
  return (
    <Floating anchor={() => s.anchors.current.get(id)} width={316} onClose={s.dismiss} label={title}>
      <div className={cn(card, "flex items-center gap-3 p-3")}>
        <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-[var(--cf-border)] bg-[var(--cf-surface-solid)]">
          <img src={icon(id)} alt="" className="h-4 w-4" />
          <span className="absolute -bottom-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--cf-green)] text-white ring-2 ring-[var(--cf-surface-solid)]"><Check className="h-2 w-2" strokeWidth={4} /></span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-apple-semibold">{title}</div>
          <div className="truncate text-xs text-[var(--cf-text-secondary)]">{t("firstLogin")}</div>
        </div>
        <Button size="xs" className="h-7 px-2.5" onClick={() => { s.dismiss(); s.options!.newAgent(id, admin); }}>{t(admin ? "terminal:adminAgent" : "terminal:newConsole")}</Button>
      </div>
    </Floating>
  );
}
