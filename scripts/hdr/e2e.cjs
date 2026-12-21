// 仅在独立验收进程中替换冻结帧来源。测试助手的每屏中间三分之一为超白，其余为 SDR 白。
const { app, BrowserWindow, ipcMain, nativeImage, screen } = require("electron");
const assert = require("node:assert/strict");
const child = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const root = path.resolve(__dirname, "../..");
const helper = path.join(root, ".tmp/hdr-test/desktop-capture.exe");
const verifier = path.join(root, ".tmp/verify.exe");
const page = path.join(root, "web/dist/capture.html");
const output = fs.mkdtempSync(path.join(root, ".tmp/hdr-e2e-"));
app.setPath("userData", output);
app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.on("window-all-closed", () => {});
ipcMain.handle("i18n.getLocale", () => "zh");
const spawn = child.spawn;
// 其他命令（包括贴图预热）均使用应用自带的助手。
child.spawn = (exe, args, options) => spawn(
  args?.[0] === "wait" && path.basename(exe) === "desktop-capture.exe" ? helper : exe, args, options,
);

/** 等待真实页面完成异步状态更新，失败时给出具体步骤。 */
async function until(name, read, timeout = 5000) {
  const end = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await sleep(40);
  } while (Date.now() < end);
  throw Error("超时 · " + name);
}

/** 发送真实按下、移动、抬起事件，覆盖编辑器的指针捕获及坐标换算。 */
async function drag(web, x, y, w, h) {
  web.sendInputEvent({ type: "mouseMove", x, y });
  web.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
  await sleep(60);
  web.sendInputEvent({ type: "mouseMove", x: x + w, y: y + h, modifiers: ["leftButtonDown"] });
  await sleep(60);
  web.sendInputEvent({ type: "mouseUp", x: x + w, y: y + h, button: "left", clickCount: 1 });
}

/** 使用真实解码器检查增益图、浮点精度、色彩空间和尺寸，文件名保持纯 ASCII。 */
function verify(file, format, w, h) {
  const bytes = fs.readFileSync(path.join(output, file));
  if (format === "png") {
    assert.equal(bytes.toString("ascii", 1, 4), "PNG");
    assert.deepEqual(nativeImage.createFromBuffer(bytes).getSize(), { width: w, height: h });
  } else {
    const id = { jpg: 1, jxl: 2, avif: 3 }[format];
    child.execFileSync(verifier, [file, String(id), String(w), String(h)], { cwd: output, timeout: 15000, windowsHide: true });
  }
  console.log(file, w, h, bytes.length, "bytes OK");
  return bytes;
}

/** 每个用例均从独立的冻结帧进入，经过实际工具栏保存并检查窗口退出。 */
async function run(owner, name, expected, { white, format, tool } = {}) {
  const { openDesktop } = require(path.join(root, "dist/electron/desktop"));
  const { DEFAULT_CAPTURE } = require(path.join(root, "dist/electron/captureSettings"));
  const { bounds } = screen.getPrimaryDisplay();
  const displays = screen.getAllDisplays();
  const w = Math.min(255, Math.floor(bounds.width / 3) - 32), h = 151;
  const x = bounds.x - Math.min(...displays.map(d => d.bounds.x)) + (white ? 16 : Math.floor((bounds.width - w) / 2));
  const y = bounds.y - Math.min(...displays.map(d => d.bounds.y)) + Math.floor((bounds.height - h) / 2);
  const layout = { settings: DEFAULT_CAPTURE, units: [], full: { x: 0, y: 0, w: 800, h: 600 } };
  const saved = [];
  let reference, failure;
  /** 仅接管保存目标，仍由应用完成选区读取、图层合成和编码。 */
  async function save(id, encode) {
    try {
      assert.equal(id, expected);
      const bytes = await encode();
      const file = name + "." + id;
      if (tool === "矩形" && !reference) {
        fs.writeFileSync(path.join(output, "original.jxl"), bytes);
        reference = verify("original.jxl", id, w, h);
        return false;
      }
      fs.writeFileSync(path.join(output, file), bytes, { flag: "wx" });
      saved.push(file);
      return true;
    } catch (error) {
      failure = error;
      return false;
    }
  }
  ipcMain.handle("capture.save", (_, png) => save("png", () => png));
  const done = openDesktop(owner, layout, Buffer.from, async () => [], (_, id, encode) => save(id, encode))
    .catch(error => { failure = error; });
  try {
    const win = await until("截图窗口", () => {
      if (failure) throw failure;
      return BrowserWindow.getAllWindows().find(window => window.isVisible() && window.webContents.getURL().includes("?desktopCapture=1"));
    }, 16000);
    const web = win.webContents;
    /** 通过页面已有控件操作，保留原本的事件处理与跨进程调用。 */
    const js = code => web.executeJavaScript(code, true);
    /** 以工具提示定位保存和标注按钮。 */
    const button = title => js(`document.querySelector('[data-capture-tools] button[title^="${title}"]').click()`);
    await until("编辑器就绪", () => win.isFocused() && js('!!document.querySelector("[data-capture-surface]")'));
    // 等窗口首次合成和定位完成，避免在桌面缩放调整期间拖选。
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    await drag(web, x, y, w, h);
    await until("自动识别 " + name, () => js('document.querySelector("select[data-hdr]")?.selectedOptions[0]?.text.endsWith("' + (white ? "SDR" : "HDR") + '")'));
    assert.equal(await js('document.querySelector("select[data-hdr]").value'), "auto");
    if (format) {
      await js('(() => { const menu=document.querySelector("select[data-hdr]"); menu.value="' + format + '"; menu.dispatchEvent(new Event("change",{bubbles:true})); })()');
      assert.equal(await js('document.querySelector("select[data-hdr]").value'), format);
    }
    if (tool === "矩形") {
      await button("保存图像");
      await until("取消保存后仍可标注", () => { if (failure) throw failure; return reference; });
    }
    if (tool) {
      await button(tool);
      await until("标注工具", () => js('!!document.querySelector("[data-capture-options]")'));
      await drag(web, x + 27, y + 30, w - 68, h - 67);
      if (tool === "马赛克") await until("隐私遮挡降级", () => js('!document.querySelector("[data-hdr]") && document.querySelector("[data-capture-tools] [role=status]")?.textContent.includes("SDR")'));
      else await until("矩形标注", () => js('document.querySelectorAll("[data-capture-handle]").length > 8'));
    }
    if (name === "manual") {
      await js('document.querySelector("select[data-hdr]").focus()');
      for (const type of ["keyDown", "keyUp"]) web.sendInputEvent({type,keyCode:"S",modifiers:["control"]});
    } else await button("保存图像");
    await until("保存并关闭 " + name, () => { if (failure) throw failure; return win.isDestroyed(); }, 20000);
    await done;
    assert.deepEqual(saved, [name + "." + expected]);
    const bytes = verify(saved[0], expected, w, h);
    if (reference) assert(!reference.equals(bytes), "标注未合入 JPEG XL");
  } finally {
    ipcMain.removeHandler("capture.save");
  }
}

/** 不读取用户配置，不弹出系统保存框，不写系统剪贴板。 */
async function main() {
  for (const file of [page, helper, verifier]) assert(fs.existsSync(file), "缺少验收入口 " + file);
  const owner = new BrowserWindow({ show: false });
  await owner.loadFile(page);
  await run(owner, "automatic", "jpg");
  await run(owner, "annotated", "jxl", { format: "jxl", tool: "矩形" });
  await run(owner, "manual", "avif", { format: "avif" });
  await run(owner, "white", "png", { white: true });
  await run(owner, "masked", "png", { format: "avif", tool: "马赛克" });
  owner.destroy();
  console.log("HDR E2E OK", path.basename(output));
}

setTimeout(() => { console.error("HDR 验收总超时"); app.exit(2); }, 120000);
app.whenReady().then(main).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
