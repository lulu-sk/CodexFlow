// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownToLine, Check, RotateCw } from "lucide-react";
import { InstallCard, ReadyToast, Ring } from "@/features/engine-install/install-card";
import { jobProgress, useEngineInstall, type InstallOptions } from "@/features/engine-install/use-engine-install";
import { INSTALL_NAMES, type EngineId } from "../../../../electron/providers/installPlan";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AppSettings, ProviderEnv, ProviderItem } from "@/types/host";
import { getBuiltInProviders } from "@/lib/providers/builtins";
import { resolveProvider } from "@/lib/providers/resolve";
import type { ThemeMode } from "@/lib/theme";
import { CodexUsageHoverCard, type CodexUsageHoverCardProps } from "@/components/topbar/codex-status";
import { ClaudeUsageHoverCard } from "@/components/topbar/claude-status";
import { GeminiUsageHoverCard } from "@/components/topbar/gemini-status";
import { AntigravityUsageHoverCard } from "@/components/topbar/antigravity-status";
import { AntigravityKeyIndicator, AntigravityKeyManagerDialog, AntigravityKeySection } from "@/components/topbar/antigravity-key-switcher";
import { GrokUsageHoverCard } from "@/components/topbar/grok-status";
import { CODEX_AUTH_CHANGED_EVENT } from "@/lib/codex-status";
import { useLatestRequest } from "@/lib/use-latest-request";

type TerminalMode = NonNullable<AppSettings["terminal"]>;

type ProviderButtonStatus = {
  percentLabel?: string;
  summaryLabel?: string;
  error?: string | null;
  badge?: React.ReactNode;
};

export type ProviderSwitcherProps = {
  activeId: string;
  providers: ProviderItem[];
  onChange: (id: string) => void;
  install?: InstallOptions;
  terminalMode?: TerminalMode;
  distro?: string;
  providerEnvs?: Record<string, ProviderEnv>;
  themeMode?: ThemeMode;
  codexUltrafast?: CodexUsageHoverCardProps["ultrafast"];
  className?: string;
};

/**
 * 顶部栏引擎切换器：内置引擎与自定义引擎同排展示（自定义无用量面板）。
 */
export const ProviderSwitcher: React.FC<ProviderSwitcherProps> = ({ activeId, providers, onChange, terminalMode, distro, providerEnvs, themeMode, codexUltrafast, className, install }) => {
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

  const installer = useEngineInstall(builtIns, providerEnvs, install);
  /** 卡片沿用顶栏图标，包含自定义图标和当前主题。 */
  const icon = (id: EngineId) => builtIns.find(p => p.id === id)?.iconSrc || "";
  /** 先切换引擎，再按检测结果决定是否显示安装卡片。 */
  function select(id: string) {
    onChange(id);
    installer.pick(id);
  }
  const buttons = [
    ...builtIns.map((p) => ({ id: p.id, label: p.labelKey ? t(p.labelKey) : p.displayName || p.id, iconSrc: p.iconSrc })),
    ...customs,
  ];

  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      {buttons.map(({ id, label, iconSrc }) => {
        const selected = id === activeId;
        const missing = installer.missing(id);
        const job = installer.job?.id === id ? installer.job : undefined;
        const progress = job ? jobProgress(job) : 0;
        const running = job && !job.error;
        const providerEnv = providerEnvs?.[id];
        const providerTerminalMode = providerEnv?.terminal ?? terminalMode;
        const providerDistro = typeof providerEnv?.distro === "string" ? providerEnv.distro.trim() || undefined : distro;
        const runtime = { terminalMode: providerTerminalMode, distro: providerTerminalMode === "wsl" ? providerDistro : undefined };
        const waitingForAuth = selected && id === authProvider && !activeAuth;
        const apiKeyMode = selected && id === authProvider && activeAuth?.apiKey === true;
        const authSummary = apiKeyMode ? t("common:apiKeyMode", "API Key 模式") : undefined;
        const loadPolicy = activeAuth?.refreshUsage ? "always" : "ifMissing";

        /** 保持各引擎的选中底板一致，切换时立即更新背景。 */
        const renderButton = ({ percentLabel, summaryLabel, error, badge }: ProviderButtonStatus = {}) => {
          const percent = percentLabel?.endsWith("%") ? percentLabel : null;
          const title = missing ? INSTALL_NAMES[id as EngineId] + " · " + t(job?.error ? "install:failed" : running ? "install:running" : "install:missing", { progress })
            : summaryLabel ? `${label} · ${summaryLabel}` : label;
          return (
            <Button
              variant="ghost"
              size={selected ? "sm" : "icon"}
              className={cn(
                "group relative !transition-none active:!scale-100",
                selected
                  ? "min-w-[42px] gap-2 border border-[var(--cf-border)] !bg-slate-100 dark:!bg-slate-800 shadow-apple-xs dark:shadow-apple-dark-xs"
                  : "h-8 w-8 rounded-md !bg-transparent",
                error ? "text-[var(--cf-red)]" : selected && "text-[var(--cf-text-primary)]",
              )}
              title={title}
              aria-label={title}
              aria-pressed={selected}
              aria-expanded={missing ? installer.card?.id === id : undefined}
              onClick={() => select(id)}
            >
              <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                {iconSrc ? <img src={iconSrc} alt={label} className={cn("h-4 w-4 transition-[opacity,filter] duration-apple-slow",
                  missing && !selected && !running && "opacity-[0.38] grayscale group-hover:opacity-90 group-hover:grayscale-0",
                  running && !selected && "opacity-70")} /> : <span className="text-xs">{label[0] || "?"}</span>}
                {running && <Ring value={progress} size={selected ? 24 : 26} />}
                {job?.error && !selected && <span className="absolute -right-1 -top-1 h-[7px] w-[7px] rounded-full bg-[var(--cf-red)] ring-2 ring-[var(--cf-app-bg)]" />}
                {installer.ready?.id === id && <span className="cf-install-pop absolute -bottom-1.5 -right-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--cf-green)] text-white ring-2 ring-[var(--cf-app-bg)]">
                  <Check className="h-2 w-2" strokeWidth={4} />
                </span>}
              </span>
              {selected && missing && (running ? <span className="tabular-nums text-xs text-[var(--cf-text-secondary)]">{progress}%</span>
                : job?.error ? <RotateCw className="h-3.5 w-3.5 text-[var(--cf-red)]" strokeWidth={2.2} />
                : <ArrowDownToLine className="h-3.5 w-3.5 text-[var(--cf-text-muted)] transition-colors group-hover:text-[var(--cf-accent)]" strokeWidth={2.2} />)}
              {percent && <span className="tabular-nums text-xs text-[var(--cf-text-secondary)]">{percent}</span>}
              {badge}
            </Button>
          );
        };

        let content: React.ReactNode;
        if (missing) {
          content = renderButton();
        } else if (selected && id === "codex" && (codexUltrafast || (!waitingForAuth && !apiKeyMode))) {
          content = <CodexUsageHoverCard
            {...runtime}
            showUsage={!waitingForAuth && !apiKeyMode}
            ultrafast={codexUltrafast}
            loadPolicy={loadPolicy}
            enableAutoRefreshInterval={false}
            enableGlobalRefreshEvent={false}
            renderTrigger={({ percentLabel, summaryLabel, rateState }) => renderButton({
              percentLabel,
              summaryLabel: authSummary ?? (waitingForAuth || percentLabel ? undefined : summaryLabel),
              error: rateState.error,
            })}
          />;
        } else if (!selected || (id !== "antigravity" && (waitingForAuth || apiKeyMode))) {
          content = renderButton({ summaryLabel: authSummary });
        } else {
          switch (id) {
            case "claude":
              content = <ClaudeUsageHoverCard
                {...runtime}
                loadPolicy={loadPolicy}
                renderTrigger={({ percentLabel, usageState }) => renderButton({ percentLabel, error: usageState.error })}
              />;
              break;
            case "gemini":
              content = <GeminiUsageHoverCard
                {...runtime}
                loadPolicy={loadPolicy}
                renderTrigger={({ percentLabel, usageState }) => renderButton({ percentLabel, error: usageState.error })}
              />;
              break;
            case "grok":
              content = <GrokUsageHoverCard
                {...runtime}
                renderTrigger={({ percentLabel, summaryLabel, usageState }) => renderButton({
                  percentLabel, summaryLabel, error: usageState.error,
                })}
              />;
              break;
            case "antigravity":
              content = <>
                <AntigravityUsageHoverCard
                  loadPolicy="ifMissing"
                  runtimeApiKey={waitingForAuth ? null : apiKeyMode}
                  footer={<AntigravityKeySection runtimeApiKey={apiKeyMode} />}
                  renderTrigger={({ percentLabel, summaryLabel, usageState }) => renderButton({
                    percentLabel,
                    summaryLabel: percentLabel ? undefined : summaryLabel,
                    error: usageState.error,
                    badge: <span className="pointer-events-none absolute right-0.5 top-0.5"><AntigravityKeyIndicator /></span>,
                  })}
                />
                <AntigravityKeyManagerDialog />
              </>;
              break;
            default:
              content = renderButton();
          }
        }
        return <div key={id} className="flex items-center" ref={node => {
          if (node) installer.anchors.current.set(id, node);
          else installer.anchors.current.delete(id);
        }}>{content}</div>;
      })}
      {installer.card && <InstallCard key={installer.card.id} s={installer} icon={icon} select={select} />}
      {installer.ready && !installer.card && <ReadyToast s={installer} icon={icon} />}
    </div>
  );
};
