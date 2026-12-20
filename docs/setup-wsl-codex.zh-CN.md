# 在 Windows 准备 WSL（Linux 子系统）并安装 AI 引擎

如果已经在 CodexFlow 看到了目标发行版，直接点「检测环境」。打开安装卡片、切换到 WSL、选择发行版或刷新列表，都不会启动发行版。检测、安装和新建 WSL 代理时，可能会启动所选发行版。

缺少 curl（下载工具）或要手动安装时，直接看第 3 步。使用其他引擎时可以跳过 Codex 示例。

## 1. 确认要用的 Ubuntu 发行版

在 Windows 的 PowerShell 里运行 `wsl -l -v`。已有发行版时，记下名称和版本，无需另装 Ubuntu。首次安装时，以管理员身份打开 PowerShell，运行下面的命令，按提示重启电脑。

```powershell
wsl --install -d Ubuntu
```

首次打开 Ubuntu 时按提示设置 Linux 用户名和密码。如果没有自动打开，可从开始菜单启动。完成后回到 PowerShell，再运行 `wsl -l -v` 查看实际名称。参见[微软安装说明][1]。

**安装工具和开会话要用同一个发行版。** 下文以 `Ubuntu` 为例。如果列表中显示 `Ubuntu-24.04`，请在命令和 CodexFlow 中都使用 `Ubuntu-24.04`。原来的发行版找不到时，先核对名称，避免把工具装到别处。

CodexFlow 的 Codex 一键安装需要确认版本为 2。如果已经是 2，直接回到卡片刷新或重新检测。如果是 1，转换可能耗时或失败，请先备份重要数据，阅读[微软的版本转换说明][4]，确认后再运行 `wsl --set-version Ubuntu 2`。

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

这些变量只对当前终端和它启动的程序有效。CodexFlow 不会继承在另一个窗口里临时设置的代理。可以把卡片里的命令复制到这个终端执行，再回到卡片重新检测。

### 检查代理和域名解析

在 Ubuntu 中检查代理变量和域名解析。能解析域名并不能证明代理连通。分享输出前请删去账号和密码。

```bash
printenv | grep -i proxy
getent hosts www.google.com | head -n1
```

[域名查询说明][3]。如果无需代理，只想关闭自动代理，在 `.wslconfig` 的 `[wsl2]` 下把 `autoProxy` 设为 `false`，保存工作后执行 `wsl --shutdown`。

---

## 3. 检测环境并安装引擎

在 CodexFlow 里点击未安装的引擎，选择「WSL」。刚装好发行版时点「刷新列表」，选好发行版后点「检测环境」。如果引擎已安装，点「改用 WSL」即可复用。否则核对清单，再点「一键安装」。

**缺少 curl 时**，先在 PowerShell 里以日常使用的 Linux 用户打开目标发行版。

```powershell
wsl -d Ubuntu
```

在 Ubuntu 或 Debian 中运行以下命令，按提示输入 Linux 密码。其他发行版请用自己的软件包管理器。完成后回到卡片点「重新检测」。

```bash
sudo apt-get update && sudo apt-get install ca-certificates curl
```

**手动安装 Codex（可选）**。卡片已安装成功时跳过这一步。确认信任 [Codex 官方安装程序][6] 后，在目标发行版里用普通用户执行。此方式无需先安装 Node.js。

```bash
curl -fsSL https://chatgpt.com/codex/install.sh | sh
```

按安装器提示更新命令搜索路径，重新打开同一发行版，运行 `codex` 并按提示登录。回到 CodexFlow 重新检测，确认发行版并新建代理。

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
[6]: https://developers.openai.com/codex/cli/ "Codex CLI"
[7]: https://learn.microsoft.com/en-us/windows/wsl/troubleshooting "Troubleshooting Windows Subsystem for Linux"
