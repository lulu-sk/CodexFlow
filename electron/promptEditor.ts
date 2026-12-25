// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { isBuiltInAgentProviderId } from "./providers/ids";

export type DraftRequest = { op: "capability"; needShortcut?: boolean } | { op: "write" | "read"; text: string } |
  { op: "result" | "release" | "cancel"; token: string; keyed?: boolean };
export type DraftResult = { ok: boolean; token?: string; error?: string; pasteOnly?: boolean; shortcut?: "ctrlG" | "ctrlX" | "auto"; match?: "exact" | "formatted" };
export type DraftTransport = (id: string, request: DraftRequest) => Promise<DraftResult>;

/** 只接受指定阶段已知的单向转换，写盘检查始终逐字比较。 */
export function compareDraft(provider: string, expected: string, actual: string, read: boolean): DraftResult {
  if (actual === expected) return { ok: true, match: "exact" };
  if (read && provider === "codex" && actual === expected.trimEnd() && actual.length > 0)
    return { ok: true, match: "formatted" };
  if (read && (provider === "grok" || provider === "antigravity") && actual === expected.replace(/\t/g, "    "))
    return { ok: true, match: "formatted" };
  return { ok: false, error: "different" };
}

/** 仅给可透传原编辑器的本地引擎进程树设置变量。 */
export function preparePromptEditor(provider: string, env: NodeJS.ProcessEnv, manual: string,
  helper = path.join(__dirname.replace(/([\\/]app\.asar)(?=[\\/])/i, "$1.unpacked"), "cf-prompt-editor.exe")) {
  if (!isBuiltInAgentProviderId(provider) || !existsSync(helper) || env.CF_DRAFT_PIPE || env.CF_DRAFT_ACTIVE) return;
  const original = env.VISUAL || env.EDITOR || manual;
  if (!original || [original, env.EDITOR, env.VISUAL].some(cmd => cmd && /[&|;<>\r\n%]|cf-prompt-editor|\.(?:cmd|bat|ps1)(?:["'\s]|$)/i.test(cmd))) return;
  const temp = env.TEMP || env.TMP;
  const home = env.CODEX_HOME || (env.USERPROFILE && path.join(env.USERPROFILE, ".codex"));
  if (!temp || !home || !path.isAbsolute(home) || !path.isAbsolute(temp)) return;
  const pipe = "CodexFlow-draft-" + randomUUID();
  const command = helper.replace(/\\/g, "/");
  if (env.VISUAL) env.CF_DRAFT_VISUAL = env.VISUAL;
  if (env.EDITOR) env.CF_DRAFT_EDITOR = env.EDITOR;
  env.CF_DRAFT_MANUAL = manual;
  env.CF_DRAFT_PIPE = pipe;
  env.VISUAL = env.EDITOR = /\s/.test(command) ? '"' + command + '"' : command;
  return new PromptEditor(provider, helper, pipe, temp, home);
}

/** 一个终端同一时间只允许一个取件人。终端关闭、撤销及过期都会销毁领取资格。 */
export class PromptEditor {
  private active?: { token: string; result: Promise<DraftResult>; release: () => void; cancel: (keyed?: boolean) => void; owner: number };
  private fallback?: "closing" | "paste";
  /** 取消后可能还留着等引擎来领取，终端关闭时要一并结束。 */
  private child?: ReturnType<typeof spawn>;
  resolveShortcut?: () => Promise<"ctrlG" | "ctrlX" | "auto">;

  /** 保存主进程确定的环境，路径不接受渲染进程传入。 */
  constructor(readonly provider: string, private helper: string, private pipe: string, private temp: string, private home: string) {}

  /** 页面离开或终端关闭时及时回收等待中的助手。 */
  close() {
    this.active?.cancel();
    this.child?.kill();
  }

  /** 按窗口和请求号领取，回执不暴露草稿或磁盘路径。 */
  async request(req: DraftRequest, pid: number, owner: number, valid: () => boolean): Promise<DraftResult> {
    const unavailable = { ok: false, error: "unavailable" };
    if (!valid() || !pid || !req || typeof req !== "object") return unavailable;
    if (req.op === "capability") {
      const shortcut = !this.fallback && req.needShortcut === true ? await this.resolveShortcut?.() : undefined;
      return { ok: valid() && !this.active && this.fallback !== "closing", shortcut, pasteOnly: this.fallback === "paste" };
    }
    if ("token" in req) {
      const entry = this.active;
      if (!entry || entry.token !== req.token || entry.owner !== owner) return unavailable;
      if (req.op === "result") return entry.result;
      if (req.op === "release") entry.release();
      else if (req.op === "cancel") entry.cancel(req.keyed === true);
      else return unavailable;
      return { ok: true };
    }
    if (this.fallback || this.active || (req.op !== "write" && req.op !== "read") || typeof req.text !== "string"
      || !req.text || req.text.length > 2_000_000 || Buffer.from(req.text).toString() !== req.text) return unavailable;
    const token = randomUUID();
    // 仅在助手尚未就绪且归属仍有效时，明确告知前端本次没有发过快捷键。
    const failedStart = () => {
      this.fallback = "paste";
      return valid() ? { ...unavailable, pasteOnly: true } : unavailable;
    };
    let child;
    try {
      child = spawn(this.helper, ["--serve", this.pipe, String(pid), this.provider, this.temp, this.home, req.op],
        { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    } catch { return failedStart(); }
    this.child = child;
    let ready!: (value: DraftResult) => void, finish!: (value: DraftResult) => void;
    const started = new Promise<DraftResult>(resolve => { ready = resolve; });
    const result = new Promise<DraftResult>(resolve => { finish = resolve; });
    let claimed = false, prepared = false, answered = false;
    // 旧进程未领取时无法证明不会迟到，本终端不再发布下一份自动请求。
    const cancel = (keyed = false) => {
      if (this.active?.token !== token) return;
      if (prepared && !answered) this.fallback = "closing";
      clearTimeout(timer);
      this.active = undefined;
      ready(unavailable);
      finish({ ok: false, error: "editor-timeout" });
      child.stdin.end();
      // 快捷键已发出时引擎随后会来领取。此时结束助手，引擎就会改开用户的编辑器，因此留下它拒绝领取。
      if (!claimed && !keyed) child.kill();
    };
    const timer = setTimeout(() => cancel(), 22_000);
    this.active = { token, owner, result, cancel, release: () => {
      if (!answered || !valid()) return cancel();
      clearTimeout(timer);
      this.active = undefined;
      child.stdin.end("release\n");
    } };
    // 启动错误可能同步抛出，也可能异步报错或在就绪前直接退出。
    const stopped = () => {
      if (!prepared && this.active?.token === token) ready(failedStart());
      cancel();
    };
    child.on("error", stopped);
    child.on("close", code => {
      stopped();
      // 退出码 5 表示引擎已来领取并被拒绝，不会再有迟到的快捷键。否则只允许粘贴，不再给它提供正文。
      if (prepared && !answered) this.fallback = code === 5 ? undefined : "paste";
    });
    child.stdin.on("error", () => cancel());
    createInterface({ input: child.stdout }).on("line", line => {
      if (this.active?.token !== token || !valid()) return cancel();
      if (!prepared && line === "ready") {
        // 慢机启动助手的耗时不应挤占本次快捷键领取和核对的时间。超时仍只撤销，不重开。
        timer.refresh();
        prepared = true;
        ready({ ok: true, token });
      } else if (prepared && !claimed && line === "claim") {
        claimed = true;
        child.stdin.write("allow:" + (req.op === "write" ? Buffer.from(req.text).toString("base64") : "") + "\n");
      } else if (prepared && !answered) {
        answered = true;
        if (claimed && line.startsWith("data:")) {
          const actual = Buffer.from(line.slice(5), "base64");
          try { finish(compareDraft(this.provider, req.text, new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(actual), req.op === "read")); }
          catch { finish({ ok: false, error: "different" }); }
        } else finish({ ok: false, error: line === "occupied" ? "occupied" : "unsafe" });
      }
    });
    return started;
  }
}
