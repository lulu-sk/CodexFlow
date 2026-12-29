// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Bookmark, BookmarkCheck, Check, ChevronRight, LocateFixed, RefreshCw, SlidersHorizontal, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AgentModel, ModelCatalog, ModelListRequest } from "../../../electron/providers/modelCatalog";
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
  queued?: { choice: ModelChoice; effortOnly: boolean; failed?: boolean };
  pending?: ModelChoice & {
    started: number;
    sent: Promise<boolean>;
    effortOnly: boolean;
    deferred: boolean;
    nextSpeed?: string;
    adjustedModel?: ModelStatus;
  };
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

// Grok 启动时会先显示上次的型号，实测最长约 3 秒。满载时可能更久，误认后可手动刷新。
const GROK_SETTLE_MS = 4000;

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
  const [current, setCurrent] = useState<ModelStatus | undefined>(restored?.current ?? initial);
  const [previous, setPrevious] = useState(restored?.previous);
  const [waitingForStatus, setWaitingForStatus] = useState(!current && providerId !== "antigravity" && providerId !== "gemini");
  const [saved, setSaved] = useState(() => readModelChoice(key, providerId));
  const [list, showList] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(restored?.pending);
  const selected = pending ?? current;
  const [queue, setQueue] = useState(restored?.queued);
  const queued = queue?.choice;
  const [preview, setPreview] = useState<string>();
  const [probe, setProbe] = useState(0);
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
    return readModelStatus(providerId, receipt?.provider || receipt?.effort ? "" : latestScreen.current(), models, before, receipt, resumedClaude, pending?.id);
  }
  // 已发出的命令和之后的改选可以同时存在，切走时分别保留。
  useLayoutEffect(() => {
    if (ptyId && catalog) sessions?.set(ptyId, {
      catalog, loadedAt: loadedAt.current, current, previous,
      queued: queue, pending,
    });
  }, [sessions, ptyId, catalog, current, previous, pending, queue]);
  useEffect(() => {
    if (catalog && Date.now() - loadedAt.current < 300_000) return;
    const timer = setTimeout(() => void load(), providerId === "antigravity" ? 0 : 450);
    return () => clearTimeout(timer);
  }, [key]);
  // 启动时只读已渲染的几行状态栏，不另起引擎进程。
  useEffect(() => {
    if (!catalog || pending) return;
    const known = catalog.models.find(m => m.id === current?.id);
    // 只缺档位时允许补全同一模型，不能因重排把已确认的模型换掉。
    const missingEffort = current && !current.effort && !!known?.efforts.length;
    // Grok 的启动选择能在目录验证就直接采用。型号或档位已失效时引擎会改用别的，须按画面纠正。
    const settled = providerId !== "grok" ? current !== initial
      : !!current && !!known && canRestoreModel(providerId, known, current) && (current !== initial || !catalog.stale);
    if (current && settled && !missingEffort) return;
    // 满载时 Codex 的状态栏可能二十多秒后才出现，仍无结果时再补查两次。
    const delays = [200, 1200, 2300, 3300, 4500, 6500, 10000, 16000, 25000, ...(providerId === "codex" ? [40000, 60000] : [])];
    let cancelled = false;
    let seen: ModelStatus | undefined;
    let seenAt = 0;
    /** 读取一次当前型号，确认后停止其余探测。 */
    const check = async (i: number) => {
      const receipt = !current && hasSessionFile && !resumedClaude ? await readReceipt() : undefined;
      if (cancelled) return;
      let status = readStatus(catalog.models, current, receipt);
      if (providerId === "grok" && !(receipt && status)) {
        // 摘要缺失或对不上目录时改看状态栏。连续几次读到的都一致，且首尾隔得够久才采用，空屏重新计时。
        status = readStatus(catalog.models, current);
        if (!sameChoice(seen, status)) {
          seen = status;
          seenAt = Date.now();
        }
        if (status && Date.now() - seenAt < GROK_SETTLE_MS) {
          // 最后一次探测才读到结果时只追加一次复核，略微延后以免计时器提前触发。
          if (i === delays.length - 1) timers.push(setTimeout(() => void check(i + 1), GROK_SETTLE_MS + 100));
          status = undefined;
        }
      }
      if (status || i === 5) setWaitingForStatus(false);
      if (missingEffort && (!status?.effort || status.id !== current.id)) return;
      if (status) {
        // 先打开列表时仍要补上当前项，不能把正在点选的列表换成滑轨。
        const open = !missingEffort && !!panel.current?.matches(":popover-open");
        if (open && current) return;
        setCurrent(status);
        if (!missingEffort) showList(open);
        timers.forEach(clearTimeout);
      }
    };
    const timers = delays.map((delay, i) => setTimeout(() => void check(i), delay));
    return () => { cancelled = true; timers.forEach(clearTimeout); };
  }, [providerId, catalog, current, initial, pending, probe]);
  useEffect(() => {
    if (!message || !catalog) return;
    const timer = setTimeout(() => setMessage(""), 2600);
    return () => clearTimeout(timer);
  }, [message, catalog]);

  const models = catalog?.models ?? [];
  /** 从引擎的变体编号找回所属模型。 */
  const find = (id?: string) => models.find(m => m.id === id || (id && Object.values(m.variants ?? {}).includes(id)));
  const displayed = queued ?? selected;
  const model = find(displayed?.id);
  const levels = model?.efforts ?? [];
  const displayEffort = displayed?.effort ?? (pending && !queued ? current?.effort : undefined);
  const effort = preview ?? (displayEffort && levels.includes(displayEffort) ? displayEffort : undefined);
  const choice = model && chooseModel(model, effort);
  const pinned = sameChoice(saved, choice);
  const active = find(current?.id);
  const speed = current?.speed;
  const speeds = active?.speeds;
  const title = t("modelPicker.title");
  const bookmark = t(pinned ? "modelPicker.reset" : "modelPicker.save");
  const locked = loading || !!pending;
  const levelLocked = loading || (!!pending && !pending.effortOnly);
  const failed = queue?.failed;
  const planned = !failed && (queued ?? (pending?.deferred ? pending : undefined));
  const buttonModel = planned && (!current || model !== active) ? model ?? planned.id : current?.displayName ?? active ?? current?.id;
  const buttonLevel = preview ?? (planned || (pending && active === model) ? displayed?.effort : current?.effort);
  /** 预览和松手提交共用提示，避免切到高档位时短暂露出模型名。 */
  function usageHint(level?: string) {
    return level === "persistent" || level === "max" || level === "ultra" ? t("modelPicker.usage") : "";
  }
  const waiting = !failed && (!!queued || !!pending);
  const deferredHint = failed ? t("modelPicker.blocked") : busy && (queued || preview) ? t("modelPicker.deferred")
    : waiting ? t("modelPicker.switching") : "";
  const notice = (preview ? usageHint(preview) : message) || (!failed && deferredHint);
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
      let status = refresh || !current ? readStatus(next.models, current, receipt) : undefined;
      // Grok 摘要对不上目录时，手动刷新可看状态栏纠正。启动中的画面留给探测等它稳定。
      if (providerId === "grok" && !(receipt && status))
        status = refresh && current ? readStatus(next.models, current) : undefined;
      if (status) setCurrent(status);
      setCatalog(next);
      showList(refresh || (!catalog && providerId === "antigravity" && !!panel.current?.matches(":popover-open")));
      setSaved(readModelChoice(key, providerId));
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
    if (pending || queued || !catalog) return;
    // 慢启动或等待信任确认可能超过探测窗口，手动切换速度也不会写进项目书签。
    const missing = !current || (!current.effort && !!active?.efforts.length);
    // Grok 的画面要稳定后才能采用，重新走一轮启动探测。
    if (missing && providerId === "grok") setProbe(n => n + 1);
    const status = (missing || speeds?.length) && providerId !== "grok" ? readStatus(models, current) : undefined;
    if (!current && status) setCurrent(status);
    else if (current && status?.id === current.id && status.effort && !current.effort)
      setCurrent({ ...current, effort: status.effort, speed: status.speed ?? current.speed });
    else if (current && status?.speed && sameChoice(status, current) && status.speed !== current.speed)
      setCurrent({ ...current, speed: status.speed });
    showList(false);
    setSaved(readModelChoice(key, providerId));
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

  /** 异步写入即使在菜单卸载后失败，也能在返回时读到结果。 */
  async function submit(command: string, target?: AgentModel, choice?: ModelChoice) {
    try {
      return command === "/model" && target && choice ? await send(command, { model: target, choice }) : await send(command);
    } catch { return false; }
  }

  /** 忙时只记录目标，提交后把同一次写入交给原终端的回执检查。 */
  function apply(next: ModelChoice, effortOnly: boolean, nextSpeed?: string) {
    if (locked || (nextSpeed && (providerId !== "codex" || (nextSpeed !== "standard" && !speeds?.includes(nextSpeed))))) return;
    if (busy) {
      if (nextSpeed) return;
      setMessage(usageHint(next.effort));
      setQueue({ choice: next, effortOnly });
      return;
    }
    const command = nextSpeed ? "/model --speed=" + nextSpeed : modelCommand(providerId, next, effortOnly);
    const target = find(next.id);
    const deferred = next === queued;
    if (!command || (deferred && (!target || !canRestoreModel(providerId, target, next)))) {
      setQueue({ choice: next, effortOnly, failed: true });
      setMessage("");
      return;
    }
    setQueue(undefined);
    setMessage(nextSpeed ? "" : usageHint(next.effort));
    const started = Date.now();
    setPending({ ...next, started, sent: submit(command, target, next), effortOnly, deferred, nextSpeed });
  }

  // 重新挂载只接续原有写入和回执。Claude 的第二条命令有独立的时间戳和确认窗口。
  useEffect(() => {
    if (!pending) return;
    let cancelled = false;
    /** 只接受本次请求之后、与目标相符的回显。 */
    async function confirmModelSwitch(request: NonNullable<ModelSession["pending"]>) {
      const { started, nextSpeed, effortOnly, adjustedModel } = request;
      const target = find(request.id);
      const retainEffort = !request.effort && current?.effort && target?.efforts.includes(current.effort);
      let status = adjustedModel ?? current;
      let confirmed = false;
      const sent = await request.sent;
      if (cancelled) return;
      if (sent) {
        const fallbackAt = Date.now() + 450;
        let nextRead = 0;
        for await (const _ of modelResponseChecks()) {
          if (cancelled) return;
          let receipt;
          if (ptyId && Date.now() >= nextRead) {
            nextRead = Date.now() + 320;
            const result = await readReceipt();
            if (cancelled) return;
            if (result && result.at >= started) receipt = result;
          }
          if (!receipt && (resumedClaude || (ptyId && Date.now() < fallbackAt))) continue;
          const observed = readStatus(models, status, receipt);
          if (!observed || observed.id !== request.id) continue;
          status = observed;
          confirmed = (!request.effort || status.effort === request.effort) && (!nextSpeed || status.speed === nextSpeed);
          if (confirmed && (receipt?.model || !retainEffort || status.effort)) break;
          if (providerId === "claude" && !effortOnly && !adjustedModel && request.effort && !nextSpeed && !confirmed) {
            setPending({ ...request, adjustedModel: status, started: Date.now(),
              sent: submit(modelCommand(providerId, request, true)) });
            return;
          }
        }
      }
      if (cancelled) return;
      if (confirmed && status) {
        if (current && !nextSpeed && !sameChoice(current, status)) setPrevious(current);
      } else {
        // 失败时保留最新意图，等待用户处理终端输入，绝不自动重发。
        setQueue(latest => latest ? { ...latest, failed: true } : request.deferred ? {
          choice: { id: request.id, effort: request.effort }, effortOnly: effortOnly || !!adjustedModel, failed: true,
        } : undefined);
        setMessage(request.deferred ? "" : t(!sent ? "modelPicker.blocked" : providerId === "antigravity" ? "modelPicker.native" : "modelPicker.sent"));
      }
      setCurrent(status);
      setPending(undefined);
    }
    void confirmModelSwitch(pending).catch(() => {
      if (cancelled) return;
      setQueue(latest => ({ ...(latest ?? { choice: { id: pending.id, effort: pending.effort }, effortOnly: pending.effortOnly }), failed: true }));
      setPending(undefined);
    });
    return () => { cancelled = true; };
  }, [pending]);

  // 连点立即更新界面，只提交停下时的档位。上一条仍在处理时保留最后一次选择。
  useEffect(() => {
    if (!queue || queue.failed || busy || locked || preview) return;
    const timer = setTimeout(() => void apply(queue.choice, queue.effortOnly), 240);
    return () => clearTimeout(timer);
  }, [queue, locked, preview, busy, current, catalog]);

  /** 点回原档时撤销尚未发出的切换。 */
  function commitLevel(value: string) {
    if (!model || levelLocked || !panel.current?.matches(":popover-open")) return;
    const next = chooseModel(model, value);
    const changed = !sameChoice(next, selected);
    setMessage(changed ? usageHint(value) : "");
    // 先选新模型再拖档位时，仍需提交完整的模型切换命令。
    setQueue(changed ? { choice: next, effortOnly: queue?.effortOnly ?? true } : undefined);
  }

  // Agy 与 Gemini 的目录可先于当前型号展示。Agy 冷启动时也提供加载反馈。
  const starting = !catalog && !message;
  if ((starting && providerId !== "antigravity") || (catalog && !current && waitingForStatus)) return null;

  /** 过期书签不能遮挡可用的回退入口。 */
  function destination(option?: ModelChoice) {
    if (!option || sameChoice(option, displayed ?? current)) return;
    const model = find(option.id);
    if (model && canRestoreModel(providerId, model, option)) return { option, model };
  }
  const home = queued ? undefined : destination(saved);
  const target = home ?? ((pending || queued) && destination(current)) ?? destination(previous);
  const restoreLabel = queued && (busy || failed || !target) ? t("modelPicker.cancelDeferred") : target && [
    t(home ? "modelPicker.restore" : "modelPicker.back"), modelLabel(target.model), levelName(target.option.effort),
  ].filter(Boolean).join(" · ");
  const restoreButton = restoreLabel && (
    <button type="button" className="cf-model-restore" title={restoreLabel} aria-label={restoreLabel} disabled={locked}
      onClick={() => {
        showList(false);
        if (queued) {
          setQueue(undefined);
          setMessage("");
        } else if (target) void apply(target.option, false);
      }}>
      {home ? <LocateFixed size={16} strokeWidth={1.7}/> : <Undo2 size={16} strokeWidth={1.7}/>}
    </button>
  );

  // 清单决定入口，回执只决定勾选。书签、固定推理档和只改强度的回执都可能没有速度。
  const speedLocked = locked || busy || !!queued;
  const speedButton = providerId === "codex" && current && speeds?.length
    ? <SpeedPicker speed={speed} speeds={speeds} names={active?.speedNames} disabled={speedLocked}
        onSelect={value => void apply(current, false, value)}/>
    : providerId === "claude" && catalog?.claudeFast
      ? <button type="button" className="cf-speed-trigger" disabled={speedLocked} title={t("modelPicker.speed") + " · /fast"}
          aria-label={t("modelPicker.speed") + " · /fast"} onClick={async () => {
            if (await submit("/fast")) panel.current?.hidePopover();
            else setMessage(t("modelPicker.blocked"));
          }}><SpeedIcon/></button>
      : null;

  return <>
    <button type="button" ref={trigger} {...{ popovertarget: panelId }} className="cf-model-trigger" aria-haspopup="dialog"
      title={deferredHint || title} aria-label={current || queued ? undefined : title} onClick={prepareOpen}>
      {speed && speed !== "standard" && <span className="cf-speed-badge" aria-label={speed} role="img"><SpeedIcon speed={speed}/></span>}
      {buttonModel ? <span className="truncate">{modelLabel(buttonModel)}</span> : <SlidersHorizontal size={15}/>}
      {buttonLevel && <span className="cf-model-level" data-motion={appearance.motion} data-level={buttonLevel}>{levelName(buttonLevel)}</span>}
      {waiting && <span className="cf-model-waiting" data-motion={appearance.motion} role="img" aria-label={deferredHint}/>}
      {failed && <span className="cf-model-failed" role="status">{t("modelPicker.failed")}</span>}
    </button>
    <div id={panelId} ref={panel} {...{ popover: "auto" }} className="cf-model-panel" role="dialog" aria-label={title}>
      {queue?.failed && <div className="cf-model-retry">
        <span role="status">{t("modelPicker.blocked")}</span>
        <button type="button" disabled={locked || busy} onClick={() => apply(queue.choice, queue.effortOnly)}>{t("modelPicker.retry")}</button>
      </div>}
      {list || !model || !levels.length ? <div className="cf-model-list">
        <div className="cf-model-heading">
          <strong>{title}</strong>
          {speedButton}
          {saved ? <button type="button" title={t("modelPicker.reset")} aria-label={t("modelPicker.reset")} onClick={() => save()}><BookmarkCheck size={15}/></button>
            : choice && !levels.length && <button type="button" title={bookmark} aria-label={bookmark} onClick={() => save(choice)}><Bookmark size={15}/></button>}
          {restoreButton}
          <button type="button" disabled={locked || starting} title={[t("modelPicker.refresh"), catalog?.version].filter(Boolean).join(" · ")} aria-label={t("modelPicker.refresh")} onClick={() => void load(true)}>
            <RefreshCw size={14}/>
          </button>
        </div>
        {starting ? <p role="status">{t("modelPicker.loading")}</p>
          : (message || (!failed && deferredHint)) && <p role="status">{message || deferredHint}</p>}
        {catalog?.bundled && <p>{t("modelPicker.bundled")}</p>}
        {catalog?.stale && <p>{t("modelPicker.stale")}</p>}
        {warning && <p>{warning}</p>}
        {models.map(m => <ModelOption key={m.id} providerId={providerId} model={m} saved={saved} checked={model === m} disabled={locked} onClick={() => {
          showList(false);
          if (active === m && !current?.inferred) { setQueue(undefined); setMessage(""); return; }
          const next = chooseModel(m, m.defaultEffort ?? (m.variants ? m.efforts[0] : undefined));
          void apply(next, false);
        }}/>)}
      </div> : <div className="cf-model-controls" data-motion={appearance.motion} data-level={effort}>
        <div className="cf-model-header">
          <div className="cf-model-actions">
            {speedButton}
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
