// SPDX-License-Identifier: Apache-2.0
import type { BuiltInAgentProviderId } from "./ids";

const enter = { kind: "trust", keys: "\r" } as const;
const manual = { kind: "manual" } as const;
const restricted = { kind: "restricted" } as const;

/** 仅匹配启动时的完整目录菜单。路径允许物理折行，不接受省略、上级目录或额外选项。 */
export function projectTrust(provider: BuiltInAgentProviderId, lines: string[], directory: string, repository?: string) {
  const rows = lines.map(line => line.trim()).filter(Boolean);
  const last = rows.at(-1) ?? "";
  const path = directory.replace(/[\\/]$/, "");
  const valid = /^(?:[a-z]:[\\/]|\/)[^\\/]/i.test(path)
    && !(path.startsWith("/") && path.includes("\\"))
    && !/(?:^|[\\/])\.{1,2}(?:[\\/]|$)|[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(path);

  if (provider === "gemini") {
    // 重启后旧弹窗和旧输入框可能同时留在上方，只看最后出现的原生界面。
    const prompt = /^[>*]\s*Type your message or @path\/to\/file$/;
    let top = rows.length - 1;
    while (top >= 0 && !/^╭─+╮$/.test(rows[top]) && !prompt.test(rows[top])) top--;
    if (prompt.test(rows[top] ?? "")) {
      // 列可隐藏、重排或追加额度等信息。窄屏末尾的省略号没有对应表头。
      const border = /^[▀▄─]{5,}$/;
      const framed = border.test(rows[top + 1] ?? "");
      const footer = rows.slice(top + (framed ? 2 : 1));
      const headings = (footer[0] ?? "").split(/\s{2,}/);
      const values = (footer[1] ?? "").replace(/\s{2,}…$/, "").split(/\s{2,}/);
      const index = headings.indexOf("sandbox");
      if (footer.length === 2 && headings.length === values.length && headings.includes("/model")
        && index >= 0 && headings.lastIndexOf("sandbox") === index) {
        if (values[index] === "untrusted") return restricted;
        if (["no sandbox", "current process", "all tools"].includes(values[index])) return;
      }
      if (headings.includes("/model") || (framed && border.test(rows[top - 1] ?? "")) || /^(?:Shift\+Tab to |YOLO Ctrl\+Y)/i.test(rows[top - 1] ?? ""))
        return { kind: "unknown" } as const;
      return;
    }
    if (rows.includes("Gemini CLI is restarting to apply the trust changes...") && !/^╰─+╯$/.test(last)) return;
    const title = "Do you trust the files in this folder?";
    if (!rows.slice(top + 1).some(line => line.includes(title))) return;
    const body = rows.slice(top + 1, -1);
    if (!valid || top < 0 || !/^╰─+╯$/.test(last) || !body.every(line => /^│[^│]*│$/.test(line))) return manual;
    const menu = body.map(line => line.slice(1, -1).trim()).filter(Boolean);
    // Gemini 只显示目录名和父目录名。两项均须与本次启动目录对应，且第一项已选中。
    const parts = path.split(/[\\/]/);
    const info = menu.slice(1, -3);
    if (!parts.at(-2) || menu[0] !== title
      || !info.join(" ").startsWith("Trusting a folder allows Gemini CLI to load its local configurations, including custom commands, hooks, MCP servers, agent skills, and settings. These configurations could execute code on your behalf or change the behavior of the CLI.")
      || info.some(line => line === title || /^(?:●|\d+\.)|(?:Security Warnings|Discovery Errors):/.test(line))
      || menu.at(-3) !== "● 1. Trust folder (" + parts.at(-1) + ")"
      || menu.at(-2) !== "2. Trust parent folder (" + parts.at(-2) + ")"
      || menu.at(-1) !== "3. Don't trust") return manual;
    return enter;
  }

  // 已进入原生输入区时，忽略滚动记录里的旧菜单。
  if (/\? for shortcuts|shift\+tab to cycle|ctrl\+o transcript/i.test(last)) return;
  const repo = provider === "claude" && rows.includes("Trust this repository?");
  const title = {
    codex: "Folder access",
    claude: repo ? "Trust this repository?" : "Trust this folder?",
    antigravity: "Accessing workspace:",
    grok: "Do you trust the contents of this directory?",
  }[provider];
  const start = rows.indexOf(title);
  if (start < 0) {
    if (provider === "claude" && rows.some(line => /^(?:Quick safety check: is this a project|Yes, trust every listed worktree)/.test(line))) return manual;
    return;
  }
  if (!valid || rows.lastIndexOf(title) !== start) return manual;
  const menu = rows.slice(start + 1);
  if (provider === "codex") {
    if (menu.some(line => /^(?:› )?1\. Open restricted$/.test(line))) return restricted;
    const note = menu.findIndex(line => line.startsWith("Trust this folder?"));
    if (note < 1 || menu.slice(0, note).join("") !== path
      || menu.slice(note, -3).join(" ") !== "Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you trust these files. Your trust decision will be saved."
      || menu.at(-3) !== "› 1. Trust and continue" || menu.at(-2) !== "2. Back to Agent Command Center"
      || last !== "enter continue · esc back · ctrl+c quit") return manual;
    return enter;
  }
  if (provider === "claude") {
    const note = menu.findIndex(line => line.startsWith("Files here can run code"));
    const location = menu.slice(0, note).map(line => line.replace(/^│ /, "")).join("");
    // 外置工作树会授权整个仓库。必须同时核对 Git 登记的仓库和实际启动路径，绝不代选上级目录。
    const root = repository?.replace(/\\/g, "/").replace(/\/$/, "");
    if (repo && (!root || !/^(?:[a-z]:)?\/[^/]/i.test(root) || /[\x00-\x1f\x7f-\x9f]|(?:^|\/)\.{1,2}(?:\/|$)/.test(root)
      || (path.replace(/\\/g, "/") + "/").toLowerCase().startsWith(root.toLowerCase() + "/") || rows.includes("Trust this folder?"))) return manual;
    if (!/^─{5,}$/.test(rows[start - 1] ?? "") || note < 1 || location !== (repo ? root + "Opened from " + path : path)
      || !/^Files here can run code without asking\. Learn more(?:: https:\/\/code\.claude\.com\/docs\/en\/permissions)?$/.test(menu.slice(note, -3).join(" ").replace(/\u00a0/g, " "))
      || menu.at(-3) !== "❯ No, exit" || menu.at(-2) !== (repo ? "Yes, I trust this repository" : "Yes, I trust this folder")
      || last !== "enter to confirm · esc to cancel") return manual;
    return { kind: "trust", keys: "\x1b[B\r" } as const;
  }
  if (provider === "antigravity") {
    const note = menu.indexOf("Do you trust the contents of this project?");
    if (note < 1 || menu.slice(0, note).join("") !== path
      || menu.slice(note + 1, -3).join(" ") !== "Antigravity CLI requires permission to read, edit, and execute files here."
      || menu.at(-3) !== "> Yes, I trust this folder" || menu.at(-2) !== "No, exit"
      || last !== "↑/↓ Navigate · enter Confirm") return manual;
    return enter;
  }
  const note = menu.findIndex(line => line.startsWith("Grok Build may run"));
  if (note < 1 || menu.slice(0, note).join("") !== path
    || menu.slice(note, -3).join(" ") !== "Grok Build may run or modify contents in this directory, posing security risks."
    || !/^Yes, proceed +y$/.test(menu.at(-3) ?? "") || !/^No, quit +n$/.test(menu.at(-2) ?? "")
    || !/^Grok Build +\d+\.\d+\.\d+$/.test(last)) return manual;
  return { kind: "trust", keys: "y" } as const;
}
