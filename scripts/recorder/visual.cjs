// 方案 A 独立视觉验收。测试底图可选，所有控件、播放器和剪辑轨道均由产品窗口绘制。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const sharp = require("sharp");
const output = path.resolve(__dirname, "../../.tmp/acceptance-a");

/** 原型 1600 × 940 画布上的关键矩形。允许字体测量及半像素定位的小幅舍入。 */
function geometry(name, elements) {
  const state = name.split("-")[1];
  const expected = {
    1: [533, 652, 598, 46],
    2: [566.5, 652, 531, 46],
    3: [566.5, 652, 531, 94],
    4: [527.5, 652, 609, 46],
    5: [687, 652, 290, 46],
    6: [1240, 528, 340, 392],
    7: [210, 90, 1180, 760],
  }[parseInt(state, 10)];
  const actual = elements.dialog || elements.card || elements.bar;
  assert(expected.every((value, i) => Math.abs(value - actual[i]) <= 2), name + " · " + actual);
}

/** 只允许录本次测试的窗口声音，用固定提示代替监听现场用户按键。 */
exports.isolate = function isolate() {
  const spawn = cp.spawn;
  cp.spawn = (file, args, options) => {
    const p = spawn(file, args, options);
    if (args?.[0] !== "record") return p;
    const write = p.stdin.write.bind(p.stdin);
    p.stdin.write = (line) => {
      const config = JSON.parse(line);
      assert.equal(config.pid, process.pid);
      assert.deepEqual(config.gains, [-1, 100, -1]);
      assert(config.clicks && config.keys && config.editable);
      p.stdin.write = write;
      p.stdout.unshift(Buffer.from("event 300 130 120 L\nevent 700 150 180 Ctrl+C\nevent 1100 300 210 L\nevent 1500 330 240 Ctrl+V\n"));
      return write(JSON.stringify({ ...config, clicks: false, keys: false }) + "\n");
    };
    return p;
  };
};

/** 在真实录屏会话中逐步操作，原型与实现使用相同的视口和选区。 */
exports.capture = async function capture({ win, back, js, control, press, sleep }) {
  fs.mkdirSync(output, { recursive: true });
  const background = path.join(output, "host.png");
  if (fs.existsSync(background)) {
    const image = fs.readFileSync(background).toString("base64");
    await back.loadURL('data:text/html,<body style="margin:0"><img src="data:image/png;base64,' + image + '">');
  }
  const host = await back.webContents.capturePage();
  assert.deepEqual(host.getSize(), { width: 1600, height: 940 });
  assert.deepEqual(win.getBounds(), back.getBounds());
  const metrics = {};
  /** 只读测试宿主和透明录屏窗口，避免将桌面其他内容带入报告。 */
  async function shot(name, delay = 320) {
    if (delay) await sleep(delay);
    // 测试目录可能包含用户名，仅在对比图中匿名显示。
    await js(`(() => {
      const dir=${JSON.stringify(require("electron").app.getPath("videos"))};
      const nodes=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
      while(nodes.nextNode()) {
        const item=nodes.currentNode;
        if(item.data.includes(dir)) item.data=item.data.replaceAll(dir,"…/Videos");
      }
      if(document.body.innerText.includes(dir)) throw Error("test folder exposed");
    })()`);
    const layer = await win.webContents.capturePage();
    assert.deepEqual(layer.getSize(), host.getSize());
    metrics[name] = await js(`Object.fromEntries([...document.querySelectorAll('[data-rec],[data-rec=review] [role=dialog]')].map(el=>{
      const {x,y,width,height}=el.getBoundingClientRect();return [el.dataset.rec || "dialog",[x,y,width,height]];
    }))`);
    assert(metrics[name].bar || metrics[name].card || metrics[name].review, name);
    await sharp(host.toPNG()).composite([{ input: layer.toPNG() }]).png().toFile(path.join(output, name + ".png"));
    console.log(name, metrics[name].dialog || metrics[name].card || metrics[name].bar);
  }
  /** 使用原生拖拽事件，覆盖指针捕获及松开时提交标注的逻辑。 */
  async function draw(x, y, u, v) {
    win.focus();
    const frame = await js('document.querySelector("[data-rec=frame]").getBoundingClientRect().toJSON()');
    for (const [type, i, j] of [["mouseDown",x,y],["mouseMove",u,v],["mouseUp",u,v]]) {
      win.webContents.sendInputEvent({ type, x: frame.x+i, y: frame.y+j, button: "left", clickCount: 1,
        modifiers: type === "mouseMove" ? ["leftButtonDown"] : [] });
      await sleep(40);
    }
    await sleep(180);
  }
  await control("start");
  await press("system");
  await shot("A-1-准备");
  await press("system-panel");
  await shot("A-1b-声音弹层");
  await press("system-panel");
  await press("input");
  await press("input-panel");
  await shot("A-1c-键鼠弹层");
  assert(await js('Array.from(document.querySelectorAll("[data-rec=bar] .overflow-auto")).every(el=>el.scrollWidth<=el.clientWidth)'), "键鼠设置内容截断");
  await press("input-panel");
  await press("settings");
  await shot("A-1d-设置弹层");
  await press("delay-3");
  await press("settings");
  await press("start");
  await control("bar", "countdown");
  await press("cancel-delay");
  await control("bar", "prepare");
  await press("settings");
  await press("delay-0");
  await press("settings");
  await press("system-panel");
  await press("app");
  await js(`(() => {const s=document.querySelector('select[aria-label="指定应用"]');
    s.value='${process.pid}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await press("system-panel");
  await back.webContents.executeJavaScript(`(() => {
    const a=new AudioContext(),o=a.createOscillator(),g=a.createGain();
    o.frequency.value=440;g.gain.value=.009;o.connect(g).connect(a.destination);o.start();return a.resume();})()`, true);
  await press("start");
  await control("bar", "recording");
  await shot("A-2-录制中", 2100);
  await press("discard");
  await control("cancel-confirm");
  await shot("A-2b-放弃确认");
  await press("cancel-confirm");
  await press("draw");
  await press("mark-rect");
  await draw(80, 80, 260, 170);
  await control("mark-arrow");
  await press("mark-arrow");
  await draw(420, 260, 300, 190);
  assert(await js('!!document.querySelector("[data-rec=frame] rect[width]") && !!document.querySelector("[data-rec=frame] line[marker-end]")'));
  await shot("A-3-标注");
  await press("mark-done");
  await press("pause");
  await control("bar", "paused");
  await shot("A-4-暂停");
  await press("pause");
  await control("bar", "recording");
  await sleep(650);
  await press("stop");
  await control("bar", "saving");
  await shot("A-5-保存中", 0);
  await control("card");
  await shot("A-6-完成", 700);
  assert(await js('(() => {const el=document.querySelector("[data-rec=card]");return el.scrollWidth<=el.clientWidth})()'), "完成卡横向滚动");
  await press("card-more");
  await control("menu-saveAs");
  await press("menu-delete");
  await press("cancel-confirm");
  await press("edit");
  await control("review");
  await shot("A-7-剪辑", 1200);
  assert(await js('Array.from(document.querySelectorAll("video")).some(v=>v.readyState>=2&&v.duration>3)'));
  await press("close-review");
  await control("card");
  assert(await js('!document.querySelector("[data-rec=review]")'));
  fs.writeFileSync(path.join(output,"metrics.json"), JSON.stringify(metrics,null,2));
  for (const [name, elements] of Object.entries(metrics)) geometry(name, elements);
};
