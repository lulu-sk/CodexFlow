// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHistoryCustomTitleStore } from "./historyCustomTitles";
import { historyCustomTitleKey, historySessionLabel } from "./agentSessions/shared/sessionLabel";

let directory: string;
let storePath: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "history-custom-titles-"));
  storePath = path.join(directory, "titles.json");
});
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });

describe("历史自定义标题", () => {
  it("并发保存不会丢失改名，重启后按会话找回，也可恢复自动标题", async () => {
    const codex = { providerId: "codex", id: "same-id", filePath: "old-record.jsonl" };
    const claude = { providerId: "claude", id: "same-id", resumeId: "shared-parent" };
    const agent = { ...claude, id: "agent-id" };
    const store = createHistoryCustomTitleStore(storePath);
    await Promise.all([store.rename({ ...codex, title: "  发布排查  " }), store.rename({ ...claude, title: "另一个引擎" })]);
    const restarted = createHistoryCustomTitleStore(storePath);
    const titles = await restarted.read();
    const session = { ...codex, filePath: "new-record.jsonl", title: "自动标题", rawDate: "2026-04-29T03:35:01.000Z" };
    expect(historySessionLabel(session, titles.get(historyCustomTitleKey(session)))).toBe("发布排查");
    expect(titles.get(historyCustomTitleKey(claude))).toBe("另一个引擎");
    expect(titles.has(historyCustomTitleKey(agent))).toBe(false);
    await restarted.rename({ ...session, title: "" });
    expect(historySessionLabel(session, (await restarted.read()).get(historyCustomTitleKey(session)))).toBe("自动标题");
  });

  it("损坏文件不会被覆盖；修好后可以重新加载", async () => {
    await fs.writeFile(storePath, "{", "utf8");
    const store = createHistoryCustomTitleStore(storePath);
    const change = { providerId: "codex", id: "thread", title: "新标题" };
    await expect(store.rename(change)).rejects.toThrow();
    expect(await fs.readFile(storePath, "utf8")).toBe("{");
    await fs.writeFile(storePath, "\uFEFF{}", "utf8");
    await expect(store.rename(change)).resolves.toEqual({ key: "codex:thread", title: "新标题" });
  });
});
