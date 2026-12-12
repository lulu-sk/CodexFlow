// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ExternalLink, Play, Plus, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import "./terminal-actions.css";

/** Windows 管理员权限与 WSL 用户身份相互独立。 */
export function canElevate(shell: string) {
  return /^win/i.test(navigator.platform) && shell !== "WSL" && shell !== "wsl";
}

/** 权限标识独立于可编辑的标签名。 */
export function AdminMark({ terminal }: { terminal?: boolean }) {
  const { t } = useTranslation();
  const label = t(terminal === undefined ? "terminal:admin" : terminal ? "terminal:adminTerminal" : "terminal:adminAgent");
  return <span role="img" title={label} aria-label={label}
    className="inline-flex shrink-0 items-center self-center text-[color-mix(in_srgb,var(--cf-accent)_50%,var(--cf-text-primary))]">
    <ShieldCheck size={terminal === undefined ? 13 : 16} strokeWidth={1.8}/>
  </span>;
}

type PairProps = {
  children: React.ReactNode;
  label: string;
  shortLabel?: string;
  env?: string;
  disabled?: boolean;
  allowAdmin: boolean;
  run: (admin: boolean) => void;
};

/** 左侧始终走普通启动，右侧仅对同一行动作请求一次授权。 */
export function ActionPair({ children, label, shortLabel, env, disabled, allowAdmin, run }: PairProps) {
  const { t } = useTranslation();
  const title = t("terminal:asAdmin", { action: label });
  return <div className="cf-action-pair" role="group" aria-label={label}>
    <button disabled={disabled} aria-label={label} title={label} onClick={() => run(false)}>
      {children}<span>{shortLabel || label}</span>{env && <small>{env}</small>}
    </button>
    {allowAdmin && <button disabled={disabled} aria-label={title} title={title} onClick={() => run(true)}>
      <ShieldCheck size={15} strokeWidth={1.8}/>{t("terminal:admin")}
    </button>}
  </div>;
}

type ResumeProps = { env: string; resume: (external: boolean, admin: boolean) => void };

/** 历史右键和详情菜单使用同一组操作。 */
export function ResumeActions({ env, resume }: ResumeProps) {
  const { t } = useTranslation();
  return <>
    <ActionPair label={t("history:continueConversation")} allowAdmin={canElevate(env)} run={admin => resume(false, admin)}>
      <Play size={16}/>
    </ActionPair>
    <ActionPair label={t("history:continueExternalWith", { env })} shortLabel={t("history:continueExternalShort")}
      env={env} allowAdmin={canElevate(env)} run={admin => resume(true, admin)}>
      <ExternalLink size={16}/>
    </ActionPair>
  </>;
}

/** 只在弹层打开期间接管方向键，避免终端输入抢焦点。 */
function MenuNavigation({ children, trigger }: { children: React.ReactNode; trigger: React.RefObject<HTMLButtonElement> }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    /** 左右选择权限，上下切换操作。 */
    function navigate(event: KeyboardEvent) {
      const buttons = Array.from(panel.current!.querySelectorAll("button"));
      const current = buttons.findIndex(button => button === document.activeElement);
      const columns = buttons.length === 4 ? 2 : 1;
      if (event.key === "Escape") {
        trigger.current?.click();
        trigger.current?.focus();
      } else if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) {
        const row = current < 0 ? 0 : current - current % columns;
        const next = event.key === "ArrowLeft" ? row : event.key === "ArrowRight" ? row + columns - 1
          : current < 0 ? event.key === "ArrowDown" ? 0 : buttons.length - columns : (current + columns) % buttons.length;
        buttons[next]?.focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener("keydown", navigate, true);
    return () => window.removeEventListener("keydown", navigate, true);
  }, [trigger]);
  return <div ref={panel} className="whitespace-nowrap">{children}</div>;
}

type MenuProps = (ResumeProps & { split: boolean }) | {
  empty: boolean;
  terminalOnly: boolean;
  shell: string;
  open: (admin: boolean) => void;
};

/** 主按钮保留普通操作，窄栏仅折叠文字。 */
export function TerminalMenu(props: MenuProps) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const history = "resume" in props;
  const more = history || canElevate(props.shell);
  const label = t(history ? "history:continueConversation" : props.terminalOnly ? "terminal:newTerminal" : "terminal:newConsole");
  const title = t(history ? "history:resumeOptions" : "terminal:newOptions");
  const variant = history ? "secondary" : "default";
  const height = history ? (props.split ? 28 : 36) : 25;
  return <div className="flex shrink-0 items-center gap-px">
    <Button variant={variant} size="sm" aria-label={label} title={label}
      onClick={() => history ? props.resume(false, false) : props.open(false)}
      style={{ height, width: history || props.empty ? "auto" : 27, gap: 4,
        borderRadius: !more ? 14 : history ? "10px 0 0 10px" : "14px 0 0 14px",
        padding: history && props.split ? "0 7px" : history || props.empty ? "0 10px" : 0 }}>
      {history ? <Play size={15}/> : <Plus size={16}/>}
      {history ? <span className="cf-resume-word">{label}</span> : props.empty && label}
    </Button>
    {more && <DropdownMenu>
      <DropdownMenuTrigger>
        <Button ref={trigger} variant={variant} size="icon" title={title} aria-label={title}
          style={{ height, width: history ? 27 : 24, borderRadius: history ? "0 10px 10px 0" : "0 14px 14px 0", padding: 0 }}>
          <ChevronDown size={15}/>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={history ? "end" : "start"}>
        <MenuNavigation trigger={trigger}>
          <DropdownMenuItem style={{ padding: 0, background: "transparent", display: "block" }}>
            {history ? <ResumeActions {...props}/> :
              <button className="flex w-full items-center gap-2 rounded-apple-sm px-3 py-2 hover:bg-[var(--cf-surface-hover)]" onClick={() => props.open(true)}>
                <ShieldCheck size={16} strokeWidth={1.8}/>{t("terminal:asAdmin", { action: label })}
              </button>}
          </DropdownMenuItem>
        </MenuNavigation>
      </DropdownMenuContent>
    </DropdownMenu>}
  </div>;
}
