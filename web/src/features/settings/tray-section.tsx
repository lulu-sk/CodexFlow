// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { traySettings, type LoginStatus, type TraySettings } from "../../../../electron/trayState";
import { Select, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { SettingsRow, SettingsSelectTrigger } from "./settings-layout";

/** 系统实况与尚未保存的设置分开，避免保存其他选项时自动启用自启。 */
export function TraySection({ current, changes, change, open }: { current?: Partial<TraySettings>; changes: Partial<TraySettings>;
  change: (patch: Partial<TraySettings>) => void; open: boolean }) {
  const { t } = useTranslation("common");
  const [login, setLogin] = useState<{ supported: boolean; status: LoginStatus }>({ supported: false, status: "loginUnknown" });
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (!open) return;
    let generation = 0;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(!!motion?.matches);
    /** 从任务管理器返回设置时重新读取。 */
    async function refresh() {
      const id = ++generation;
      const result = await window.host?.settings?.getLoginStatus?.().catch(() => undefined);
      if (generation === id && result) setLogin(result);
    }
    sync();
    void refresh();
    window.addEventListener("focus", refresh);
    motion?.addEventListener?.("change", sync);
    return () => {
      generation++;
      window.removeEventListener("focus", refresh);
      motion?.removeEventListener?.("change", sync);
    };
  }, [open, current]);
  const value = traySettings({ ...current, ...changes });
  const enabled = changes.launchAtLogin ?? (login.status === "loginOn" || login.status === "loginDisabled" || value.launchAtLogin);
  /** 关闭父项时同步清理不再有效的子选项。 */
  function toggle(key: "trayEnabled" | "trayAnimation" | "shortcutsDisabled" | "launchAtLogin" | "hideOnLogin", checked: boolean) {
    const next = { ...changes, [key]: checked };
    if (key === "hideOnLogin" && !value.launchAtLogin && login.status === "loginOn") next.launchAtLogin = true;
    if (key === "trayEnabled" && !checked && value.closeAction === "hide") next.closeAction = "ask";
    if ((key === "trayEnabled" || key === "launchAtLogin") && !checked) next.hideOnLogin = false;
    change(next);
  }
  /** 沿用设置页的开关行，标题和说明在左，开关在右。 */
  function row(key: Parameters<typeof toggle>[0], label: string, help: string, checked = value[key], disabled = false) {
    return <label className="settings-toggle">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => toggle(key, e.target.checked)} />
      <div>
        <div className="text-sm font-medium">{label}</div>
        <p>{help}</p>
      </div>
    </label>;
  }
  return <section className="settings-group">
    <h3 className="settings-heading">{t("tray.title")}</h3>
    <div className="settings-body">
      {row("trayEnabled", t("tray.enabled"), t("tray.enabledHelp"))}
      {row("trayAnimation", t("tray.animation"), t(reduced ? "tray.motionOff" : "tray.animationHelp"), value.trayAnimation, !value.trayEnabled)}
      <SettingsRow label={t("tray.closeAction")} help={t("tray.closeHelp")}>
        <Select value={value.closeAction} onValueChange={v => change({ ...changes, closeAction: v as TraySettings["closeAction"] })}>
          <SettingsSelectTrigger aria-label={t("tray.closeAction")}><SelectValue/></SettingsSelectTrigger>
          <SelectContent>{(["ask", "hide", "quit"] as const).map(k =>
            <SelectItem key={k} value={k} disabled={k === "hide" && !value.trayEnabled}>{t("tray." + k)}</SelectItem>)}</SelectContent>
        </Select>
      </SettingsRow>
      {row("launchAtLogin", t("tray.launchAtLogin"), login.supported ? t("tray.loginHelp") + " · " + t("tray." + login.status) : t("tray.loginUnsupported"), enabled, !login.supported)}
      {enabled && login.supported && login.status !== "loginOn" && changes.launchAtLogin === undefined &&
        <button type="button" className="text-xs text-[var(--cf-accent)]" onClick={() => toggle("launchAtLogin", true)}>{t("tray.loginRestore")}</button>}
      {row("hideOnLogin", t("tray.hideOnLogin"), t("tray.hideOnLoginHelp"), value.hideOnLogin, !enabled || !value.trayEnabled || !value.launchAtLogin && login.status !== "loginOn")}
      {row("shortcutsDisabled", t("tray.disable"), t("tray.disabled"))}
    </div>
  </section>;
}
