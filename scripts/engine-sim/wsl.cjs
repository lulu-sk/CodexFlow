// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

// 建立一次性 WSL 发行版，只从用户的发行版复制程序文件，用完删除。
const { execFile, execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");

const DISTRO = "cf-engine-sim";
// shortcut: 复制程序依赖两边系统版本一致，目前只支持 Ubuntu 24.04。需要其他版本时改这里的地址和校验值。
const BASE = {
  release: "24.04",
  url: "https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.4-base-amd64.tar.gz",
  sha256: "c1e67ef7b17a6300e136118bd1dc04725009cb376c1aad10abcf8cd453628d58",
};

// 用户可能用 WSLENV 把密钥或登录路径共享给 WSL，这里一律不带。
const env = { ...process.env, WSLENV: "" };

/** 运行 wsl.exe 并返回文本，兼容管理命令的 UTF-16 输出。 */
function wsl(args, options = {}) {
  const out = execFileSync("wsl.exe", args, { env, windowsHide: true, timeout: 120_000, stdio: ["pipe", "pipe", "pipe"], ...options });
  return out.toString("utf8").replaceAll("\0", "").trim();
}

/** 在指定发行版里执行脚本。 */
const sh = (distro, script, options) => wsl(["-d", distro, "--exec", "sh", "-lc", script], options);

/** 下载并校验基础系统，缓存供下次使用。 */
function baseImage() {
  const file = path.resolve(__dirname, "../../node_modules/.cache/engine-sim", path.basename(BASE.url));
  const valid = () => fs.existsSync(file) && createHash("sha256").update(fs.readFileSync(file)).digest("hex") === BASE.sha256;
  if (valid()) return file;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync("curl.exe", ["-sfL", "-m", "300", "-o", file, BASE.url], { stdio: "inherit", windowsHide: true });
  if (!valid()) throw new Error("Ubuntu 基础系统下载失败或校验值不符");
  return file;
}

// 列出要复制的引擎（程序本身或所在 npm 包）和系统依赖，不碰用户目录里的其他文件。
const COLLECT = `
[ -n "$SIM_WSL_PATH" ] && PATH="$SIM_WSL_PATH:$PATH"
{
  printf 'system\\t%s\\n' /usr/bin/python3.12 /usr/lib/python3.12
  ldd /usr/bin/python3.12 /usr/lib/python3.12/lib-dynload/*.so
  for name in node $SIM_COMMANDS; do
    file=$(command -v $name) || continue
    case $file in "\${SIM_WSL_PATH:-/none}"/*) ;; /mnt/*) continue ;; esac
    file=$(readlink -f "$file")
    printf 'link\\t%s\\t%s\\n' $name "$file"
    printf 'engine\\t%s\\n' "$(echo "$file" | sed -E 's#(.*/node_modules/(@[^/]+/)?[^/]+)/.*#\\1#')"
    ldd "$file"
  done
} 2>/dev/null | awk '
  /^(link|engine|system)\\t/ { print; next }
  $3 ~ /^\\/(usr\\/)?lib/ && $3 !~ /\\/(libc|libm|libdl|librt|libpthread)\\.so/ && !seen[$3]++ { print "system\\t" $3 }'
`;

// 应用通过登录命令行读取环境，因此登录目录、代理和证书都写在这里。没有传入场景时代理指向不通的端口。
const PROFILE = `
SIM_DIR="\${SIM_DIR:-/sim/none}"
export GROK_HOME="\${SIM_GROK_HOME:-$SIM_DIR/grok}" CLAUDE_CONFIG_DIR="$SIM_DIR/claude" CODEX_HOME="$SIM_DIR/codex" GEMINI_CLI_HOME="$SIM_DIR/gemini"
export HTTP_PROXY="http://127.0.0.1:\${SIM_PORT:-9}" NO_PROXY= no_proxy=
export HTTPS_PROXY=$HTTP_PROXY ALL_PROXY=$HTTP_PROXY http_proxy=$HTTP_PROXY https_proxy=$HTTP_PROXY all_proxy=$HTTP_PROXY
export SSL_CERT_FILE=/root/ca.pem NODE_EXTRA_CA_CERTS=/root/ca.pem GROK_EXTRA_CA_BUNDLE=/root/ca.pem CODEX_CA_CERTIFICATE=/root/ca.pem
export GROK_DISABLE_AUTOUPDATER=1 DISABLE_AUTOUPDATER=1
if [ -n "$SIM_KEY" ]; then export ANTHROPIC_API_KEY=sim; fi
if [ -n "$SIM_NO_GROK" ]; then export PATH=/usr/bin:/bin; fi
`;

/** 建立发行版并复制指定引擎，返回名称和其中可测的引擎。 */
async function createDistro(work, caFile, commands) {
  if (wsl(["-l", "-q"]).split(/\s+/).includes(DISTRO))
    throw new Error(`已有名为 ${DISTRO} 的 WSL 发行版。它可能属于正在运行或上次中断的测试，请核对内容，确认不需要后再执行：wsl --unregister ${DISTRO}`);
  const source = wsl(["--exec", "sh", "-c", 'printf %s "$WSL_DISTRO_NAME"']);
  if (sh(source, ". /etc/os-release; printf '%s' \"$ID$VERSION_ID\"") !== "ubuntu" + BASE.release)
    throw new Error(`默认发行版 ${source} 不是 Ubuntu ${BASE.release}，暂不支持`);
  // shortcut: 模拟后端只监听本机地址，NAT 网络访问不到。有人需要时再改监听方式。
  if (sh(source, "wslinfo --networking-mode") !== "mirrored") throw new Error("WSL 需要使用 mirrored 网络模式");
  const collected = sh(source, COLLECT, { env: { ...env, SIM_COMMANDS: commands.join(" "), WSLENV: "SIM_COMMANDS:SIM_WSL_PATH/p" } });
  const lines = collected.split("\n").map(line => line.trim().split("\t"));
  const links = lines.filter(([kind]) => kind === "link");
  wsl(["--import", DISTRO, path.join(work, "wsl"), baseImage(), "--version", "2"]);
  let share = "";
  /** 在测试发行版里执行脚本，参数和输入不经过脚本转义。 */
  const inside = (script, args = [], input = "") => wsl(["-d", DISTRO, "--exec", "sh", "-c", script, ...args], { input });
  try {
    // 所有发行版共用 /mnt/wsl，用命名管道直传，不绕经 Windows。目录名随机，只清理自己建的这个。源发行版只读。
    share = inside("mktemp -d /mnt/wsl/cf-engine-sim.XXXXXX");
    inside("chmod 711 $0 && mkfifo -m 666 $0/system $0/engine", [share]);
    /** 在指定发行版里启动传输，文件名从标准输入传入。 */
    const start = (distro, script, args, input = "") => {
      const task = promisify(execFile)("wsl.exe", ["-d", distro, "--exec", "sh", "-c", script, ...args], { env, windowsHide: true });
      task.child.stdin.end(input);
      return task;
    };
    // 引擎统一放进 /opt/engines：原路径可能在 /mnt/c 上，照原样解包会改到 Windows 里的源文件。
    await Promise.all([["system", "/"], ["engine", "/opt/engines"]].flatMap(([kind, target]) => [
      start(DISTRO, 'mkdir -p "$1" && timeout 100 tar -C "$1" -xf "$0"', [`${share}/${kind}`, target]),
      start(source, 'timeout 100 tar -C / -chf "$0" -T -', [`${share}/${kind}`], lines.filter(line => line[0] === kind).map(line => line[1].slice(1) + "\n").join("")),
    ]));
    for (const [, name, file] of links) inside('ln -sf "$1" "/usr/local/bin/$0"', [name, "/opt/engines" + file]);
    inside("cat > /root/.profile", [], PROFILE);
    inside("cat > /root/ca.pem", [], fs.readFileSync(caFile));
    inside("cat > /etc/wsl.conf", [], "[interop]\nappendWindowsPath=false\n");
    inside("ldconfig; ln -sf python3.12 /usr/bin/python3; mkdir -p /sim; rm -r $0", [share]);
    share = "";
    wsl(["--terminate", DISTRO]);
  } catch (error) {
    // 清理失败也不能盖掉真正的原因。
    try { if (share) inside("rm -r $0", [share]); } catch { error.message += `\n共享目录没有删掉，请在 WSL 里删除 ${share}`; }
    try { removeDistro(); } catch { /* run.cjs 会检查磁盘文件是否还在并给出提示 */ }
    throw error;
  }
  return { distro: DISTRO, engines: links.map(line => line[1]) };
}

/** 删除本次建立的发行版。 */
function removeDistro() {
  wsl(["--unregister", DISTRO]);
}

module.exports = { createDistro, removeDistro, sh };
