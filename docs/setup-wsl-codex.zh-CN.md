# 在 Windows 准备 WSL（Linux 子系统）并安装 AI 引擎

## 1. 准备一个 Ubuntu 发行版

在 Windows 的 PowerShell 里运行 `wsl -l -v`，看看电脑里已经装了哪些 Linux 发行版。

- **列表里已经有了**：记下名称和 VERSION 列的数字，直接用它，不用再装。
- **列表是空的或提示没装 WSL**：右键开始菜单，以管理员身份打开 PowerShell，运行下面的命令。提示重启就重启电脑。

```powershell
wsl --install -d Ubuntu
```

装好后 Ubuntu 会自动打开（没打开就从开始菜单里找到它），按提示设置 Linux 用户名和密码。然后回到 PowerShell，再运行一次 `wsl -l -v`，确认它的名称。参见[微软安装说明][1]。

**装引擎和用引擎要在同一个发行版里。** 下文以 `Ubuntu` 为例。如果你的列表里显示的是 `Ubuntu-24.04` 这样的名字，下面的命令和 CodexFlow 里都要用这个名字。

**Codex 一键安装需要 WSL 2。** 看 VERSION 列：

- 是 `2`：没问题，继续往下。
- 是 `1`：需要先升级。升级可能比较慢，也可能失败，请先备份重要文件，看一眼[微软的说明][4]，再运行 `wsl --set-version Ubuntu 2`。

---

## 2. 设置网络代理（不用代理就跳到第 3 步）

下面两种方式选一种即可。中途会用到 `wsl --shutdown`，它会关掉所有正在运行的 Linux 发行版，请先保存好里面的工作。

### 方式 A：镜像网络（推荐）

让 Linux 直接用 Windows 的网络和代理。在 PowerShell 里打开配置文件：

```powershell
notepad $env:UserProfile\.wslconfig
```

把下面的内容写进去并保存。如果文件里已经有 `[wsl2]` 这一行，就把下面三项加到它下面，别的内容不要动。

```
[wsl2]
networkingMode=mirrored
autoProxy=true
dnsTunneling=true
```

这三项的作用分别是：让 Linux 能用 `127.0.0.1` 访问 Windows 上的代理；自动沿用 Windows 的代理设置；改善部分网络下域名解析失败的问题。详见[微软网络说明][2]。

保存后在 PowerShell 里重启 WSL，让设置生效：

```powershell
wsl --shutdown
```

重新打开 Ubuntu，按下面的「检查代理是否生效」确认一下。

### 方式 B：保持默认网络（NAT）

不改 WSL 配置，手动告诉 Linux 代理在哪。先在 Windows 的代理软件里打开「允许局域网连接」（注意只在可信的网络里开）。然后在 Ubuntu 终端里运行下面的命令，把 `7890` 换成你代理软件的 HTTP 端口：

```bash
PROXY_PORT=7890
WINIP=$(ip route | awk '/default/ {print $3}')
export http_proxy="http://$WINIP:$PROXY_PORT"
export https_proxy="$http_proxy"
export ALL_PROXY="$http_proxy"
export no_proxy="localhost,127.0.0.1,::1,.local,.lan"
```

注意：这样设置的代理只在当前这个终端窗口里有效，CodexFlow 用不到它。所以要在这个窗口里装：在 CodexFlow 的安装卡片上点「复制命令」，粘贴到这个窗口运行，装完回到卡片点「重新检测」。

### 检查代理是否生效

在 Ubuntu 里运行：

```bash
printenv | grep -i proxy
getent hosts www.google.com | head -n1
```

第一条能看到代理地址、第二条能返回一个 IP，说明设置基本到位（第二条只说明能解析域名，不保证代理一定能连通）。把结果发给别人前，记得删掉里面的账号和密码。参见[命令说明][3]。

用了方式 A 后又不想自动跟随 Windows 代理：把 `.wslconfig` 里的 `autoProxy` 改成 `false`，保存后运行 `wsl --shutdown`。

---

## 3. 在 CodexFlow 里安装引擎

1. 在 CodexFlow 里点一个还没安装的引擎，在「安装到」里选「WSL」。
2. 如果刚装好发行版，先点「刷新列表」。
3. 选好发行版，点「检测环境」。
4. 如果提示这个发行版里已经装好了，点「改用 WSL」直接用；否则点「一键安装」。

### 提示缺少 curl 时

curl 是安装脚本要用的下载工具。在 PowerShell 里打开对应的发行版：

```powershell
wsl -d Ubuntu
```

在 Ubuntu 或 Debian 里运行下面的命令，按提示输入 Linux 密码（输入时屏幕上不显示，是正常的）。其他发行版请用它们自己的安装命令。装好后回到卡片点「重新检测」。

```bash
sudo apt-get update && sudo apt-get install ca-certificates curl
```

### 手动安装 Codex（一键安装失败时再用）

在对应发行版里，用平时的普通用户（不要加 `sudo`）运行 [Codex 官方安装脚本][6]。这种方式不需要先装 Node.js。

```bash
curl -fsSL https://chatgpt.com/codex/install.sh | sh
```

装完按屏幕提示操作，然后关掉终端重新打开同一个发行版，运行 `codex` 并按提示登录。最后回到 CodexFlow 点「重新检测」，就可以新建代理了。

---

## 4. 常用 WSL 命令（可选）

需要时在 PowerShell 里运行。更多命令见[微软说明][4]。

| 想做什么 | 命令 |
| --- | --- |
| 查看装了哪些发行版和它们的版本 | `wsl -l -v` |
| 设置默认打开的发行版 | `wsl --set-default Ubuntu` |
| 关闭所有发行版（先保存工作） | `wsl --shutdown` |

---

## 公司网络：证书和连接问题

公司网络可能要求安装内部证书。只安装公司 IT 提供的证书：把 PEM 格式的证书文件保存为 `/usr/local/share/ca-certificates/your-cert.crt`，然后运行：

```bash
sudo update-ca-certificates
```

开了 VPN 后网址打不开或域名解析失败，可以参考[微软排查指南][7]，试试调整 `dnsTunneling`，或者暂时换回方式 B。

---

[1]: https://learn.microsoft.com/en-us/windows/wsl/install "How to install Linux on Windows with WSL"
[2]: https://learn.microsoft.com/en-us/windows/wsl/networking "Accessing network applications with WSL"
[3]: https://man7.org/linux/man-pages/man1/getent.1.html "getent(1) - Linux manual page"
[4]: https://learn.microsoft.com/en-us/windows/wsl/basic-commands "Basic commands for WSL"
[6]: https://developers.openai.com/codex/cli/ "Codex CLI"
[7]: https://learn.microsoft.com/en-us/windows/wsl/troubleshooting "Troubleshooting Windows Subsystem for Linux"
