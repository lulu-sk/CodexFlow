// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Crop, PanelRight, RectangleHorizontal, RotateCcw, Video, X } from "lucide-react";
import { Area, defaultArea, fitArea } from "./area";
import { clock, Controls } from "./controls";
import { Result } from "./result";

const defaults = {
  gains: [-1, -1, -1], devices: ["默认扬声器", "CodexFlow", "默认麦克风"], fps: 60, delay: 0,
  cursor: true, clicks: false, keys: false, editable: true, stems: true, folder: "视频", visible: false
};

/** 只驱动预览状态，不读取桌面、音频、剪贴板或文件。 */
export function RecordingDemo({ initial }) {
  const [side, setSide] = useState(initial === "B");
  const [area, setArea] = useState(defaultArea), [full, setFull] = useState(false);
  const [stage, setStage] = useState("ready"), [panel, open] = useState("");
  const [config, configure] = useState(defaults), [allowed, allow] = useState(defaults);
  const [marks, setMarks] = useState([]), [tool, choose] = useState(""), [caption, write] = useState("");
  const [elapsed, tick] = useState(0), [count, countdown] = useState(0);
  const [hidden, hide] = useState(false), [question, ask] = useState("");
  const [screen, setScreen] = useState({ w: innerWidth, h: innerHeight });
  const primary = useRef(null);
  const live = stage === "recording" || stage === "paused";
  const box = full ? fitArea({ x: 0, y: 0, ...screen }) : area;
  const app = document.getElementById("root");
  const entry = stage === "idle" && app.querySelector('[aria-label="截图到输入框"]')?.getBoundingClientRect();
  /** 页面层级变更时收起临时工具，不重置录制偏好。 */
  function go(next) {
    open(""); choose(""); hide(false); ask(""); setStage(next);
  }
  /** 倒计时前记录已授权的音源和键鼠提示。 */
  function start() {
    allow(config);
    tick(0);
    countdown(config.delay);
    go(config.delay ? "countdown" : "recording");
  }
  /** 取消和重来都回到可修改的选区。 */
  function reset(next = "ready") {
    tick(0); setMarks([]); setFull(false); setArea(defaultArea()); configure(defaults); write(""); go(next);
  }
  /** 只撤销最后一个完整标注。 */
  function undo() {
    setMarks(old => old.slice(0, -1));
  }
  /** 暂停中不累计时间。 */
  function pause() {
    setStage(stage === "paused" ? "recording" : "paused");
  }
  /** 结束录制后模拟短暂保存状态。 */
  function stop() {
    tick(v => Math.max(v, 1000));
    go("saving");
  }
  useLayoutEffect(() => {
    app.inert = !(stage === "idle" || (live && !question && !tool));
    if (question) primary.current?.querySelector('[data-cancel]')?.focus();
    else if (app.inert) primary.current?.focus({ preventScroll: true });
    return () => { app.inert = false; };
  }, [stage, question, tool]);
  useEffect(() => {
    /** 允许通过原来的截图按钮反复进入。 */
    function enter() {
      if (stage === "idle") reset("select");
    }
    /** 视口缩小时避免将手柄或浮条留在窗口外。 */
    function resize() {
      setScreen({ w: innerWidth, h: innerHeight });
      setArea(old => fitArea(old));
    }
    window.addEventListener("resize", resize);
    window.addEventListener("preview-select-area", enter);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("preview-select-area", enter);
    };
  }, [stage]);
  useEffect(() => {
    if (stage === "recording") {
      const origin = performance.now() - elapsed;
      const timer = setInterval(() => tick(performance.now() - origin), 200);
      return () => clearInterval(timer);
    }
    if (stage === "countdown") {
      const timer = setTimeout(() => count <= 1 ? go("recording") : countdown(count - 1), 1000);
      return () => clearTimeout(timer);
    }
    if (stage === "saving") {
      const timer = setTimeout(() => go("result"), 460);
      return () => clearTimeout(timer);
    }
  }, [stage, count]);
  useEffect(() => {
    /** 快捷键保持和桌面版一致，只在这个预览页内生效。 */
    function key(e) {
      if (e.isComposing || e.repeat || stage === "idle") return;
      const editing = e.target.closest?.('input[type="text"],textarea,[contenteditable=true]');
      if (e.key === "Escape") {
        if (question) ask("");
        else if (tool) choose("");
        else if (panel) {
          primary.current?.querySelector('.rc-dock [aria-expanded="true"]')?.focus();
          open("");
        }
        else if (stage === "ready") go("select");
        else if (stage === "select") go("idle");
        else if (stage === "countdown" || stage === "result") go("ready");
        else if (live) hide(!hidden);
        else return;
      } else if (question) return;
      else if (live && e.ctrlKey && e.altKey && e.key === "F9") pause();
      else if (live && e.ctrlKey && e.altKey && e.key === "F10") stop();
      else if (editing) return;
      else if (stage === "select" && e.key.toLowerCase() === "g" && !e.ctrlKey && !e.metaKey && !e.altKey) go("ready");
      else if (marks.length && (live || stage === "ready") && e.ctrlKey && e.key.toLowerCase() === "z") undo();
      else return;
      e.preventDefault(); e.stopImmediatePropagation();
    }
    /** 在面板外按下时收回展开项。 */
    function outside(e) {
      if (panel && !e.target.closest(".rc-dock")) open("");
    }
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pointerdown", outside, true);
    };
  });
  return <div className="cf-rec" ref={primary} tabIndex={-1}>
    <div inert={question ? "" : undefined}>
      <nav className="rc-panel rc-switch" aria-label="录屏方案对比">
        <span title="模拟交互，不会录制或保存文件">录屏预览</span>
        <div className="rc-segment">
          {[false, true].map(value => <button key={String(value)} aria-pressed={value === side}
            onClick={() => { open(""); hide(false); setSide(value); }}>
            {value ? <PanelRight /> : <RectangleHorizontal />}{value ? "B 侧边面板" : "A 快捷浮条"}
          </button>)}
        </div>
        {(stage === "ready" || stage === "idle" || stage === "select") && <>
          <button title={stage === "ready" ? "从应用里的截图按钮进入" : "直接进入录屏设置"}
            onClick={() => go(stage === "ready" ? "idle" : "ready")}>
            {stage === "ready" ? <><ArrowLeft />从入口体验</> : <><Video />录屏设置</>}
          </button>
          <button aria-label="重置预览" title="重置预览" onClick={() => reset()}><RotateCcw /></button>
        </>}
      </nav>
      {stage === "idle" && entry && <div className="rc-guide" style={{ left: entry.left - 8, top: entry.top - 50 }}>
        <Crop />点这里截图，框选后按 G 录屏</div>}
      {(stage === "ready" || stage === "select" || live || stage === "countdown") && <Area area={box} setArea={setArea} stage={stage} full={full}
        marks={marks} setMarks={setMarks} tool={tool} caption={caption} done={() => choose("")} />}
      {stage === "select" && <div className="rc-panel rc-picker">
        <Crop />拖动框选区域<button className="rc-primary" onClick={() => go("ready")}><Video />录屏 <kbd>G</kbd></button>
        <button aria-label="退出框选" onClick={() => go("idle")}><X /></button>
      </div>}
      {tool && <button className="rc-guide rc-drawing" onClick={() => choose("")}>{tool} · {tool === "文字" || tool === "序号" ? "单击放置" : "在选区内拖动"}　取消 Esc</button>}
      {(stage === "ready" || live) && (hidden ? <button className="rc-panel rc-mini" onClick={() => hide(false)}>
        <Video />{stage === "paused" ? "已暂停" : "录制中"} {clock(elapsed)}　展开</button> :
        <Controls key={String(side) + live} {...{ side, area: box, full, setFull, stage, elapsed, config, allowed, panel, open, marks, undo, tool, caption, write, start, pause, stop }}
          ask={action => { go("paused"); ask(action); }} update={patch => configure({ ...config, ...patch })}
          select={id => { choose(id); open(""); }} hide={() => { open(""); choose(""); hide(true); }}
          close={() => { setFull(false); go("select"); }} reopen={() => { tick(42000); go("result"); }} />)}
      {stage === "countdown" && <div className="rc-shade"><div className="rc-count" role="status">{count}</div>
        <button className="rc-panel" onClick={() => go("ready")}>取消倒计时　Esc</button></div>}
      {stage === "saving" && <div className="rc-shade" role="status">正在保存…</div>}
      {stage === "result" && <Result {...{ side, area: box, elapsed, config, marks, screen }} close={() => go("idle")} again={() => go("ready")} />}
    </div>
    {question && <div className="rc-shade"><section className="rc-panel rc-confirm" role="alertdialog" aria-modal="true" aria-label={question + "录制"}>
      <strong>{question === "重录" ? "重新录制？" : "放弃这段录制？"}</strong>
      <p>当前 {clock(elapsed)} 的录制将被丢弃，无法恢复。</p>
      <div className="rc-actions"><button data-cancel onClick={() => ask("")}>取消</button>
        <button className="rc-start" onClick={() => question === "重录" ? start() : reset("idle")}>{question === "重录" ? "丢弃并重录" : "放弃录制"}</button></div>
    </section></div>}
  </div>;
}
