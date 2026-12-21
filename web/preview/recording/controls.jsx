// SPDX-License-Identifier: Apache-2.0
import React, { useLayoutEffect, useRef, useState } from "react";
import {
  AppWindow, ArrowLeft, ChevronDown, ChevronRight, Circle, Ellipsis, FolderOpen, GripVertical, Keyboard,
  Mic, MicOff, Minus, Monitor, MousePointer2, Pause, PencilLine, Play, RotateCcw, Scan, Settings2,
  SlidersHorizontal, Square, Timer, Trash2, Undo2, Video, Volume2, VolumeX, X
} from "lucide-react";
import { clamp } from "../../src/features/capture/geometry";
import { recordingBitrate } from "../../../electron/recording/encoding";
import { drag, tools } from "./area";

const sources = [
  ["系统声音", Volume2, VolumeX, ["默认扬声器", "耳机"]],
  ["指定应用", AppWindow, AppWindow, ["CodexFlow", "浏览器", "音乐播放器"]],
  ["麦克风", Mic, MicOff, ["默认麦克风", "耳麦"]]
];

/** 把时间显示为分秒。 */
export function clock(ms) {
  return [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map(n => String(n).padStart(2, "0")).join(":");
}

/** 整行可点击，保留原生复选框的键盘和读屏行为。 */
function Toggle({ label, checked, onChange, disabled, children }) {
  return <label className="rc-row rc-toggle">{children}{label}
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={onChange} />
  </label>;
}

/** 将次级面板放在当前按钮附近，尽量避开录制控制。 */
function Popover({ anchor, title, close, children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const bar = el.parentElement;
    /** 面板高度随设备或设置而变化。 */
    function place() {
      const r = bar.getBoundingClientRect();
      const target = anchor.current?.isConnected ? anchor.current.getBoundingClientRect() : r;
      const above = r.top > innerHeight - r.bottom;
      el.style.maxHeight = Math.max(150, (above ? r.top - 54 : innerHeight - r.bottom) - 20) + "px";
      el.style.left = clamp((target.left + target.right - el.offsetWidth) / 2, 8, innerWidth - el.offsetWidth - 8) + "px";
      el.style.top = clamp(above ? r.top - el.offsetHeight - 10 : r.bottom + 10, 8, innerHeight - el.offsetHeight - 8) + "px";
    }
    place();
    el.querySelector("button")?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [title]);
  return <section className="rc-panel rc-pop" ref={ref} aria-label={title}>
    <div className="rc-row rc-head"><strong>{title}</strong><button title="关闭选项" aria-label="关闭选项" onClick={close}><X /></button></div>
    {children}
  </section>;
}

/** 两个方案共享设置和状态。浮条在按钮旁展开，侧栏进入下一级。 */
export function Controls({ side, area, full, setFull, stage, elapsed, config: c, update, allowed, panel, open,
  marks, undo, tool, select, caption, write, start, close, pause, stop, hide, ask, reopen }) {
  const live = stage !== "ready", paused = stage === "paused";
  const compact = !side && innerWidth < (live ? 760 : 930);
  const ref = useRef(null), anchor = useRef(null);
  const [position, move] = useState(null);
  const tracks = c.gains.filter(g => g >= 0).length;
  const rate = recordingBitrate(area.w, area.h, c.fps) + (tracks ? 128000 : 0) + (tracks > 1 && c.stems ? tracks * 128000 : 0);
  const minutes = Math.floor(8 * 1024 ** 3 * 8 / rate / 60);
  const remaining = (minutes >= 60 ? Math.floor(minutes / 60) + " 小时 " : "") + minutes % 60 + " 分";
  const sound = c.gains.some(g => g > 0);
  const scope = full ? "全屏" : "区域";
  const input = c.clicks || c.keys;
  useLayoutEffect(() => {
    const bar = ref.current;
    /** 首选选区下方或右侧，放不下时限制在当前窗口。 */
    function place() {
      const { offsetWidth: w, offsetHeight: h } = bar;
      const below = area.y + area.h + 18;
      const left = side ? innerWidth - w - 16 : area.x + (area.w - w) / 2;
      const top = side ? Math.min(area.y, (innerHeight - h) / 2 + 20)
        : below + h < innerHeight - 6 ? below : area.y > h + 52 ? area.y - h - 44 : innerHeight - h - 22;
      bar.style.left = clamp(position?.x ?? left, 8, innerWidth - w - 8) + "px";
      bar.style.top = clamp(position?.y ?? top, 62, innerHeight - h - 8) + "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [position, area, side]);
  /** 抓住点阵拖动，切换操作时不跟着鼠标走。 */
  function relocate(e) {
    open("");
    const dx = e.clientX - ref.current.offsetLeft, dy = e.clientY - ref.current.offsetTop;
    drag(e, p => move({ x: p.clientX - dx, y: p.clientY - dy }));
  }
  /** 记录触发按钮，便于贴近显示和返回焦点。 */
  function show(e, id) {
    anchor.current = e.currentTarget;
    open(panel === id ? "" : id);
  }
  /** 负数表示未接入该音源，零表示临时静音。 */
  function gain(i, value) {
    update({ gains: c.gains.map((g, j) => i === j ? value : g) });
  }
  /** 浮条直接切换常用音源。 */
  function quickSound(i) {
    const [label, , Off] = sources[i];
    const active = c.gains[i] > 0;
    const name = i === 0 && c.gains[1] >= 0 ? "其他系统声音" : label;
    return <button className="rc-audio" aria-pressed={active} aria-label={name}
      title={(active ? "关闭" : "开启") + name} onClick={() => gain(i, active ? -1 : 100)}>
      {active ? <i className="rc-wave"><i /><i /><i /><i /><i /></i> : <Off />}{name}
    </button>;
  }
  const grip = <span className="rc-grip" title="拖动控制栏" onPointerDown={relocate}><GripVertical /></span>;
  const back = <button title="返回框选" aria-label="返回框选" onClick={close}><X /></button>;
  const startButton = <button className="rc-start" onClick={start} title="开始录制"><Circle fill="currentColor" />开始录制</button>;
  const stopButton = <button className="rc-start" onClick={stop} title="停止并保存 · Ctrl+Alt+F10"><Square fill="currentColor" />停止并保存</button>;
  const pauseButton = <button className="rc-soft" onClick={pause} title="暂停或继续 · Ctrl+Alt+F9">
    {paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />}{paused ? "继续" : "暂停"}
  </button>;
  const timer = <div className={'rc-elapsed' + (paused ? ' rc-paused' : '')}><i /><b>{clock(elapsed)}</b>{paused ? "已暂停" : "录制中"}</div>;
  const minimize = <button onClick={hide} aria-label="收起录屏控件" title="收起录屏控件"><Minus /></button>;
  const fps = <select aria-label="帧率" value={c.fps} onChange={e => update({ fps: +e.target.value })}>
    {[60, 30, 15].map(n => <option key={n} value={n}>{n} 帧/秒{n === 15 ? " · 兼容" : ""}</option>)}
  </select>;
  const delay = <select aria-label="倒计时" value={c.delay} onChange={e => update({ delay: +e.target.value })}>
    {[0, 3, 5].map(n => <option key={n} value={n}>{n ? n + " 秒" : "无倒计时"}</option>)}
  </select>;
  const region = <div className="rc-segment">{[false, true].map(all => <button key={String(all)} disabled={!!marks.length}
    aria-pressed={all === full} onClick={() => { setFull(all); open(""); }}>
    {all ? <Monitor /> : <Scan />}{all ? "全屏" : "选定区域"}
  </button>)}</div>;
  /** 录制偏好的通用开关。 */
  const flag = (name, label, disabled) => <Toggle label={label} disabled={disabled} checked={c[name]} onChange={() => update({ [name]: !c[name] })} />;
  /** 浮条的弹出按钮和侧栏的导航行共用入口。 */
  function entry(id, Icon, title = id, summary = "") {
    return <button className="rc-entry" aria-label={title} aria-expanded={panel === id} onClick={e => show(e, id)}>
      <Icon />{title}{summary && <small>{summary}</small>}{side ? <ChevronRight /> : <ChevronDown />}
    </button>;
  }
  const markEntry = tool ? <button className="rc-active" onClick={() => select("")}><MousePointer2 />结束标注</button>
    : entry("标注", PencilLine, "标注", side && marks.length ? marks.length + " 处" : "");
  const undoButton = marks.length > 0 && <button title="撤销标注 · Ctrl+Z" aria-label="撤销标注" onClick={undo}><Undo2 /></button>;
  const settings = entry("更多设置", Settings2, "更多设置", side ? "保存至" + c.folder : "");
  const audio = entry("声音设置", sound ? Volume2 : VolumeX, "声音", side ? (tracks ? tracks + " 路音源" : "关闭") : "");
  const keys = entry("键鼠提示", Keyboard, side || compact ? "键鼠提示" : "键鼠", side ? (input ? "已开启" : "关闭") : input ? "开" : "");
  const options = <div className="rc-options">
    {panel === "录屏选项" && <>{audio}{keys}{markEntry}{undoButton}{settings}</>}
    {panel === "录制范围" && <>{region}<div className="rc-row">{area.w} × {area.h}{fps}</div>
      <p>{marks.length ? "撤销标注后可调整范围。" : "拖动选区移动，拖动边角调整大小。"}</p></>}
    {panel === "声音设置" && <>
      {sources.map(([name, Icon, , devices], i) => {
        const g = c.gains[i];
        const label = i === 0 && c.gains[1] >= 0 ? "其他系统声音" : name;
        return <div key={i} className="rc-track">
          <Toggle label={label} checked={live ? g > 0 : g >= 0} disabled={live && g < 0}
            onChange={() => gain(i, live ? (g ? 0 : 100) : (g < 0 ? 100 : -1))}><Icon /></Toggle>
          {g >= 0 && <>{!live && <select aria-label={name + "来源"} value={c.devices[i]} onChange={e => update({ devices: c.devices.map((v, j) => j === i ? e.target.value : v) })}>
            {devices.map(d => <option key={d}>{d}</option>)}
          </select>}
          <div className="rc-row"><input aria-label={name + "音量"} type="range" min="0" max="200" value={g} onChange={e => gain(i, +e.target.value)} />
            <span>{g}%</span><button title={g ? "静音" : "取消静音"} onClick={() => gain(i, g ? 0 : 100)}>{g ? <Volume2 /> : <VolumeX />}</button>
          </div></>}
        </div>;
      })}
      {tracks > 1 && flag("stems", "保留独立音轨", live)}
      <p>{live ? "录制中可以调音量或静音，不能新增音源。" : "电平仅作演示，不会使用真实音频设备。"}</p>
    </>}
    {panel === "键鼠提示" && <>
      {flag("cursor", "显示鼠标指针", live)}{flag("clicks", "显示点击和滚轮", live && !allowed.clicks)}
      {flag("keys", "显示快捷键", live && !allowed.keys)}{input && flag("editable", "录后可修改提示", live)}
      <p>{live ? "只能调整录制前已开启的提示。" : input ? (c.editable ? "提示可能显示敏感操作。原片不含提示，录后可选择生成带提示版。" : "提示将直接录入视频，录后无法移除。") : "快捷键可能暴露敏感操作，默认关闭。"}</p>
    </>}
    {panel === "标注" && <>
      <div className="rc-tools">{Object.entries(tools).map(([name, Icon]) => <button key={name} disabled={name === "文字" && !caption.trim()}
        onClick={() => select(name)}><Icon />{name}</button>)}</div>
      <input type="text" placeholder="文字标注内容" aria-label="文字标注内容" maxLength={120} value={caption} onChange={e => write(e.target.value)} />
      <p>标注后自动返回桌面操作。遮挡固定在原处，不跟随内容移动。</p>
    </>}
    {panel === "更多设置" && <>
      <label className="rc-row"><Timer />倒计时{delay}</label>
      <label className="rc-row"><FolderOpen />保存至<select aria-label="保存位置" value={c.folder} onChange={e => update({ folder: e.target.value })}>
        {["视频", "桌面", "下载"].map(f => <option key={f}>{f}</option>)}
      </select></label>
      <p>模拟可用空间 8 GB，预计可录 {remaining}。</p>
      {flag("visible", "远程操作时显示控制栏")}
      <p>{c.visible ? "控制栏与选区重叠的部分也会入镜。" : "窗口挡住选区时也会入镜。同步目录可能上传视频和编辑资料。"}</p>
      <button className="rc-soft" onClick={reopen}><FolderOpen />重开原片</button>
    </>}
    {panel === "录制选项" && <>
      {compact ? <>{audio}{keys}{markEntry}{undoButton}</> : keys}
      <button onClick={() => ask("重录")}><RotateCcw />重新录制</button>
      <button className="rc-danger" onClick={() => ask("放弃")}><Trash2 />放弃录制</button>
      <p>Ctrl + Alt + F9　暂停或继续<br />Ctrl + Alt + F10　停止并保存</p>
    </>}
  </div>;
  return <section className={'rc-dock rc-panel ' + (side ? 'rc-side' : 'rc-bar')} ref={ref} aria-label="录屏控制">
    {side ? <>
      <div className="rc-row rc-head">{panel ? <button onClick={() => open("")} title="返回设置" aria-label="返回设置"><ArrowLeft /></button> : <Video />}
        <strong>{panel || (live ? "录屏控制" : "录屏设置")}</strong>{grip}{live ? minimize : back}
      </div>
      {live && timer}
      {panel ? options : <>
        {!live && <>{region}<div className="rc-row rc-info"><span>{area.w} × {area.h}</span>{fps}</div></>}
        <div className="rc-group">{live ? audio : <>
          <div className="rc-row"><b>声音</b><button className="rc-link" onClick={e => show(e, "声音设置")}><SlidersHorizontal />音源与音量</button></div>
          {[0, 2].map(i => <Toggle key={i} label={i === 0 && c.gains[1] >= 0 ? "其他系统声音" : sources[i][0]} checked={c.gains[i] >= 0} onChange={() => gain(i, c.gains[i] < 0 ? 100 : -1)}>
            {i === 0 ? <Volume2 /> : <Mic />}</Toggle>)}
          {c.gains[1] >= 0 && <Toggle label={c.devices[1]} checked onChange={() => gain(1, -1)}><AppWindow /></Toggle>}
        </>}</div>
        <div className="rc-group">{keys}<div className="rc-row">{markEntry}{undoButton}</div>
          {!live && <><label className="rc-row"><Timer />倒计时{delay}</label>{settings}</>}
          {live && entry("录制选项", Ellipsis, "更多操作")}
        </div>
      </>}
      {!live && !panel && <p>{marks.length ? "范围已锁定，撤销标注后可调整。" : "选区上方的其他窗口也会入镜。"}</p>}
      <div className="rc-actions">{live ? <>{pauseButton}{stopButton}</> : startButton}</div>
    </> : <>
      <div className="rc-actions">{grip}{compact ? <>
        {live ? <>{timer}{pauseButton}</> : entry("录制范围", full ? Monitor : Scan, scope)}
        <button title="更多" aria-label={live ? "录制选项" : "录屏选项"} aria-expanded={panel === (live ? "录制选项" : "录屏选项")} onClick={e => show(e, live ? "录制选项" : "录屏选项")}><Ellipsis /><span>更多</span></button>
      </> : <>{live ? <>{timer}{pauseButton}<hr />{audio}</> : <>
        {entry("录制范围", full ? Monitor : Scan, scope)}<hr />{quickSound(0)}{quickSound(2)}
        <button title="音源与音量" aria-label="音源与音量" aria-expanded={panel === "声音设置"} onClick={e => show(e, "声音设置")}><ChevronDown /></button>
        <hr />{keys}</>}
        {markEntry}{undoButton}
        <button aria-label={live ? "录制选项" : "更多设置"} title={live ? "录制选项" : "更多设置"} aria-expanded={panel === (live ? "录制选项" : "更多设置")} onClick={e => show(e, live ? "录制选项" : "更多设置")}>
          {live ? <Ellipsis /> : <Settings2 />}
        </button></>}
        <hr />{live ? <>{stopButton}{minimize}</> : <>{startButton}{back}</>}
      </div>
      {!live && <div className="rc-meta">{fps}<Timer />{delay}<button onClick={e => show(e, "更多设置")}><FolderOpen />{c.folder}</button>
        <small>{marks.length ? "已锁定选区，撤销标注后可调整" : "遮挡选区的窗口也会入镜"}</small></div>}
      {panel && <Popover title={panel} anchor={anchor} close={() => open("")}>{options}</Popover>}
    </>}
  </section>;
}
