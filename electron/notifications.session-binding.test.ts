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
      const event = { providerId, tabId: "tab-1", sessionId: "session-1", cwd: "/workspace/project", preview, hookEventName, toolName: "AskUserQuestion", notificationType: "permission_prompt", reason: "end_turn", lastAssistantMessage: preview, ...(notificationKind ? { notificationKind } : {}) };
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
        providerId, tabId: "tab-1", threadId: "session-1",
        ...(notificationKind ? { notificationKind } : { preview }),
      })), { timeout: 4_000, interval: 50 });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 8_000);
});
