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
import { ACCOUNT_USAGE_REFRESH } from "@/lib/providers/account-usage";
import type { ThemeMode } from "@/lib/theme";
import { clearCodexUsageCache, CodexUsageHoverCard, type CodexUsageHoverCardProps } from "@/components/topbar/codex-status";
import { clearClaudeUsageCache, ClaudeUsageHoverCard } from "@/components/topbar/claude-status";
import { clearGeminiUsageCache, GeminiUsageHoverCard } from "@/components/topbar/gemini-status";
import { clearAntigravityUsageCache, AntigravityUsageHoverCard } from "@/components/topbar/antigravity-status";
import { AntigravityKeyIndicator, AntigravityKeyManagerDialog, AntigravityKeySection } from "@/components/topbar/antigravity-key-switcher";
import { GrokUsageHoverCard } from "@/components/topbar/grok-status";
import { CODEX_AUTH_CHANGED_EVENT, codexRuntimeChanged } from "@/lib/codex-status";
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
  const followsDefault = authTerminal === "wsl" && !authDistro?.trim();
  // 示例账号可以连续切换，保存后重新挂载用量卡，避免沿用上个账号的缓存和刷新冷却。
  const previewRevision = (import.meta as any).env.DEV && typeof window !== "undefined"
    ? (window.host as typeof window.host & { accountPreview?: { revision: number } })?.accountPreview?.revision : undefined;
  const authScope = JSON.stringify([activeId, authTerminal, authDistro?.trim(), previewRevision]);
  const beginAuthRequest = useLatestRequest(authScope);
  const [auth, setAuth] = useState<{ scope: string; apiKey: boolean; revision: number; distro?: string; runtimeId?: string } | null>(null);
  const activeAuth = auth?.scope === authScope ? auth : null;

  useEffect(() => {
    /** 设置页完成登录后重查鉴权，仅重载选中引擎，跳过普通任务完成时的冷却。 */
    const refresh = async (event?: Event) => {
      const requested = event?.type === ACCOUNT_USAGE_REFRESH;
      const changed = requested ? (event as CustomEvent).detail?.providerId : event?.type === CODEX_AUTH_CHANGED_EVENT ? "codex" : null;
      if (changed === "codex") clearCodexUsageCache();
      if (changed === "claude") clearClaudeUsageCache();
      if (changed === "gemini") clearGeminiUsageCache();
      if (changed === "antigravity") clearAntigravityUsageCache();
      if (changed && changed !== activeId) return;
      const isCurrent = beginAuthRequest();
      let detected: boolean | undefined;
      let resolvedDistro: string | undefined;
      let runtimeId: string | undefined;
      if (authProvider) {
        try {
          const result = await window.host.providers.getUsageAuth(authProvider);
          if (result.ok) {
            resolvedDistro = result.distro?.trim();
            runtimeId = result.runtimeId;
            detected = result.apiKey;
          }
        } catch {}
      }
      if (!isCurrent()) return;
      setAuth((previous) => {
        const current = previous?.scope === authScope ? previous : null;
        // 目录或默认发行版无法确认时隐藏旧额度，已确认的密钥模式仍保持隐藏订阅。
        if (authProvider && detected === undefined && (!current || ((followsDefault || current.runtimeId) && !current.apiKey))) return null;
        const apiKey = detected ?? current?.apiKey ?? false;
        const verified = detected === false || !authProvider;
        const force = verified && (requested || current?.apiKey || (followsDefault && current?.distro !== resolvedDistro)
          || codexRuntimeChanged(current?.runtimeId, runtimeId));
        return { scope: authScope, apiKey, distro: resolvedDistro, runtimeId, revision: (current?.revision ?? 0) + (force ? 1 : 0) };
      });
    };
    if (authProvider) {
      void refresh();
      window.addEventListener("focus", refresh);
    }
    window.addEventListener(ACCOUNT_USAGE_REFRESH, refresh);
    window.addEventListener(CODEX_AUTH_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener(ACCOUNT_USAGE_REFRESH, refresh);
      window.removeEventListener(CODEX_AUTH_CHANGED_EVENT, refresh);
    };
  }, [activeId, authProvider, authScope, beginAuthRequest, followsDefault]);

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
        // 用主进程确认的实际名称区分缓存，避免所有默认发行版共用空名称。
        const resolvedDistro = selected ? activeAuth?.distro ?? providerDistro : providerDistro;
        const runtime = { terminalMode: providerTerminalMode, distro: providerTerminalMode === "wsl" ? resolvedDistro : undefined };
        const waitingForAuth = selected && id === authProvider && !activeAuth;
        const apiKeyMode = selected && id === authProvider && activeAuth?.apiKey === true;
        const authSummary = apiKeyMode ? t("common:apiKeyMode", "API Key 模式") : undefined;
        const loadPolicy = previewRevision != null || activeAuth?.revision ? "always" : "ifMissing";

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
            key={activeAuth?.runtimeId}
            runtimeId={activeAuth?.runtimeId}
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
                  loadPolicy={loadPolicy}
                  runtimeApiKey={waitingForAuth || (providerTerminalMode === "wsl" && !apiKeyMode) ? null : apiKeyMode}
                  footer={<AntigravityKeySection />}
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
        const revision = selected ? activeAuth?.revision : 0;
        return <div key={JSON.stringify([id, previewRevision, revision || 0])} className="flex shrink-0 items-center" ref={node => {
          if (node) installer.anchors.current.set(id, node);
          else installer.anchors.current.delete(id);
        }}>{content}</div>;
      })}
      {installer.card && <InstallCard key={installer.card.id} s={installer} icon={icon} select={select} />}
      {installer.ready && !installer.card && <ReadyToast s={installer} icon={icon} />}
    </div>
  );
};
