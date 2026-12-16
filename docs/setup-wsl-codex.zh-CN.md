# 在 Windows 安装 WSL（Linux 子系统）和 Codex CLI（命令行工具）

## 1. 确认要用的 Ubuntu 发行版

在 Windows 的 PowerShell 里运行 `wsl -l -v`。如果已经装好 Ubuntu，记下列表中的名称，直接看第 2 步。需要安装时，以管理员身份打开 PowerShell，运行下面的命令。

```powershell
wsl --install -d Ubuntu
```

首次打开 Ubuntu 时按提示设置 Linux 用户名和密码。如果没有自动打开，可从开始菜单启动。完成后回到 PowerShell，再运行 `wsl -l -v` 查看实际名称。参见[微软安装说明][1]。

**安装工具和开会话要用同一个发行版。** 下文以 `Ubuntu` 为例。如果列表中显示 `Ubuntu-24.04`，请在命令和 CodexFlow 的引擎设置中都使用 `Ubuntu-24.04`。

---

## 2. 配置网络代理（不用代理可直接看第 3 步）

两种方式选一种。修改前先保存所有发行版中的工作，`wsl --shutdown` 会停止全部正在运行的发行版。

### 方案 A　镜像网络

在 PowerShell 打开配置文件。

```powershell
notepad $env:UserProfile\.wslconfig
```

合并以下设置并保存。已有 `[wsl2]` 时，在原小节中修改对应项，保留其他配置。

```
[wsl2]
networkingMode=mirrored
autoProxy=true
dnsTunneling=true
```

镜像网络可通过 `127.0.0.1` 访问 Windows 上的代理。`autoProxy` 用于继承 Windows 代理，`dnsTunneling` 可改善部分网络环境的域名解析。适用条件见[微软网络说明][2]。保存后，在 PowerShell 重启 WSL。

```powershell
wsl --shutdown
```

重新打开目标发行版，按下方的「检查代理和域名解析」检查。

### 方案 B　保留 NAT（网络地址转换）

在 Windows 代理工具里开启「允许局域网连接」，只允许可信设备访问。下面以 HTTP 代理为例，把 `7890` 换成实际端口。在 Ubuntu 终端里运行下面的命令。

```bash
PROXY_PORT=7890
WINIP=$(ip route | awk '/default/ {print $3}')
export http_proxy="http://$WINIP:$PROXY_PORT"
export https_proxy="$http_proxy"
export ALL_PROXY="$http_proxy"
export no_proxy="localhost,127.0.0.1,::1,.local,.lan"
```

这些变量只对当前终端和它启动的程序有效。新开终端时需要重新设置。

### 检查代理和域名解析

在 Ubuntu 中检查代理变量和域名解析。能解析域名并不能证明代理连通。分享输出前请删去账号和密码。

```bash
printenv | grep -i proxy
getent hosts www.google.com | head -n1
```

[域名查询说明][3]。如果无需代理，只想关闭自动代理，在 `.wslconfig` 的 `[wsl2]` 下把 `autoProxy` 设为 `false`，保存工作后执行 `wsl --shutdown`。

---

## 3. 安装基础工具、Node.js 22 和 Codex CLI

在 Windows 的 PowerShell 里以 root（管理员）身份打开目标发行版，参见[发行版与用户参数][4]。

```powershell
wsl -d Ubuntu -u root -- bash
```

如果用方案 B，请先在这个 Ubuntu 窗口里重新设置代理变量。以下命令会以管理员身份运行 [NodeSource 安装脚本][5]。确认信任来源后，在同一窗口执行。

```bash
(
  set -eo pipefail
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y ca-certificates git curl
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
  npm i -g @openai/codex
)
```

全部成功后输入 `exit` 退出管理员终端，用普通用户打开同一发行版。如需方案 B 的代理，在这个窗口里也要设置。然后启动 Codex。

```bash
codex
```

按[登录提示][6]完成登录。回到 CodexFlow，在引擎设置中为 Codex 选择 WSL 和刚才的发行版，保存后新开会话。

---

## 4. 管理发行版和关闭 WSL（可选）

按需要在 PowerShell 里单独执行[对应命令][4]。

| 需要做什么 | 命令 |
| --- | --- |
| 查看发行版和版本 | `wsl -l -v` |
| 更改 WSL 的默认发行版 | `wsl --set-default Ubuntu` |
| 停止所有发行版，执行前先保存工作 | `wsl --shutdown` |

---

## 企业证书与网络排查

只导入已核实来源的证书。把企业提供的 PEM 格式证书保存到 `/usr/local/share/ca-certificates/your-cert.crt`，然后更新证书列表。

```bash
sudo update-ca-certificates
```

使用 VPN 时如遇域名解析异常，可按[微软排查指南][7]调整 `dnsTunneling` 或暂时切回 NAT。

---

[1]: https://learn.microsoft.com/en-us/windows/wsl/install "How to install Linux on Windows with WSL"
[2]: https://learn.microsoft.com/en-us/windows/wsl/networking "Accessing network applications with WSL"
[3]: https://man7.org/linux/man-pages/man1/getent.1.html "getent(1) - Linux manual page"
[4]: https://learn.microsoft.com/en-us/windows/wsl/basic-commands "Basic commands for WSL"
[5]: https://deb.nodesource.com/ "Nodesource Node.js DEB"
[6]: https://developers.openai.com/codex/cli/ "Codex CLI"
[7]: https://learn.microsoft.com/en-us/windows/wsl/troubleshooting "Troubleshooting Windows Subsystem for Linux"
