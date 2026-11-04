// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const directory = path.resolve(".tmp/history-scroll-smoke");

/** 打包生产列表和占位组件，用真实 CSS 验证 jsdom 无法计算的行高与滚动。 */
async function buildHarness() {
  fs.mkdirSync(directory, { recursive: true });
  await require("esbuild").build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React, { useEffect, useRef, useState } from "react";
      import { createRoot } from "react-dom/client";
      import { VirtualizedList } from "./web/src/features/history/virtualized-list";
      import { HistoryContentLoading } from "./web/src/features/history/history-content-loading";
      const items = Array.from({length: 40}, (_, index) => String(index));
      const heights = new Map([['15', 4200]]);
      /** 模拟正文读取、Markdown 排版两个阶段的短占位，重挂载时重新经历两阶段。 */
      function Row({ id }) {
        const [stage, setStage] = useState(window.holdLoading ? 0 : 2);
        const [height, setHeight] = useState(heights.get(id) ?? 150);
        useEffect(() => {
          /** 由测试推进加载阶段，避免慢机器跳过短暂占位而造成偶发失败。 */
          const finishStage = event => setStage(event.detail);
          window.addEventListener('load-rows', finishStage);
          return () => window.removeEventListener('load-rows', finishStage);
        }, []);
        useEffect(() => {
          /** 改变已加载行的真实高度，触发浏览器尺寸通知。 */
          const resize = event => {
            if (event.detail.id !== id) return;
            heights.set(id, event.detail.height); setHeight(event.detail.height);
          };
          window.addEventListener('resize-row', resize);
          return () => window.removeEventListener('resize-row', resize);
        }, [id]);
        return stage < 2 ? <HistoryContentLoading label="正在加载" messageKey={stage === 0 ? id : undefined}/>
          : <div data-ready style={{height}}>消息 {id}</div>;
      }
      /** 保留生产视口和虚拟行，只提供滚动与测量的测试入口。 */
      function Harness() {
        const viewport = useRef(null);
        const list = useRef(null);
        /** 模拟滚动条跳转并同步虚拟窗口。 */
        window.jump = top => { viewport.current.scrollTop = top; list.current.syncViewport(); };
        /** 按消息定位，先加载目标行以获得真实尺寸。 */
        window.locate = index => list.current.scrollToIndex(index, {align:'start', behavior:'auto'});
        /** 读取同一长消息相对于视口的位置。 */
        window.readAnchor = () => {
          const row = document.querySelector('[data-history-virtual-key="15"]');
          return {top:row?.getBoundingClientRect().top - viewport.current.getBoundingClientRect().top, scrollTop:viewport.current.scrollTop, height:row?.offsetHeight};
        };
        return <div ref={viewport} id="viewport" style={{height:400, width:600, overflow:'auto', position:'relative'}}>
          <VirtualizedList ref={list} items={items} scrollContainerRef={viewport} estimateItemHeight={158} overscan={600}
            getItemKey={id=>id} renderItem={id=><Row id={id}/>}/>
        </div>;
      }
      createRoot(document.getElementById('root')).render(<Harness/>);
    ` },
    bundle: true, outfile: path.join(directory, "ui.js"), platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  assert.ok(fs.existsSync("web/dist/assets"), "请先执行 npm run build:web");
  const css = fs.readdirSync("web/dist/assets").find(file => /^index-.*\.css$/.test(file));
  assert.ok(css, "请先执行 npm run build:web");
  fs.copyFileSync(path.join("web/dist/assets", css), path.join(directory, "style.css"));
  fs.writeFileSync(path.join(directory, "index.html"), '<html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body style="margin:0"><div id="root"></div><script src="ui.js"></script></body></html>');
}

/** 不连接用户会话，验证大幅行高变化和离屏重载不会丢失阅读位置。 */
async function runSmoke() {
  const { app, BrowserWindow } = require("electron");
  const profile = path.join(directory, "profile");
  fs.mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
  const timer = setTimeout(() => app.exit(2), 30000);
  let win;
  try {
    await app.whenReady();
    win = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, width: 800, height: 600, title: "历史滚动回归验证", webPreferences: { backgroundThrottling: false } });
    /** 在测试窗口执行脚本，避免使用系统鼠标。 */
    const evaluate = expression => win.webContents.executeJavaScript(expression);
    /** 有界等待浏览器真实布局完成。 */
    const waitFor = async expression => {
      const started = Date.now();
      while (Date.now() - started < 5000) {
        if (await evaluate(`Boolean(${expression})`)) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error(`等待超时：${expression}`);
    };
    await win.loadFile(path.join(directory, "index.html"));
    win.showInactive();
    await waitFor("window.locate && !document.querySelector('[data-history-content-loading]')");
    await evaluate("window.locate(15)");
    await waitFor("document.querySelector('[data-history-virtual-key=\"15\"] [data-ready]') && !document.querySelector('[data-history-content-loading]')");
    await evaluate("window.locate(15); window.readingRow = document.querySelector('[data-history-virtual-key=\"15\"]'); void 0");
    const beforeGrowth = await evaluate("window.readAnchor()");
    await evaluate("window.dispatchEvent(new CustomEvent('resize-row', {detail:{id:'14',height:4150}}))");
    await waitFor(`window.readAnchor().scrollTop >= ${beforeGrowth.scrollTop + 3999}`);
    assert.equal(await evaluate("document.querySelector('[data-history-virtual-key=\"15\"]') === window.readingRow"), true, "补偿时不应卸载阅读行");
    assert.ok(Math.abs((await evaluate("window.readAnchor()")).top - beforeGrowth.top) <= 1);
    await evaluate("window.jump(document.getElementById('viewport').scrollTop + 2000)");
    const beforeReload = await evaluate("window.readAnchor()");
    await evaluate("window.jump(0)");
    await waitFor("!document.querySelector('[data-history-virtual-key=\"15\"]') && !document.querySelector('[data-history-content-loading]')");
    await evaluate(`window.holdLoading = true; window.jump(${beforeReload.scrollTop})`);
    await waitFor("document.querySelector('[data-history-virtual-key=\"15\"] [data-history-body-pending]')");
    assert.ok(Math.abs((await evaluate("window.readAnchor()")).top - beforeReload.top) <= 1, "正文占位期间不应丢失长消息偏移");
    await evaluate("window.dispatchEvent(new CustomEvent('load-rows', {detail:1}))");
    await waitFor("document.querySelector('[data-history-virtual-key=\"15\"] [data-history-content-loading]:not([data-history-body-pending])')");
    assert.ok(Math.abs((await evaluate("window.readAnchor()")).top - beforeReload.top) <= 1, "排版占位期间不应丢失长消息偏移");
    await evaluate("window.holdLoading = false; window.dispatchEvent(new CustomEvent('load-rows', {detail:2}))");
    await waitFor("document.querySelector('[data-history-virtual-key=\"15\"] [data-ready]') && !document.querySelector('[data-history-content-loading]')");
    const afterReload = await evaluate("window.readAnchor()");
    assert.ok(Math.abs(afterReload.top - beforeReload.top) <= 1, "正文及排版完成后不应跳变");
    await evaluate("window.locate(15); window.dispatchEvent(new CustomEvent('resize-row', {detail:{id:'15',height:300}}))");
    await waitFor("document.querySelector('[data-history-virtual-key=\"15\"]')?.offsetHeight === 308");
    console.log(JSON.stringify({ retainedReadingRow: true, reloadDrift: afterReload.top - beforeReload.top, loadingHeightReleased: true }));
  } finally {
    clearTimeout(timer);
    if (win && !win.isDestroyed()) win.destroy();
  }
  app.exit(0);
}

if (process.versions.electron) runSmoke().catch(error => { console.error(error); require("electron").app.exit(1); });
else buildHarness().then(() => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = require("node:child_process").spawnSync(require("electron"), [__filename], { env, windowsHide: true, encoding: "utf8", timeout: 40000 });
  process.stdout.write(result.stdout || "");
  process.stderr.write(result.stderr || "");
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}).catch(error => { console.error(error); process.exitCode = 1; });
