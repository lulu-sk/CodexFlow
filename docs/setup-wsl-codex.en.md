# Set up WSL on Windows and install an AI engine

If CodexFlow already lists your distribution, select it and click **Check environment**. Opening the install card, choosing WSL, selecting a distribution and refreshing the list leave stopped distributions asleep. Checking, installing or starting a WSL agent may start the selected distribution.

Skip to step 3 if you need curl or prefer a manual install. Skip the Codex example if you use another engine.

## 1. Choose the Ubuntu distribution

Run `wsl -l -v` in Windows PowerShell. If you have a distribution, note its name and version. You can use it without installing Ubuntu. For a first installation, run this command in an elevated PowerShell window and reboot if prompted.

```powershell
wsl --install -d Ubuntu
```

Open Ubuntu from the Start menu if it doesn't start automatically. Set your Linux username and password. Back in PowerShell, run `wsl -l -v` to check the installed name. See [Microsoft's installation guide][1].

**Install the tool and start the session in the same distribution.** The examples use `Ubuntu`. If the list shows `Ubuntu-24.04`, use that name in both the commands and CodexFlow. If the previous distribution is missing, check the name before choosing another one.

The Codex installer in CodexFlow requires a verified WSL version of 2. If the list already shows 2, refresh or check again in the card. If it shows 1, back up your work and read [Microsoft’s conversion instructions][4] before running `wsl --set-version Ubuntu 2`. Conversion can take time or fail.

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

These variables apply only to this shell and the processes it starts. CodexFlow cannot inherit temporary proxy settings from another terminal. You can copy the install command from the card into this shell and check again in CodexFlow.

### Check the proxy and DNS

Check the proxy variables and name resolution in Ubuntu. A DNS result alone doesn't prove that the proxy works. Remove credentials before sharing the output.

```bash
printenv | grep -i proxy
getent hosts www.google.com | head -n1
```

See the [name lookup reference][3]. To disable automatic proxy configuration, set `autoProxy=false` under `[wsl2]` in `.wslconfig`, save your work and run `wsl --shutdown`.

---

## 3. Check the environment and install the engine

Click a missing engine in CodexFlow and choose **WSL**. Click **Refresh list** if you just installed a distribution. Select the distribution and click **Check environment**. If the engine is already installed, click **Use WSL**. Otherwise review the list and click **Install**.

**If curl is missing**, open the target distribution from PowerShell as your usual Linux user.

```powershell
wsl -d Ubuntu
```

On Ubuntu or Debian, run the following command and enter your Linux password when prompted. For other distributions, use their package manager. Then check the environment again in the card.

```bash
sudo apt-get update && sudo apt-get install ca-certificates curl
```

**Manual Codex installation (optional)**. Skip this step if installation succeeded in CodexFlow. Review the [official Codex installer][6] and run it as your regular user in the target distribution. This method does not require Node.js.

```bash
curl -fsSL https://chatgpt.com/codex/install.sh | sh
```

Follow any installer instructions to update your search path. Reopen the same distribution, run `codex` and sign in. Check again in CodexFlow, confirm the distribution and start a new agent.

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
[6]: https://developers.openai.com/codex/cli/ "Codex CLI"
[7]: https://learn.microsoft.com/en-us/windows/wsl/troubleshooting "Troubleshooting Windows Subsystem for Linux"
