import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";

vi.mock("./agentSessions/claude/discovery", () => ({ getClaudeRootCandidatesFastAsync: vi.fn() }));
vi.mock("./agentSessions/gemini/discovery", () => ({ getGeminiRootCandidatesFastAsync: vi.fn() }));
vi.mock("./agentSessions/grok/discovery", () => ({ getGrokRootCandidatesFastAsync: vi.fn() }));
vi.mock("./agentSessions/antigravity/discovery", () => ({ getAntigravityRootCandidatesFastAsync: vi.fn() }));
vi.mock("./historyReconciler", () => ({ requestHistoryFastRefresh: vi.fn() }));
vi.mock("./log", () => ({ perfLogger: { log: vi.fn() } }));

describe("通知文件到界面的会话编号", () => {
  it.each([
    ["//wsl.localhost/Example/home/sample/chat.jsonl", true],
    ["//wsl$/Example/home/sample/chat.jsonl", true],
    ["//wsl.localhost/Other/home/sample/chat.jsonl", false],
    ["//wsl.localhost/Example/home/sample/Chat.jsonl", false],
  ] as const)("Gemini 移交后按通知来源核对历史 %s", async (filePath, matches) => {
    const { SessionOwnership } = await import("./sessionOwnership");
    const { sessionEvents } = await import("./sessionEvents");
    const discovery = await import("./agentSessions/gemini/discovery");
    const lines = await import("./notifyLines");
    const mod = await import("./gemini/notifications");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "history-wsl-"));
    const original = lines.readNotifyEntries;
    const spy = vi.spyOn(lines, "readNotifyEntries").mockImplementation(async (source, parse) => {
      const entries = await original(source, parse);
      if (entries.length) source.filePath = "\\\\wsl$\\Example\\home\\sample\\hooks\\events.jsonl";
      return entries;
    });
    const send = vi.fn();
    const ledger = new SessionOwnership(send);
    const now = Date.now() - 500;
    const cwd = "/home/sample/project";
    const previous = sessionEvents.ownership;
    try {
      sessionEvents.ownership = ledger;
      ledger.open("pty", "tab", "gemini", [cwd], 1);
      ledger.action(1, "pty", "start", now, "hello");
      vi.mocked(discovery.getGeminiRootCandidatesFastAsync).mockResolvedValue([{ path: path.join(root, "tmp"), exists: true, source: "windows", kind: "local" }]);
      await mod.startGeminiNotificationBridge(() => ({} as BrowserWindow));
      fs.mkdirSync(path.join(root, "hooks"), { recursive: true });
      fs.writeFileSync(path.join(root, "hooks", "codexflow_start_notify.jsonl"), JSON.stringify({
        tabId: "tab", sessionId: "session", cwd, transcriptPath: "/home/sample/chat.jsonl", notificationKind: "started", timestamp: new Date(now + 10).toISOString(),
      }) + "\n", "utf8");
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith(1, expect.objectContaining({ notificationKind: "started" })), { timeout: 4000 });
      ledger.action(1, "pty", "release", 0);
      ledger.action(2, "pty", "attach", 0);
      const row = { providerId: "gemini", resumeId: "session", dirKey: cwd, date: now + 100 };
      const read = async () => ({ at: now + 20, text: "hello" });
      await ledger.observe([{ ...row, filePath }], read);
      expect(send.mock.calls.filter(([, message]) => message.binding).map(([owner, message]) => [owner, message.binding]))
        .toEqual(matches ? [[2, "session"]] : []);
    } finally {
      mod.stopGeminiNotificationBridge();
      sessionEvents.ownership = previous;
      spy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["claude", undefined, "stop"], ["gemini", undefined, "stop"], ["grok", undefined, "stop"], ["antigravity", undefined, "stop"],
    ["claude", "attention", "notification"], ["gemini", "attention", "notification"], ["grok", "attention", "notification"], ["grok", "attention", "pre_tool_use"],
    ["claude", "started", "UserPromptSubmit"], ["gemini", "started", "BeforeAgent"], ["grok", "started", "user_prompt_submit"],
  ] as const)("%s 通知类型=%s 事件=%s 时完整转发通知类型及会话编号", async (providerId, notificationKind, hookEventName) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "history-notification-"));
    const candidate = { exists: true, source: "windows" as const, kind: "local" as const };
    const send = vi.fn();
    const win = { webContents: { send }, isDestroyed: () => false } as unknown as BrowserWindow;
    let stop: (() => void) | undefined;
    try {
      let notifyPath = path.join(root, "hooks", notificationKind === "started" ? "codexflow_start_notify.jsonl" : "codexflow_after_agent_notify.jsonl");
      if (providerId === "claude") {
        const discovery = await import("./agentSessions/claude/discovery");
        vi.mocked(discovery.getClaudeRootCandidatesFastAsync).mockResolvedValue([{ ...candidate, path: root }]);
        const mod = await import("./claude/notifications");
        stop = mod.stopClaudeNotificationBridge;
        await mod.startClaudeNotificationBridge(() => win);
      } else if (providerId === "gemini") {
        const discovery = await import("./agentSessions/gemini/discovery");
        vi.mocked(discovery.getGeminiRootCandidatesFastAsync).mockResolvedValue([{ ...candidate, path: path.join(root, "tmp") }]);
        const mod = await import("./gemini/notifications");
        stop = mod.stopGeminiNotificationBridge;
        await mod.startGeminiNotificationBridge(() => win);
      } else if (providerId === "grok") {
        const discovery = await import("./agentSessions/grok/discovery");
        vi.mocked(discovery.getGrokRootCandidatesFastAsync).mockResolvedValue([{ ...candidate, path: path.join(root, "sessions") }]);
        const mod = await import("./grok/notifications");
        stop = mod.stopGrokNotificationBridge;
        await mod.startGrokNotificationBridge(() => win);
        notifyPath = path.join(root, "codexflow", "after-agent-notify.jsonl");
      } else {
        const discovery = await import("./agentSessions/antigravity/discovery");
        vi.mocked(discovery.getAntigravityRootCandidatesFastAsync).mockResolvedValue([{ ...candidate, path: path.join(root, "conversations") }]);
        const mod = await import("./antigravity/notifications");
        stop = mod.stopAntigravityNotificationBridge;
        await mod.startAntigravityNotificationBridge(() => win);
      }
      const preview = notificationKind ? "任务完成" : "开始\n" + "长正文🌸".repeat(12000) + "\n结束";
      const event = { providerId, tabId: "tab-1", sessionId: "session-1", cwd: "/workspace/project", transcriptPath: "/history/sample.jsonl", preview, hookEventName, toolName: "AskUserQuestion", notificationType: "permission_prompt", reason: "end_turn", lastAssistantMessage: preview, ...(notificationKind ? { notificationKind } : {}) };
      const line = providerId === "grok"
        ? ["v1", ...[event.tabId, "PowerShell", providerId, JSON.stringify(event)].map((text) => Buffer.from(text, "utf8").toString("base64"))].join("\t")
        : JSON.stringify(event);
      fs.mkdirSync(path.dirname(notifyPath), { recursive: true });
      if (providerId === "grok" && notificationKind === "started") {
        const childLine = ["v1", ...[event.tabId, "PowerShell", providerId, JSON.stringify({ ...event, subagentType: "worker" })].map((text) => Buffer.from(text, "utf8").toString("base64"))].join("\t");
        fs.appendFileSync(notifyPath, `${childLine}\n`, "utf8");
      }
      fs.appendFileSync(notifyPath, `${line}\n`, "utf8");

      await vi.waitFor(() => expect(send).toHaveBeenCalledWith("notifications:externalAgentComplete", expect.objectContaining({
        providerId, tabId: "tab-1", threadId: "session-1", cwd: event.cwd,
        ...(providerId === "gemini" ? { transcriptPath: event.transcriptPath } : {}),
        ...(notificationKind ? { notificationKind } : { preview }),
      })), { timeout: 4_000, interval: 50 });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 8_000);
});
