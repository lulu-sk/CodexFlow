// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

// 每个场景共用的模拟后端、断言和引擎启动方式，由 run.cjs 准备好环境后启动。
const childProcess = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const tls = require("node:tls");
const { killTree, launch } = require("./process.cjs");

const { SIM_ROOT: root, SIM_TMP: tmp, SIM_DISTRO: distro = "" } = process.env;
if (!root || !tmp) throw new Error("请通过 npm run test:engines 启动");
const scenario = process.argv[2];
const ca = path.join(root, "ca");
const results = [];
const log = [];
const contexts = new Map();
let backend = () => null;

// 应用会启动环境助手，读出注册表里的全部变量。这里直接返回空表，只留隔离后的环境，真实值不进入测试进程。
const { execFile } = childProcess;
childProcess.execFile = (file, args, options, callback) => {
  if (!/windows-environment\.exe$/i.test(file) || args.length) {
    if (args.some(arg => arg.includes("GetEnvironmentVariable"))) throw new Error("测试禁止读取真实环境变量");
    return execFile(file, args, options, callback);
  }
  setImmediate(callback, null, '{"machine":{},"user":{}}', "");
};

/** 应用和引擎的请求都在这里作答，没有模拟过的请求返回 404，从不转发。 */
async function answer(via, host, request) {
  const reply = (await backend(host, { via, ...request })) ?? { status: 404, json: { error: "unmocked" } };
  const status = reply.status ?? 200;
  log.push(`${via} ${request.method} ${host}${request.path} -> ${reply.offline ? "断网" : status}`);
  const type = reply.proto ? "application/proto" : "application/json";
  return { offline: reply.offline, status, type, body: reply.proto ?? JSON.stringify(reply.json ?? {}) };
}

/** 从请求头取出令牌。 */
const bearer = headers => (headers.get("authorization") ?? "").replace("Bearer ", "");

/** 应用自己的请求直接在进程内作答。 */
globalThis.fetch = async (url, init = {}) => {
  const { host, pathname, search } = new URL(url);
  const headers = new Headers(init.headers);
  const reply = await answer("app", host, {
    method: init.method ?? "GET", path: pathname + search, token: bearer(headers), headers, body: String(init.body ?? ""),
  });
  if (reply.offline) throw new TypeError("fetch failed");
  return new Response(reply.body, { status: reply.status, headers: { "content-type": reply.type } });
};

const site = http.createServer((request, response) => {
  const chunks = [];
  request.on("data", chunk => chunks.push(chunk));
  request.on("end", async () => {
    const headers = new Headers(request.headers);
    const reply = await answer("cli", request.headers.host, {
      method: request.method, path: request.url, token: bearer(headers), headers, body: Buffer.concat(chunks).toString("utf8"),
    });
    if (reply.offline) return request.socket.destroy();
    response.writeHead(reply.status, { "content-type": reply.type });
    response.end(reply.body);
  });
});

/** 按域名现签证书：引擎换了新域名时，也能在日志里看到具体请求。 */
function certificate(host) {
  if (!contexts.has(host)) {
    const file = path.join(tmp, `cert-${contexts.size}`);
    fs.writeFileSync(file + ".ext", `subjectAltName=DNS:${host}\n`);
    childProcess.execFileSync(process.env.SIM_OPENSSL, [
      "x509", "-req", "-in", path.join(ca, "leaf.csr"), "-CA", path.join(ca, "ca.pem"), "-CAkey", path.join(ca, "ca.key"),
      "-set_serial", `${Date.now()}${contexts.size}`, "-days", "2", "-extfile", file + ".ext", "-out", file + ".pem",
    ], { stdio: "ignore", windowsHide: true });
    contexts.set(host, tls.createSecureContext({ key: fs.readFileSync(path.join(ca, "leaf.key")), cert: fs.readFileSync(file + ".pem") }));
  }
  return contexts.get(host);
}

const proxy = http.createServer((request, response) => site.emit("request", request, response));
proxy.on("connect", (request, socket, head) => {
  socket.on("error", () => {});
  socket.write("HTTP/1.1 200 OK\r\n\r\n");
  if (head.length) socket.unshift(head);
  const secureContext = certificate(request.url.replace(/:\d+$/, ""));
  const secure = new tls.TLSSocket(socket, { isServer: true, secureContext, ALPNProtocols: ["http/1.1"] });
  secure.on("error", error => log.push(`tls ${request.url} ${error.message}`));
  site.emit("connection", secure);
});

/** 启动代理，并只通过环境变量让本场景的子进程信任临时证书。 */
async function start() {
  await new Promise(resolve => proxy.listen(0, "127.0.0.1", resolve));
  const { port } = proxy.address();
  process.env.SIM_PORT = String(port);
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) process.env[name] = `http://127.0.0.1:${port}`;
  process.env.NO_PROXY = "";
  for (const name of ["SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "GROK_EXTRA_CA_BUNDLE", "CODEX_CA_CERTIFICATE", "AGY_CA_CERT"])
    process.env[name] = path.join(ca, "ca.pem");
}

/** 运行程序并收集输出，失败也返回结果。超时会结束整棵进程树，并直接记一项失败，不依赖调用方检查。 */
function run(file, args, timeout = 60_000) {
  return new Promise(resolve => {
    const child = execFile(file, args, { cwd: tmp, encoding: "utf8", windowsHide: true }, (error, out, err) => {
      clearTimeout(timer);
      resolve({ code: error ? error.code ?? "killed" : 0, out, err });
    });
    const timer = setTimeout(() => {
      check(`命令 ${timeout / 1000} 秒内没有结束，已超时`, false, [file, ...args]);
      killTree(child.pid);
    }, timeout);
    child.stdin.end();
  });
}

/** 在当前目标系统里运行真实引擎。 */
function cli(command, args, timeout) {
  if (distro) return run("wsl.exe", ["-d", distro, "--exec", "sh", "-lc", [command, ...args].join(" ")], timeout);
  return run(...launch(process.env.SIM_PROGRAM, args), timeout);
}

/** 建立并返回引擎的临时登录目录，WSL 使用应用实际访问的网络路径。 */
function engineDir(name) {
  const dir = distro ? path.win32.join(`\\\\wsl.localhost\\${distro}`, process.env.SIM_DIR, name) : path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 记录一项检查。 */
function check(name, ok, detail) {
  results.push(!!ok);
  console.log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : "  <<< " + JSON.stringify(detail)));
}

/** 返回失败原因，成功时返回 "no error"。 */
const fails = promise => promise.then(() => "no error", error => error.message);

/** 生成签名无效的测试令牌。 */
function jwt(claims) {
  const part = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  return [part({ alg: "ES256", typ: "JWT", kid: "sim" }), part(claims), Buffer.alloc(64, 7).toString("base64url")].join(".");
}

/** 返回额度历史的落盘原文。 */
function savedText() {
  const dir = path.join(tmp, "userData/subscription-accounts");
  return fs.existsSync(dir) ? fs.readdirSync(dir).map(name => fs.readFileSync(path.join(dir, name), "utf8")).join() : "";
}

/** 运行命令行指定的场景，失败时附上最近的请求。 */
async function main(scenarios, cleanup = () => {}) {
  try {
    const missing = Object.keys(scenarios).filter(name => !process.env.SIM_SCENARIOS.split(",").includes(name));
    if (missing.length) check("场景都已登记到 run.cjs", false, missing);
    await start();
    await scenarios[scenario]();
  } catch (error) {
    check("场景异常 " + error.stack, false);
  }
  try { await cleanup(); } catch (error) { check("清理异常 " + error.stack, false); }
  const ok = results.length > 0 && !results.includes(false);
  if (!ok) console.log("最近的请求：\n" + log.slice(-40).join("\n"));
  console.log(`SUM ${results.filter(Boolean).length}/${results.length}`);
  process.exit(ok ? 0 : 1);
}

module.exports = {
  ...require(path.join(root, "app/bundle.cjs")),
  root, tmp, distro, scenario, log, run, cli, engineDir, check, fails, jwt, savedText, main,
  // 额度的重置时间，取一周后的整秒，有的引擎不保留毫秒。
  resetTime: new Date((Math.floor(Date.now() / 1000) + 7 * 86_400) * 1000).toISOString(),
  env: distro ? { terminal: "wsl", distro } : { terminal: "pwsh" },
  setBackend: handler => { backend = handler; },
};
