const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const electron = require("electron");
const entry = path.join(__dirname, "e2e.cjs");

/** 每轮独立启动，避免共享配置、抢焦点或把另一轮的测试窗录进视频。 */
async function check(args) {
  const test = spawn(electron, [entry, ...args], { timeout: 65000, stdio: ["ignore", "pipe", "inherit"] });
  const exited = new Promise((resolve, reject) => {
    test.once("error", reject);
    test.once("exit", resolve);
  });
  let passed = false;
  for await (const line of createInterface({ input: test.stdout })) {
    if (/^PASS(?: |$)/.test(line)) passed = true;
    if (line) console.log(line);
  }
  if ((await exited) !== 0 || !passed) throw Error(args.join(" ") || "default");
}

/** 干扰声源必须是独立进程树，否则也会被指定应用的包含规则选中。 */
async function run() {
  // 显式启用才允许覆盖系统剪贴板。
  if (process.argv.includes("--copy-timing")) {
    for (let i = 0; i < 20; i++) await check(["--copy-timing"]);
    return;
  }
  const cases = [
    ["--fixture"],
    ["--fixture", "--bad-mix"],
    ["--fixture", "--bad-stem"],
    [],
    ["--restart"],
    ["--restart-failure"],
    ["--restart-start-failure"],
    ["--close"],
    ["--discard"],
    ["--conflict"],
    ["--fps15"],
    ["--fps30"],
    ["--full"],
    ["--full", "--restore"],
    ["--full", "--remote"],
    ["--secondary"],
    ["--ui-crash"],
    ["--crash"],
    ["--recover"],
    ["--display"],
    ["--lock"],
    ["--low-space"],
    ["--direct"],
    ["--remux", "--app-tone"],
    ["--loss"],
    ["--app-tone", "--mute"],
    ["--app-tone", "--trim"],
    ["--dual"],
  ];
  if (process.argv.includes("--packaged"))
    cases.push(["--packaged", "--fixture"], ["--packaged", "--app-tone", "--trim"]);
  for (const args of cases) {
    console.log("录屏验收", args.join(" ") || "默认");
    if (!args.includes("--dual") && !args.includes("--trim")) {
      await check(args);
      continue;
    }
    const sound = spawn(electron, [entry, "--speaker"], { timeout: 30000 });
    try {
      let ready = false;
      for await (const line of createInterface({ input: sound.stdout })) {
        if (line === "playing") {
          ready = true;
          break;
        }
      }
      if (!ready) throw Error("干扰声源未启动");
      await check(args);
    } finally {
      sound.kill();
    }
  }
  console.log("通过自动化场景", cases.length);
}
// 子进程退出后统一清理缓存，包括崩溃、强退和独立声源产生的目录。
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cf-acceptance-"));
process.env.TEMP = process.env.TMP = temp;
run().finally(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10 })).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
