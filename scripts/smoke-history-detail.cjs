// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const directory = path.resolve(".tmp/history-detail-ui-smoke");

/** 打包真实详情组件；只在测试产物中导出入口，生产文件不增加测试开关。 */
async function buildHarness() {
  fs.mkdirSync(directory, { recursive: true });
  const entry = `
    import React, { StrictMode, useState } from "react";
    import { createRoot } from "react-dom/client";
    import { HistoryDetail } from "./web/src/App";
    import i18next from "i18next";
    import { initReactI18next } from "react-i18next";
    import ICU from "i18next-icu";
    import history from "./web/src/locales/en/history.json";
    import common from "./web/src/locales/en/common.json";
    import git from "./web/src/locales/en/git.json";
    window.__smoke = { started: performance.now() };
    const objectURLs = new Set();
    const createObjectURL = URL.createObjectURL.bind(URL); const revokeObjectURL = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = value => { const url=createObjectURL(value); objectURLs.add(url); return url; };
    URL.revokeObjectURL = url => { objectURLs.delete(url); revokeObjectURL(url); };
    window.__smoke.objectURLs = objectURLs;
    const observer = new MutationObserver(() => {
      const preview = document.querySelector("[data-history-tail-preview]");
      window.__smoke.previewSeen ||= Boolean(preview);
      window.__smoke.loadingSeen ||= Boolean(document.querySelector('[aria-busy="true"]'));
      if (!window.__smoke.bodyMs && document.querySelector("[data-history-message-key]:not([data-history-body-pending])")) requestAnimationFrame(() => { window.__smoke.bodyMs ||= performance.now() - window.__smoke.started; window.__smoke.readableMs ||= window.__smoke.bodyMs; });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    /** 挂载真实详情并分别触发同源刷新和热打开。 */
    function Harness() {
      const [nonce, setNonce] = useState(0);
      const [mountNonce, setMountNonce] = useState(0);
      const [layout, setLayout] = useState("full");
      const [progress, setProgress] = useState(null);
      const [sessions] = useState(() => [{ providerId: "codex", id: "smoke-thread", filePath: window.historySmokeConfig.source, title: "History smoke", date: 1, messages: [] }]);
      window.__smoke.refresh = () => setNonce(value => value + 1);
      window.__smoke.reopen = () => { window.__smoke.started=performance.now(); window.__smoke.readableMs=0; window.__smoke.bodyMs=0; setMountNonce(value => value + 1); };
      return <div style={{ height: "100vh" }}><HistoryDetail key={mountNonce} sessions={sessions} selectedHistoryId="smoke-thread" historyDetailRefreshNonce={nonce} layoutMode={layout} canSplitLayout={true} onLayoutModeChange={setLayout} scrollStateKey="smoke-view" scrollProgress={progress} onScrollProgressChange={(_key, value) => setProgress(value)} scrollToBottomRequest={null} onScrollToBottomRequestHandled={() => {}} getResumeShellLabel={() => "PowerShell"} /></div>;
    }
    i18next.use(ICU).use(initReactI18next).init({ lng: "en", resources: { en: { history, common, git } }, interpolation: { escapeValue: false } }).then(() => createRoot(document.getElementById("root")).render(<StrictMode><Harness /></StrictMode>));
  `;
  await require("esbuild").build({
    stdin: { contents: entry, resolveDir: process.cwd(), loader: "tsx" }, outfile: path.join(directory, "ui.js"), bundle: true, platform: "browser", format: "iife", treeShaking: true,
    alias: { "@": path.resolve("web/src"), "@git-merge-shared": path.resolve("electron/git/commitPanel") },
    tsconfig: "web/tsconfig.json", define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" }, loader: { ".css": "empty", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    plugins: [{ name: "history-test-entry", setup(build) {
      build.onLoad({ filter: /[\\/]App\.tsx$/ }, (args) => ({ contents: fs.readFileSync(args.path, "utf8").replace("function HistoryDetail(", "export function HistoryDetail("), loader: "tsx", resolveDir: path.dirname(args.path) }));
      build.onLoad({ filter: /[\\/]i18n[\\/]setup\.ts$/ }, (args) => ({ contents: fs.readFileSync(args.path, "utf8").replace(/\(import\.meta as any\)\.glob\("\.\.\/locales\/\*\*\/\*\.json"\)/, "({})"), loader: "ts", resolveDir: path.dirname(args.path) }));
    } }],
  });
  const csp = fs.readFileSync("web/index.html", "utf8").match(/content="(default-src[^"]+)"/)[1];
  fs.writeFileSync(path.join(directory, "index.html"), `<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><link rel="stylesheet" href="../../web/dist/assets/placeholder.css"></head><body style="margin:0"><div id="root"></div><script src="ui.js"></script></body></html>`);
  const css = fs.readdirSync("web/dist/assets").find((file) => /^index-.*\.css$/.test(file));
  assert.ok(css, "请先执行 build:web");
  fs.copyFileSync(path.join("web/dist/assets", css), path.join(directory, "style.css"));
  fs.writeFileSync(path.join(directory, "index.html"), fs.readFileSync(path.join(directory, "index.html"), "utf8").replace("../../web/dist/assets/placeholder.css", "style.css"));
  fs.writeFileSync(path.join(directory, "preload.cjs"), `const { contextBridge, ipcRenderer } = require("electron");
    const history = Object.fromEntries(["detailOpen","detailPreview","detailQuery","detailPage","detailCancel","detailClose","detailOutput"].map(name => [name, args => ipcRenderer.invoke("smoke:" + name, args)]));
    contextBridge.exposeInMainWorld("host", { history, utils: { perfLogCritical: async () => {}, copyText: text => ipcRenderer.invoke("smoke:copyText", text) }, images: { copyToClipboard: args => ipcRenderer.invoke("smoke:copyImage", args) } });
    contextBridge.exposeInMainWorld("historySmokeConfig", { source: process.argv.find(arg => arg.startsWith("--history-smoke-source=")).slice(23) });`);
}

/** 在真正的 Electron 进程验证协议、原图剪贴板和详情组件，不操作用户项目文件。 */
async function runSmoke() {
  const { app, BrowserWindow, ipcMain, clipboard, protocol } = require("electron");
  // 与生产入口一致，图片协议需要在应用就绪前声明。
  protocol.registerSchemesAsPrivileged([{ scheme: "codexflow-history", privileges: {
    standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true,
  } }]);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-history-ui-"));
  app.setPath("userData", profile);
  const dist = path.resolve(process.env.CODEXFLOW_HISTORY_SMOKE_APP || process.cwd(), "dist/electron");
  const { HistoryDetailService, readHistoryDetailPreview } = require(path.join(dist, "history-detail/service.js"));
  const { snapshotClipboard } = require(path.join(dist, "terminalClipboardPaste.js"));
  /** 读取新版剪贴板的 PNG 内容，确认复制了完整原图。 */
  async function clipboardImageSize() {
    const item = (await clipboard.read()).find(entry => entry.types.includes("image/png"));
    assert.ok(item, "剪贴板缺少 PNG 图片");
    const blob = await item.getType("image/png");
    return require("electron").nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).getSize();
  }
  let service; let window; let initialClipboard;
  const timer = setTimeout(() => { console.error("历史界面验证超时"); app.exit(1); }, 180000);
  try {
    await app.whenReady();
    initialClipboard = await snapshotClipboard(clipboard);
    assert.ok(initialClipboard, "当前剪贴板包含无法恢复的格式，已跳过写入");
    service = new HistoryDetailService();
    const externalSource = process.argv[2];
    const image = await require("sharp")({ create: { width: 1024, height: 768, channels: 3, background: "#f03249" } }).png().toBuffer();
    const fixture = path.join(profile, "rollout-smoke.jsonl");
    const pathOnlyImage = path.join(profile, "图片 + 空格#预览.png");
    const pairedImage = path.join(profile, "本地优先.png");
    const initial = await require("sharp")({ create: { width: 512, height: 256, channels: 3, background: "#00ff00" } }).png().toBuffer();
    fs.writeFileSync(pathOnlyImage, image);
    fs.writeFileSync(pairedImage, initial);
    const record = (text) => ({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } });
    fs.writeFileSync(fixture, [JSON.stringify({ type: "session_meta", payload: { id: "smoke-thread" } }), ...Array.from({ length: 100 }, (_, index) => {
      const item=record(`smoke正文 ${index} needle`);
      if(index%3===0) item.payload.content.push({type:'input_image',image_url:`data:image/png;base64,${image.toString('base64')}`});
      return JSON.stringify(item);
    }), JSON.stringify(record(`[查看图片](\n${pathOnlyImage}\n)\n\n![图片](\n${pathOnlyImage}\n)`)), JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "最后输入" }] } }), JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "最后输入", images: [`data:image/png;base64,${image.toString("base64")}`] } }), JSON.stringify(record("smoke末尾正文"))].join("\n") + "\n");
    const source = externalSource || fixture;
    assert.ok(fs.statSync(source).isFile());
    /** 测试桥接仍调用生产服务，返回值与生产接口一致。 */
    const reply = (action) => action().then(value => ({ ok: true, value }), error => ({ ok: false, error: error.message }));
    ipcMain.handle("smoke:detailOpen", (event, args) => reply(async () => {
      const snapshot = await service.open(event.sender.id, args.filePath, args.requestId);
      if (!externalSource) await new Promise(resolve => setTimeout(resolve, 350));
      return snapshot;
    }));
    ipcMain.handle("smoke:detailPreview", (_event, args) => reply(() => readHistoryDetailPreview(args.filePath)));
    ipcMain.handle("smoke:detailQuery", (event, args) => reply(() => service.query(event.sender.id, args.token, args.query, args.requestId)));
    ipcMain.handle("smoke:detailPage", (event, args) => reply(() => service.page(event.sender.id, args)));
    ipcMain.handle("smoke:detailCancel", (event, args) => { service.cancel(event.sender.id, args.requestId); return { ok: true }; });
    ipcMain.handle("smoke:detailClose", (event, args) => { service.close(event.sender.id, args.token); return { ok: true }; });
    ipcMain.handle("smoke:detailOutput", (event, args) => reply(() => service.output(event.sender.id, args)));
    ipcMain.handle("smoke:copyText", (_event, text) => clipboard.writeText(text));
    ipcMain.handle("smoke:copyImage", (event, args) => reply(() => service.copyImage(event.sender.id, [args.src, args.fallbackSrc].filter(Boolean))));
    window = new BrowserWindow({ show: true, focusable: false, skipTaskbar: true, title: "CodexFlow 历史回归验证", width: 1100, height: 800, webPreferences: { preload: path.join(directory, "preload.cjs"), additionalArguments: [`--history-smoke-source=${source}`], backgroundThrottling: false } });
    window.webContents.on("console-message", ({ level, message }) => { if (level === "warning" || level === "error") console.error("renderer:", message.slice(0, 350)); });
    window.webContents.on("render-process-gone", (_event, details) => { throw new Error(`详情界面进程退出 ${details.reason}`); });
    await window.loadFile(path.join(directory, "index.html"));
    /** 有界轮询真实浏览器状态，超时返回明确错误。 */
    const waitFor = async (expression, timeout = 90000) => {
      const start = Date.now();
      while (Date.now() - start < timeout) { const value = await window.webContents.executeJavaScript(`Boolean(${expression})`); if (value) return value; await new Promise(resolve => setTimeout(resolve, 50)); }
      throw new Error(`界面状态等待超时：${expression}`);
    };
    await waitFor("window.__smoke?.bodyMs");
    if (!externalSource) {
      const opening = await window.webContents.executeJavaScript("({previewSeen:window.__smoke.previewSeen,loadingSeen:window.__smoke.loadingSeen})");
      assert.equal(opening.previewSeen, false); assert.equal(opening.loadingSeen, true);
      console.log("准备期间只显示占位，正文直接使用正式样式通过");
    }
    console.log(JSON.stringify(await window.webContents.executeJavaScript("({readableMs:window.__smoke.readableMs,bodyMs:window.__smoke.bodyMs,mountedRows:document.querySelectorAll('[data-history-message-key]').length})")));
    await window.webContents.executeJavaScript("window.__smoke.reopen()");
    await waitFor("window.__smoke?.bodyMs");
    console.log(JSON.stringify(await window.webContents.executeJavaScript("({hotReadableMs:window.__smoke.readableMs,hotBodyMs:window.__smoke.bodyMs})")));
    await window.webContents.executeJavaScript(`(() => { const viewport = document.querySelector('.cf-scroll-area'); viewport.focus(); viewport.dispatchEvent(new KeyboardEvent('keydown', { key:'End', code:'End', ctrlKey:true, bubbles:true })); })()`);
    await waitFor("(() => { const v=document.querySelector('.cf-scroll-area'); return v && Math.abs(v.scrollHeight-v.clientHeight-v.scrollTop)<3; })()", 15000);
    if (!externalSource) {
      fs.appendFileSync(fixture, JSON.stringify(record("smoke更新后的末尾")) + "\n");
      await window.webContents.executeJavaScript("window.__smoke.refresh()");
      await waitFor("document.body.textContent.includes('smoke更新后的末尾')");
      await waitFor("(() => { const v=document.querySelector('.cf-scroll-area'); return Math.abs(v.scrollHeight-v.clientHeight-v.scrollTop)<3; })()", 15000);
      console.log("Ctrl+End 更新后持续跟随通过");
      const pressure = await window.webContents.executeJavaScript(`(async () => {
        const viewport=document.querySelector('.cf-scroll-area');
        for(const button of document.querySelectorAll('[data-history-activity-toggle][aria-expanded="false"]')) button.click();
        await new Promise(r=>setTimeout(r,100));
        viewport.dispatchEvent(new WheelEvent('wheel',{deltaY:-1,bubbles:true}));
        let maxRows=0,maxURLs=0; const seenKeys=new Set();
        for(let i=0;i<120;i++) { viewport.scrollTop=(viewport.scrollHeight-viewport.clientHeight)*((i%30)/29); viewport.dispatchEvent(new Event('scroll')); await new Promise(r=>setTimeout(r,20)); for(const row of document.querySelectorAll('[data-history-message-key]')) seenKeys.add(row.dataset.historyMessageKey); maxRows=Math.max(maxRows,document.querySelectorAll('[data-history-message-key]').length); maxURLs=Math.max(maxURLs,window.__smoke.objectURLs.size); }
        await new Promise(r=>setTimeout(r,300));
        return {maxRows,maxURLs,remainingURLs:window.__smoke.objectURLs.size,seenRows:seenKeys.size};
      })()`);
      assert.ok(pressure.maxRows < 40); assert.ok(pressure.maxURLs < 40);
      assert.ok(pressure.seenRows>70,'应真正跨过大多数历史行');
      assert.ok(service.imageJobs.tasks.size<=24);
      console.log(JSON.stringify({rapidScroll:pressure,imageQueue:service.imageJobs.tasks.size}));
      await window.webContents.executeJavaScript(`(() => { const input=document.querySelector('input:not([type="checkbox"])'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'needle'); input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
      await waitFor(`document.querySelector('button[title^="下一个 (F3"]') && document.querySelector('[data-history-message-key].ring-2')?.dataset.historyMessageKey`);
      const firstMatch=await window.webContents.executeJavaScript("document.querySelector('[data-history-message-key].ring-2').dataset.historyMessageKey");
      await window.webContents.executeJavaScript(`document.querySelector('button[title^="下一个 (F3"]').click()`);
      await waitFor(`document.querySelector('[data-history-message-key].ring-2')?.dataset.historyMessageKey && document.querySelector('[data-history-message-key].ring-2').dataset.historyMessageKey !== ${JSON.stringify(firstMatch)}`);
      await window.webContents.executeJavaScript(`document.querySelector('button[title^="上一个 (Shift+F3"]').click()`);
      await waitFor(`document.querySelector('[data-history-message-key].ring-2')?.dataset.historyMessageKey === ${JSON.stringify(firstMatch)}`);
      await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('Filter Types')).click()`);
      await waitFor("document.querySelectorAll('input[type=checkbox]').length>0");
      await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('label')).find(label=>label.textContent.trim()==='output_text').querySelector('input').click()`);
      await waitFor("document.body.textContent.includes('No matching history')");
      await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('label')).find(label=>label.textContent.trim()==='output_text').querySelector('input').click()`);
      await waitFor(`document.querySelector('button[title^="下一个 (F3"]')`);
      await window.webContents.executeJavaScript(`(() => { const input=document.querySelector('input:not([type="checkbox"])'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,''); input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
      await waitFor(`document.querySelector('button[aria-label="Next user input"]') && !document.querySelector('button[title^="下一个 (F3"]')`);
      await window.webContents.executeJavaScript(`document.querySelector('button[aria-label="Next user input"]').click()`);
      await waitFor("document.querySelector('[data-history-message-key].ring-2')?.textContent.includes('最后输入')");
      await window.webContents.executeJavaScript(`document.querySelector('button[aria-label="Show history in split view"]').click()`);
      await waitFor(`document.querySelector('button[aria-label="Show history full screen"]')`);
      await window.webContents.executeJavaScript(`document.querySelector('button[aria-label="Show history full screen"]').click()`);
      console.log('真实界面搜索上一处/下一处、类型筛选、用户输入导航和布局切换通过');
      await window.webContents.executeJavaScript(`(() => { const viewport=document.querySelector('.cf-scroll-area'); viewport.dispatchEvent(new KeyboardEvent('keydown',{key:'End',code:'End',ctrlKey:true,bubbles:true})); })()`);
      await waitFor("Array.from(document.querySelectorAll('.cf-scroll-area img')).some(image=>image.naturalWidth>0 && image.getBoundingClientRect().bottom>100 && image.getBoundingClientRect().top<700)",15000);
      await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('.cf-scroll-area img')).find(image=>image.naturalWidth>0 && image.getBoundingClientRect().bottom>100 && image.getBoundingClientRect().top<700).click()");
      await waitFor("document.querySelector('[data-cf-dialog-content] img')?.naturalWidth===1024");
      await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('[role=toolbar] button')).find(button=>button.textContent==='Copy Image').click()");
      await waitFor("document.querySelector('[data-cf-dialog-content] [role=status]')?.textContent.includes('Copied')");
      assert.deepEqual(await clipboardImageSize(), { width: 1024, height: 768 });
      await window.webContents.executeJavaScript("new Promise(resolve => setTimeout(resolve, 500))");
      fs.writeFileSync(path.join(directory, "image-actions.png"), (await window.webContents.capturePage()).toPNG());
      assert.ok(await window.webContents.executeJavaScript(`(() => { const image=document.querySelector('[data-cf-dialog-content] img'); const event=new WheelEvent('wheel',{deltaY:-100,bubbles:true,cancelable:true,clientX:400,clientY:350}); image.parentElement.parentElement.dispatchEvent(event); const viewport=document.querySelector('.cf-scroll-area'); viewport.dispatchEvent(new WheelEvent('wheel',{deltaY:-1,bubbles:true})); viewport.scrollTop=0; viewport.dispatchEvent(new Event('scroll')); return event.defaultPrevented; })()`));
      await waitFor("document.querySelector('[data-cf-dialog-content] img')?.naturalWidth===1024 && document.querySelector('.cf-scroll-area').scrollTop<5");
      assert.ok(await window.webContents.executeJavaScript("document.querySelector('[data-cf-dialog-content] img').style.transform!=='scale(1)'"));
      await window.webContents.executeJavaScript("document.querySelector('[data-cf-dialog-overlay]').click()");
      await waitFor("!document.querySelector('[data-cf-dialog-content]')");
      console.log('原图弹窗缩放、来源行离屏保留和关闭释放通过');
    }
    const snapshot = await service.open(window.webContents.id, fixture, "image-smoke");
    const query = await service.query(window.webContents.id, snapshot.token, { filter: snapshot.types, search: "", mode: "message" }, "image-query");
    const resource = query.views.flatMap(view => view.message.content).find(item => item.type === "image");
    assert.ok(resource?.src);
    const userView = query.views.find(view => view.message.role === "user");
    assert.ok(userView);
    const userPage = await service.page(window.webContents.id, { token: snapshot.token, queryId: query.queryId, indices: [userView.originalIndex], requestId: "merged-user-page" });
    const mergedImages = userPage[0].message.content.filter(item => item.type === "image");
    assert.equal(mergedImages.length, 1); assert.match(mergedImages[0].src, /^codexflow-history:\/\//); assert.ok(mergedImages[0].text);
    const pathOnlyMatch=[...query.inlineImages.matchesByTextItemKey.values()].flat().find(match=>match.path===pathOnlyImage);
    assert.match(pathOnlyMatch?.image.src || '',/^codexflow-history:\/\//);
    const pairedFixture = path.join(profile, "rollout-paired-image.jsonl");
    fs.writeFileSync(pairedFixture, [
      { type: "session_meta", payload: { id: "paired-image" } },
      { type: "event_msg", payload: { type: "user_message", message: "本地优先", local_images: [pairedImage], images: [`data:image/png;base64,${image.toString("base64")}`] } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    const pairedSnapshot = await service.open(window.webContents.id, pairedFixture, "paired-image");
    const pairedQuery = await service.query(window.webContents.id, pairedSnapshot.token, { filter: pairedSnapshot.types, search: "", mode: "message" }, "paired-image-query");
    const pairedURL = pairedQuery.views.flatMap(view => view.message.content).find(item => item.type === "image").src;
    /** 三种尺寸及复制均通过相同的历史资源地址取得字节。 */
    const checkVariants = async (src, expected) => {
      const variants = await window.webContents.executeJavaScript(`(async () => {
        const result = [];
        for (const size of ["thumb", "preview", "original"]) {
          const response = await fetch(${JSON.stringify(src)} + "?size=" + size);
          if (!response.ok) throw new Error(await response.text());
          const bitmap = await createImageBitmap(new Blob([await response.arrayBuffer()], { type: response.headers.get("Content-Type") }));
          result.push([bitmap.width, bitmap.height]);
          bitmap.close();
        }
        return result;
      })()`);
      assert.deepEqual(variants, expected);
      await service.copyImage(window.webContents.id, [src]);
      assert.deepEqual(await clipboardImageSize(), { width: expected[2][0], height: expected[2][1] });
    };
    await checkVariants(pairedURL, [[160, 80], [512, 256], [512, 256]]);
    const replacement = await require("sharp")({ create: { width: 240, height: 300, channels: 3, background: "#2277ff" } }).png().toBuffer();
    fs.writeFileSync(pairedImage, replacement);
    await checkVariants(pairedURL, [[128, 160], [240, 300], [240, 300]]);
    fs.writeFileSync(pairedImage, replacement.subarray(0, Math.floor(replacement.length / 2)));
    await checkVariants(pairedURL, [[160, 120], [1024, 768], [1024, 768]]);
    fs.unlinkSync(pairedImage);
    await checkVariants(pairedURL, [[160, 120], [1024, 768], [1024, 768]]);
    service.close(window.webContents.id, pairedSnapshot.token);
    const onlyURL = pathOnlyMatch.image.src;
    await checkVariants(onlyURL, [[160, 120], [1024, 768], [1024, 768]]);
    fs.unlinkSync(pathOnlyImage);
    assert.equal(await window.webContents.executeJavaScript(`fetch(${JSON.stringify(onlyURL)}).then(r => r.status)`), 404);
    await assert.rejects(service.copyImage(window.webContents.id, [onlyURL]), { code: "ENOENT" });
    const url = resource.src;
    const dimensions = await window.webContents.executeJavaScript(`(async () => { const results=[]; for(const size of ['thumb','preview','original']) { const r=await fetch(${JSON.stringify(url)}+'?size='+size); if(!r.ok) throw new Error(await r.text()); const b=await createImageBitmap(new Blob([await r.arrayBuffer()], { type:r.headers.get('Content-Type') })); results.push([size,b.width,b.height]); b.close(); } return results; })()`);
    assert.deepEqual(dimensions, [["thumb", 160, 120], ["preview", 1024, 768], ["original", 1024, 768]]);
    await service.copyImage(window.webContents.id, [url]);
    assert.deepEqual(await clipboardImageSize(), { width: 1024, height: 768 });
    const received = await service.image(snapshot.token, new URL(url).pathname.slice(1), "original");
    assert.deepEqual(fs.readFileSync(received.path), image);
    received.release();
    for (let attempt = 0; attempt < 10 && fs.existsSync(received.path); attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(fs.existsSync(received.path), false);
    await service.output(window.webContents.id, { token: snapshot.token, action: "copy", filter: snapshot.types, header: "smoke-header" });
    const copiedText = await clipboard.readText();
    assert.ok(copiedText.includes("smoke正文 0")); assert.ok(copiedText.includes("smoke末尾正文"));
    console.log("图片协议三级尺寸、隔离复制原图、完整文本复制通过");
    console.log(JSON.stringify({beforeRecoveryProcesses:app.getAppMetrics().map(metric=>({type:metric.type,workingSetKiB:metric.memory.workingSetSize,peakKiB:metric.memory.peakWorkingSetSize}))}));
    const originalReader = service.reader.child;
    await new Promise(resolve => { originalReader.once('exit', resolve); originalReader.kill(); });
    assert.equal(service.handles.size,0);
    await assert.rejects(service.query(window.webContents.id,snapshot.token,{filter:snapshot.types,search:'',mode:'message'},'closed-query'));
    const recovered=await service.open(window.webContents.id,fixture,'recover-smoke');
    assert.ok((await service.query(window.webContents.id,recovered.token,{filter:recovered.types,search:'smoke',mode:'message'},'recover-query')).views.length>0);
    service.closeOwner(window.webContents.id);
    assert.equal(service.handles.size,0);
    console.log('读取进程退出、重新打开恢复、窗口能力清理通过');
    fs.writeFileSync(path.join(directory, "window.png"), (await window.webContents.capturePage()).toPNG());
    console.log(JSON.stringify({ processes: app.getAppMetrics().map(metric => ({ type: metric.type, workingSetKiB: metric.memory.workingSetSize, peakKiB: metric.memory.peakWorkingSetSize })) }));
  } finally {
    clearTimeout(timer);
    if (initialClipboard?.length) await clipboard.write(initialClipboard);
    else if (initialClipboard) await clipboard.clear();
    if (window && !window.isDestroyed()) window.destroy();
    service?.stop();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
  app.exit(0);
}

if (process.argv.includes("--build-only")) buildHarness().catch(error => { console.error(error); process.exitCode = 1; });
else runSmoke().catch(error => { console.error(error.stack); require("electron").app.exit(1); });
