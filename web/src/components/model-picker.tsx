// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Bookmark, BookmarkCheck, Check, ChevronRight, LocateFixed, RefreshCw, SlidersHorizontal, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AgentModel, CodexSpeed, ModelCatalog, ModelListRequest } from "../../../electron/providers/modelCatalog";
import type { ModelReceipt } from "../../../electron/providers/modelReceipt";
import { canRestoreModel, chooseModel, modelCommand, modelPreferenceKey, readModelStatus, readModelChoice, type ModelStatus, type ModelChoice } from "@/lib/providers/model-selection";
import { useLatestRequest } from "@/lib/use-latest-request";
import { modelResponseChecks } from "@/lib/providers/model-terminal";
import type { EffortAppearance } from "@/lib/effort-appearance";
import { EffortSlider, levelName } from "./effort-slider";
import { SpeedIcon, SpeedPicker } from "./model-speed";

export type ModelSession = {
  catalog: ModelCatalog;
  loadedAt: number;
  current?: ModelStatus;
  previous?: ModelChoice;
  pending?: ModelChoice & { started: number };
};

type Props = ModelListRequest & {
  sessions?: Map<string, ModelSession>;
  appearance: EffortAppearance;
  initial?: ModelChoice;
  resumed?: boolean;
  busy: boolean;
  send: (command: string, target?: { model: AgentModel; choice: ModelChoice }) => Promise<boolean>;
  screen: () => string;
};

/** 缩短引擎已经展示的品牌前缀，保留实际模型编号用于提交。 */
export function modelLabel(model: AgentModel | string) {
  // Grok 允许任意自定义名称，优先展示目标编号，原名称仍用于匹配终端回显。
  if (typeof model !== "string" && (model.targetId || /^grok-/i.test(model.id)))
    return (model.targetId ?? model.id).replace(/^grok-/i, "Grok ");
  const name = typeof model === "string" ? model : model.name;
  if (!/^GPT-\d/i.test(name)) return name;
  return name.slice(4).replace(/(\d)-([a-z])/i, (_, number, letter) => number + " " + letter.toUpperCase());
}

/** 回退只比较模型和档位，速度由当前会话独立控制。 */
export function sameChoice(a?: ModelChoice, b?: ModelChoice) {
  return !!a && a.id === b?.id && a.effort === b.effort;
}

/** 两处选择器都只标出项目书签，勾号单独表示当前选择。 */
export function ModelOption({ providerId, model, saved, checked, disabled, onClick }: {
  providerId: ModelListRequest["providerId"];
  model: AgentModel;
  saved?: ModelChoice;
  checked: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation("terminal");
  return <button type="button" className="cf-model-option aria-pressed:bg-[var(--cf-surface-hover)]"
    title={model.id} aria-pressed={checked} disabled={disabled} onClick={onClick}>
    <span className="truncate">{modelLabel(model)}</span>
    {model.targetId && <small className="truncate">{model.id}</small>}
    {saved && canRestoreModel(providerId, model, saved) &&
      <small className="shrink-0" title={levelName(saved.effort)}>{t("modelPicker.projectDefault")}</small>}
    {checked && <Check size={15} className="shrink-0 text-[var(--cf-accent)]"/>}
  </button>;
}

/** 拖动只改变预览，松手才向当前终端提交一次。 */
export function ModelPicker({ providerId, projectId, terminal, distro, ptyId, initial, resumed, busy, send, screen, appearance, sessions }: Props) {
  const { t } = useTranslation("terminal");
  const key = modelPreferenceKey(projectId, providerId, terminal, distro);
  const begin = useLatestRequest(key);
  const panelId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restored = useRef(ptyId ? sessions?.get(ptyId) : undefined).current;
  const [catalog, setCatalog] = useState(restored?.catalog);
  const loadedAt = useRef(restored?.loadedAt ?? 0);
  const [selected, select] = useState<ModelChoice | undefined>(restored?.current ?? initial);
  const [current, setCurrent] = useState<ModelStatus | undefined>(restored?.current ?? initial);
  const [previous, setPrevious] = useState(restored?.previous);
  const [waitingForStatus, setWaitingForStatus] = useState(!current);
  const [saved, setSaved] = useState(() => readModelChoice(key));
  const [list, showList] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState<"model" | "effort">();
  const requested = useRef<ModelSession["pending"]>(undefined);
  const [queued, setQueued] = useState<ModelChoice>();
  const [preview, setPreview] = useState<string>();
  const latestScreen = useRef(screen);
  latestScreen.current = screen;
  const resumedClaude = providerId === "claude" && !!resumed;
  const hasSessionFile = resumedClaude || providerId === "grok" || (providerId === "codex" && resumed);
  /** 恢复和切换共用同一终端绑定的读取入口，不扫描项目目录。 */
  async function readReceipt() {
    if (!ptyId) return;
    const result = await window.host.providers.modelReceipt?.(ptyId).catch(() => undefined);
    if (result?.ok) return result.receipt;
  }
  /** 切换后优先使用会话回执，恢复时忽略重放的旧命令。 */
  function readStatus(models: AgentModel[], before?: ModelStatus, receipt?: ModelReceipt) {
    return readModelStatus(providerId, receipt?.provider || receipt?.effort ? "" : latestScreen.current(), models, before, receipt, resumedClaude);
  }
  // 切换标签、项目或全屏输入会卸载菜单。只保留终端状态，不恢复手势或重发命令。
  useLayoutEffect(() => {
    if (ptyId && catalog) sessions?.set(ptyId, { catalog, loadedAt: loadedAt.current, current, previous, pending: sending ? requested.current : undefined });
  }, [sessions, ptyId, catalog, current, previous, sending]);
  useEffect(() => {
    if (catalog && Date.now() - loadedAt.current < 300_000) return;
    const timer = setTimeout(() => void load(), 450);
    return () => clearTimeout(timer);
  }, [key]);
  // 启动时只读已渲染的几行状态栏，不另起引擎进程。
  useEffect(() => {
    if (!catalog || sending) return;
    // 只缺档位时允许补全同一模型，不能因重排把已确认的模型换掉。
    const missingEffort = current && !current.effort && catalog.models.some(m => m.id === current.id && m.efforts.length);
    const pending = current === restored?.current ? restored?.pending : undefined;
    if (current && current !== initial && !missingEffort && !pending) return;
    const delays = [200, 1200, 2300, 3300, 4500, 6500, 10000, 16000, 25000];
    let cancelled = false;
    const timers = delays.map((delay, i) => setTimeout(async () => {
      // 切换途中离开再回来，只接收本次点击之后的新回执，不重发命令。
      const receipt = pending || (!current && hasSessionFile && !resumedClaude) ? await readReceipt() : undefined;
      if (cancelled) return;
      const fresh = !pending || (receipt && receipt.at >= pending.started) ? receipt : undefined;
      const status = pending && resumedClaude && !fresh ? undefined : readStatus(catalog.models, current, fresh);
      if (status || i === 5) setWaitingForStatus(false);
      if (pending && (status?.id !== pending.id || (pending.effort && status.effort !== pending.effort))) return;
      if (!pending && missingEffort && (!status?.effort || status.id !== current.id)) return;
      if (status && (missingEffort || !panel.current?.matches(":popover-open"))) {
        setCurrent(status);
        select(status);
        if (!missingEffort) showList(false);
        timers.forEach(clearTimeout);
      }
    }, delay));
    return () => { cancelled = true; timers.forEach(clearTimeout); };
  }, [providerId, catalog, current, initial, sending, restored]);
  useEffect(() => {
    if (!message || !catalog) return;
    const timer = setTimeout(() => setMessage(""), 2600);
    return () => clearTimeout(timer);
  }, [message, catalog]);

  const models = catalog?.models ?? [];
  /** 从引擎的变体编号找回所属模型。 */
  const find = (id?: string) => models.find(m => m.id === id || (id && Object.values(m.variants ?? {}).includes(id)));
  const model = find(selected?.id);
  const levels = model?.efforts ?? [];
  const effort = preview ?? queued?.effort ?? (selected?.effort && levels.includes(selected.effort) ? selected.effort : undefined);
  const choice = model && chooseModel(model, effort);
  const pinned = sameChoice(saved, choice);
  const active = find(current?.id);
  const speed = current?.speed;
  const speeds = active?.speeds;
  const title = t("modelPicker.title");
  const bookmark = t(pinned ? "modelPicker.reset" : "modelPicker.save");
  const locked = loading || !!sending;
  const levelLocked = loading || sending === "model";
  const buttonLevel = preview ?? queued?.effort ?? (sending && active === model ? selected?.effort : current?.effort);
  /** 预览和松手提交共用提示，避免切到高档位时短暂露出模型名。 */
  function usageHint(level?: string) {
    return level === "persistent" || level === "max" || level === "ultra" ? t("modelPicker.usage") : "";
  }
  const notice = preview ? usageHint(preview) : message;
  const hint = effort === "persistent" ? t("modelPicker.persistent") : usageHint(effort);
  const warning = providerId === "claude" || providerId === "antigravity" || (providerId === "grok" && !effort)
    ? t("modelPicker.persists") : "";

  /** 后台填充目录，刷新时保留原内容。 */
  async function load(refresh = false) {
    const valid = begin();
    setLoading(true);
    if (!refresh || catalog) setMessage("");
    try {
      const request = { providerId, projectId, terminal, distro, ptyId, refresh };
      let result = await window.host.providers.listModels(request);
      // 冷启动时 WSL 会话可能尚未登记，短暂等待后仅补查一次。
      if (terminal === "wsl" && !refresh && !result.ok && result.error === "unavailable") {
        await new Promise(resolve => setTimeout(resolve, 1800));
        if (!valid()) return;
        result = await window.host.providers.listModels(request);
      }
      if (!valid()) return;
      if (!result.ok) {
        setMessage(t(`modelPicker.${result.error}`));
        return;
      }
      const next = result.catalog;
      loadedAt.current = Date.now();
      setMessage("");
      // 自动更新目录不重判会话，手动刷新时才允许从终端重新同步。
      const receipt = hasSessionFile && (refresh || !current) ? await readReceipt() : undefined;
      if (!valid()) return;
      const status = refresh || !current ? readStatus(next.models, current, receipt) : undefined;
      if (status) setCurrent(status);
      setCatalog(next);
      const value = status ?? current;
      const known = next.models.some(m => m.id === value?.id || Object.values(m.variants ?? {}).includes(value?.id ?? ""));
      select(known ? value : undefined);
      showList(refresh);
      setSaved(readModelChoice(key));
    } catch {
      if (valid()) setMessage(t("modelPicker.unavailable"));
    } finally {
      if (valid()) setLoading(false);
    }
  }

  /** 以按钮右边缘为锚点，档位名称变化时滑轨不移动。 */
  function prepareOpen() {
    const popup = panel.current;
    if (!popup || !trigger.current || popup.matches(":popover-open")) return;
    const rect = trigger.current.getBoundingClientRect();
    popup.style.right = Math.max(8, window.innerWidth - rect.right) + "px";
    popup.style.bottom = (window.innerHeight - rect.top + 6) + "px";
    popup.style.maxHeight = Math.max(80, rect.top - 15) + "px";
    setPreview(undefined);
    if (sending || queued || !catalog) return;
    // 慢启动或等待信任确认可能超过探测窗口。打开时仅补缺失的同模型档位。
    const status = !current || (!current.effort && active?.efforts.length) ? readStatus(models, current) : undefined;
    const value = !current ? status : status?.id === current.id && status.effort ? { ...current, effort: status.effort } : current;
    if (value && value !== current) setCurrent(value);
    select(value);
    showList(false);
    setSaved(readModelChoice(key));
    setMessage("");
    if (Date.now() - loadedAt.current >= 300_000) void load();
  }

  /** 书签独立设置项目默认值，不改变运行中的会话。 */
  function save(value?: ModelChoice) {
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value));
      else localStorage.removeItem(key);
      setSaved(value);
      setMessage(t(value ? "modelPicker.saved" : "modelPicker.resetDone"));
    } catch { setMessage(t("modelPicker.unavailable")); }
  }

  /** 只在终端明确回显后更新外部按钮，不把命令发送等同于切换成功。 */
  async function apply(next: ModelChoice, effortOnly: boolean, nextSpeed?: CodexSpeed) {
    if (locked || (nextSpeed && (providerId !== "codex" || (nextSpeed !== "standard" && !speeds?.includes(nextSpeed))))) return;
    setQueued(undefined);
    const command = nextSpeed ? "/model --speed=" + nextSpeed : modelCommand(providerId, next, effortOnly);
    if (!command || busy) { setMessage(t("modelPicker.blocked")); return; }
    const before = current;
    const target = find(next.id);
    // 只换模型时，若引擎暂时隐藏档位，沿用当前仍受支持的档位做预览。
    const retained = !next.effort && target && before?.effort && target.efforts.includes(before.effort)
      ? before.effort : undefined;
    select(retained ? { ...next, effort: retained } : next);
    let started = Date.now();
    requested.current = { ...next, started };
    setSending(effortOnly ? "effort" : "model");
    if (!effortOnly) setMessage(nextSpeed ? "" : usageHint(next.effort));
    try {
      const sent = command === "/model" && target ? await send(command, { model: target, choice: next }) : await send(command);
      if (!sent) { setQueued(undefined); select(current); setMessage(t("modelPicker.blocked")); return; }
      let adjust = providerId === "claude" && !effortOnly && !!next.effort;
      let status = current;
      let confirmed = false;
      let fallbackAt = Date.now() + 450;
      let nextRead = 0;
      let checks = modelResponseChecks();
      while (!(await checks.next()).done) {
        if (!trigger.current) return;
        // 先等当前终端的文件或原生命令回执。旧版缺少回执时才尝试状态栏。
        let receipt;
        if (ptyId && Date.now() >= nextRead) {
          nextRead = Date.now() + 320;
          const result = await readReceipt();
          if (!trigger.current) return;
          if (result && result.at >= started) receipt = result;
        }
        if (!receipt && (resumedClaude || (ptyId && Date.now() < fallbackAt))) continue;
        const observed = readStatus(models, status, receipt);
        // 只接收目标模型的回显，旧消息或其他模型不能在超时后覆盖已确认值。
        if (!observed || observed.id !== next.id) continue;
        status = observed;
        confirmed = (!next.effort || status.effort === next.effort)
          && (!nextSpeed || status.speed === nextSpeed);
        // 档位单独刷新时保留原显示，等新状态完整后再解锁，不短暂跳到第一档。
        if (confirmed && (receipt?.model || !retained || status.effort)) break;
        if (adjust) {
          adjust = false;
          started = Date.now();
          nextRead = 0;
          if (!await send(modelCommand(providerId, next, true))) break;
          // 恢复书签需要第二条命令，等待它回显的时间不能占用确认档位的时限。
          checks = modelResponseChecks();
          fallbackAt = Date.now() + 450;
        }
      }
      if (confirmed && status) {
        if (before && !nextSpeed && !sameChoice(before, status)) setPrevious(before);
      } else {
        // 旧请求未获终端确认，不再向未知状态的会话追加命令。
        setQueued(undefined);
        setMessage(t(command === "/model" ? "modelPicker.native" : "modelPicker.sent"));
      }
      setCurrent(status);
      select(status);
    } catch { setQueued(undefined); select(current); setMessage(t("modelPicker.blocked")); }
    finally { setSending(undefined); }
  }

  // 连点立即更新界面，只提交停下时的档位。上一条仍在处理时保留最后一次选择。
  useEffect(() => {
    if (!queued || sending || preview) return;
    const timer = setTimeout(() => void apply(queued, true), 240);
    return () => clearTimeout(timer);
  }, [queued, sending, preview, busy]);

  /** 点回原档时撤销尚未发出的切换。 */
  function commitLevel(value: string) {
    if (!model || levelLocked || !panel.current?.matches(":popover-open")) return;
    const changed = value !== selected?.effort;
    setMessage(usageHint(value));
    setQueued(changed ? chooseModel(model, value) : undefined);
  }

  // 首次读取期间不显示入口；失败后保留可重试的图标。
  if ((!catalog && !message) || (catalog && !current && waitingForStatus)) return null;

  // 选定就切换图标，等待终端回显时沿用原组合，失败时随选中项一起回滚。
  const displayed = queued ?? selected ?? current;
  /** 过期书签不能遮挡可用的回退入口。 */
  function destination(option?: ModelChoice) {
    if (!option || sameChoice(option, displayed)) return;
    const model = find(option.id);
    if (model && canRestoreModel(providerId, model, option)) return { option, model };
  }
  const home = destination(saved);
  const target = home ?? ((sending || queued) && destination(current)) ?? destination(previous);
  const restoreLabel = target && [t(home ? "modelPicker.restore" : "modelPicker.back"), modelLabel(target.model),
    levelName(target.option.effort)].filter(Boolean).join(" · ");
  const restoreButton = target && (
    <button type="button" className="cf-model-restore" title={restoreLabel} aria-label={restoreLabel} disabled={locked}
      onClick={() => {
        showList(false);
        if (queued && sameChoice(target.option, selected)) {
          setQueued(undefined);
          setMessage("");
        } else void apply(target.option, false);
      }}>
      {home ? <LocateFixed size={16} strokeWidth={1.7}/> : <Undo2 size={16} strokeWidth={1.7}/>}
    </button>
  );

  return <>
    <button type="button" ref={trigger} {...{ popovertarget: panelId }} className="cf-model-trigger" aria-haspopup="dialog" title={title} aria-label={current ? undefined : title} onClick={prepareOpen}>
      {speed && speed !== "standard" && <span className="cf-speed-badge" aria-label={speed} role="img"><SpeedIcon speed={speed}/></span>}
      {current ? <span className="truncate">{modelLabel(current.displayName ?? active ?? current.id)}</span> : <SlidersHorizontal size={15}/>}
      {buttonLevel && <span className="cf-model-level" data-motion={appearance.motion} data-level={buttonLevel}>{levelName(buttonLevel)}</span>}
    </button>
    <div id={panelId} ref={panel} {...{ popover: "auto" }} className="cf-model-panel" role="dialog" aria-label={title}>
      {list || !model || !levels.length ? <div className="cf-model-list">
        <div className="cf-model-heading">
          <strong>{title}</strong>
          {saved ? <button type="button" title={t("modelPicker.reset")} aria-label={t("modelPicker.reset")} onClick={() => save()}><BookmarkCheck size={15}/></button>
            : current && active && !active.efforts.length && <button type="button" title={bookmark} aria-label={bookmark} onClick={() => save(current)}><Bookmark size={15}/></button>}
          {restoreButton}
          <button type="button" disabled={locked} title={[t("modelPicker.refresh"), catalog?.version].filter(Boolean).join(" · ")} aria-label={t("modelPicker.refresh")} onClick={() => void load(true)}>
            <RefreshCw size={14}/>
          </button>
        </div>
        {message && <p role="status">{message}</p>}
        {catalog?.bundled && <p>{t("modelPicker.bundled")}</p>}
        {catalog?.stale && <p>{t("modelPicker.stale")}</p>}
        {warning && <p>{warning}</p>}
        {models.map(m => <ModelOption key={m.id} providerId={providerId} model={m} saved={saved} checked={model === m} disabled={locked} onClick={() => {
          showList(false);
          if (find(current?.id) === m && !current?.inferred) { select(current); return; }
          const next = chooseModel(m, m.defaultEffort ?? (m.variants ? m.efforts[0] : undefined));
          void apply(next, false);
        }}/>)}
      </div> : <div className="cf-model-controls" data-motion={appearance.motion} data-level={effort}>
        <div className="cf-model-header">
          <div className="cf-model-actions">
            {speed && speeds?.length && current ? <SpeedPicker speed={speed} speeds={speeds} disabled={locked || !!queued}
              onSelect={value => void apply(current, false, value)}/> : null}
            <button type="button" title={bookmark} aria-label={bookmark} aria-pressed={pinned} disabled={locked} onClick={() => save(pinned ? undefined : choice)}>
              <Bookmark size={15} fill={pinned ? "currentColor" : "none"}/>
            </button>
          </div>
          <button type="button" className="cf-model-name" disabled={locked} onClick={() => { setMessage(""); showList(true); }} title={hint || warning || title}>
            <strong>{levelName(effort) || t("modelPicker.effort")}</strong>
            <span aria-live="polite">
              <span className="truncate">{notice || modelLabel((active === model && current?.displayName) || model)}</span>{!notice && <ChevronRight size={12}/>}
            </span>
          </button>
          {restoreButton}
        </div>
        {levels.length > 1 && <EffortSlider levels={levels} value={effort ?? ""} appearance={appearance} locked={levelLocked}
          onPreview={value => { setMessage(""); setPreview(value); }} onCommit={commitLevel}/>}
      </div>}
    </div>
  </>;
}
