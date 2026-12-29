// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelCatalog, ModelListRequest } from "../../../electron/providers/modelCatalog";
import type { EffortAppearance } from "@/lib/effort-appearance";
import { canRestoreModel, chooseModel, modelPreferenceKey, parseModelChoice, readModelChoice, type ModelChoice } from "@/lib/providers/model-selection";
import { useLatestRequest } from "@/lib/use-latest-request";
import { EffortSlider, levelName } from "./effort-slider";
import { modelLabel, ModelOption, sameChoice } from "./model-picker";

type Provider = ModelListRequest["providerId"];
export type WorktreeModelPlan = Map<Provider, (ModelChoice | undefined)[]>;

type Props = ModelListRequest & {
  name: string;
  count: number;
  appearance: EffortAppearance;
  plan: WorktreeModelPlan;
};

/** 引擎队列按引擎分组，减去组首位置得到实例下标。提交后复用和新建共用这份快照。 */
export function worktreeModelQueue(providers: Provider[], plan: WorktreeModelPlan) {
  return providers.map((id, index) => plan.get(id)?.[index - providers.indexOf(id)]);
}

/** 单项表示统一设置，多项按实例编号保存；空位始终跟随项目书签。 */
function readOverrides(key: string, provider: Provider): (ModelChoice | undefined)[] {
  try {
    const values = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(values)) return values.slice(0, 8).map(value => parseModelChoice(value, provider));
  } catch {}
  return [];
}

/** 只配置待启动的实例，直接沿用终端的模型目录、档位和项目书签。 */
export function WorktreeModelPicker({ providerId, projectId, terminal, distro, count, name, appearance, plan }: Props) {
  const { t } = useTranslation("terminal");
  const key = modelPreferenceKey(projectId, providerId, terminal, distro);
  const draftKey = "worktree." + key;
  const panelId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [saved, setSaved] = useState(() => readModelChoice(key, providerId));
  const [overrides, setOverrides] = useState(() => readOverrides(draftKey, providerId));
  const [slot, setSlot] = useState(0);
  const [preview, setPreview] = useState<string>();
  const [error, setError] = useState<"unsupported" | "unavailable" | "login">();
  const [loading, setLoading] = useState(false);
  const begin = useLatestRequest(key);

  /** 失败只提示并允许刷新，保留已选项，创建无需等待查询结束。 */
  async function load(refresh = false) {
    const valid = begin();
    setLoading(true);
    setError(undefined);
    try {
      const result = await window.host.providers.listModels({ providerId, projectId, terminal, distro, refresh });
      if (!valid()) return;
      if (result.ok) setCatalog(result.catalog);
      else setError(result.error);
    } catch {
      if (valid()) setError("unavailable");
    } finally {
      if (valid()) setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [key]);
  const models = catalog?.models ?? [];
  /** 读取中沿用已校验的偏好，读取失败或档位失效则退回默认。 */
  function available(choice?: ModelChoice) {
    if (!choice || (!catalog && error)) return;
    if (!catalog || models.some(m => canRestoreModel(providerId, m, choice))) return choice;
  }
  const home = available(saved);
  const choices = Array.from({ length: count }, (_, i) => available(overrides[overrides.length === 1 ? 0 : i]) ?? home);
  useLayoutEffect(() => {
    plan.set(providerId, choices);
    return () => { plan.delete(providerId); };
  }, [plan, providerId, choices]);

  const mixed = choices.some(choice => choice !== choices[0] && !sameChoice(choice, choices[0]));
  const active = slot <= count && count > 1 ? slot : 0;
  const choice = choices[Math.max(0, active - 1)];
  const model = models.find(m => choice ? canRestoreModel(providerId, m, choice) : m.id === catalog?.defaultId);
  const effort = choice?.effort ?? model?.defaultEffort;
  const level = preview ?? effort;
  const allMixed = mixed && !active;
  const selected = model && chooseModel(model, effort);
  const pinned = sameChoice(home, choice);
  const title = model ? modelLabel(model) : choice?.id || t("modelPicker.default");
  const summary = mixed ? t("modelPicker.mixed") : [title, levelName(effort)].filter(Boolean).join(" · ");

  /** 只在逐个修改时展开统一值，避免新增的实例沿用最后一次单独修改。 */
  function change(value?: ModelChoice) {
    const next = active
      ? Array.from({ length: 8 }, (_, i) => i === active - 1 ? value : overrides[overrides.length === 1 ? 0 : i])
      : [value];
    setOverrides(next);
    try {
      if (next.some(Boolean)) localStorage.setItem(draftKey, JSON.stringify(next));
      else localStorage.removeItem(draftKey);
    } catch { setError("unavailable"); }
  }

  /** 只有显式操作书签才影响本项目以后新开的普通终端。 */
  function bookmark() {
    if (!selected) return;
    try {
      if (pinned) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(selected));
      setSaved(pinned ? undefined : selected);
    } catch { setError("unavailable"); }
  }

  /** 用原生顶层弹窗避开对话框裁切，空间不足时向上展开。 */
  function prepareOpen(event: React.MouseEvent<HTMLButtonElement>) {
    const popup = panel.current;
    if (!popup) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    const above = below < 320 && rect.top > below;
    popup.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 272)) + "px";
    popup.style.top = above ? "auto" : rect.bottom + 14 + "px";
    popup.style.bottom = above ? window.innerHeight - rect.top + 7 + "px" : "auto";
    popup.style.maxHeight = Math.max(80, (above ? rect.top : below) - 22) + "px";
    setSaved(readModelChoice(key, providerId));
    setSlot(0);
    setPreview(undefined);
  }

  if (error === "unsupported" && !catalog) return null;
  return <div className="max-w-full" onClick={event => event.stopPropagation()}>
    <button type="button" {...{ popovertarget: panelId }} aria-haspopup="dialog" title={name + " · " + summary}
      aria-label={name + " · " + t("modelPicker.title") + " · " + summary} onClick={prepareOpen}
      className="flex h-[18px] max-w-full items-center gap-1 rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface-hover)] px-1.5 text-[10px] hover:border-[var(--cf-accent)]">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: `linear-gradient(120deg,${appearance.start},${appearance.end})` }}/>
      <span className="truncate">{mixed ? summary : title}</span>
      {!mixed && effort && <span className="shrink-0 text-[var(--cf-accent)]"> · {levelName(effort)}</span>}
      <ChevronDown size={10} className="shrink-0"/>
    </button>
    <div ref={panel} id={panelId} {...{ popover: "auto" }} role="dialog" aria-label={name + " · " + t("modelPicker.title")}
      className="cf-model-panel cursor-default">
      <div className="cf-model-list !max-h-none">
        <div className="cf-model-heading flex-wrap !h-auto">
          <strong className="truncate text-[var(--cf-text-primary)]">{name}{count > 1 && " × " + count}</strong>
          {count > 1 && <div className={`flex rounded-lg bg-[var(--cf-surface-hover)] p-0.5 text-xs ${count > 3 ? "order-last w-full" : ""}`}>
            {Array.from({ length: count + 1 }, (_, i) => <button key={i} type="button" aria-pressed={i === active}
              className="!min-w-0 flex-1 whitespace-nowrap px-1 first:flex-none first:px-2 aria-pressed:bg-[var(--cf-surface-solid)] aria-pressed:shadow-sm"
              onClick={() => setSlot(i)}>{i ? "#" + i : t("modelPicker.all")}</button>)}
          </div>}
          <button type="button" aria-label={t("modelPicker.refresh")} disabled={loading} onClick={() => void load(true)}>
            <RefreshCw size={13} className={loading ? "animate-spin" : ""}/>
          </button>
        </div>
        {error && <p role="status">{t(`modelPicker.${error}`)}</p>}
        {catalog?.bundled && <p>{t("modelPicker.bundled")}</p>}
        {catalog?.stale && <p>{t("modelPicker.stale")}</p>}
        <div className="mt-1 max-h-[150px] overflow-y-auto overscroll-contain">
          {models.map(m => <ModelOption key={m.id} providerId={providerId} model={m} saved={home}
            checked={!allMixed && model === m} onClick={() => {
              const initial = m.defaultEffort ?? (m.variants ? m.efforts[0] : undefined);
              change(chooseModel(m, m === model && effort ? effort : initial));
            }}/>)}
        </div>
      </div>
      {model && !allMixed && model.efforts.length > 1 && <div className="mx-3 border-t border-[var(--cf-border)] pt-2">
        <div className="flex justify-between text-xs text-[var(--cf-text-secondary)]">
          {t("modelPicker.effort")}<strong className="text-[var(--cf-accent)]">{levelName(level)}</strong>
        </div>
        <EffortSlider key={active + model.id} levels={model.efforts} value={level ?? ""} appearance={appearance}
          onPreview={setPreview} onCommit={value => change(chooseModel(model, value))}/>
        {model.efforts.length <= 4 && <div className="mt-1 flex justify-between text-[10px] text-[var(--cf-text-secondary)]">
          {model.efforts.map(value => <span key={value}>{levelName(value)}</span>)}
        </div>}
      </div>}
      <div className="flex items-center justify-between px-3 py-2 text-xs">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" className="accent-[var(--cf-accent)]" disabled={!selected || allMixed} checked={!allMixed && pinned} onChange={bookmark}/>
          {t("modelPicker.save")}
        </label>
        <button type="button" className="!text-[var(--cf-accent)]" onClick={() => change()}>{t("modelPicker.resetChoice")}</button>
      </div>
    </div>
  </div>;
}
