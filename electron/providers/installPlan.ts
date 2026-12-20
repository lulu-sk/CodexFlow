// SPDX-License-Identifier: Apache-2.0
import type { BuiltInAgentProviderId } from "./ids";

export type EngineId = BuiltInAgentProviderId;
export type InstallItem = EngineId | "pwsh" | "git" | "node";
export type Inventory = {
  platform: "windows" | "wsl" | "native";
  distro: string;
  versions: Partial<Record<InstallItem, string>>;
  winget?: boolean;
  build?: number;
  wslVersion?: string;
  curl?: boolean;
};
export type InstallRequest = { id: EngineId; distro: string; pwsh: boolean; git: boolean; node: boolean };
export type InstallError = "busy" | "invalid" | "probe" | "winget" | "wsl2" | "curl" | "cancelled" | "timeout" | "failed" | "verify";
export type InstallResult = { ok: true; inventory: Inventory } | { ok: false; error: InstallError };
export type InstallProgress = { id: EngineId; item: InstallItem; progress: number; log: string; verifying?: boolean };
export type InstallStep = { id: InstallItem; command: string; present?: string; optional?: boolean; elevation?: boolean };

/** 安装卡片和主进程都排除 Docker 内部发行版，以及可能被解释为参数的名称。 */
export function isInstallDistro(name: string): boolean {
  return !!name && !/^[\s-]|[\x00-\x1f]|^docker-desktop(?:-data)?$/i.test(name);
}

export const INSTALL_NAMES: Record<InstallItem, string> = {
  codex: "Codex CLI", claude: "Claude Code", gemini: "Gemini CLI", antigravity: "Antigravity CLI", grok: "Grok Build",
  pwsh: "PowerShell 7", git: "Git for Windows", node: "Node.js LTS",
};
const scripts = {
  codex: "https://chatgpt.com/codex/install", claude: "https://claude.ai/install",
  antigravity: "https://antigravity.google/cli/install", grok: "https://x.ai/cli/install",
};

/** 安装与复制共用同一份固定命令，渲染进程不能提供网址、包名或脚本。 */
function commandFor(id: InstallItem, windows: boolean): string {
  if (id === "gemini") return (windows ? "npm.cmd" : "npm") + " install -g @google/gemini-cli";
  if (id === "node" && !windows) {
    return [
      'export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"',
      'if [ ! -s "$NVM_DIR/nvm.sh" ]; then',
      '  profile="$HOME/.profile"',
      '  if [ -n "$ZSH_VERSION" ]; then profile="$HOME/.zprofile"; elif [ -f "$HOME/.bash_profile" ]; then profile="$HOME/.bash_profile"; fi',
      '  touch "$profile" && curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.42.0/install.sh | PROFILE="$profile" bash',
      'fi',
      '. "$NVM_DIR/nvm.sh" && nvm install --lts',
    ].join("\n");
  }
  if (id === "pwsh" || id === "git" || id === "node") {
    const pkg = { pwsh: "Microsoft.PowerShell", git: "Git.Git", node: "OpenJS.NodeJS.LTS" }[id];
    return "winget.exe install --id " + pkg + " --exact --source winget --silent --accept-source-agreements --accept-package-agreements --disable-interactivity";
  }
  const url = scripts[id];
  if (windows) return (id === "codex" ? '$env:CODEX_NON_INTERACTIVE="1"; ' : "") + "Invoke-RestMethod -Uri " + url + ".ps1 | Invoke-Expression";
  return "curl -fsSL " + url + ".sh | " + (id === "codex" ? "CODEX_NON_INTERACTIVE=1 sh" : "bash");
}

/** 按目标环境生成清单，已有工具和用户关闭的推荐项不执行。 */
export function installPlan(id: EngineId, inventory: Inventory): InstallStep[] {
  const { versions } = inventory;
  const windows = inventory.platform === "windows";
  const items: InstallItem[] = [];
  if (windows && !versions.pwsh) items.push("pwsh");
  if (windows && id === "claude") items.push("git");
  if (id === "gemini") items.push("node");
  items.push(id);
  return items.map(item => ({
    id: item, command: commandFor(item, windows), present: versions[item],
    optional: item === "git" || item === "pwsh",
    elevation: windows && (item === "git" || item === "node"),
  }));
}

/** 对不支持的系统给出明确提示，不偷偷改装到其他环境。 */
export function installBlocker(id: EngineId, inventory: Inventory): InstallError | undefined {
  if (inventory.platform === "wsl") {
    if (id === "codex" && inventory.wslVersion !== "2") return "wsl2";
    if (inventory.curl === false && (id !== "gemini" || !inventory.versions.node)) return "curl";
  }
  if (id === "gemini" && inventory.platform === "windows" && !inventory.versions.node && !inventory.winget) return "winget";
}
