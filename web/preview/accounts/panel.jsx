// SPDX-License-Identifier: Apache-2.0
import React, { useState } from "react";
import i18n from "i18next";
import { useTranslation } from "react-i18next";
import { ArrowRightLeft, Check, CircleAlert, FlaskConical, KeyRound, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AntigravityKeyOptions, runAntigravityKeyAction } from "@/components/topbar/antigravity-key-switcher";
import { getBuiltInProviders } from "@/lib/providers/builtins";
import { emitCodexAuthChanged } from "@/lib/codex-status";
import { confirmAction } from "@/lib/message-dialog";
import { usageFor } from "./usage";
import "./style.css";

const engines = getBuiltInProviders().filter(engine => engine.id !== "terminal");
const byCommand = new Map(engines.map(engine => [engine.defaultStartupCmd, engine.id]));
const samples = {
  codex: [
    { id: "lin", plan: "Plus", primary: 8, secondary: 36 },
    { id: "sky", plan: "Pro", primary: 82, secondary: 67 },
    { id: "dev", plan: "Plus", primary: 61, secondary: 42, expired: true },
  ],
  claude: [
    { id: "lin", plan: "Pro", primary: 15, secondary: 48 },
    { id: "sky", plan: "Max", primary: 74, secondary: 60 },
  ],
  gemini: [
    { id: "lin", plan: "sample-app", primary: 6, secondary: 84 },
    { id: "sky", plan: "docs-site", primary: 70, secondary: 96 },
  ],
  antigravity: [
    { id: "lin", plan: "Pro", primary: 10, secondary: 68 },
    { id: "sky", plan: "Ultra", primary: 90, secondary: 77 },
  ],
  grok: [
    { id: "lin", plan: "SuperGrok", primary: 9, secondary: 80 },
    { id: "sky", plan: "SuperGrok Heavy", primary: 65, secondary: 100 },
  ],
};
const meters = {
  gemini: ["pro", "flash"], antigravity: ["geminiGroup", "claudeGroup"], grok: ["included", "budget"],
};
const profiles = [
  { id: "team", name: "Team", keyHint: "•••• 4821" },
  { id: "sandbox", name: "Sandbox", keyHint: "•••• 0936" },
];
// 链接只指定要看的内置引擎和示例场景，不接收任何凭据。
const params = new URLSearchParams(location.search);
const livePreview = params.has("v1");
const cursorGrok = livePreview && params.has("cursor");
export const firstEngine = engines.find(item => item.id === params.get("accounts"))?.id ?? "codex";
const initial = Object.fromEntries(engines.map(({ id }) => [id, { accounts: samples[id], active: 0, automatic: false, keyId: "" }]));
let saved = initial;
if (params.has("key")) saved = { ...initial, [firstEngine]: { ...initial[firstEngine], keyId: defaultKey(firstEngine) } };
let draft = saved;
let lastEngine = firstEngine;
let daemonAccount;
let signedOut = livePreview && params.has("signedOut");

/** 只有 Antigravity 已有可手选的密钥档案。 */
function defaultKey(engine) {
  return engine === "antigravity" ? profiles[0].id : "configured";
}

/** 只在明确用尽时，按列表顺序选取下一个已验证且两个窗口都有余量的示例账号。 */
function exhaust(engine, state) {
  const { active, automatic } = state;
  const accounts = state.accounts.map((item, index) => index === active ? { ...item, primary: 0 } : item);
  if (engine !== "codex") return { accounts, notice: engine + "Empty" };
  for (let step = 1; step < accounts.length; step++) {
    const next = (active + step) % accounts.length;
    const item = accounts[next];
    if (!item.expired && item.primary > 0 && item.secondary > 0)
      return { accounts, active: automatic ? next : active, notice: automatic ? "switched" : "suggest", next };
  }
  return { accounts, notice: "none" };
}

/** 顶栏用已用百分比，账号表用剩余百分比。 */
function usage(remaining, hours, resetHours) {
  return { usedPercent: 100 - remaining, limitWindowSeconds: hours * 3600, resetAfterSeconds: resetHours * 3600 };
}

/** 账号和用量查询始终使用已保存的选择。 */
function selected(engine) {
  const { accounts, active } = saved[engine];
  return accounts[active];
}

/** 每个模拟终端只在启动时读取一次已保存的身份。 */
export function terminalLabel(startupCmd) {
  // 启动命令优先于模型参数，例如 agy --model gemini-pro 仍属于 Antigravity。
  const command = startupCmd?.toLowerCase().split(/\s+/).find(word => byCommand.has(word));
  const engine = byCommand.get(command);
  if (!engine) return "";
  const { keyId } = saved[engine];
  const profile = profiles.find(item => item.id === keyId);
  const account = engine === "codex" ? daemonAccount || selected(engine) : selected(engine);
  const identity = keyId ? "API Key" + (profile ? " · " + profile.name : "")
    : engine === "codex" && signedOut ? "未登录" : account.id + "@example.com";
  return (i18n.t("providers:items." + engine) || engine) + " · " + identity + "  (启动时的示例登录)";
}

let opening = false;
let started = false;
/** 使用主界面的新建按钮和托盘设置命令，先保留一个原账号的终端。 */
export function openSettings(handler) {
  if (started) return;
  const app = document.getElementById("root");
  let frame;
  /** 等项目和顶栏都载入目标引擎，避免直达其他引擎时先开出默认的 Codex 终端。 */
  function ready() {
    if (app.querySelector('[data-capture-group="terminal"]') || (params.has("missing") && app.querySelector("[data-proj-path]"))) {
      observer.disconnect();
      frame = requestAnimationFrame(() => {
        started = true;
        handler({ action: "settings" });
      });
      return;
    }
    const button = app.querySelector('[data-capture-group="tabs"] button[aria-label="新建代理"]');
    if (params.has("missing") || opening || !button || button.disabled) return;
    const name = i18n.t("providers:items." + firstEngine);
    const provider = app.querySelector('button[aria-pressed="true"] img[alt="' + name + '"]')?.closest("button");
    if (!provider) return;
    opening = true;
    // 顶栏点击同步更新新建终端读取的引擎，避免首帧仍引用旧值。
    provider.click();
    button.click();
  }
  const observer = new MutationObserver(ready);
  observer.observe(app, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "aria-pressed"] });
  ready();
  return () => { observer.disconnect(); cancelAnimationFrame(frame); };
}

/** 密钥模式不提供订阅快照。Grok 通过用量查询本身返回登录方式。 */
function getUsage(engine) {
  if (saved[engine].keyId) return engine === "grok" ? { ok: true, apiKey: true } : { ok: false };
  if (livePreview && engine === firstEngine && params.has("limited")) return { ok: false, error: "429" };
  const result = usageFor(engine, selected(engine));
  if (engine === "grok" && cursorGrok) {
    const { providerId, updatedAt, quota } = result.snapshot;
    return { ok: true, snapshot: { providerId, updatedAt, quota, source: "grok-cli" }, runtimeId: "preview-grok" };
  }
  return engine === "grok" ? { ...result, runtimeId: "preview-grok" } : result;
}

/** 与真实顶栏共享脱敏选择，预览宿主不提供密钥增删改接口。 */
const keys = {
  list: async () => ({ ok: true, state: { activeId: saved.antigravity.keyId, profiles } }),
  /** 从顶栏切换时立即应用到后续示例终端。 */
  async setActive({ id }) {
    if (id !== "" && !profiles.some(item => item.id === id)) return { ok: false };
    saved = draft = { ...saved, antigravity: { ...saved.antigravity, keyId: id } };
    return keys.list();
  },
};

export const previewHost = {
  accountPreview: {
    Panel,
    revision: 0,
    /** 只更新此页面内的示例状态，沿用真实顶栏的刷新事件。 */
    save() {
      saved = draft = Object.fromEntries(engines.map(({ id }) => [id, { ...draft[id], notice: null, next: null }]));
      previewHost.accountPreview.revision++;
      void runAntigravityKeyAction(keys.list);
      emitCodexAuthChanged("preview");
    },
    /** 放弃本次设置修改。 */
    cancel() { draft = saved; },
  },
  providers: {
    getUsageAuth: async id => ({ ok: true, apiKey: id !== "antigravity" && !!saved[id]?.keyId, runtimeId: "preview-" + id }),
  },
  claude: { getUsage: async () => getUsage("claude") },
  gemini: { getUsage: async () => getUsage("gemini") },
  antigravity: { keys, getUsage: async () => getUsage("antigravity") },
  grok: { getUsage: async () => getUsage("grok") },
  codex: {
    /** 密钥场景不提供订阅身份。 */
    async getAccountInfo() {
      if (signedOut) return { ok: true, info: { authMode: null } };
      const { id, plan } = selected("codex");
      return { ok: true, checkDaemon: !!daemonAccount && daemonAccount.id !== id,
        info: saved.codex.keyId ? { authMode: "apiKey" } : { authMode: "chatgpt", email: id + "@example.com", plan: plan.toLowerCase() } };
    },
    /** 为真实用量浮窗提供同一份示例额度。 */
    async getRateLimit() {
      if (saved.codex.keyId) return { ok: false };
      if (livePreview && firstEngine === "codex" && params.has("limited")) return { ok: false, error: "429" };
      const { primary, secondary } = selected("codex");
      return { ok: true, snapshot: { primary: usage(primary, 5, 2), secondary: usage(secondary, 168, 72) } };
    },
  },
};

/** 第一版预览只提供内存数据，直接使用桌面版的设置、确认框和顶栏。 */
export function useAccountFixtures(host) {
  // 首次提醒用普通设置入口，走与桌面版相同的确认及记住选择流程。
  if (params.has("notice")) delete host.accountPreview;
  else delete host.accountPreview.Panel;
  // 缺少引擎时展示真实安装卡片，点击安装只改变本页的清单。
  if (params.has("missing")) {
    const versions = {};
    const listeners = new Set();
    let active;
    let failOnce = params.get("missing") === "fail";
    /** 只返回已验证的示例组件，取消和重试不丢失已完成的步骤。 */
    host.providers.inspectInstall = async () => ({ ok: true, inventory: { platform: "windows", distro: "", winget: true, versions: { ...versions } } });
    /** 与桌面端相同的进度订阅，可在关掉设置再打开后继续查看。 */
    host.providers.onInstallProgress = listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    /** 仅终止当前的页面演示，不接触系统进程。 */
    host.providers.cancelInstall = async () => {
      active?.abort();
      return { ok: !!active };
    };
    /** 按照真实卡片确认的清单演示安装、验证和失败，绝不实际执行命令。 */
    host.providers.install = async request => {
      if (active) return { ok: false, error: "busy" };
      const { id } = request;
      const steps = ["pwsh", "git", "node"].filter(item => request[item]).concat(id);
      active = new AbortController();
      let log = "";
      try {
        for (const item of steps) {
          if (versions[item]) continue;
          for (const progress of [5, 30, 65, 90, 95, 100]) {
            const failure = failOnce && item === id && progress === 65;
            const verifying = progress === 95;
            if (progress === 100) versions[item] = "yes";
            const phase = failure ? "ENOTFOUND preview.invalid" : verifying ? "verifying" : progress === 100 ? "done" : "installing";
            log += "[preview] " + item + " · " + phase + " " + progress + "%\n";
            for (const listener of listeners) listener({ id, item, progress, verifying, log });
            if (failure) {
              failOnce = false;
              return { ok: false, error: "failed" };
            }
            await new Promise(resolve => setTimeout(resolve, 420));
            if (active.signal.aborted) return { ok: false, error: "cancelled" };
          }
        }
        return host.providers.inspectInstall();
      } finally {
        active = undefined;
      }
    };
  }
  // 模拟后台保留旧身份，确认重启后新建的示例终端才使用新账号。
  daemonAccount = selected("codex");
  host.codex.beforeLogin = async () => ({ ok: true });
  host.codex.inspectDaemon = async () => ({ ok: true, ticket: "preview", runtime: "native", terminals: ["sample-app · Codex"] });
  host.codex.restartDaemon = async () => {
    daemonAccount = selected("codex");
    return { ok: true };
  };
  if (params.has("empty")) for (const { id } of engines) saved[id].accounts[0].primary = 0;
  /** 单账号场景只限制入口指定的引擎。 */
  const single = id => id === firstEngine && params.has("single");
  /** 生成可恢复账号的示例信息，不包含凭据。 */
  const codexBackup = item => ({ id: item.id, email: item.id + "@example.com", plan: item.plan.toLowerCase(), status: "signed_in" });
  const backups = single("codex") ? [] : samples.codex.map(codexBackup);
  const seen = new Set();
  /** 仅修改示例身份，不启动任何外部程序。 */
  function choose(id, active) {
    const previous = selected(id);
    if (id === "codex") {
      if (!signedOut && !backups.some(item => item.id === previous.id)) backups.push(codexBackup(previous));
      signedOut = false;
    }
    seen.add(id + previous.id);
    saved = draft = { ...saved, [id]: { ...saved[id], active } };
    return { ok: true };
  }
  host.codex.listAuthBackups = async () => ({ ok: true, items: [...backups] });
  /** 备份查询独立返回各自的额度，失效时不再显示进度条。 */
  host.codex.getBackupUsage = async id => {
    const item = samples.codex.find(account => account.id === id);
    if (!item || item.expired) return { ok: true, expired: true };
    return { ok: true, snapshot: { primary: usage(item.primary, 5, 2), secondary: usage(item.secondary, 168, 72) } };
  };
  host.codex.applyAuthBackup = async ({ id }) => choose("codex", samples.codex.findIndex(item => item.id === id));
  host.codex.deleteAuthBackup = async ({ id }) => {
    const index = backups.findIndex(item => item.id === id);
    if (index >= 0) backups.splice(index, 1);
    return { ok: index >= 0 };
  };
  const removed = new Set();
  if (params.has("clearCache")) {
    let cacheBytes = 48 * 1024 ** 2;
    let hasSettingsRecords = true;
    host.storage = {
      /** 只统计示例缓存、设置记录和始终保留的其他数据。 */
      async getAppDataInfo() {
        return { ok: true, path: "CodexFlow（模拟目录）", collectedAt: Date.now(),
          totalBytes: cacheBytes + (hasSettingsRecords ? 5 : 2) * 1024 ** 2,
          dirCount: 1 + Number(!!cacheBytes) + (hasSettingsRecords ? 2 : 0),
          fileCount: 1 + Number(!!cacheBytes) + (hasSettingsRecords ? 4 : 0) };
      },
      /** 只清除本页的缓存与备份记录，已登录的示例账号仍可查看。 */
      async clearAppData({ preserveSettings } = {}) {
        const bytesFreed = cacheBytes + (hasSettingsRecords && preserveSettings === false ? 3 * 1024 ** 2 : 0);
        cacheBytes = 0;
        if (preserveSettings === false) {
          hasSettingsRecords = false;
          backups.length = 0;
          for (const { id } of engines) {
            const current = selected(id).id;
            for (const item of samples[id])
              if (item.id !== current) removed.add(id + item.id);
          }
        }
        return { ok: true, bytesFreed, note: hasSettingsRecords
          ? "模拟结果：已保留设置、账号备份及历史额度。"
          : "模拟结果：设置、账号备份及历史额度已清除。" };
      },
    };
  }
  /** 真实界面区分可直接恢复的登录和需要再次授权的历史账号。 */
  host.providers.accounts = async ({ providerId, action, id, expected, runtimeId }) => {
    const current = selected(providerId).id;
    if (saved[providerId].keyId) return { ok: false };
    if (providerId === "grok" && action !== "list" && (runtimeId !== "preview-grok" || expected !== current)) return { ok: false };
    if (action === "remove") {
      removed.add(providerId + id);
      return { ok: true };
    }
    if (action === "beforeLogin") return providerId === "grok"
      ? { ok: true, loginTicket: "preview-" + current } : { ok: false };
    if (action === "apply") return providerId === "grok" && !cursorGrok
      ? choose(providerId, samples[providerId].findIndex(item => item.id === id)) : { ok: false };
    if (providerId === "grok" && cursorGrok)
      return { ok: true, service: true, current, currentEmail: current + "@example.com", items: [], runtimeId: "preview-grok" };
    const items = samples[providerId].filter(item => item.id !== current && !removed.has(providerId + item.id)
      && (!single(providerId) || seen.has(providerId + item.id))).map(item => {
      const { snapshot } = usageFor(providerId, item);
      const observedAt = providerId === "grok" ? undefined : Date.now() - 15 * 60_000;
      return { id: item.id, email: snapshot.accountEmail, snapshot, observedAt };
    });
    return { ok: true, current, items, runtimeId: providerId === "grok" ? "preview-grok" : undefined };
  };
  const external = host.utils.openExternalConsole;
  host.utils.openExternalConsole = async args => {
    const id = args.providerId;
    if (!engines.some(item => item.id === id)) return external(args);
    if (id !== "grok" && id !== "codex" && (saved[id].keyId || args.runtimeId !== "preview-" + id)) return { ok: false };
    if (id === "grok" && (saved[id].keyId || args.loginTicket !== "preview-" + selected(id).id)) return { ok: false };
    const requested = samples[id].findIndex(item => args.loginHint === item.id + "@example.com");
    const next = requested >= 0 ? requested : saved[id].active ? 0 : 1;
    const accepted = await confirmAction({
      title: "模拟官方登录 · " + i18n.t("providers:items." + id),
      message: "仅在此页面切换为 " + samples[id][next].id + "@example.com，不会启动真实终端或修改登录。",
      confirmLabel: "模拟登录",
    });
    if (!accepted) return { ok: true };
    removed.delete(id + selected(id).id);
    samples[id][next].expired = false;
    const result = choose(id, next);
    if (id === "codex") emitCodexAuthChanged("settings-switch");
    // 模拟外部窗口返回。等设置页收下打开终端的回执，再触发一次核对。
    else requestAnimationFrame(() => requestAnimationFrame(() => window.dispatchEvent(new Event("focus"))));
    return result;
  };
}

/** 数字与进度条都表示剩余额度，过期身份不展示旧数据。 */
function Meter({ label, value }) {
  return <div className="account-meter">
    <div><span>{label}</span><strong>{value}%</strong></div>
    <div className="account-track"><div style={{ width: value + "%" }} data-low={value <= 10} /></div>
  </div>;
}

/** 作为真实设置弹窗的一个栏目，所有操作都停留在预览宿主。 */
function Panel({ theme }) {
  const { t } = useTranslation(["settings", "providers"]);
  const [engine, setEngine] = useState(lastEngine);
  const [states, setStates] = useState(draft);
  const state = states[engine];
  const { accounts, active, automatic, keyId } = state;
  const apiKey = Boolean(keyId);
  const hasProfiles = engine === "antigravity";
  const [first, second] = meters[engine] ?? ["fiveHours", "week"];
  const emptyDefault = !apiKey && !accounts[active].primary;
  const { notice, next } = !state.notice && emptyDefault ? exhaust(engine, { ...state, automatic: false }) : state;
  const warning = emptyDefault || ["limited", "keyLimited"].includes(notice);
  /** 返回设置页时继续显示上次浏览的引擎。 */
  function viewEngine(id) {
    lastEngine = id;
    setEngine(id);
  }
  /** 保存前只修改当前引擎的草稿，切换设置栏目仍可返回。 */
  function change(patch) {
    draft = { ...states, [engine]: { ...state, notice: null, next: null, ...patch } };
    setStates(draft);
  }
  /** 读取预览专属文案。 */
  function label(key, params) {
    return t("settings:accountPreview." + key, params);
  }
  /** 仅修改示例列表，模拟完成登录或切换默认账号。 */
  function select(index) {
    if (accounts[index].expired)
      change({ accounts: accounts.map((a, i) => i === index ? { ...a, expired: false } : a), notice: "verified", next: index });
    else change({ active: index, notice: accounts[index].primary ? "manual" : engine + "Empty", next: index });
  }
  return <div className="account-preview">
    <div className="settings-engines">
      {engines.map(item => <button type="button" key={item.id} aria-pressed={item.id === engine} onClick={() => viewEngine(item.id)}>
        <img width="19" height="19" src={theme === "dark" ? item.iconUrlDark : item.iconUrl} alt="" />
        <span className="truncate">{t(item.labelKey)}</span>
      </button>)}
    </div>
    <div className="account-toolbar">
      <div className="account-mode" role="group" aria-label={label("mode")}>
        <button type="button" aria-pressed={!apiKey} onClick={() => change({ keyId: "" })}>{label("subscription")}</button>
        <button type="button" aria-pressed={apiKey} onClick={() => change({ keyId: keyId || defaultKey(engine) })}><KeyRound size={13} />API Key</button>
      </div>
      <span><FlaskConical size={14} />{label("demo")}</span>
    </div>
    {apiKey ? <>
      <div className="settings-inset account-note">
        <KeyRound size={20} />
        <div>
          <strong>{label("keyTitle", { engine: t("providers:items." + engine) })}</strong>
          <p>{label(hasProfiles ? "keyProfiles" : "keyDetail")}</p>
        </div>
      </div>
      {hasProfiles && <div className="account-keys">
        <AntigravityKeyOptions keys={{ activeId: keyId, profiles }} select={id => change({ keyId: id, notice: id ? null : "follow" })} />
      </div>}
    </> : <>
      <div className="account-list" role="list">
        {accounts.map((account, i) => {
          const current = active === i;
          const empty = !account.primary;
          const unavailable = empty && (engine === "codex" || engine === "claude");
          const action = account.expired ? "verify" : unavailable ? "empty" : "choose";
          return <div role="listitem" key={account.id} className="account-row" data-active={current}>
            <div className="account-identity">
              <span aria-hidden="true">{account.id[0].toUpperCase()}</span>
              <div><strong>{account.id}@example.com</strong><p>{account.plan} · {label(account.expired ? "expired" : empty ? "resetTime" : "available")}</p></div>
            </div>
            {account.expired ? <p className="account-expired">{label("unverified")}</p> : <>
              <Meter label={label(first)} value={account.primary} />
              <Meter label={label(second)} value={account.secondary} />
            </>}
            {current ? <span className="account-current"><Check size={15} />{label("current")}</span> :
              <Button size="xs" variant="outline" disabled={unavailable} onClick={() => select(i)} aria-label={label(action) + " " + account.id + "@example.com"}>{label(action)}</Button>}
          </div>;
        })}
      </div>
      {engine === "codex" ? <label className="settings-toggle">
        <input type="checkbox" role="switch" checked={automatic} onChange={event => {
          const enabled = event.target.checked;
          change({ automatic: enabled, ...(enabled && emptyDefault ? exhaust(engine, { ...state, automatic: true }) : {}) });
        }} />
        <div><strong>{label("automatic")}</strong><p>{label("rule")}</p></div>
      </label> : <p className="account-hint">{label(engine)}</p>}
    </>}
    <div className="account-scenarios">
      <div className="account-actions">
        {!apiKey && <Button variant="secondary" size="xs" disabled={emptyDefault} onClick={() => change(exhaust(engine, state))}>
          <ArrowRightLeft size={14} />{label(meters[engine] ? engine + "Exhaust" : "exhaust")}
        </Button>}
        <Button variant="outline" size="xs" onClick={() => change({ notice: apiKey ? "keyLimited" : "limited" })}>{label("rateLimit")}</Button>
        <Button variant="ghost" size="xs" onClick={() => change(initial[engine])}><RotateCcw size={13} />{label("reset")}</Button>
      </div>
      <div className="account-result" role="status" data-warning={warning}>
        {warning ? <CircleAlert size={16} /> : <Check size={16} />}
        <span>{label(notice || (apiKey ? "keySafe" : "ready"), { account: accounts[next ?? active].id + "@example.com", engine: t("providers:items." + engine) })}</span>
        {notice === "suggest" && <Button size="xs" onClick={() => select(next)}>{label("switch")}</Button>}
      </div>
    </div>
  </div>;
}
