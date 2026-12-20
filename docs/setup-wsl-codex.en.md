# Set up WSL on Windows and install an AI engine

## 1. Get an Ubuntu distribution ready

Run `wsl -l -v` in Windows PowerShell to see which Linux distributions are already installed.

- **One is listed**: note its name and the number in the VERSION column. You can use it as is.
- **Nothing is listed, or WSL isn't installed**: right-click the Start button, open PowerShell as administrator and run the command below. Restart your PC if asked.

```powershell
wsl --install -d Ubuntu
```

Ubuntu opens when the installation finishes (if it doesn't, open it from the Start menu). Follow the prompts to create a Linux username and password. Then run `wsl -l -v` again in PowerShell to check its name. See [Microsoft's installation guide][1].

**Install and use the engine in the same distribution.** The examples below use `Ubuntu`. If your list shows a name like `Ubuntu-24.04`, use that name in the commands and in CodexFlow.

**The one-click Codex install needs WSL 2.** Check the VERSION column:

- `2`: you're all set.
- `1`: upgrade it first. Upgrading can be slow and can fail, so back up important files, read [Microsoft's notes][4], then run `wsl --set-version Ubuntu 2`.

---

## 2. Set up a proxy (no proxy? skip to step 3)

Pick one of the two options. Both use `wsl --shutdown`, which closes every running Linux distribution, so save your work in them first.

### Option A: Mirrored networking (recommended)

Linux shares the Windows network and proxy. Open the config file from PowerShell:

```powershell
notepad $env:UserProfile\.wslconfig
```

Add the lines below and save. If the file already has a `[wsl2]` line, put the three settings under it and leave everything else alone.

```
[wsl2]
networkingMode=mirrored
autoProxy=true
dnsTunneling=true
```

These settings let Linux reach a proxy on Windows at `127.0.0.1`, reuse the Windows proxy settings automatically, and fix name resolution on some networks. See [Microsoft's networking guide][2] for details.

Restart WSL from PowerShell to apply them:

```powershell
wsl --shutdown
```

Reopen Ubuntu and follow **Check that the proxy works** below.

### Option B: Keep the default network (NAT)

Leave WSL as is and tell Linux where the proxy is. First turn on **Allow LAN** in your Windows proxy app (only on networks you trust). Then run the following in the Ubuntu terminal, replacing `7890` with your proxy's HTTP port:

```bash
PROXY_PORT=7890
WINIP=$(ip route | awk '/default/ {print $3}')
export http_proxy="http://$WINIP:$PROXY_PORT"
export https_proxy="$http_proxy"
export ALL_PROXY="$http_proxy"
export no_proxy="localhost,127.0.0.1,::1,.local,.lan"
```

Note: this proxy only works in this terminal window, and CodexFlow can't use it. So install from this window: click **Copy commands** on the CodexFlow install card, paste it here and run it, then click **Recheck** on the card.

### Check that the proxy works

Run this in Ubuntu:

```bash
printenv | grep -i proxy
getent hosts www.google.com | head -n1
```

If the first command shows your proxy address and the second returns an IP address, you're mostly set. (The second one only shows that names resolve, not that the proxy connects.) Remove usernames and passwords before sharing the output. See the [command reference][3].

If you used Option A and no longer want to follow the Windows proxy, set `autoProxy=false` in `.wslconfig`, save, and run `wsl --shutdown`.

---

## 3. Install the engine in CodexFlow

1. Click an engine that isn't installed yet and choose **WSL** under **Install on**.
2. If you just installed a distribution, click **Refresh list**.
3. Select the distribution and click **Check environment**.
4. If the engine is already installed there, click **Use WSL**. Otherwise click **Install**.

### If curl is missing

curl is the download tool the installer needs. Open the distribution from PowerShell:

```powershell
wsl -d Ubuntu
```

On Ubuntu or Debian, run the command below and enter your Linux password when asked (nothing appears on screen as you type, which is normal). Other distributions use their own install command. Then click **Recheck** on the card.

```bash
sudo apt-get update && sudo apt-get install ca-certificates curl
```

### Install Codex manually (only if the one-click install fails)

In that distribution, run the [official Codex install script][6] as your normal user (without `sudo`). Node.js isn't needed.

```bash
curl -fsSL https://chatgpt.com/codex/install.sh | sh
```

Follow any on-screen instructions, then close the terminal, reopen the same distribution, run `codex` and sign in. Finally click **Recheck** in CodexFlow and start a new agent.

---

## 4. Handy WSL commands (optional)

Run these in PowerShell when needed. See [Microsoft's reference][4] for more.

| What you want | Command |
| --- | --- |
| See installed distributions and their versions | `wsl -l -v` |
| Set the default distribution | `wsl --set-default Ubuntu` |
| Close all distributions (save your work first) | `wsl --shutdown` |

---

## Company networks: certificates and connection issues

Your company network may require an internal certificate. Only install certificates from your IT team: save the PEM file as `/usr/local/share/ca-certificates/your-cert.crt`, then run:

```bash
sudo update-ca-certificates
```

If websites won't load or names won't resolve while on a VPN, see [Microsoft's troubleshooting guide][7] and try adjusting `dnsTunneling` or switching to Option B for now.

---

[1]: https://learn.microsoft.com/en-us/windows/wsl/install "How to install Linux on Windows with WSL"
[2]: https://learn.microsoft.com/en-us/windows/wsl/networking "Accessing network applications with WSL"
[3]: https://man7.org/linux/man-pages/man1/getent.1.html "getent(1) - Linux manual page"
[4]: https://learn.microsoft.com/en-us/windows/wsl/basic-commands "Basic commands for WSL"
[6]: https://developers.openai.com/codex/cli/ "Codex CLI"
[7]: https://learn.microsoft.com/en-us/windows/wsl/troubleshooting "Troubleshooting Windows Subsystem for Linux"
