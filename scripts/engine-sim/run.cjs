// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

// 用本机安装的真实引擎、假账号和本地模拟后端测试账号与额度。用法见 docs/engine-maintenance.zh-CN.md。
const { execFile, execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const esbuild = require("esbuild");
const { killTree, launch } = require("./process.cjs");
const { createDistro, removeDistro, sh } = require("./wsl.cjs");

const repo = path.resolve(__dirname, "../..");
const RECORD = path.join(__dirname, "versions.json");
const TIMEOUT_MS = 120_000;
// 应用探测环境有时限，并行过多会因机器繁忙而误报失败。
const CONCURRENCY = Math.min(4, Math.max(1, Math.floor(os.availableParallelism() / 4)));
const CODEX = ["switch", "renew", "revoked", "currentRevoked", "empty", "missing", "broken", "plan", "logout", "outage"];
const GROK = ["switch", "renew", "revoked", "expiring", "dead", "locked", "logout", "rollback", "outage", "broken", "race", "noProgram"];
// exe 表示应用只会直接启动 .exe，用不了 npm 装的 .cmd。
const ENGINES = {
  codex: { command: "codex", scenarios: { windows: CODEX, wsl: CODEX } },
  claude: { command: "claude", scenarios: { windows: ["main", "key"], wsl: ["main", "key"] } },
  gemini: { command: "gemini", scenarios: { windows: ["main", "real"], wsl: ["main", "real"] } },
  antigravity: { command: "agy", exe: true, scenarios: { windows: ["live", "expired", "fresh", "outage"] } },
  grok: { command: "grok", exe: true, scenarios: { windows: GROK, wsl: [...GROK, "shared", "sharedFromWindows"] } },
  // 2.x 改用另一套登录和额度命令。upgrade 只在 PATH 里还留着 1.x 时加测。
  grok2: { command: "grok", scenarios: { windows: ["main", "guard", "oldLogin"], wsl: ["main", "guard", "oldLogin"], upgrade: ["upgrade"] } },
};
// 子进程只继承这些与账号无关的变量，其余一律不带。
const KEEP = /^(system(root|drive)|windir|comspec|path|pathext|os|number_of_processors|processor_.*|program(data|files.*|w6432)|commonprogram.*|driverdata|psmodulepath)$/i;

/** 读取各引擎上次通过的版本。 */
const readRecord = () => JSON.parse(fs.readFileSync(RECORD, "utf8"));

/** 列出 PATH 中的全部同名程序，没有安装时返回空列表。 */
function where(name) {
  try {
    return execFileSync("where.exe", [name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim().split(/\r?\n/);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

/** 生成一个场景的独立环境，用户目录和登录目录都在临时目录里。 */
function isolatedEnv(root, id, extra) {
  const tmp = path.join(root, id), home = path.join(tmp, "home");
  const local = path.join(home, "AppData/Local"), roaming = path.join(home, "AppData/Roaming"), temp = path.join(tmp, "temp");
  for (const dir of [local, roaming, temp]) fs.mkdirSync(dir, { recursive: true });
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => KEEP.test(name))),
    USERPROFILE: home, HOME: home, LOCALAPPDATA: local, APPDATA: roaming, TEMP: temp, TMP: temp, BROWSER: "none",
    GROK_HOME: path.join(tmp, "grok"), CLAUDE_CONFIG_DIR: path.join(tmp, "claude"), CODEX_HOME: path.join(tmp, "codex"), GEMINI_CLI_HOME: path.join(tmp, "gemini"),
    // Gemini 启动时会写系统凭据库自检，agy 默认把登录存进去，都改用临时目录里的文件。
    GEMINI_FORCE_FILE_STORAGE: "true", AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    GROK_DISABLE_AUTOUPDATER: "1", DISABLE_AUTOUPDATER: "1", NODE_PATH: path.join(repo, "node_modules"), SIM_ROOT: root, SIM_TMP: tmp, ...extra,
  };
}

/** 打包当前工作区的应用代码，并生成本次专用的临时证书。 */
async function prepare(root) {
  const scripts = path.join(repo, "scripts"), app = path.join(root, "app");
  const compiler = path.join(process.env.SystemRoot, "Microsoft.NET/Framework/v4.0.30319/csc.exe");
  fs.mkdirSync(app);
  // 应用靠这个助手替换登录文件。每次都按当前源码编译，不用 dist 里可能过期的产物。
  const helper = promisify(execFile)(compiler, ["/nologo", "/optimize+", "/out:" + path.join(app, "windows-environment.exe"),
    path.join(scripts, "windows-environment.cs"), path.join(scripts, "windows-process-directory.cs")], { windowsHide: true, timeout: 30_000 });
  const bundle = esbuild.build({
    entryPoints: [path.join(__dirname, "app.ts")], outfile: path.join(app, "bundle.cjs"),
    bundle: true, platform: "node", target: "node20", format: "cjs", packages: "external", logLevel: "error",
    tsconfig: path.join(repo, "tsconfig.json"), alias: { electron: path.join(__dirname, "electron.ts") },
  });
  await Promise.all([helper, bundle]);
  const ca = path.join(root, "ca"), config = path.join(ca, "openssl.cnf");
  fs.mkdirSync(ca);
  fs.writeFileSync(config, "[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n");
  // Git for Windows 自带 openssl，但它不一定在 PATH 里。
  const git = execFileSync("git", ["--exec-path"], { encoding: "utf8", windowsHide: true }).trim();
  const openssl = path.resolve(git, "../../../usr/bin/openssl.exe");
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-config", config];
  for (const args of [
    ["req", "-x509", ...key, "-extensions", "ca", "-subj", "/CN=CodexFlow engine sim", "-days", "2", "-keyout", "ca.key", "-out", "ca.pem"],
    ["req", ...key, "-subj", "/CN=sim", "-keyout", "leaf.key", "-out", "leaf.csr"],
  ]) execFileSync(openssl, args, { cwd: ca, stdio: ["ignore", "ignore", "pipe"], windowsHide: true, env: { ...process.env, MSYS2_ARG_CONV_EXCL: "*" } });
  return openssl;
}

/** 取出版本号。程序已安装却问不出版本时返回原因，不能当成没安装。 */
function probe(read) {
  try {
    const text = read(), version = text.match(/\d+\.\d+\.\d+[\w.-]*/)?.[0];
    return version ? { version } : { error: "看不懂版本输出 " + JSON.stringify(text.slice(0, 200)) };
  } catch (error) {
    return { error: "已安装但启动失败，" + (error.code === "ETIMEDOUT" ? "查询版本超时" : error.message) };
  }
}

/** 在隔离环境中查询 Windows 程序版本。 */
const programVersion = (file, env) => probe(() =>
  execFileSync(...launch(file, ["--version"]), { env, encoding: "utf8", windowsHide: true, timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] }));

/** 找到引擎并查询版本，没有安装时返回空值。 */
function detect({ command, exe }, distro, env) {
  if (distro) return distro.engines.includes(command) ? probe(() => sh(distro.distro, `${command} --version </dev/null`, { env, cwd: env.SIM_TMP })) : null;
  const found = where(command), file = found.find(name => (exe ? /\.exe$/i : /\.(exe|cmd)$/i).test(name));
  if (!found.length) return null;
  return file ? { file, ...programVersion(file, env) } : { error: `只找到 ${found.join("、")}，无法直接启动` };
}

/** 在独立环境里运行一个场景，返回是否通过。 */
async function runScenario({ name, target, scenario, env: extra }, root) {
  const started = Date.now(), id = `${name}-${target}-${scenario}`;
  const env = isolatedEnv(root, id, target === "wsl"
    ? { ...extra, SIM_DIR: "/sim/" + id, WSLENV: "SIM_DIR:SIM_PORT:SIM_KEY:SIM_NO_GROK:SIM_GROK_HOME/p" }
    : extra);
  let output = "", stdout = "", problem = "", timer;
  const child = spawn(process.execPath, [path.join(__dirname, name + ".cjs"), scenario], { env, cwd: env.SIM_TMP, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  child.stdout.on("data", text => { stdout += text; });
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", text => { output += text; });
  const code = await new Promise(resolve => {
    child.once("error", error => { problem = "无法启动 " + error.message; resolve(); });
    child.once("close", resolve);
    timer = setTimeout(() => {
      problem = "超时";
      killTree(child.pid);
      // 结束不了也不能一直等，放手后继续清理。
      timer = setTimeout(() => {
        problem = `超时，且进程 ${child.pid} 没有结束，请手动处理`;
        child.unref();
        for (const stream of [child.stdout, child.stderr]) stream.destroy();
        resolve();
      }, 10_000);
    }, TIMEOUT_MS);
  });
  clearTimeout(timer);
  fs.writeFileSync(path.join(env.SIM_TMP, "output.log"), output);
  // 只看退出码不够：超时后可能迟到成功，提前退出时后面的检查根本没跑。汇总必须只有一条，且在最后。
  const [, passed, total] = stdout.match(/^SUM /gm)?.length === 1 && stdout.trimEnd().match(/^SUM (\d+)\/(\d+)$(?![^])/m) || [];
  const ok = !problem && code === 0 && total > 0 && passed === total;
  console.log(`${ok ? "通过" : "失败"}  ${name} ${target} ${scenario}  ${problem || (total ? `${passed}/${total}` : "未完成")}  ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  if (!ok) console.log(output.replace(/^PASS .*\r?\n/gm, ""));
  return ok;
}

/** 检查引擎版本、运行所选场景，并记录全部通过的版本。 */
async function main() {
  if (process.platform !== "win32") throw new Error("目前只支持在 Windows 上运行，WSL 用 --wsl 加测");
  const args = process.argv.slice(2), flags = args.filter(arg => arg.startsWith("--")), wanted = args.filter(arg => !arg.startsWith("--"));
  const names = Object.keys(ENGINES).filter(name => name !== "grok2");
  // 排查时可写成“引擎:场景”，只跑部分场景不更新通过记录。
  const picked = wanted.filter(arg => arg.includes(":")), partial = name => picked.some(arg => arg.startsWith(name + ":"));
  const engines = wanted.length ? names.filter(name => wanted.includes(name) || partial(name)) : names;
  const unknown = [...wanted.filter(arg => !names.includes(arg.split(":")[0])), ...flags.filter(flag => !["--wsl", "--list"].includes(flag))];
  if (unknown.length) throw new Error(`不认识 ${unknown.join("、")}。可选引擎：${names.join("、")}。可选参数：--wsl、--list`);
  let distro = null, ok = true, interrupted = false;
  process.on("SIGINT", () => { interrupted = true; });
  /** 是否按过 Ctrl+C。同步步骤会挡住信号，先让出一会儿再看。 */
  const stopped = () => new Promise(resolve => setTimeout(() => resolve(interrupted), 20));
  const jobs = [], agy = [], failed = new Set(), passed = new Map();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-engine-sim-"));
  try {
    const extra = { SIM_OPENSSL: await prepare(root) };
    if (await stopped()) return false;
    if (flags.includes("--wsl")) {
      console.log("正在建立一次性 WSL 发行版……");
      distro = await createDistro(root, path.join(root, "ca/ca.pem"), engines.filter(name => ENGINES[name].scenarios.wsl).map(name => ENGINES[name].command));
    }
    const versionEnv = isolatedEnv(root, "version", extra);
    for (const target of distro ? ["windows", "wsl"] : ["windows"]) {
      for (const name of engines) {
        if (!ENGINES[name].scenarios[target]) continue;
        if (await stopped()) return false;
        const found = detect(ENGINES[name], target === "wsl" ? distro : null, versionEnv), now = found?.version, last = readRecord()[name]?.[target];
        console.log(`${name} ${target}  本机 ${now ?? found?.error ?? "未安装"}  上次通过 ${last ?? "无"}  ${!found ? "跳过" : !now ? "失败" : now === last ? "版本没变" : last ? "版本变了，需要重测" : "没有通过记录，需要测试"}`);
        if (!now) { if (found || wanted.length) ok = false; continue; }
        const script = name === "grok" && !/^[01]\./.test(now) ? "grok2" : name, groups = ENGINES[script].scenarios;
        const old = script === "grok2" && target === "windows" && where("grok.exe").find(file => /^[01]\./.test(programVersion(file, versionEnv).version ?? ""));
        const env = { ...extra, SIM_SCENARIOS: Object.values(groups).flat().join(), SIM_PROGRAM: found.file, ...target === "wsl" && { SIM_DISTRO: distro.distro }, ...old && { SIM_GROK_OLD: path.dirname(old) } };
        if (!partial(name)) passed.set(name + target, { name, target, now });
        for (const scenario of [...groups[target], ...old ? groups.upgrade : []])
          if (!partial(name) || picked.includes(`${name}:${scenario}`)) (name === "antigravity" ? agy : jobs).push({ engine: name, name: script, target, scenario, env });
      }
    }
    const missing = picked.filter(arg => ![...jobs, ...agy].some(job => arg === `${job.engine}:${job.scenario}`));
    if (missing.length) throw new Error(`没有可运行的 ${missing.join("、")}，请检查场景名称，以及引擎是否已安装`);
    if (flags.includes("--list")) return ok;
    if (!jobs.length && !agy.length) throw new Error("没有可运行的场景，请检查引擎是否已安装");
    if (agy.length) fs.copyFileSync(agy[0].env.SIM_PROGRAM, path.join(root, "sim-agy.exe"));
    /** 逐个运行队列中的场景，多路共用同一个队列。 */
    const work = async queue => {
      while (!await stopped() && queue.length) {
        const job = queue.shift();
        // 单个场景出意外时只记失败，其他场景跑完后仍要统一清理。
        const pass = await runScenario(job, root).catch(error => { console.log(`失败  ${job.name} ${job.target} ${job.scenario}  ${error.message}`); return false; });
        if (!pass) failed.add(job.engine + job.target);
      }
    };
    await Promise.all(Array(CONCURRENCY).fill(jobs).map(work));
    // agy 启动慢，应用只等 15 秒。和其他引擎一起跑会误报超时，因此最后单独跑。
    await work(agy);
    if (interrupted) return false;
    const done = [...passed].filter(([key]) => !failed.has(key)).map(([, item]) => item);
    if (done.length) {
      // 重新读取再写入，避免覆盖同时运行的另一次测试的结果。
      const latest = readRecord();
      for (const { name, target, now } of done) latest[name] = { ...latest[name], [target]: now };
      fs.writeFileSync(RECORD, JSON.stringify(latest, null, 2) + "\n");
    }
    return ok && failed.size === 0;
  } finally {
    try { if (distro) removeDistro(); } catch (error) { ok = false; console.error("删除测试发行版出错：" + error.message); }
    // 发行版没删掉时必须留下它的磁盘文件，否则会剩一个打不开的发行版。
    if (fs.existsSync(path.join(root, "wsl/ext4.vhdx"))) {
      ok = false;
      console.error(`测试发行版没有删掉，请先执行 wsl --unregister cf-engine-sim，再删除 ${root}`);
    } else if (failed.size) console.log("完整输出保留在 " + root);
    else fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    if (!ok) process.exitCode = 1;
  }
}

main().then(ok => { if (!ok) process.exitCode = 1; }, error => { console.error(error.message); process.exitCode = 1; });
