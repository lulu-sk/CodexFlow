import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __testing, startCodexNotificationBridge, stopCodexNotificationBridge } from "./notifications";

vi.mock("../historyReconciler", () => ({ requestHistoryFastRefresh: vi.fn() }));
vi.mock("../log", () => ({ perfLogger: { log: vi.fn() } }));

const tempDirs: string[] = [];

afterEach(async () => {
  stopCodexNotificationBridge();
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true });
});

/** 创建两个去标识化通知来源和可观察的渲染进程接收端。 */
async function createBridge() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codexflow-notify-poll-"));
  tempDirs.push(root);
  vi.spyOn(os, "homedir").mockReturnValue(root);
  const local = path.join(root, ".codex");
  const remote = path.join(root, "remote");
  await Promise.all([local, remote].map((dir) => fs.mkdir(dir)));
  const localFile = path.join(local, "codexflow_after_agent_notify.jsonl");
  const remoteFile = path.join(remote, "codexflow_after_agent_notify.jsonl");
  await Promise.all([localFile, remoteFile].map((file) => fs.writeFile(file, "", "utf8")));
  const send = vi.fn();
  const window = { webContents: { send } } as unknown as BrowserWindow;
  const wsl = { home: remote, isActive: vi.fn(() => true) };
  return { localFile, remoteFile, send, window, wsl };
}

/** 写入一条带标签标记的真实 JSONL 完成事件。 */
async function appendCompletion(file: string, eventId: string): Promise<void> {
  await fs.appendFile(file, `${JSON.stringify({ tabId: "tab-1", eventId, hookEventName: "Stop", completionKind: "agent", preview: "已回复。" })}\n`, "utf8");
}

describe("Codex 通知来源独立轮询", () => {
  it("长回复在汉字中间分次写入，只在完整换行后转发一次", async () => {
    const { localFile, send, window } = await createBridge();
    await startCodexNotificationBridge(() => window);
    const preview = "第一段\n" + "正文🌸".repeat(16000) + "结尾";
    const bytes = Buffer.from(JSON.stringify({ tabId: "tab-1", eventId: "long", preview }) + "\r\n");
    const split = bytes.indexOf("结尾") + 1;
    await fs.appendFile(localFile, bytes.subarray(0, split));
    await __testing.pollCodexNotifyFiles();
    expect(send).not.toHaveBeenCalled();
    await fs.appendFile(localFile, bytes.subarray(split));
    await __testing.pollCodexNotifyFiles();
    await __testing.pollCodexNotifyFiles();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][1].preview).toBe(preview);
  });

  it.each(["localFile", "remoteFile"] as const)("%s 的独立开始文件完整转发，完成文件继续兼容旧通知", async (source) => {
    const bridge = await createBridge();
    await startCodexNotificationBridge(() => bridge.window, bridge.wsl);
    const startFile = path.join(path.dirname(bridge[source]), "codexflow_start_notify.jsonl");
    await fs.appendFile(startFile, `${JSON.stringify({ tabId: "tab-1", eventId: "start", notificationKind: "started", hookEventName: "UserPromptSubmit", threadId: "session-1", turnId: "turn-1" })}\n`, "utf8");
    await __testing.pollCodexNotifyFiles();
    expect(bridge.send).toHaveBeenCalledWith("notifications:externalAgentComplete", expect.objectContaining({ eventId: "start", notificationKind: "started", threadId: "session-1", turnId: "turn-1" }));
    expect(await fs.readFile(bridge[source], "utf8")).toBe("");
    await appendCompletion(bridge[source], "complete");
    await __testing.pollCodexNotifyFiles();
    expect(bridge.send).toHaveBeenCalledTimes(2);
    expect(bridge.send).toHaveBeenLastCalledWith("notifications:externalAgentComplete", expect.objectContaining({ eventId: "complete", completionKind: "agent" }));
  });

  it("启动应用时不读取 WSL 通知文件", async () => {
    const { localFile, remoteFile, send, window } = await createBridge();
    await startCodexNotificationBridge(() => window);
    await appendCompletion(remoteFile, "pending-wsl");
    await appendCompletion(localFile, "local");
    await __testing.pollCodexNotifyFiles();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("notifications:externalAgentComplete", expect.objectContaining({ eventId: "local" }));
  });

  it("最后一个 WSL 会话退出后停止读取 WSL 通知文件", async () => {
    const { localFile, remoteFile, send, window, wsl } = await createBridge();
    await startCodexNotificationBridge(() => window, wsl);
    wsl.isActive.mockReturnValue(false);
    const stat = vi.spyOn(fs, "stat");
    await appendCompletion(remoteFile, "pending-wsl");
    await appendCompletion(localFile, "local");
    await __testing.pollCodexNotifyFiles();
    expect(stat).not.toHaveBeenCalledWith(remoteFile);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("外部 WSL 终端退出后仍从 Windows 本地送达已写入的完成通知", async () => {
    const { localFile, remoteFile, send, window, wsl } = await createBridge();
    await startCodexNotificationBridge(() => window, wsl);
    await fs.appendFile(localFile, JSON.stringify({
      tabId: "wsl-external-11111111-1111-4111-8111-111111111111",
      eventId: "external-complete", hookEventName: "Stop", completionKind: "agent",
    }) + "\n", "utf8");
    wsl.isActive.mockReturnValue(false);
    const stat = vi.spyOn(fs, "stat");
    await __testing.pollCodexNotifyFiles();
    expect(stat).not.toHaveBeenCalledWith(remoteFile);
    expect(send).toHaveBeenCalledWith("notifications:externalAgentComplete", expect.objectContaining({
      eventId: "external-complete", completionKind: "agent",
    }));
  });

  it("远端读取卡住后，后续本地完成事件仍可转发且远端读取不会堆积", async () => {
    const { localFile, remoteFile, send, window, wsl } = await createBridge();
    await startCodexNotificationBridge(() => window, wsl);
    const originalStat = fs.stat.bind(fs);
    let unblock!: () => void;
    const remoteRead = new Promise<void>((resolve) => { unblock = resolve; });
    const stat = vi.spyOn(fs, "stat").mockImplementation(async (file, ...args) => {
      if (file === remoteFile) await remoteRead;
      return originalStat(file, ...args);
    });
    await appendCompletion(localFile, "first");
    const pending = __testing.pollCodexNotifyFiles();
    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await appendCompletion(localFile, "second");
      await __testing.pollCodexNotifyFiles();
      expect(send).toHaveBeenLastCalledWith("notifications:externalAgentComplete", expect.objectContaining({ eventId: "second" }));
      expect(stat.mock.calls.filter(([file]) => file === remoteFile)).toHaveLength(1);
    } finally {
      unblock();
      await pending;
    }
  });

  it("远端初始化卡住时，已经就绪的本地来源仍开始定时轮询", async () => {
    const { localFile, remoteFile, send, window, wsl } = await createBridge();
    const originalStat = fs.stat.bind(fs);
    let unblock!: () => void;
    let signalLocalReady!: () => void;
    const remoteRead = new Promise<void>((resolve) => { unblock = resolve; });
    const localReady = new Promise<void>((resolve) => { signalLocalReady = resolve; });
    vi.spyOn(fs, "stat").mockImplementation(async (file, ...args) => {
      if (file === remoteFile) await remoteRead;
      const result = await originalStat(file, ...args);
      if (file === localFile) signalLocalReady();
      return result;
    });
    const startup = startCodexNotificationBridge(() => window, wsl);
    try {
      await localReady;
      await appendCompletion(localFile, "during-startup");
      await vi.advanceTimersByTimeAsync(250);
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith("notifications:externalAgentComplete", expect.objectContaining({ eventId: "during-startup" })));
    } finally {
      unblock();
      await startup;
    }
  });

  it("桥接停止后，迟到的远端读取不能向新窗口转发旧事件", async () => {
    const { remoteFile, send, window, wsl } = await createBridge();
    await startCodexNotificationBridge(() => window, wsl);
    const originalStat = fs.stat.bind(fs);
    let unblock!: () => void;
    let blockNextRemote = true;
    const remoteRead = new Promise<void>((resolve) => { unblock = resolve; });
    vi.spyOn(fs, "stat").mockImplementation(async (file, ...args) => {
      if (file === remoteFile && blockNextRemote) {
        blockNextRemote = false;
        await remoteRead;
      }
      return originalStat(file, ...args);
    });
    await appendCompletion(remoteFile, "stale");
    const pending = __testing.pollCodexNotifyFiles();
    try {
      stopCodexNotificationBridge();
      await startCodexNotificationBridge(() => window);
    } finally {
      unblock();
      await pending;
    }
    expect(send).not.toHaveBeenCalled();
    await __testing.pollCodexNotifyFiles();
    expect(send).not.toHaveBeenCalled();
  });
});
