// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CheckCircle2, Copy, FolderOpen, Link2, MousePointer2, Pause, Play, Scissors, Video, X } from "lucide-react";
import { Marks } from "./area";
import { clock } from "./controls";

/** 只裁出示例页面的静态副本，不读取桌面或真实视频。 */
function Still({ area, marks, screen, progress, config }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const host = ref.current;
    const copy = document.getElementById("root").cloneNode(true);
    copy.removeAttribute("id");
    copy.inert = true;
    Object.assign(copy.style, { position: "absolute", left: -area.x + "px", top: -area.y + "px", width: screen.w + "px", height: screen.h + "px" });
    host.append(copy);
    const observer = new ResizeObserver(() => { copy.style.transform = "scale(" + host.clientWidth / area.w + ")"; });
    copy.style.transformOrigin = area.x + "px " + area.y + "px";
    observer.observe(host);
    return () => { observer.disconnect(); copy.remove(); };
  }, [area, screen]);
  return <div className="rc-still" style={{ aspectRatio: area.w / area.h, maxWidth: 39 * area.w / area.h + "vh" }}>
    <div className="rc-copy" aria-hidden="true" ref={ref} />
    <Marks area={area} marks={marks} />
    {(config.cursor || config.clicks) && <span className={'rc-pointer' + (config.clicks ? ' rc-click' : '')}
      style={{ left: (27 + progress * 43) + "%", top: (40 + Math.sin(progress * Math.PI) * 25) + "%" }}>
      {config.cursor && <MousePointer2 fill="white" />}</span>}
    {config.keys && <kbd>Ctrl + S</kbd>}
  </div>;
}

/** A 优先快速复制，B 直接进入剪辑。两者共享同一段模拟素材。 */
export function Result({ side, area, marks, config, elapsed, screen, again, close }) {
  const [expanded, expand] = useState(false), [playing, play] = useState(false), [time, seek] = useState(0);
  const [from, trimStart] = useState(0), [to, trimEnd] = useState(elapsed);
  const [mix, adjust] = useState(config), [note, notify] = useState(""), [generated, save] = useState(false);
  const edit = side || expanded;
  const hasCues = config.editable && (config.clicks || config.keys);
  const changed = from > 0 || to < elapsed || mix.gains !== config.gains;
  const needExport = !generated && (changed || (hasCues && (mix.clicks || mix.keys)));
  useEffect(() => {
    if (!playing) return;
    const start = performance.now() - (time >= to ? from : time);
    const timer = setInterval(() => {
      const next = performance.now() - start;
      seek(Math.min(next, to));
      if (next >= to) play(false);
    }, 60);
    return () => clearInterval(timer);
  }, [playing, from, to]);
  useEffect(() => { save(false); notify(""); }, [from, to, mix]);
  return <div className="rc-shade"><section className={'rc-panel rc-result' + (edit ? ' rc-editor' : '')} role="dialog" aria-label="录屏结果">
    <div className="rc-row rc-head"><CheckCircle2 /><strong>{generated ? "已生成新版本" : "原片已保存"}</strong>
      <small>模拟结果 · 未写入文件</small><button aria-label="关闭结果" onClick={close}><X /></button>
    </div>
    <div className="rc-content">
      <div className="rc-media">
        <Still {...{ area, marks, screen }} progress={time / elapsed} config={mix} />
        <div className="rc-row rc-transport">
          <button aria-label={playing ? "暂停预览" : "播放预览"} onClick={() => play(!playing)}>{playing ? <Pause /> : <Play fill="currentColor" />}</button>
          {clock(time)}<input type="range" aria-label="播放进度" min={from} max={to} step="10" value={time} onChange={e => seek(+e.target.value)} />{clock(to)}
        </div>
      </div>
      {edit && <div className="rc-edit">
        <b><Scissors />裁剪片段</b>
        <label>开始<input type="range" min="0" max={to - 100} step="100" value={from} onChange={e => { trimStart(+e.target.value); seek(+e.target.value); }} />{(from / 1000).toFixed(1)} 秒</label>
        <label>结束<input type="range" min={from + 100} max={elapsed} step="100" value={to} onChange={e => { trimEnd(+e.target.value); seek(+e.target.value); }} />{(to / 1000).toFixed(1)} 秒</label>
        <p>保留 {((to - from) / 1000).toFixed(1)} 秒 · 原片不变</p>
        {hasCues && <><b>键鼠提示</b>{["clicks", "keys"].map(id => config[id] && <label key={id}>
          <input type="checkbox" checked={mix[id]} onChange={() => adjust({ ...mix, [id]: !mix[id] })} />{id === "keys" ? "快捷键" : "鼠标点击"}</label>)}</>}
        {config.stems && config.gains.filter(g => g >= 0).length > 1 && <><b>独立音轨</b>{mix.gains.map((g, i) => g >= 0 && <label key={i}>
          {["系统", "应用", "话筒"][i]}<input type="range" min="0" max="200" value={g} onChange={e => adjust({ ...mix, gains: mix.gains.map((v, j) => i === j ? +e.target.value : v) })} />{g}%
        </label>)}</>}
      </div>}
    </div>
    <div className="rc-row rc-file"><span>{config.folder} / 录屏{generated ? "-剪辑版" : ""}.mp4　·　{area.w} × {area.h}　·　{config.fps} 帧/秒</span>
      <button title="复制路径" aria-label="复制路径" onClick={() => notify("已模拟复制路径")}><Link2 /></button>
      <button title="打开目录" aria-label="打开目录" onClick={() => notify("模拟打开目录 · " + config.folder)}><FolderOpen /></button>
    </div>
    <div className="rc-actions">
      <button onClick={again}><Video />再录一段</button>
      {!side && <button className="rc-soft" onClick={() => expand(!expanded)}><Scissors />{edit ? "收起剪辑" : "预览与剪辑"}</button>}
      {(needExport || generated) && <button onClick={() => notify("已模拟复制原片")}>复制原片</button>}
      {needExport ? <button className="rc-primary" onClick={() => { save(true); notify("已模拟生成，原片不变"); }}>{changed ? "生成当前版本" : "生成带提示版"}</button>
        : <button className="rc-primary" onClick={() => notify("已模拟复制视频")}><Copy />复制视频</button>}
    </div>
    {note && <p role="status">{note}</p>}
  </section></div>;
}
