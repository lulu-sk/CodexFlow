import React from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ChevronDown,
  FolderOpen,
  Mic,
  MicOff,
  MousePointer2,
  MousePointerClick,
  PenLine,
  Settings2,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { Config, Source, ToolbarMode } from "../../../../electron/recording/region";
import { Btn, Divider, Label, Meter, MiniBars, Pop, Row, Seg, Slider, Switch, Tip } from "./recorder-controls";

/** 和方案 A 设置行对齐的精简键盘图标。 */
function Keyboard(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      {...props}
    >
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 15h10" />
    </svg>
  );
}

/** 开关 + 下拉箭头的组合按钮：点主体切换，点箭头看详情。 */
function Split({
  id,
  on,
  icon: Icon,
  offIcon: Off,
  label,
  level,
  onToggle,
  open,
  setOpen,
  up,
  children,
  tip,
  wide,
}: {
  id: string;
  on: boolean;
  icon: typeof Mic;
  offIcon: typeof Mic;
  label: string;
  level?: number;
  onToggle: () => void;
  open: boolean;
  setOpen: (next: boolean) => void;
  up: boolean;
  children: React.ReactNode;
  tip?: string;
  wide?: boolean;
}) {
  const { t } = useTranslation("capture");
  return (
    <div className="relative flex items-center">
      <Tip text={tip ?? (on ? t("barA.disable") : t("barA.enable"))} up={up}>
        <button
          data-rec={id}
          onClick={onToggle}
          aria-pressed={on}
          className={`flex h-8 items-center gap-1.5 rounded-l-apple-sm pl-2 pr-1.5 text-[13px] transition-colors duration-apple-fast ${on ? "bg-white/[0.09] text-white hover:bg-white/[0.14]" : "text-white/45 hover:bg-white/[0.06] hover:text-white/70"}`}
        >
          {on ? <Icon size={15} /> : <Off size={15} />}
          {label && <span className={on ? "" : "line-through decoration-white/30"}>{label}</span>}
          {level !== undefined && on && <MiniBars level={level} on />}
        </button>
      </Tip>
      <button
        data-rec={id + "-panel"}
        aria-label={t("barA.details", { label })}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`flex h-8 w-5 items-center justify-center rounded-r-apple-sm transition-colors ${on ? "bg-white/[0.09] hover:bg-white/[0.16]" : "hover:bg-white/[0.06]"} ${open ? "!bg-white/20" : ""} text-white/55`}
      >
        <ChevronDown size={12} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <Pop open={open} onClose={() => setOpen(false)} up={up} className={wide ? "w-80" : "w-72"}>
        {children}
      </Pop>
    </div>
  );
}

type Audio = { c: Config; levels?: number[] | null; gain: (i: number, value: number) => void };
/** 单个声源的音量行。 */
export function Volume({ c, gain, i, name, levels }: Audio & { i: number; name: string }) {
  const { t } = useTranslation("capture");
  const g = c.gains[i];
  /** 音量滑块和静音按钮共用同一路音源。 */
  const set = (v: number) => gain(i, v);
  return (
    <div className="mt-2 rounded-apple-sm bg-white/[0.04] p-2">
      <div className="flex items-center gap-2">
        <button
          data-rec={"mute-" + i}
          onClick={() => set(g ? 0 : 100)}
          className="text-white/70 hover:text-white"
          aria-label={g ? t("rec.mute") : t("barA.unmute")}
        >
          {g ? <Volume2 size={15} /> : <VolumeX size={15} className="text-[#ff453a]" />}
        </button>
        <Slider
          id={"gain-" + i}
          className="flex-1"
          value={g}
          max={200}
          onChange={set}
          label={t("barA.volume", { name })}
        />
        <span className="w-10 text-right text-[11px] tabular-nums text-white/55">{g}%</span>
      </div>
      {levels && <Meter level={Math.min(1, (levels[i] * g) / 10000)} className="ml-6 mt-1.5" />}
    </div>
  );
}

const deviceClass =
  "h-6 w-full min-w-0 appearance-none truncate rounded-apple-sm bg-white/[0.07] py-1 pl-2 pr-6 text-xs text-white/80 hover:bg-white/[0.12] [color-scheme:dark]";

/** 保留原生设备列表的键盘导航，收起时与方案 A 使用相同的下拉符号。 */
function DeviceSelect({ children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="relative inline-flex w-full">
      <select {...props} className={deviceClass}>
        {children}
      </select>
      <span aria-hidden className="pointer-events-none absolute right-2 top-1 text-xs text-white/40">
        ⌄
      </span>
    </span>
  );
}

/** 设备使用枚举时的真实标识，切换应用同时更新进程创建时间。 */
export function AppSelect({
  devices,
  pid,
  select,
}: {
  devices: Source[];
  pid: number;
  select: (source: Source) => void;
}) {
  const { t } = useTranslation("capture");
  return (
    <DeviceSelect
      value={pid || ""}
      aria-label={t("rec.appSound")}
      onChange={(e) => {
        const source = devices.find((d) => d.pid && d.pid === +e.target.value);
        if (source) select(source);
      }}
    >
      <option value="" disabled>
        {t("rec.choose")}
      </option>
      {devices
        .filter((d) => d.pid)
        .map((d) => (
          <option key={d.pid} value={d.pid}>
            {d.name} · {d.pid}
          </option>
        ))}
    </DeviceSelect>
  );
}

type Options = Audio & {
  toolbar: ToolbarMode;
  setToolbar: (mode: ToolbarMode) => void;
  devices: Source[];
  folder: string;
  space: string;
  delay: number;
  up: boolean;
  panel: string;
  open: (panel: string) => void;
  set: (patch: Partial<Config>) => void;
  count: (delay: number) => void;
  pick: () => void;
  draw: () => void;
  reopen: () => void;
};

/** 录制前的三个快捷开关和分层设置。 */
export function RecorderOptions({
  toolbar,
  setToolbar,
  c,
  devices,
  folder,
  space,
  delay,
  up,
  panel,
  open,
  set,
  count,
  pick,
  draw,
  reopen,
  levels,
  gain,
}: Options) {
  const { t } = useTranslation("capture");
  const sound = c.gains[0] >= 0 || c.gains[1] >= 0,
    mic = c.gains[2] >= 0,
    input = c.clicks || c.keys;
  const sys = c.gains[0] >= 0,
    app = c.gains[1] >= 0;
  const audio = { c, gain, levels };
  const soundBeforeMute = React.useRef({ pid: 0, birth: "", system: 100, app: -1 });
  const inputBeforeMute = React.useRef({ clicks: true, keys: true });
  /** 重新启用时恢复先前的来源，避免把指定应用录音扩大到整机。 */
  function toggleSound() {
    if (sound) {
      soundBeforeMute.current = { pid: c.pid, birth: c.birth, system: c.gains[0], app: c.gains[1] };
      set({ pid: 0, birth: "", gains: [-1, -1, c.gains[2]] });
    } else {
      const { pid, birth, system, app } = soundBeforeMute.current;
      set({ pid, birth, gains: [system, app, c.gains[2]] });
    }
  }
  /** 保留单独开启点击提示或快捷键提示的选择。 */
  function toggleInput() {
    if (input) {
      inputBeforeMute.current = { clicks: c.clicks, keys: c.keys };
      set({ clicks: false, keys: false, allKeys: false });
    } else set(inputBeforeMute.current);
  }
  /** 各快捷按钮共用弹层定位与切换逻辑。 */
  const pop = (name: string) => ({ up, open: panel === name, setOpen: (v: boolean) => open(v ? name : "") });
  /** 电平按选中音量换算成 0 到 1。 */
  const peak = (i: number) => Math.min(1, ((levels?.[i] ?? 0) * Math.max(0, c.gains[i])) / 10000);
  /** 选定麦克风后直接启用，指定应用录制不绑定单个播放设备。 */
  function device(isMic: boolean) {
    return (
      <DeviceSelect
        disabled={!isMic && app}
        value={isMic ? c.mic : app ? "" : c.device}
        aria-label={t(isMic ? "rec.mic" : "rec.system")}
        onChange={(e) =>
          set(
            isMic
              ? { mic: e.target.value, gains: [c.gains[0], c.gains[1], mic ? c.gains[2] : 100] }
              : { device: e.target.value },
          )
        }
      >
        <option value="">{t(!isMic && app ? "barA.allDevices" : "rec.default")}</option>
        {devices
          .filter((d) => d.mic === isMic)
          .map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
      </DeviceSelect>
    );
  }
  /** 需要两路以上音频才会生成独立轨道。 */
  const stems = c.gains.filter((v) => v >= 0).length > 1 && (
    <label className="mt-3 flex items-start gap-2 border-t border-white/10 pt-2.5 text-xs text-white/80">
      <input
        type="checkbox"
        data-rec="stems"
        checked={c.stems}
        onChange={(e) => set({ stems: e.target.checked })}
        className="mt-0.5 accent-[var(--cf-accent)]"
      />
      <span>
        {t("barA.stems")}
        <span className="block text-[11px] text-white/45">{t("barA.stemDesc")}</span>
      </span>
    </label>
  );
  return (
    <>
      <Split
        id="system"
        on={sound}
        icon={Volume2}
        offIcon={VolumeX}
        label={t("rec.system")}
        level={Math.max(peak(0), peak(1))}
        {...pop("sys")}
        wide
        onToggle={toggleSound}
      >
        <Label
          right={
            <Switch
              id="sys-toggle"
              on={sys}
              onChange={(v) => set({ gains: [v ? 100 : -1, c.gains[1], c.gains[2]] })}
              label={t(app ? "rec.other" : "barA.playback")}
            />
          }
        >
          {t(app ? "rec.other" : "barA.playback")}
        </Label>
        {device(false)}
        {sys && <Volume {...audio} i={0} name={t("rec.system")} />}
        <Label
          right={
            <Switch
              id="app"
              on={app}
              onChange={(v) => set({ pid: 0, birth: "", gains: [v ? -1 : c.gains[0], v ? 100 : -1, c.gains[2]] })}
              label={t("barA.app")}
            />
          }
        >
          {t("barA.app")}
        </Label>
        {app ? (
          <>
            <AppSelect devices={devices} pid={c.pid} select={(d) => set({ pid: d.pid!, birth: d.birth! })} />
            <Volume {...audio} i={1} name={t("rec.appSound")} />
            <div className="mt-1.5 text-[11px] leading-4 text-white/45">{t("rec.scope")}</div>
          </>
        ) : (
          <div className="text-[11px] leading-4 text-white/45">{t("barA.appDesc")}</div>
        )}
        {stems}
      </Split>
      <Split
        id="mic"
        on={mic}
        icon={Mic}
        offIcon={MicOff}
        label={t("rec.mic")}
        level={peak(2)}
        {...pop("mic")}
        onToggle={() => gain(2, mic ? -1 : 100)}
      >
        <Label>{t("rec.mic")}</Label>
        {device(true)}
        {mic ? (
          <Volume {...audio} i={2} name={t("rec.mic")} />
        ) : (
          <div className="mt-2 text-[11px] text-white/45">{t("barA.micDesc")}</div>
        )}
        {stems}
      </Split>
      <Split
        id="input"
        on={input}
        icon={MousePointerClick}
        offIcon={MousePointerClick}
        label={t("barA.input")}
        {...pop("input")}
        wide
        tip={t(input ? "barA.onHint" : "barA.offHint")}
        onToggle={toggleInput}
      >
        <Row
          id="clicks"
          icon={MousePointerClick}
          title={t("barA.clicks")}
          desc={t("barA.clickDesc")}
          on={c.clicks}
          onChange={(v) => set({ clicks: v })}
        />
        <Row
          id="keys"
          icon={Keyboard}
          title={t("barA.keys")}
          desc={t("barA.keyDesc")}
          on={c.keys}
          onChange={(v) => set({ keys: v, allKeys: false })}
        />
        {c.keys && c.editable && (
          <Seg
            className="mb-1 w-full"
            value={!!c.allKeys}
            onChange={(v) => set({ allKeys: v })}
            options={[
              { v: false, id: "shortcuts-only", label: t("barA.shortcutsOnly") },
              { v: true, id: "all-keys", label: t("barA.allKeys") },
            ]}
          />
        )}
        <Row
          id="cursor"
          icon={MousePointer2}
          title={t("barA.cursor")}
          on={c.cursor}
          onChange={(v) => set({ cursor: v })}
        />
        {input && (
          <>
            <Label>{t("barA.saveHint")}</Label>
            <Seg
              className="w-full"
              value={c.editable}
              onChange={(v) => set({ editable: v, allKeys: v && c.allKeys })}
              options={[
                { v: true, id: "editable", label: t("barA.editable") },
                { v: false, id: "direct", label: t("barA.direct") },
              ]}
            />
            <div className="mt-2 flex gap-1.5 rounded-apple-sm bg-[#ff9f0a]/10 p-2 text-[11px] leading-4 text-[#ffcf80]">
              <AlertTriangle size={13} className="mt-px shrink-0" />
              {t(c.allKeys ? "barA.allHint" : c.editable ? "barA.editHint" : "barA.directHint")}
            </div>
          </>
        )}
      </Split>
      <Divider />
      <div className="relative">
        <Btn
          data-rec="settings"
          tip={t("barA.settings")}
          up={!up}
          active={panel === "settings"}
          onClick={() => open(panel === "settings" ? "" : "settings")}
          className="!px-2"
        >
          <Settings2 size={15} />
          <span className="text-xs text-white/60">
            {t("barA.fps", { n: c.fps })}
            {delay ? " · " + t("barA.seconds", { n: delay }) : ""}
          </span>
        </Btn>
        <Pop open={panel === "settings"} onClose={() => open("")} up={up} align="right" className="w-80">
          <Label
            right={
              <button
                data-rec="draw"
                className="flex items-center gap-1 normal-case tracking-normal text-[#4da3ff] hover:underline"
                title={t("rec.fixed")}
                onClick={draw}
              >
                <PenLine size={12} />
                {t("barA.drawBefore")}
              </button>
            }
          >
            {t("barA.smooth")}
          </Label>
          <Seg
            className="w-full"
            value={c.fps}
            onChange={(v) => set({ fps: v })}
            options={[120, 60, 30, 15].map((v) => ({
              v,
              id: "fps-" + v,
              label: t("barA.fps", { n: v }),
              sub: v === c.fps ? t("barA.rate" + v) : undefined,
            }))}
          />
          {c.fps === 15 && <div className="mt-1.5 text-[11px] text-white/45">{t("barA.compat")}</div>}
          <Label>{t("barA.output")}</Label>
          <Seg<"share" | "hdr">
            className="w-full"
            value={c.output ?? "share"}
            onChange={(output) => set({ output })}
            options={[
              { v: "share", id: "share", label: t("barA.share") },
              { v: "hdr", id: "hdr", label: t("barA.preserve") },
            ]}
          />
          <Label>{t("barA.delay")}</Label>
          <Seg
            className="w-full"
            value={delay}
            onChange={count}
            options={[0, 3, 5].map((v) => ({
              v,
              id: "delay-" + v,
              label: v ? t("barA.seconds", { n: v }) : t("barA.none"),
            }))}
          />
          <Label>{t("barA.folder")}</Label>
          <button
            data-rec="folder"
            onClick={pick}
            title={folder}
            className="flex w-full items-center gap-2 rounded-apple-sm bg-white/[0.07] px-2 py-1.5 text-left text-xs hover:bg-white/[0.12]"
          >
            <FolderOpen size={14} className="shrink-0 text-[#ffd60a]" />
            <span className="min-w-0 flex-1 truncate">{folder}</span>
            <span className="text-white/40">{t("barA.change")}</span>
          </button>
          <div className="mt-1.5 flex justify-between text-[11px] text-white/45">
            <span>{space}</span>
            <button data-rec="reopen" className="text-[#4da3ff] hover:underline" onClick={reopen}>
              {t("rec.reopen")}
            </button>
          </div>
          <div className="mt-3 border-t border-white/10 pt-2">
            <label className="flex items-center justify-between text-xs">
              {t("barA.remote")}
              <span className="w-40">
                <DeviceSelect data-rec="remote" value={toolbar} onChange={e => setToolbar(e.target.value as ToolbarMode)}>
                  <option value="auto">{t("barA.autoBar")}</option>
                  <option value="show">{t("barA.showBar")}</option>
                  <option value="hide">{t("barA.hideBar")}</option>
                </DeviceSelect>
              </span>
            </label>
            <div className="mt-1 text-[11px] text-white/50">{t(toolbar === "hide" ? "barA.hiddenDesc" : toolbar === "auto" ? "barA.autoDesc" : "barA.remoteDesc")}</div>
          </div>
        </Pop>
      </div>
    </>
  );
}
