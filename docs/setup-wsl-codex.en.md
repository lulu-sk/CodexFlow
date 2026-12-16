# Install WSL (Ubuntu) on Windows and set up Codex CLI inside WSL

## 1. Choose the Ubuntu distribution

Run `wsl -l -v` in Windows PowerShell. If Ubuntu is already installed, note its name and skip to step 2. To install it, run this command in an elevated PowerShell window.

```powershell
wsl --install -d Ubuntu
```

Open Ubuntu from the Start menu if it doesn't start automatically. Set your Linux username and password. Back in PowerShell, run `wsl -l -v` to check the installed name. See [Microsoft's installation guide][1].

**Install the tool and start the session in the same distribution.** The examples use `Ubuntu`. If your distribution is named `Ubuntu-24.04`, use that name in both the commands and CodexFlow's engine settings.

---

## 2. Configure a proxy (skip to step 3 if unnecessary)

Choose one option. Save your work first because `wsl --shutdown` stops every running distribution.

### Option A — Mirrored networking

Open the configuration file from PowerShell.

```powershell
notepad $env:UserProfile\.wslconfig
```

Merge these settings and save. If `[wsl2]` already exists, edit that section and keep unrelated settings.

```
[wsl2]
networkingMode=mirrored
autoProxy=true
dnsTunneling=true
```

Mirrored networking lets WSL reach Windows services at `127.0.0.1`. Use `autoProxy` to inherit the Windows proxy and `dnsTunneling` for DNS compatibility. Check [Microsoft's networking guide][2] for requirements. Restart WSL from PowerShell.

```powershell
wsl --shutdown
```

Reopen the target distribution and check the proxy and DNS as described below.

### Option B — Keep NAT networking

Enable LAN connections in your Windows proxy tool and restrict access to trusted devices. This example uses an HTTP proxy. Replace `7890` with your port and run the following in Ubuntu.

```bash
PROXY_PORT=7890
WINIP=$(ip route | awk '/default/ {print $3}')
export http_proxy="http://$WINIP:$PROXY_PORT"
export https_proxy="$http_proxy"
export ALL_PROXY="$http_proxy"
export no_proxy="localhost,127.0.0.1,::1,.local,.lan"
```

These variables apply only to this shell and the processes it starts. Set them again in a new shell.

### Check the proxy and DNS

Check the proxy variables and name resolution in Ubuntu. A DNS result alone doesn't prove that the proxy works. Remove credentials before sharing the output.

```bash
printenv | grep -i proxy
getent hosts www.google.com | head -n1
```

See the [name lookup reference][3]. To disable automatic proxy configuration, set `autoProxy=false` under `[wsl2]` in `.wslconfig`, save your work and run `wsl --shutdown`.

---

## 3. Install the base tools, Node.js 22 and Codex CLI

Open the target distribution as root from Windows PowerShell. See [distribution and user options][4].

```powershell
wsl -d Ubuntu -u root -- bash
```

If you use option B, set the proxy variables again in this Ubuntu shell. The following commands run the [NodeSource setup script][5] as root. Review the source before running them in the same shell.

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

Once all commands succeed, type `exit` to leave the root shell. Open the same distribution as your regular user. Set the proxy variables again if using option B, then start Codex.

```bash
codex
```

Follow the [sign-in prompts][6]. In CodexFlow, set the Codex engine to WSL, choose the same distribution, save and open a new session.

---

## 4. Manage distributions and shut down WSL (optional)

Run only the [command][4] you need in PowerShell.

| Task | Command |
| --- | --- |
| List installed distributions and versions | `wsl -l -v` |
| Change the default WSL distribution | `wsl --set-default Ubuntu` |
| Stop all distributions after saving your work | `wsl --shutdown` |

---

## Corporate certificates and network troubleshooting

Only install certificates from a verified source. Save the PEM certificate as `/usr/local/share/ca-certificates/your-cert.crt` and update the certificate list.

```bash
sudo update-ca-certificates
```

For VPN or DNS issues, follow [Microsoft’s troubleshooting guide][7] to adjust `dnsTunneling` or temporarily switch back to NAT.

---

[1]: https://learn.microsoft.com/en-us/windows/wsl/install "How to install Linux on Windows with WSL"
[2]: https://learn.microsoft.com/en-us/windows/wsl/networking "Accessing network applications with WSL"
[3]: https://man7.org/linux/man-pages/man1/getent.1.html "getent(1) - Linux manual page"
[4]: https://learn.microsoft.com/en-us/windows/wsl/basic-commands "Basic commands for WSL"
[5]: https://deb.nodesource.com/ "Nodesource Node.js DEB"
[6]: https://developers.openai.com/codex/cli/ "Codex CLI"
[7]: https://learn.microsoft.com/en-us/windows/wsl/troubleshooting "Troubleshooting Windows Subsystem for Linux"
