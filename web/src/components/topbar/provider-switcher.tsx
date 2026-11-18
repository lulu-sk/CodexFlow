// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AppSettings, ProviderEnv, ProviderItem } from "@/types/host";
import { getBuiltInProviders } from "@/lib/providers/builtins";
import { resolveProvider } from "@/lib/providers/resolve";
import type { ThemeMode } from "@/lib/theme";
import { CodexUsageHoverCard } from "@/components/topbar/codex-status";
import { ClaudeUsageHoverCard } from "@/components/topbar/claude-status";
import { GeminiUsageHoverCard } from "@/components/topbar/gemini-status";
import { AntigravityUsageHoverCard } from "@/components/topbar/antigravity-status";
import { AntigravityKeyIndicator, AntigravityKeyManagerDialog, AntigravityKeySection } from "@/components/topbar/antigravity-key-switcher";
import { GrokUsageHoverCard } from "@/components/topbar/grok-status";
import { CODEX_AUTH_CHANGED_EVENT } from "@/lib/codex-status";
import { useLatestRequest } from "@/lib/use-latest-request";

type TerminalMode = NonNullable<AppSettings["terminal"]>;

export type ProviderSwitcherProps = {
  activeId: string;
  providers: ProviderItem[];
  onChange: (id: string) => void;
  terminalMode?: TerminalMode;
  distro?: string;
  providerEnvs?: Record<string, ProviderEnv>;
  themeMode?: ThemeMode;
  className?: string;
};

/**
 * 顶部栏引擎切换器：内置引擎与自定义引擎同排展示（自定义无用量面板）。
 */
export const ProviderSwitcher: React.FC<ProviderSwitcherProps> = ({ activeId, providers, onChange, terminalMode, distro, providerEnvs, themeMode, className }) => {
  const { t } = useTranslation(["providers", "common"]);
  const authProvider = activeId === "codex" || activeId === "claude" || activeId === "gemini" || activeId === "antigravity" ? activeId : null;
  const authTerminal = providerEnvs?.[activeId]?.terminal ?? terminalMode;
  const authDistro = authTerminal === "wsl" ? providerEnvs?.[activeId]?.distro ?? distro : undefined;
  const authScope = JSON.stringify([authProvider, authTerminal, authDistro?.trim()]);
  const beginAuthRequest = useLatestRequest(authScope);
  const [auth, setAuth] = useState<{ scope: string; apiKey: boolean; refreshUsage: boolean } | null>(null);
  const activeAuth = auth?.scope === authScope ? auth : null;

  useEffect(() => {
    if (!authProvider) return;
    /** 回到应用或切换 Codex 登录后，重新确认引擎的鉴权方式。 */
    const refresh = async () => {
      const isCurrent = beginAuthRequest();
      let detected: boolean | undefined;
      try {
        const result = await window.host.providers.getUsageAuth(authProvider);
        if (result.ok) detected = result.apiKey;
      } catch {}
      if (!isCurrent()) return;
      setAuth((previous) => {
        const current = previous?.scope === authScope ? previous : null;
        const apiKey = detected ?? current?.apiKey ?? false;
        return { scope: authScope, apiKey, refreshUsage: Boolean(current?.refreshUsage || (current?.apiKey && !apiKey)) };
      });
    };
    void refresh();
    window.addEventListener("focus", refresh);
    if (authProvider === "codex") window.addEventListener(CODEX_AUTH_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener(CODEX_AUTH_CHANGED_EVENT, refresh);
    };
  }, [authProvider, authScope, beginAuthRequest]);

  const byId = useMemo(() => {
    const map = new Map<string, ProviderItem>();
    for (const it of providers || []) {
      const id = String(it?.id || "").trim();
      if (!id) continue;
      if (map.has(id)) continue;
      map.set(id, it);
    }
    return map;
  }, [providers]);

  const builtIns = useMemo(() => {
    return getBuiltInProviders().map((meta) => resolveProvider(byId.get(meta.id) ?? { id: meta.id }, { themeMode }));
  }, [byId, themeMode]);

  const customs = useMemo(() => {
    const builtInIds = new Set(getBuiltInProviders().map((x) => x.id));
    const list: Array<{ id: string; label: string; iconSrc: string }> = [];
    for (const it of providers || []) {
      const resolved = resolveProvider(it, { themeMode });
      if (!resolved.id || builtInIds.has(resolved.id as any)) continue;
      const label = String(resolved.displayName || "").trim() || (t("providers:customEngine", "Custom Engine") as string);
      list.push({ id: resolved.id, label, iconSrc: resolved.iconSrc });
    }
    return list;
  }, [providers, themeMode, t]);

  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      {builtIns.map((p) => {
        const label = p.labelKey ? (t(p.labelKey) as string) : (p.displayName || p.id);
        const selected = p.id === activeId;
        const isCodex = p.id === "codex";
        const isClaude = p.id === "claude";
        const isGemini = p.id === "gemini";
        const isAntigravity = p.id === "antigravity";
        const isGrok = p.id === "grok";
        const providerEnv = providerEnvs?.[p.id];
        const providerTerminalMode = providerEnv?.terminal ?? terminalMode;
        const providerDistro = typeof providerEnv?.distro === "string" ? providerEnv.distro.trim() || undefined : distro;
        const waitingForAuth = selected && p.id === authProvider && !activeAuth;
        const apiKeyMode = selected && p.id === authProvider && activeAuth?.apiKey === true;
        const loadPolicy = activeAuth?.refreshUsage ? "always" : "ifMissing";
        return (
          <div key={p.id} className="flex items-center">
            {!isAntigravity && (waitingForAuth || apiKeyMode) ? (
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 rounded-md border border-[var(--cf-border)] bg-slate-100 dark:bg-slate-800"
                title={apiKeyMode ? `${label} · ${t("common:apiKeyMode", "API Key 模式")}` : label}
                aria-label={apiKeyMode ? `${label} · ${t("common:apiKeyMode", "API Key 模式")}` : label}
                onClick={() => onChange(p.id)}
              >
                {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4 shrink-0" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
              </Button>
            ) : isCodex ? (
              selected ? (
                <CodexUsageHoverCard
                  terminalMode={providerTerminalMode}
                  distro={providerTerminalMode === "wsl" ? providerDistro : undefined}
                  loadPolicy={loadPolicy}
                  enableAutoRefreshInterval={false}
                  enableGlobalRefreshEvent={false}
                  renderTrigger={({ percentLabel, rateState, summaryLabel }) => (
                    <Button
                      variant="ghost"
                      size="sm"
                      className={cn(
                        "h-8 gap-2 px-2.5 border border-[var(--cf-border)] bg-slate-100 text-[var(--cf-text-primary)] dark:bg-slate-800 active:scale-100 shadow-apple-xs dark:shadow-apple-dark-xs",
                        rateState.error && "text-[var(--cf-red)]",
                      )}
                      title={percentLabel ? label : `${label} · ${summaryLabel}`}
                      aria-label={percentLabel ? label : `${label} · ${summaryLabel}`}
                      onClick={() => onChange(p.id)}
                    >
                      {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4 shrink-0" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
                      {percentLabel && <span className="tabular-nums text-xs text-[var(--cf-text-secondary)]">{percentLabel}</span>}
                    </Button>
                  )}
                />
              ) : (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn("h-8 w-8 rounded-md", selected && "bg-slate-100 dark:bg-slate-800")}
                  title={label}
                  aria-label={label}
                  onClick={() => onChange(p.id)}
                >
                  {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
                </Button>
              )
            ) : isClaude ? (
              selected ? (
                <ClaudeUsageHoverCard
                  terminalMode={providerTerminalMode}
                  distro={providerTerminalMode === "wsl" ? providerDistro : undefined}
                  loadPolicy={loadPolicy}
                  enableGlobalRefreshEvent={true}
                  renderTrigger={({ percentLabel, usageState }) => (
                    <Button
                      variant="ghost"
                      size="sm"
                      className={cn(
                        "h-8 gap-2 px-2.5 border border-[var(--cf-border)] bg-slate-100 text-[var(--cf-text-primary)] dark:bg-slate-800 active:scale-100 shadow-apple-xs dark:shadow-apple-dark-xs",
                        usageState.error && "text-[var(--cf-red)]",
                      )}
                      title={label}
                      aria-label={label}
                      onClick={() => onChange(p.id)}
                    >
                      {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4 shrink-0" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
                      <span className="tabular-nums text-xs text-[var(--cf-text-secondary)]">{percentLabel}</span>
                    </Button>
                  )}
                />
              ) : (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn("h-8 w-8 rounded-md", selected && "bg-slate-100 dark:bg-slate-800")}
                  title={label}
                  aria-label={label}
                  onClick={() => onChange(p.id)}
                >
                  {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
                </Button>
              )
            ) : isGemini ? (
              selected ? (
                <GeminiUsageHoverCard
                  terminalMode={providerTerminalMode}
                  distro={providerTerminalMode === "wsl" ? providerDistro : undefined}
                  loadPolicy={loadPolicy}
                  enableGlobalRefreshEvent={true}
                  renderTrigger={({ percentLabel, usageState }) => (
                    <Button
                      variant="ghost"
                      size="sm"
                      className={cn(
                        "h-8 gap-2 px-2.5 border border-[var(--cf-border)] bg-slate-100 text-[var(--cf-text-primary)] dark:bg-slate-800 active:scale-100 shadow-apple-xs dark:shadow-apple-dark-xs",
                        usageState.error && "text-[var(--cf-red)]",
                      )}
                      title={label}
                      aria-label={label}
                      onClick={() => onChange(p.id)}
                    >
                      {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4 shrink-0" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
                      <span className="tabular-nums text-xs text-[var(--cf-text-secondary)]">{percentLabel}</span>
                    </Button>
                  )}
                />
              ) : (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn("h-8 w-8 rounded-md", selected && "bg-slate-100 dark:bg-slate-800")}
                  title={label}
                  aria-label={label}
                  onClick={() => onChange(p.id)}
                >
                  {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
                </Button>
              )
            ) : isGrok ? (
              selected ? (
                <GrokUsageHoverCard
                  terminalMode={providerTerminalMode}
                  distro={providerTerminalMode === "wsl" ? providerDistro : undefined}
                  renderTrigger={({ percentLabel, summaryLabel, usageState }) => (
                    <Button
                      variant="ghost"
                      size="sm"
                      className={cn(
                        "h-8 gap-2 px-2.5 border border-[var(--cf-border)] bg-slate-100 text-[var(--cf-text-primary)] dark:bg-slate-800 active:scale-100 shadow-apple-xs dark:shadow-apple-dark-xs",
                        usageState.error && "text-[var(--cf-red)]",
                      )}
                      title={`${label} · ${summaryLabel}`}
                      aria-label={`${label} · ${summaryLabel}`}
                      onClick={() => onChange(p.id)}
                    >
                      {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4 shrink-0" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
                      {percentLabel && <span className="tabular-nums text-xs text-[var(--cf-text-secondary)]">{percentLabel}</span>}
                    </Button>
                  )}
                />
              ) : (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn("h-8 w-8 rounded-md", selected && "bg-slate-100 dark:bg-slate-800")}
                  title={label}
                  aria-label={label}
                  onClick={() => onChange(p.id)}
                >
                  {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
                </Button>
              )
            ) : isAntigravity ? (
              selected ? (
                <>
                  <AntigravityUsageHoverCard
                    loadPolicy="ifMissing"
                    runtimeApiKey={waitingForAuth ? null : apiKeyMode}
                    enableGlobalRefreshEvent={true}
                    footer={<AntigravityKeySection runtimeApiKey={apiKeyMode} />}
                    renderTrigger={({ percentLabel, usageState }) => (
                      <Button
                        variant="ghost"
                        size="sm"
                        className={cn(
                          "h-8 gap-2 px-2.5 border border-[var(--cf-border)] bg-slate-100 text-[var(--cf-text-primary)] dark:bg-slate-800 active:scale-100 shadow-apple-xs dark:shadow-apple-dark-xs",
                          usageState.error && "text-[var(--cf-red)]",
                        )}
                        title={label}
                        aria-label={label}
                        onClick={() => onChange(p.id)}
                      >
                        {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4 shrink-0" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
                        {percentLabel && <span className="tabular-nums text-xs text-[var(--cf-text-secondary)]">{percentLabel}</span>}
                        <AntigravityKeyIndicator />
                      </Button>
                    )}
                  />
                  <AntigravityKeyManagerDialog />
                </>
              ) : (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn("h-8 w-8 rounded-md", selected && "bg-slate-100 dark:bg-slate-800")}
                  title={label}
                  aria-label={label}
                  onClick={() => onChange(p.id)}
                >
                  {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
                </Button>
              )
            ) : (
              <Button
                variant="ghost"
                size="icon"
                className={cn("h-8 w-8 rounded-md", selected && "bg-slate-100 dark:bg-slate-800")}
                title={label}
                aria-label={label}
                onClick={() => onChange(p.id)}
              >
                {p.iconSrc ? <img src={p.iconSrc} className="h-4 w-4" alt={label} /> : <span className="text-xs">{label[0] || "?"}</span>}
              </Button>
            )}
          </div>
        );
      })}

      {customs.map((x) => {
        const selected = x.id === activeId;
        return (
          <div key={x.id} className="flex items-center">
            <Button
              variant="ghost"
              size="icon"
              className={cn("h-8 w-8 rounded-md", selected && "bg-slate-100 dark:bg-slate-800")}
              title={x.label}
              aria-label={x.label}
              onClick={() => onChange(x.id)}
            >
              {x.iconSrc ? <img src={x.iconSrc} className="h-4 w-4" alt={x.label} /> : <span className="text-xs">{(x.label || "?")[0]}</span>}
            </Button>
          </div>
        );
      })}
    </div>
  );
};
