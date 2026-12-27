// SPDX-License-Identifier: Apache-2.0
import React, { useCallback, useEffect, useState } from "react";
import { ExternalLink, KeyRound, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { claudeUsageIssue } from "@/lib/claude-status";
import { Button } from "@/components/ui/button";
import { CODEX_AUTH_CHANGED_EVENT, codexBackupErrorKey, codexRuntimeChanged, isCodexAccountSignedIn } from "@/lib/codex-status";
import { ACCOUNT_USAGE_REFRESH, notifyAccountChange, summarizeAccountUsage, type AccountUsageSummary } from "@/lib/providers/account-usage";
import { getBuiltInProviders, isBuiltInSessionProviderId, type BuiltInSessionProviderId } from "@/lib/providers/builtins";
import { useLatestRequest } from "@/lib/use-latest-request";
import type { CodexAccountInfo, ProviderEnv } from "@/types/host";
import type { AccountInstallStatus, InstallGate } from "@/features/engine-install/use-engine-install";
import { accountIdentity, AccountList } from "./account-list";
import { CodexDaemonNotice } from "./codex-daemon-notice";

const engines = getBuiltInProviders().filter(item => isBuiltInSessionProviderId(item.id));
// 固定的官方入口，不执行项目命令、用户启动参数或退出登录指令。
const loginCommands = { codex: "codex login", claude: "claude auth login", gemini: "gemini", antigravity: "agy login", grok: "grok login" };

type AccountProps = { recordEnabled: boolean; onRecordEnabledChange: (enabled: boolean) => void };
type InstallProps = { installGate?: React.RefObject<InstallGate | null>; openProxy?: () => void };
type LoginCheck = { before?: string; target?: string; retry?: boolean; distro?: string; runtimeId?: string };
type AccountRead = {
  mode: "key" | "unavailable" | "subscription" | "loginOnly";
  distro?: string;
  runtimeId?: string;
  account?: CodexAccountInfo;
  checkDaemon?: boolean;
  usage?: AccountUsageSummary;
  service?: { current: string; email?: string | null };
  issue?: "signedOut" | "expired" | "team" | "limited" | "forbidden" | "refreshFailed" | "serviceUnavailable";
};

/** 只读所选引擎。探测不到计费方式时不继续请求订阅内容。 */
async function readAccount(id: BuiltInSessionProviderId, current: () => boolean, requireDistro: boolean): Promise<AccountRead> {
  const host = window.host;
  let distro: string | undefined;
  let runtimeId: string | undefined;
  if (id !== "grok") {
    if (id === "antigravity") {
      const list = await host.antigravity.keys.list();
      if (!current() || !list.ok || !list.state) return { mode: "unavailable" };
      if (list.state.activeId) return { mode: "key" };
    }
    const auth = await host.providers.getUsageAuth(id, "settings");
    if (!current() || !auth.ok || typeof auth.apiKey !== "boolean") return { mode: "unavailable" };
    if (auth.apiKey) return { mode: "key" };
    if (requireDistro && !auth.distro?.trim()) return { mode: "unavailable" };
    distro = auth.distro;
    runtimeId = auth.runtimeId;
  }
  let account: CodexAccountInfo | undefined;
  let checkDaemon = false;
  if (id === "codex") {
    const result = await host.codex.getAccountInfo("settings").catch(() => undefined);
    if (!current() || !result?.ok) return { mode: "loginOnly", runtimeId, distro };
    if (codexRuntimeChanged(runtimeId, result.runtimeId)) return { mode: "unavailable" };
    runtimeId ??= result.runtimeId;
    if (result.recovery) return { mode: "subscription", issue: "refreshFailed", account: result.recovery, runtimeId, distro };
    if (!result.info) return { mode: "loginOnly", runtimeId, distro };
    account = result.info;
    checkDaemon = result.checkDaemon === true;
    if (account.authMode === "apiKey") return { mode: "key" };
    if (account.authMode && account.authMode !== "chatgpt") return { mode: "unavailable" };
    if (!isCodexAccountSignedIn(account)) return account.authMode === null && !account.plan
      ? { mode: "subscription", issue: "signedOut", runtimeId, distro } : { mode: "loginOnly", runtimeId, distro };
  }
  const result = id === "codex"
    ? await host.codex.getRateLimit("settings").catch(() => ({ ok: false, error: "", snapshot: undefined }))
    : await host[id].getUsage("settings");
  if ("apiKey" in result && result.apiKey) return { mode: "key" };
  if (id === "codex" && result.ok && "runtimeId" in result) {
    if (codexRuntimeChanged(runtimeId, result.runtimeId)) return { mode: "unavailable" };
    runtimeId ??= result.runtimeId;
  }
  if (id === "grok" && result.ok) {
    if (!("runtimeId" in result) || !result.runtimeId) return { mode: "unavailable" };
    runtimeId = result.runtimeId;
    distro = "distro" in result ? result.distro : undefined;
  }
  // 鉴权和用量是两次独立请求，中途切换默认发行版时不能显示另一边的身份。
  if (id !== "codex" && id !== "grok" && result.ok &&
    ("distro" in result ? result.distro?.toLowerCase() : undefined) !== distro?.toLowerCase()) return { mode: "unavailable" };
  if (account && "info" in result && result.info) {
    if (result.info.authMode === "apiKey") return { mode: "key" };
    if (!isCodexAccountSignedIn(result.info) || accountIdentity(result.info) !== accountIdentity(account)) return { mode: "unavailable" };
  }
  const error = result.error || "";
  if (/GROK_USAGE_(AUTH_UNKNOWN|ACCOUNT_CHANGED)/.test(error)) return { mode: "unavailable" };
  const issue = id === "claude" ? claudeUsageIssue(error)
    : error.includes("GROK_USAGE_TEAM_UNSUPPORTED") ? "team"
    : error.includes("GROK_USAGE_AUTH_REQUIRED") ? "signedOut"
    : error.includes("GROK_USAGE_FORBIDDEN") ? "forbidden"
    : error.includes("GROK_USAGE_CLI_UNAVAILABLE") ? "serviceUnavailable"
    : /GROK_USAGE_(AUTH_EXPIRED|REFRESH_FAILED)/.test(error) ? "refreshFailed"
    : /\b429\b|too many requests/i.test(error) ? "limited" : undefined;
  // 身份来自官方命令，后台用量没有可核对的邮箱。两者分别展示，不把后台额度归到登录账号。
  const fromService = issue === "serviceUnavailable" || (!!result.snapshot && "source" in result.snapshot && result.snapshot.source === "grok-cli");
  let service: AccountRead["service"];
  if (id === "grok" && fromService && current()) {
    const list = await host.providers.accounts({ providerId: id, action: "list" });
    if (!list.ok || !list.service || !list.current || !list.runtimeId || (runtimeId && list.runtimeId !== runtimeId)) return { mode: "unavailable" };
    runtimeId = list.runtimeId;
    distro = list.distro;
    service = { current: list.current, email: list.currentEmail };
  }
  return { mode: "subscription", account, checkDaemon, issue, service, distro, runtimeId, usage: summarizeAccountUsage(id, result.ok ? result.snapshot : undefined) };
}

/** 登录核对只使用官方身份或已确认归属的邮箱。 */
function loginEmail(data?: AccountRead) {
  return (data?.service?.email || data?.account?.email || data?.usage?.email)?.trim().toLowerCase();
}

/** 展示当前环境的一次读数。 */
function AccountPanel({ id, env, native, ...record }: AccountProps & { id: BuiltInSessionProviderId; env?: ProviderEnv; native: boolean }) {
  const { t } = useTranslation(["settings", "common", "providers"]);
  const begin = useLatestRequest(id);
  const beginLogin = useLatestRequest(id);
  const requireDistro = !native && env?.terminal === "wsl" && id !== "codex" && id !== "grok";
  const [data, setData] = useState<AccountRead>();
  const [loading, setLoading] = useState(true);
  const [launch, setLaunch] = useState<"opening" | "failed" | LoginCheck>();
  const [loginError, setLoginError] = useState<string>();
  const [daemonCheck, setDaemonCheck] = useState(0);
  const [checked, setChecked] = useState<"changed" | "same" | "verify" | "matched" | "mismatch">();

  /** 账号和额度作为同一份结果更新，旧响应不能覆盖切换后的状态。 */
  const refresh = useCallback(async (pending?: LoginCheck) => {
    const current = begin();
    setLoading(true);
    setChecked(undefined);
    setLoginError(undefined);
    // 合并严格模式下的重复挂载，避免同时启动两次额度请求。
    await Promise.resolve();
    if (!current()) return;
    const next = await readAccount(id, current, requireDistro).catch((): AccountRead => ({ mode: "unavailable" }));
    if (!current()) return;
    setData(next);
    setLoading(false);
    if (next.checkDaemon && !pending) setDaemonCheck(value => value || 1);
    else if (id === "codex" && next.runtimeId && !next.checkDaemon) setDaemonCheck(0);
    // 另一个目录或发行版的身份不能确认本次登录，也不应触发原环境的后台重启提示。
    // Grok 已将实际发行版纳入运行环境标识，未登录时用量查询可能没有发行版。
    if (pending && next.mode === "subscription" && ((id !== "grok" && pending.distro?.toLowerCase() !== next.distro?.toLowerCase())
      || codexRuntimeChanged(pending.runtimeId, next.runtimeId))) {
      setLaunch(undefined);
      return;
    }
    const canCheck = next.mode !== "key" && next.issue !== "team";
    if (!canCheck) setLaunch(undefined);
    if (!pending) return;
    // 保留发起登录时的目标和原邮箱，避免限流、提前刷新或定时刷新导致后续核对失效。
    if (canCheck) {
      const after = loginEmail(next);
      const requested = pending.target?.toLowerCase();
      const readable = next.mode === "subscription" && (!next.issue || next.issue === "serviceUnavailable");
      const matches = after && (requested ? after === requested : after !== pending.before);
      setLaunch(readable && matches ? undefined : { ...pending, retry: true });
      // Antigravity 只能读到共享服务的邮箱，不能据此确认新终端已换号。
      if (readable) {
        if (id === "antigravity" || !after) setChecked("verify");
        else if (requested) setChecked(matches ? "matched" : "mismatch");
        else if (!pending.before && next.service) setChecked(undefined);
        else if (!pending.before) setChecked("verify");
        else setChecked(matches ? "changed" : "same");
      }
    }
    // 官方登录只更新当前引擎的顶栏，不触发其他引擎的用量查询。
    if (id === "codex" && next.issue === "refreshFailed") return;
    if (id === "codex" && next.mode === "subscription" && next.account) setDaemonCheck(value => value + 1);
    if (next.mode === "subscription" || next.mode === "key") notifyAccountChange(id, "settings-login");
  }, [begin, id, requireDistro]);

  useEffect(() => {
    void refresh();
    const eventName = id === "codex" ? CODEX_AUTH_CHANGED_EVENT : ACCOUNT_USAGE_REFRESH;
    /** 内置切换已在主进程验证身份，重新取数，不重复发出通知。 */
    function reload(event: Event) {
      const { source, providerId } = (event as CustomEvent).detail ?? {};
      if (id !== "codex" && (providerId !== id || source !== "remote")) return;
      if (source === "settings-switch") {
        setLaunch(undefined);
        setDaemonCheck(value => value + 1);
      }
      if (source !== "settings-login") void refresh();
    }
    window.addEventListener(eventName, reload);
    return () => window.removeEventListener(eventName, reload);
  }, [id, refresh]);

  // 从官方登录窗口返回时只核对一次。提前返回、旧版不支持或查询失败都可手动重试。
  useEffect(() => {
    if (id === "codex" || typeof launch !== "object" || launch.retry || loading) return;
    const checkLogin = () => void refresh(launch);
    window.addEventListener("focus", checkLogin, { once: true });
    return () => window.removeEventListener("focus", checkLogin);
  }, [id, launch, loading, refresh]);

  const usage = data?.usage;
  useEffect(() => {
    const nextReset = Math.min(...(usage?.windows.map(w => w.resetAt ?? Infinity) ?? []));
    const delay = nextReset - Date.now();
    if (loading || delay < 0 || delay > 2147483500) return;
    const timer = window.setTimeout(() => void refresh(), delay + 50);
    return () => window.clearTimeout(timer);
  }, [usage, refresh, loading]);

  /** 仅由明确点击启动独立的普通权限窗口，返回成功仅表示已请求打开。 */
  async function openLogin(email?: string, expected?: string | null, listedRuntime?: string) {
    const runtimeId = id === "grok" ? listedRuntime : data?.runtimeId;
    const current = beginLogin();
    const before = loginEmail(data);
    setLaunch("opening");
    setChecked(undefined);
    setLoginError(undefined);
    try {
      if (id === "codex") {
        // 身份暂不可读时只允许主进程重新确认已退出，不能跳过原登录保护。
        const result = await window.host.codex.beforeLogin({ expected: data?.account ?? null, runtimeId: data?.runtimeId });
        if (!result.ok) {
          setLoginError(codexBackupErrorKey(result.error, "preserveFailed"));
          setLaunch(undefined);
          return;
        }
      }
      let loginTicket: string | undefined;
      if (id === "grok") {
        const preserved = runtimeId && expected !== undefined
          ? await window.host.providers.accounts({ providerId: id, action: "beforeLogin", expected, runtimeId }) : undefined;
        if (!preserved?.ok || !preserved.loginTicket) {
          setLoginError("settings:codexAccount.switch.preserveFailed");
          setLaunch(undefined);
          return;
        }
        loginTicket = preserved.loginTicket;
      }
      if (!current()) return;
      // 传回页面实际读取的发行版，避免登录前系统默认值变更而操作另一套账号。
      const official = id !== "codex" && id !== "grok";
      const result = await window.host.utils.openExternalConsole({ providerId: id, startupCmd: loginCommands[id], source: "accountLogin",
        loginHint: email, ...(official ? { distro: data?.distro, runtimeId } : {}), ...(loginTicket ? { loginTicket } : {}) });
      if (!current()) return;
      // 登录完成通知可能先于打开终端的回执到达。
      setLaunch(value => value === "opening" ? (result.ok ? { before, target: email?.trim(), distro: data?.distro, runtimeId } : "failed") : value);
    } catch {
      if (current()) setLaunch(value => value === "opening" ? "failed" : value);
    }
  }

  const account = data?.account;
  const status = data?.issue || usage?.state || "unknown";
  const runtime = native ? t("install:local") : env?.terminal === "wsl" ? data?.distro || env.distro || "WSL" : env?.terminal && t("settings:terminalMode." + env.terminal);
  const checking = typeof launch === "object" ? launch : undefined;
  const launchStatus = typeof launch === "string" ? launch : checking && !checking.retry && (id === "codex" ? "codexOpened" : "opened");
  const ready = !loading && launch !== "opening";
  return <div className="space-y-3 text-sm">
    <section className="settings-group space-y-3" aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="settings-subtitle">{t(data?.mode === "subscription" ? "settings:accounts.status.available" : "providers:items." + id)}</h3>
          {runtime && <p>{t("settings:accounts.environment", { runtime })}</p>}
        </div>
        <Button size="sm" variant="outline" className="shrink-0 gap-1.5" disabled={!ready}
          onClick={() => void refresh(checking)}>
          <RotateCw size={14} className={loading ? "animate-spin" : ""} />
          {t(checking ? "settings:accounts.check" : "common:refresh")}
        </Button>
      </div>
      {id === "gemini" && data && data.mode !== "key" && <p>{t("install:whyGemini")}</p>}
      {!data ? <p role="status">{t("settings:loading")}</p> : data.mode === "key" ? <div className="settings-inset space-y-2 p-3">
        <div className="flex items-center gap-2 font-medium"><KeyRound size={15} />{t("common:apiKeyMode")}</div>
        <p>{t("settings:accounts.key")}</p>
      </div> : data.mode === "subscription" ? <>
        {data.service?.email && <p className="break-all">{t("settings:accounts.grokLogin", { email: data.service.email })}</p>}
        {data.issue !== "team" && <AccountList key={data.runtimeId ?? data.distro} runtimeId={data.runtimeId} distro={data.distro}
          id={id} open={ready} currentAccount={account ?? null} signedOut={status === "signedOut" || status === "expired"} usage={usage} service={data.service}
          onLogin={openLogin} onApplied={() => {
            setLaunch(undefined);
            void refresh();
          }} />}
        {status !== "available" && <div role="status" className="text-xs text-amber-700 dark:text-amber-400">{t(status === "expired" ? "settings:accounts.expired" : "settings:accounts.status." + status)}</div>}
        {checked && <p role="status">{t("settings:accounts." + checked)}</p>}
      </> : <>
        <p role="status">{t("settings:accounts.unavailable")}</p>
        {data.mode === "loginOnly" && <Button size="sm" variant="outline" disabled={!ready} onClick={() => void openLogin()}>
          <ExternalLink size={14} />{t("settings:accounts.open", { engine: t("providers:items." + id) })}</Button>}
      </>}
      {((data?.mode === "subscription" && data.issue !== "team") || data?.mode === "loginOnly") && <>
        {(launchStatus || checking?.target) && <div role="status" className="text-xs">
          {checking?.target && t("settings:accounts.target", { email: checking.target })} {launchStatus && t("settings:accounts." + launchStatus)}
        </div>}
        {loginError && <div role="alert" className="text-xs text-[var(--cf-red)]">{t(loginError)}</div>}
        <p>{t(data.service ? "settings:accounts.grokService" : "settings:accounts.login." + id)}</p>
      </>}
    </section>
    {id === "codex" && daemonCheck > 0 && data?.mode !== "key" && data?.issue !== "signedOut" && <CodexDaemonNotice key={JSON.stringify([data?.runtimeId, daemonCheck])} runtimeId={data?.runtimeId} />}
    {id === "codex" && data?.mode === "subscription" && <section className="settings-group space-y-3">
      <label className="settings-toggle">
        <input type="checkbox" role="switch" checked={record.recordEnabled} onChange={e => record.onRecordEnabledChange(e.target.checked)} />
        <div><strong>{t("settings:codexAccount.record.label")}</strong><p>{t("settings:codexAccount.record.desc")}</p></div>
      </label>
      {(account?.accountId || account?.userId) && <details className="settings-details break-all">
        <summary>{t("settings:accounts.identifiers")}</summary>
        {account.accountId && <div>{t("settings:codexAccount.accountId")} · {account.accountId}</div>}
        {account.userId && <div>{t("settings:codexAccount.userId")} · {account.userId}</div>}
      </details>}
    </section>}
  </div>;
}

/** 等顶栏核对安装状态，缺少命令时只挂载安装卡片，不访问账号或额度。 */
function AccountTarget({ installGate, openProxy, ...panel }: AccountProps & InstallProps & { id: BuiltInSessionProviderId; env?: ProviderEnv }) {
  const { t } = useTranslation("install");
  const container = React.useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<AccountInstallStatus>();
  const [native, setNative] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!installGate?.current || !container.current || !openProxy) {
      setStatus("present");
      return;
    }
    return installGate.current.watchAccount({ id: panel.id, container: container.current, openProxy, setNative, update: setStatus });
  }, [installGate, panel.id, openProxy, retry]);
  if (status === "distroMissing") return <section className="settings-group flex flex-wrap items-center justify-between gap-3 text-sm">
    <span role="status">{t("distroMissing", { name: panel.env?.distro })}</span>
    <Button size="sm" variant="outline" onClick={() => { setStatus(undefined); setRetry(value => value + 1); }}>
      {t("refreshDistros")}
    </Button>
  </section>;
  return <>
    {panel.id === "gemini" && status === "missing" && <p className="text-sm text-[var(--cf-panel-secondary)]">{t("whyGemini")}</p>}
    <div ref={container} hidden={status !== "missing"} />
    {!status ? <div className="settings-group text-sm" role="status">{t("checking")}</div>
      : status !== "missing" && <AccountPanel {...panel} native={native} />}
  </>;
}

/** 设置中的引擎选择仅控制查看范围，不修改顶栏默认引擎。 */
export function AccountUsage({ initialProvider, environments, theme, ...record }: AccountProps & InstallProps & {
  initialProvider: string; environments: Record<string, ProviderEnv>; theme: string;
}) {
  const { t } = useTranslation("providers");
  const [id, setId] = useState<BuiltInSessionProviderId>(isBuiltInSessionProviderId(initialProvider) ? initialProvider : "codex");
  const env = environments[id];
  return <div className="space-y-4">
    <p className="text-sm text-amber-700 dark:text-amber-400">{t("settings:accounts.experimentalNotice")}</p>
    <div className="settings-engines quota-engines">
      {engines.map(item => <button type="button" key={item.id} aria-pressed={item.id === id}
        onClick={() => { if (isBuiltInSessionProviderId(item.id)) setId(item.id); }}>
        <img width="19" height="19" src={theme === "dark" ? item.iconUrlDark : item.iconUrl} alt="" />
        <span className="truncate">{t(item.labelKey)}</span>
      </button>)}
    </div>
    <AccountTarget key={JSON.stringify([id, env?.terminal, env?.distro])} id={id} env={env} {...record} />
  </div>;
}
