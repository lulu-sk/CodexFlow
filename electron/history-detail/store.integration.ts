// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HistoryDetailStore } from "./store";
import { readHistoryFile } from "../history";
import { parseClaudeSessionFile } from "../agentSessions/claude/parser";
import { filterHistoryMessages } from "../../web/src/features/history/detail-query";
import { resolveHistoryInlineImageRenderState } from "../../web/src/features/history/inline-image-model";
import { Compressor } from "zstd-napi";
import { fork } from "node:child_process";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { DETAIL_INDEX_BYTES, type DetailView } from "./contracts";
import { cacheHash } from "./cache-layout";

const directories: string[] = [];
const stores: HistoryDetailStore[] = [];
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1cAAAAASUVORK5CYII=";
const PNG_OTHER = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

/** 创建纯临时来源和缓存，测试数据不包含本机环境路径。 */
async function fixture(records: unknown[], rawSuffix = "") {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "history-detail-test-"));
  directories.push(directory);
  const source = path.join(directory, "rollout-test.jsonl");
  await fs.writeFile(source, "\uFEFF" + records.map((record) => JSON.stringify(record)).join("\r\n") + "\r\n" + rawSuffix, "utf8");
  return { directory, source, cache: path.join(directory, "cache") };
}

/** 创建消息记录，覆盖原有消息、工具输出和轮次规则。 */
function message(role: string, text: string) {
  return { type: "response_item", payload: { type: "message", role, content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] } };
}

/** 去掉索引专用字段后逐字对照原解析结果。 */
function comparable(messages: any[]) {
  return messages.map(({ stableId, ...message }) => ({ ...message, content: message.content.map(({ bodyId, textLength, ...item }: any) => item) }));
}

/** 占位视图的正文版本、长度和空白标记都按完整消息核对。带成品文件的页面，版本要连文件一起算。 */
function assertLightViews(store: HistoryDetailStore, views: DetailView[]) {
  const complete: any[] = [...(store as any).queries.values()].at(-1).views;
  for (const { originalIndex, bodyVersion, message: light } of views) {
    const full = (store as any).messages[originalIndex];
    const files = complete.find((view) => view.originalIndex === originalIndex).outputFiles;
    assert.equal(bodyVersion, cacheHash(JSON.stringify(files ? [full, files] : full)));
    assert.equal(light.textLength, full.content.reduce((total: number, item: any) => total + item.text.length, 0));
    assert.deepEqual(light.content.map((item) => item.text), full.content.map((item: any) => item.text.trim() ? "…" : ""));
  }
}

/** 登记数据库，断言失败时也释放文件句柄。 */
function createStore(cache: string, source: string) {
  const store = new HistoryDetailStore(cache, source); stores.push(store); return store;
}

afterEach(async () => {
  for (const store of stores.splice(0)) { try { store.close(); } catch {} }
  for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true });
});

describe("历史正文索引兼容", () => {
  it("Claude 追加作答后重放用户补充和问题、排除请求快照，改写前缀则丢弃旧记录", async () => {
    const question = { type: "tool_use", id: "ask1", name: "AskUserQuestion", input: { questions: [
      { question: "选哪项", options: [{ label: "甲" }, { label: "乙" }] }, { question: "补充" },
    ] } };
    const { directory, source, cache } = await fixture([
      { type: "user", turnPromptId: "turn", turnOrigin: "human", message: { role: "user", content: "开始" } },
      { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", origin: { kind: "human" }, prompt: "途中补充" } },
      { type: "api-request-v2", message: { role: "assistant", content: "不能重放" } },
      { type: "assistant", message: { role: "assistant", stop_reason: "tool_use", content: [question] } },
    ]);
    /** 用前一版索引校验同一文件的后续写入。 */
    const open = async (dir: string, previous?: string) => {
      const store = new HistoryDetailStore(dir, source, previous, DETAIL_INDEX_BYTES, "claude");
      stores.push(store);
      const snapshot = await store.open();
      const result = store.query({ filter: snapshot.types, search: "", mode: "message" }, "capability");
      const messages = store.page(result.queryId, result.views.map((row) => row.originalIndex), "capability").map((row) => row.message);
      return { store, messages, snapshot };
    };
    const first = await open(cache);
    assert.equal(first.messages.at(-1)?.content[0].interaction, "pending");
    assert.equal(first.messages.length, 3);
    assert.equal(first.messages[1].content[0].text, "途中补充");
    await fs.appendFile(source, [
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "ask1", content: "工具原文" }] },
        toolUseResult: { answers: { 选哪项: ["甲", "乙"], 补充: "已确认" }, annotations: { 选哪项: { notes: "批注" } } } },
      { type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: "重要结果" } },
      { type: "user", turnPromptId: "next", turnOrigin: "task_notification", message: { role: "user", content: "通知" } },
      { type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: "已收到" } },
    ].map((record) => JSON.stringify(record)).join("\n") + "\n");
    const next = path.join(directory, "next");
    const { store, messages, snapshot } = await open(next, cache);
    assert.equal(messages[1].content[0].text, "途中补充");
    assert.equal(store.query({ filter: snapshot.types, search: "途中补充", mode: "message" }, "capability").matches.length, 1);
    assert.deepEqual(messages.slice(2, 4).map((m) => m.content[0].interaction), ["question", "answer"]);
    assert.match(messages[3].content[0].text, /甲、乙[\s\S]*批注[\s\S]*已确认/);
    assert.equal(messages[3].turnId, "turn");
    assert.equal(messages[4].phase, "final_answer");
    assert.equal(messages.at(-1)?.content[0].background, "task_notification");
    assert.equal(store.query({ filter: snapshot.types, search: "批注", mode: "message" }, "capability").matches.length, 1);
    assert.doesNotMatch([...store.textChunks(snapshot.types)].join(""), /不能重放|工具原文/);
    await fs.writeFile(source, (await fs.readFile(source, "utf8")).replace("开始", "重新开始"));
    const updated = await open(path.join(directory, "changed"), next);
    assert.equal(updated.messages[0].content[0].text, "重新开始");
  });

  it("Claude 技能命令与说明分批写入后重放一致，旧版缓存重新解析", async () => {
    const raw = "<command-message>sample</command-message>\n<command-name>/sample</command-name>\n<command-args>首行\n<command-name>/model</command-name></command-args>";
    const { directory, source, cache } = await fixture([
      { type: "user", uuid: "cmd", promptId: "turn", sessionId: "session", origin: { kind: "human" }, message: { role: "user", content: raw } },
    ]);
    /** 返回标题和可见正文，用于对照首次读取与重放。 */
    const open = async (dir: string, previous?: string) => {
      const store = new HistoryDetailStore(dir, source, previous, DETAIL_INDEX_BYTES, "claude");
      stores.push(store);
      const snapshot = await store.open();
      const result = store.query({ filter: snapshot.types, search: "", mode: "message" }, "capability");
      const messages = store.page(result.queryId, result.views.map((row) => row.originalIndex), "capability").map((row) => row.message);
      return { store, title: snapshot.title, inputs: result.inputKeys.length, users: messages.filter((m) => m.role === "user").map((m) => m.content[0].text) };
    };
    const expected = { title: "/sample 首行", inputs: 1, users: ["/sample 首行\n<command-name>/model</command-name>"] };
    const first = await open(cache);
    assert.deepEqual({ ...first, store: undefined }, { ...expected, store: undefined });
    await fs.appendFile(source, [
      { type: "user", parentUuid: "cmd", promptId: "turn", sessionId: "session", isMeta: true, turnCompanion: true, rowSource: "local", message: { role: "user", content: [{ type: "text", text: "技能说明" }] } },
      { type: "user", uuid: "plugin", promptId: "turn", sessionId: "session", origin: { kind: "plugin" }, message: { role: "user", content: raw.replace("首行", "插件首行\n插件末行") } },
      { type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: "完成" } },
    ].map((record) => JSON.stringify(record)).join("\n") + "\n");
    const next = path.join(directory, "next");
    // 追加后命令来自缓存重放，与从头读取的结果逐项一致。
    const replayed = await open(next, cache);
    const fresh = await open(path.join(directory, "fresh"));
    assert.deepEqual({ ...replayed, store: undefined }, { ...expected, store: undefined });
    assert.deepEqual({ ...fresh, store: undefined }, { ...expected, store: undefined });
    // 插件命令再经一次缓存重放，仍不算用户输入。
    await fs.appendFile(source, JSON.stringify({ type: "assistant", message: { role: "assistant", content: "继续" } }) + "\n");
    assert.deepEqual({ ...await open(path.join(directory, "again"), next), store: undefined }, { ...expected, store: undefined });
    replayed.store.close();
    const db = new (require("better-sqlite3"))(path.join(next, "index.sqlite"));
    try {
      db.exec("UPDATE metadata SET value = replace(value, '\"schema\":17', '\"schema\":16')");
      db.exec("UPDATE records SET json = replace(json, '/sample', '/stale')");
    } finally { db.close(); }
    assert.deepEqual({ ...await open(next), store: undefined }, { ...expected, store: undefined });
  });

  it("Codex 通过调用编号匹配多选答案并隐藏保密回答", async () => {
    const { source, cache } = await fixture([
      { type: "response_item", payload: { type: "function_call", name: "request_user_input", call_id: "a", arguments: '{"questions":[{"question":"多选"}]}' } },
      { type: "response_item", payload: { type: "function_call", name: "request_user_input", call_id: "b", arguments: '{"questions":[{"question":"口令","isSecret":true}]}' } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "b", output: "不可见的答复" } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "a", output: '{"answers":{"pick":{"answers":["甲","乙"]}}}' } },
    ]);
    const store = createStore(cache, source);
    const snapshot = await store.open();
    const text = [...store.textChunks(snapshot.types)].join("");
    assert.match(text, /多选[\s\S]*口令[\s\S]*••••[\s\S]*甲、乙/);
    assert.doesNotMatch(text, /不可见的答复/);
  });

  it("Codex 异步回执不算回答，多题乱序回复去重且按题号更新状态", async () => {
    const ask = { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: "ask",
      arguments: JSON.stringify({ questions: [{ title: "环境" }, { title: "时间" }] }) } };
    const receipt = { type: "response_item", payload: { type: "function_call_output", call_id: "ask", output: '{"accepted":true}' } };
    /** 复用桌面端和终端的答复格式。 */
    const reply = (index: number, answer: string) => "<send_user_message_question_reply>" + JSON.stringify([{
      questionItemId: JSON.stringify(["request_user_input_async", "ask", index]), question: index ? "时间" : "环境", answer,
    }]) + "</send_user_message_question_reply>";
    const later = reply(1, "周五");
    const { source, cache, directory } = await fixture([ask, receipt, message("user", later), { type: "event_msg", payload: { type: "user_message", message: later } }]);
    const first = createStore(cache, source);
    const snapshot = await first.open();
    const pending = first.query({ filter: snapshot.types, mode: "message", search: "" }, "test");
    assert.deepEqual(pending.views.map((view) => view.message.content[0].interaction), ["pending", "answer"]);
    await fs.appendFile(source, JSON.stringify(message("user", reply(0, "测试环境"))) + "\n");
    const next = new HistoryDetailStore(path.join(directory, "next"), source, cache);
    stores.push(next);
    const ready = await next.open();
    const result = next.query({ filter: ready.types, mode: "message", search: "" }, "test");
    assert.deepEqual(result.views.map((view) => view.message.content[0].interaction), ["question", "answer", "answer"]);
    assert.equal(result.inputKeys.length, 0);
    const text = [...next.textChunks(ready.types)].join("");
    assert.match(text, /周五[\s\S]*测试环境/);
    assert.doesNotMatch(text, /accepted|questionItemId|send_user_message_question_reply/);
  });

  it("三种 Claude 会话逐条保留正文、工具记录、图片、搜索及完整导出", async () => {
    /** 使用 Claude 实际日志形状构造不同来源，保留角色与内容块顺序。 */
    const record = (role: string, content: unknown) => ({ type: role, cwd: "/workspace/project", message: { role, content } });
    const text = (body: string) => ({ type: "text", text: body });
    const read = { type: "tool_use", id: "tool-read", name: "Read", input: { file_path: "/workspace/project/image.png" } };
    /** 使用独立仓库内相同的相对文件名模拟跨项目工具调用。 */
    const edit = (filePath: string) => ({ type: "tool_use", name: "Edit", input: { file_path: filePath } });
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "history-reference-test-"));
    directories.push(workspace);
    const firstPath = path.join(workspace, "first", "src", "styles.css");
    const secondPath = path.join(workspace, "second", "src", "styles.css");
    const stalePath = path.join(workspace, "old", "src", "styles.css");
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } };
    const fixtures = [
      [record("user", "用户 needle"), record("assistant", [text("答复 needle"), { type: "thinking", thinking: "思考 needle" }, read, edit(stalePath), edit(firstPath), edit(firstPath.replace(/\\/g, "/"))]),
        record("user", [{ type: "tool_result", tool_use_id: read.id, content: [text("工具 needle"), image] }])],
      [record("user", [text("带上下文的问题")]), { type: "api-request-v2", message: { role: "assistant", content: "重复记录" } },
        record("assistant", [text("中文及换行\nneedle needle"), edit(secondPath)]), record("user", [text("尾部问题 needle")])],
      [record("user", "早期消息 needle"), ...Array.from({ length: 27 }, (_, i) => record("assistant", [text(`分段消息 ${i} needle`)])),
        record("assistant", [text("末尾 needle"), edit(firstPath), edit(secondPath)])],
    ];
    for (const [index, records] of fixtures.entries()) {
      const { directory, source: original, cache } = await fixture(records, "invalid-json\n");
      const source = index === 1 ? path.join(directory, "agent.ndjson") : original;
      if (source !== original) await fs.rename(original, source);
      const legacy = await parseClaudeSessionFile(source, await fs.stat(source), { maxLines: 50_000 });
      const store = new HistoryDetailStore(cache, source, undefined, DETAIL_INDEX_BYTES, "claude");
      stores.push(store);
      const snapshot = await store.open();
      assert.equal(snapshot.id, legacy.id);
      assert.equal(snapshot.messageCount, legacy.messages.length);
      assert.equal(snapshot.skippedLines, legacy.skippedLines);
      const filter = { other: true };
      const result = store.query({ filter, search: "", mode: "message" }, "capability");
      const pages = Array.from({ length: Math.ceil(result.views.length / 4) }, (_, n) =>
        store.page(result.queryId, result.views.slice(n * 4, n * 4 + 4).map((view) => view.originalIndex), "capability")).flat();
      /** 对照消息内容；原图按来源字节单独校验。 */
      const normalize = (messages: any[]) => comparable(messages).map((entry) => ({ ...entry, content: entry.content.map((item: any) => item.type === "image" ? { ...item, src: "resource" } : item) }));
      assert.deepEqual(normalize(pages.map((view) => view.message)), normalize(legacy.messages));
      for (const mode of ["message", "occurrence"] as const) {
        const expected = filterHistoryMessages(legacy, filter, "needle", mode, 100000);
        const actual = store.query({ filter, search: "needle", mode }, "capability");
        assert.equal(actual.matches.length, expected.matches.length);
        assert.deepEqual(actual.views.map((view) => view.originalIndex), expected.messages.map((view) => view.originalIndex));
      }
      const expectedText = legacy.messages.map((msg) => `\n\n[${msg.role}]${msg.content.map((item) => `\n${item.type}:\n${item.text}`).join("")}`).join("");
      assert.equal([...store.textChunks(filter)].join(""), expectedText);
      const reopened = new HistoryDetailStore(cache, source, undefined, DETAIL_INDEX_BYTES, "claude");
      stores.push(reopened);
      assert.equal((await reopened.open()).version, snapshot.version);
      // 候选只按工具记录列出，存在性和唯一性由主进程统一判断；同一文件的不同写法只保留一份。
      const expected = [[stalePath, firstPath], [secondPath], [firstPath, secondPath]][index];
      assert.deepEqual(await reopened.findFileReferences(["src/styles.css", "styles.css", "src/", "othersrc/styles.css"]), [
        expected, expected, expected.map((file) => path.dirname(file)), [],
      ]);
      const picture = pages.flatMap((view) => view.message.content).find((item) => item.type === "image");
      if (!picture) continue;
      assert.match(picture.src!, /^codexflow-history:\/\//);
      const locator = store.resource(new URL(picture.src!).pathname.slice(1));
      assert.ok(locator);
      const offset = locator.fallback ?? locator;
      const raw = await fs.readFile(source);
      let data = JSON.parse(raw.subarray(offset.offset, offset.offset + offset.length).toString("utf8"));
      for (const key of JSON.parse(offset.pointer)) data = data[key];
      assert.equal(data, PNG);
    }
  });

  it("Codex 跳过超大记录，追加后仍能查找并导出前后消息", async () => {
    const { directory, source, cache } = await fixture([message("user", "前文")]);
    await fs.appendFile(source, Buffer.alloc(32 * 1024 * 1024 + 1, "x"));
    await fs.appendFile(source, "\r\n" + JSON.stringify(message("assistant", "后文")) + "\n");
    const first = createStore(cache, source);
    const snapshot = await first.open();
    assert.equal(snapshot.skippedLines, 1);
    assert.equal(snapshot.messageCount, 2);
    first.close();
    await fs.appendFile(source, JSON.stringify(message("user", "追加")) + "\n");
    const next = new HistoryDetailStore(path.join(directory, "next"), source, cache);
    stores.push(next);
    assert.equal((await next.open()).skippedLines, 1);
    assert.equal(next.query({ filter: { other: true }, search: "后文", mode: "message" }, "test").matches.length, 1);
    assert.match([...next.textChunks({ other: true })].join(""), /前文[\s\S]*后文[\s\S]*追加/);
  });

  it("Claude 跳过超出 32 MiB 的单条记录，继续索引后续正文和图片位置", async () => {
    const { source, cache } = await fixture([{ role: "user", content: "超限前正文" }]);
    const record = await fs.open(source, "a");
    try {
      await record.write('{"role":"assistant","content":"');
      const chunk = Buffer.alloc(1024 * 1024, "x");
      for (let i = 0; i < 33; i++) await record.write(chunk);
      await record.write('"}\r\n');
      await record.write(JSON.stringify({ role: "assistant", content: "超限后正文 needle" }) + "\n");
      await record.write(JSON.stringify({ role: "user", content: [{ type: "tool_result", content: [{ type: "image", source: { type: "base64", data: PNG } }] }] }) + "\n");
    } finally { await record.close(); }
    const store = new HistoryDetailStore(cache, source, undefined, DETAIL_INDEX_BYTES, "claude");
    stores.push(store);
    const snapshot = await store.open();
    assert.equal(snapshot.skippedLines, 1);
    assert.equal(snapshot.messageCount, 3);
    const result = store.query({ filter: { other: true }, search: "needle", mode: "message" }, "capability");
    assert.equal(result.matches.length, 1);
    assert.equal(store.page(result.queryId, [1], "capability")[0].message.content[0].text, "超限后正文 needle");
    assert.match([...store.textChunks({ other: true })].join(""), /超限前正文[\s\S]*超限后正文 needle/);
    const unfiltered = store.query({ filter: { other: true }, search: "", mode: "message" }, "capability");
    const image = store.page(unfiltered.queryId, [2], "capability")[0].message.content[0];
    const locator = store.resource(new URL(image.src!).pathname.slice(1));
    const input = await fs.open(source, "r");
    try {
      const raw = Buffer.alloc(locator.length);
      assert.equal((await input.read(raw, 0, raw.length, locator.offset)).bytesRead, raw.length);
      assert.equal(JSON.parse(raw.toString("utf8")).content[0].content[0].source.data, PNG);
    } finally { await input.close(); }
  });

  it("压缩和继承历史沿用完整逻辑流，分页正文与旧解析结果一致", async () => {
    const parentId = "11111111-1111-4111-8111-111111111111";
    const childId = "22222222-2222-4222-8222-222222222222";
    const { directory } = await fixture([]);
    const archived = path.join(directory, "archived_sessions");
    const active = path.join(directory, "sessions", "2026", "01", "02");
    await fs.mkdir(archived); await fs.mkdir(active, { recursive: true });
    const parent = path.join(archived, `rollout-2026-01-02T01-00-00-${parentId}.jsonl.zst`);
    const child = path.join(active, `rollout-2026-01-02T02-00-00-${childId}.jsonl`);
    const prefix = Buffer.from([
      { ordinal: 0, type: "session_meta", payload: { id: parentId } },
      { ordinal: 1, ...message("user", "保留的前缀") },
      { ordinal: 2, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_image", image_url: `data:image/png;base64,${PNG}` }] } },
    ].map((record) => JSON.stringify(record)).join("\n") + "\n");
    await fs.writeFile(parent, new Compressor().compress(prefix));
    await fs.writeFile(child, [
      { ordinal: 0, type: "session_meta", payload: { id: childId, history_base: { thread_id: parentId, end_ordinal_exclusive: 3, end_byte_offset: prefix.length } } },
      { ordinal: 3, ...message("assistant", "分叉新增正文") },
    ].map((record) => JSON.stringify(record)).join("\n") + "\n", "utf8");
    for (const [index, source] of [parent, child].entries()) {
      const legacy = await readHistoryFile(source, { cache: false, maxLines: 0 });
      const store = createStore(path.join(directory, `compressed-cache-${index}`), source);
      const snapshot = await store.open();
      const filter = { ...Object.fromEntries(Object.keys(snapshot.types).map((key) => [key, true])), other: true };
      const query = store.query({ filter, search: "", mode: "message" }, "capability");
      const pages = store.page(query.queryId, query.views.map((view) => view.originalIndex), "capability");
      const normalize = (messages: any[]) => comparable(messages).map((entry) => ({ ...entry, content: entry.content.map((item: any) => item.type === "image" ? { ...item, src: "image-resource" } : item) }));
      assert.deepEqual(normalize(pages.map((view) => view.message)), normalize(legacy.messages));
      assert.equal(snapshot.messageCount, legacy.messages.length);
      assert.ok((store as any).db.prepare("SELECT count(*) AS count FROM resources").get().count > 0);
    }
  });
  it("分页、两种全局搜索、类型筛选和完整导出保持原正文与命中顺序", async () => {
    const report = ':codex-file-citation{path="reports/review.pdf" purpose="output"}';
    const reply = "答复 needle\n" + report;
    const records = [
      { type: "session_meta", payload: { id: "test-thread", cwd: "/workspace/project", instructions: "developer rule" } },
      { type: "event_msg", payload: { type: "task_started", turn_id: "turn-a" } },
      message("user", "问题 needle needle"),
      { type: "response_item", payload: { type: "function_call", name: "shell", call_id: "call-a", arguments: "{\"command\":\"echo needle\"}" } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "call-a", output: "工具 needle" } },
      { type: "event_msg", payload: { type: "turn_diff", turn_id: "turn-a", unified_diff: "diff --git a/demo.txt b/demo.txt\n--- a/demo.txt\n+++ b/demo.txt\n@@ -1 +1 @@\n-old\n+new" } },
      message("assistant", reply),
      { type: "event_msg", payload: { type: "task_complete", turn_id: "turn-a", last_agent_message: reply } },
      message("user", "另一个问题"), message("assistant", "结束"),
    ];
    const { source, cache } = await fixture(records, "invalid-json\n");
    const legacy = await readHistoryFile(source, { maxLines: 0, cache: false });
    const store = createStore(cache, source);
    const snapshot = await store.open();
    assert.equal(snapshot.skippedLines, legacy.skippedLines);
    const filter = Object.fromEntries(Object.keys(snapshot.types).map((key) => [key, true]));
    filter.other = true;
    const query = store.query({ filter, search: "", mode: "message" }, "capability");
    const full = store.page(query.queryId, query.views.map((view) => view.originalIndex), "capability");
    // 成品跟随同一轮的改动页，轻量目录和原始消息不重复保存路径。
    const outputs = full.filter((view) => view.outputFiles).map((view) => [view.message.role, view.outputFiles]);
    assert.deepEqual(outputs, [["change", ["reports/review.pdf"]]]);
    assert.ok(query.views.every((view) => !view.outputFiles));
    assert.deepEqual(comparable(full.map((view) => view.message)), legacy.messages);
    assertLightViews(store, query.views);
    const version = query.views[0].bodyVersion;
    const { bodyId, text } = (store as any).messages[query.views[0].originalIndex].content[0];
    for (const body of [" \n", text]) {
      (store as any).updateBody.run(body, bodyId);
      const { views } = store.query({ filter, search: "", mode: "message" }, "capability");
      assertLightViews(store, views);
      assert.equal(views.some((view) => view.bodyVersion === version), body === text);
    }
    for (const mode of ["message", "occurrence"] as const) {
      for (const search of ["needle", "user", "function", "不存在"]) {
        const indexed = store.query({ filter, search, mode }, "capability");
        const reference = filterHistoryMessages({ ...legacy, messages: full.map((view) => view.message) } as any, filter, search, mode);
        assert.deepEqual(indexed.matches, reference.matches);
        assert.deepEqual(indexed.views.map((view) => view.originalIndex), reference.messages.map((view) => view.originalIndex));
      }
    }
    const expected = legacy.messages.map((entry) => `\n\n[${entry.role}]` + entry.content.map((item) => `\n${item.type ? `${item.type}:` : ""}\n${item.text}`).join("")).join("");
    assert.equal([...store.textChunks(filter)].join(""), expected);
    const reopened = createStore(cache, source);
    assert.equal((await reopened.open()).version, snapshot.version);
    assert.equal([...reopened.textChunks(filter)].join(""), expected);
    await fs.appendFile(source, JSON.stringify(message("assistant", "追加")) + "\n", "utf8");
    assert.equal(store.query({ filter, search: "", mode: "message" }, "capability").views.length, query.views.length);
    assert.equal([...store.textChunks(filter)].join(""), expected);
  });

  it("图片仅登记定位，跨消息配对及搜索范围仍与原规则一致", async () => {
    const { source, cache } = await fixture([
      { type: "session_meta", payload: { id: "image-thread" } },
      message("user", "[Image #1]"),
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_image", image_url: `data:image/png;base64,${PNG}` }] } },
      { type: "event_msg", payload: { type: "user_message", message: "裸图片", images: [PNG] } },
      { type: "response_item", payload: { type: "function_call_output", output: JSON.stringify({ content: [{ type: "image", image_url: `data:image/png;base64,${PNG_OTHER}` }] }) } },
      message("assistant", "/home/example/unbound-preview.png"),
    ]);
    const writer = createStore(cache, source);
    await writer.open();
    const store = new HistoryDetailStore(cache, source, undefined, DETAIL_INDEX_BYTES, "codex", true);
    stores.push(store);
    const snapshot = await store.read(false);
    const filter = { ...snapshot.types, other: true };
    for (const key of Object.keys(filter)) (filter as any)[key] = true;
    const query = store.query({ filter, search: "", mode: "message" }, "capability");
    assert.ok(!JSON.stringify(query).includes(PNG));
    assertLightViews(store, query.views);
    const pathOnly = [...query.inlineImages.matchesByTextItemKey.values()].flat().find((match) => match.path === "/home/example/unbound-preview.png");
    assert.match(pathOnly?.image.src || "", /^codexflow-history:\/\//);
    assert.equal(store.resource(new URL(pathOnly!.image.src!).pathname.slice(1)).localPath, pathOnly!.path);
    const resources = (store as any).db.prepare("SELECT * FROM resources").all();
    assert.equal(resources.length, 2);
    assert.ok(resources.some((resource: any) => resource.pointer?.includes("json")));
    assert.ok((store as any).db.prepare("SELECT sum(length(json)) AS bytes FROM records").get().bytes < 3000);
    const pages = store.page(query.queryId, query.views.map((view) => view.originalIndex), "capability");
    assert.ok(!JSON.stringify(pages).includes(PNG));
    const image = pages.flatMap((view) => view.message.content).find((item) => item.type === "image");
    assert.match(image?.src || "", /^codexflow-history:\/\//);
    const legacy = await readHistoryFile(source, { maxLines: 0, cache: false });
    legacy.messages.forEach((entry, index) => { (entry as any).stableId = (store as any).messages[index].stableId; });
    const candidate = filterHistoryMessages(legacy as any, filter, "", "message");
    assert.deepEqual(query.inlineImages.hiddenImageItemKeys, resolveHistoryInlineImageRenderState(candidate.messages as any).hiddenImageItemKeys);
  });

  it("并行查看的本地图删除后，正文按实际路径回退到各自的会话图片", async () => {
    const { directory, source, cache } = await fixture([]);
    const imagePaths = ["deleted-input.png", "deleted-result.png"].map((name) => path.join(directory, name));
    const [inputPath, resultPath] = imagePaths;
    const images = [PNG_OTHER, PNG];
    await Promise.all(imagePaths.map((localPath, index) => fs.writeFile(localPath, Buffer.from(images[index], "base64"))));
    const turnId = "image-turn";
    await fs.writeFile(source, [
      { type: "event_msg", payload: { type: "task_started", turn_id: turnId } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: `\`${inputPath}\`\n查看图片` }] } },
      { type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "image-call",
        input: `const dir = ${JSON.stringify(directory)}; for (const r of await Promise.allSettled(["deleted-input.png", "missing.png", "deleted-result.png"].map(name => tools.view_image({path: dir + "/" + name})))) { if (r.status === "fulfilled") image(r.value.image_url); else text(r); }` } },
      ...[resultPath, inputPath].map((localPath) => ({ type: "event_msg", payload: { type: "item_completed", turn_id: turnId, item: { type: "ImageView", path: pathToFileURL(localPath).href } } })),
      { type: "response_item", payload: { type: "custom_tool_call_output", call_id: "image-call", output: images.map((image) => ({ type: "input_image", image_url: `data:image/png;base64,${image}` })) } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `[查看结果](<${resultPath}>)` }] } },
    ].map((record) => JSON.stringify(record)).join("\n") + "\n", "utf8");
    const store = createStore(cache, source);
    (store as any).db.exec("ALTER TABLE records ADD COLUMN imageRecord TEXT; ALTER TABLE resources ADD COLUMN imageRecord TEXT;");
    const snapshot = await store.open();
    await Promise.all(imagePaths.map((localPath) => fs.unlink(localPath)));
    const args = { filter: snapshot.types, search: "", mode: "message" } as const;
    const reopened = new HistoryDetailStore(cache, source, undefined, DETAIL_INDEX_BYTES, "codex", true);
    stores.push(reopened);
    await reopened.read(false);
    for (const current of [store, reopened]) {
      const query = current.query(args, "capability");
      const matches = [...query.inlineImages.matchesByTextItemKey.values()].flat();
      assert.deepEqual(matches.map((match) => match.image.localPath), imagePaths);
      assert.ok(matches.every((match) => /^codexflow-history:\/\//.test(match.image.src || "") && !match.image.fallbackSrc));
      for (const [index, match] of matches.entries()) {
        const resource = current.resource(new URL(match.image.src!).pathname.slice(1));
        assert.equal(resource.localPath, imagePaths[index]);
        assert.equal(resource.fallback.pointer, JSON.stringify(["payload", "output", String(index), "image_url"]));
        assert.ok(!JSON.stringify(query).includes(images[index]));
      }
      for (const filteredArgs of [{ ...args, search: "查看图片" }, { ...args, filter: { input_text: true } }]) {
        const filtered = current.query(filteredArgs, "capability");
        const visible = [...filtered.inlineImages.matchesByTextItemKey.values()].flat();
        assert.deepEqual(visible.map((match) => match.image.src), [matches[0].image.src]);
        assert.ok(filtered.views.every((view) => view.message.role === "user"));
      }
    }
    const query = store.query(args, "capability");
    const match = [...query.inlineImages.matchesByTextItemKey.values()].flat()[0];
    const worker = fork(process.env.CODEXFLOW_HISTORY_TEST_WORKER!, [], { serialization: "advanced", stdio: ["ignore", "ignore", "inherit", "ipc"] });
    try {
      for (const [local, size] of [[true, "thumb"], [false, "thumb"], [false, "preview"], [false, "original"]] as const) {
        const id = new URL(match.image.src!).pathname.slice(1);
        const locator = store.resource(id);
        const response = once(worker, "message", { signal: AbortSignal.timeout(10000) });
        worker.send({ id: size, command: "image", args: { source, locator: local ? locator : locator.fallback, dependencies: snapshot.dependencies, directory: path.join(directory, "images"), id, size } });
        const [reply] = await response;
        if (local) { assert.equal(reply.ok, false); assert.match(reply.error, /ENOENT/); continue; }
        assert.equal(reply.ok, true, reply.error);
        assert.equal(reply.value.width, 1);
        assert.equal(reply.value.height, 1);
        assert.equal(reply.value.mime, size === "original" ? "image/png" : "image/webp");
        if (size === "original") assert.deepEqual(await fs.readFile(reply.value.path), Buffer.from(images[0], "base64"));
      }
    } finally {
      if (worker.exitCode === null && worker.signalCode === null) {
        const exited = once(worker, "exit", { signal: AbortSignal.timeout(5000) }); worker.kill(); await exited;
      }
    }
  });

  it("工具输出跳过一张图片时，仍按紧邻的文件名恢复其余图片", async () => {
    const { directory, source, cache } = await fixture([]);
    const names = ["first.png", "omitted.png", "last.png"];
    const imagePaths = names.map((name) => path.join(directory, name));
    const turnId = "image-turn";
    const callId = "image-call";
    const output = [
      { type: "input_text", text: names[2] },
      { type: "input_image", image_url: `data:image/png;base64,${PNG_OTHER}` },
      { type: "input_text", text: names[0] },
      { type: "input_image", image_url: `data:image/png;base64,${PNG}` },
      { type: "input_text", text: names[1] },
      { type: "input_text", text: "[tool preview limit reached: discarded 1 image]" },
    ];
    await fs.writeFile(source, [
      { type: "event_msg", payload: { type: "task_started", turn_id: turnId } },
      message("user", imagePaths.map((localPath) => `\`${localPath}\``).join("\n")),
      { type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: callId,
        input: `Promise.allSettled(files.map(name => tools.view_image({path: dir + "/" + name})))` } },
      ...imagePaths.map((localPath) => ({ type: "event_msg", payload: { type: "item_completed", turn_id: turnId,
        item: { type: "ImageView", path: pathToFileURL(localPath).href } } })),
      { type: "response_item", payload: { type: "custom_tool_call_output", call_id: callId, output } },
    ].map((record) => JSON.stringify(record)).join("\n") + "\n", "utf8");
    for (const current of [createStore(cache, source), createStore(cache, source)]) {
      await current.open();
      const query = current.query({ filter: { input_text: true }, search: "", mode: "message" }, "capability");
      const matches = [...query.inlineImages.matchesByTextItemKey.values()].flat();
      assert.equal(matches.length, 3);
      assert.ok(query.views.every((view) => view.message.role === "user"));
      for (const [index, match] of matches.entries()) {
        const resource = current.resource(new URL(match.image.src!).pathname.slice(1));
        assert.equal(resource.localPath, imagePaths[index]);
        assert.equal(resource.fallback?.pointer, [JSON.stringify(["payload", "output", "3", "image_url"]), undefined,
          JSON.stringify(["payload", "output", "1", "image_url"])][index]);
      }
    }
  });

  it("近邻用户记录后补图片与原图去重在冷打开、热打开均保持原解析结果", async () => {
    for (const existing of [false, true]) {
      for (const incoming of [PNG, PNG_OTHER, `data:image/png;base64,${PNG}`]) {
        const records = [
          { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "同一条用户输入" }, ...(existing ? [{ type: "input_image", image_url: `data:image/png;base64,${PNG}` }] : [])] } },
          { type: "event_msg", payload: { type: "user_message", message: "同一条用户输入", images: [incoming] } },
        ];
        const { source, cache } = await fixture(records);
        const legacy = await readHistoryFile(source, { cache: false, maxLines: 0 });
        for (const _mode of ["cold", "hot"]) {
          const store = createStore(cache, source);
          const snapshot = await store.open();
          const query = store.query({ filter: { ...snapshot.types, other: true }, search: "", mode: "message" }, "capability");
          const messages = store.page(query.queryId, query.views.map((view) => view.originalIndex), "capability").map((view) => view.message);
          const images = messages.flatMap((entry) => entry.content).filter((item) => item.type === "image");
          assert.equal(images.length, legacy.messages.flatMap((entry) => entry.content).filter((item) => item.type === "image").length);
          for (const item of images) {
            assert.match(item.src || "", /^codexflow-history:\/\//);
            assert.ok(item.text.length > 0);
            assert.ok(store.resource(new URL(item.src!).pathname.slice(1)));
          }
          const normalize = (values: any[]) => JSON.parse(JSON.stringify(comparable(values).map((entry) => ({ ...entry, content: entry.content.map((item: any) => item.type === "image" ? { ...item, src: "resource" } : item) }))));
          assert.deepEqual(normalize(messages), normalize(legacy.messages));
        }
      }
    }
  });

  it("中断后重放已提交记录，避免重新解析前缀图片并恢复相同全文", async () => {
    const { source, cache } = await fixture(Array.from({ length: 400 }, (_, index) => message("assistant", `第 ${index} 条`)));
    const store = createStore(cache, source);
    const controller = new AbortController();
    const original = (store as any).mapRecord.bind(store);
    (store as any).mapRecord = (record: any, location: any) => {
      const result = original(record, location);
      if ((store as any).ordinal === 270) { controller.abort(); throw new Error("测试中断"); }
      return result;
    };
    await assert.rejects(store.open(controller.signal), /测试中断|abort/i);
    const checkpoint = (store as any).db.prepare("SELECT count(*) AS count FROM records").get().count;
    assert.ok(checkpoint > 100);
    const resumed = createStore(cache, source);
    const snapshot = await resumed.open();
    assert.equal(snapshot.messageCount, 400);
    const legacy = await readHistoryFile(source, { cache: false, maxLines: 0 });
    const query = resumed.query({ filter: { ...snapshot.types, other: true }, search: "", mode: "message" }, "capability");
    const full = resumed.page(query.queryId, query.views.map((view) => view.originalIndex), "capability");
    assert.deepEqual(comparable(full.map((view) => view.message)), legacy.messages);
  });

  it("小容量建库失败后，从同一数据库续建并保留末尾搜索和完整导出", async () => {
    const finalText = "最后一条合成消息";
    const { source, cache } = await fixture(Array.from({ length: 300 }, (_, index) => message("assistant", index + "记录".repeat(1024) + (index === 299 ? finalText : ""))));
    const small = new HistoryDetailStore(cache, source, undefined, 2 * 1024 * 1024);
    try { await assert.rejects(small.open(), { code: "SQLITE_FULL" }); }
    finally { small.close(); }
    const resumed = new HistoryDetailStore(cache, source, undefined, 8 * 1024 * 1024);
    stores.push(resumed);
    const snapshot = await resumed.open();
    assert.equal(snapshot.messageCount, 300);
    const filter = { ...snapshot.types, other: true };
    const query = resumed.query({ filter, search: finalText, mode: "message" }, "capability");
    assert.equal(query.matches.length, 1);
    const fresh = createStore(cache + "-fresh", source);
    await fresh.open();
    assert.equal([...resumed.textChunks(filter)].join(""), [...fresh.textChunks(filter)].join(""));
  });

  it("索引期间追加不会饿死扫描，后续版本校验整个旧前缀再增量重放", async () => {
    const { source, cache } = await fixture(Array.from({ length: 300 }, (_, index) => message("assistant", `原文 ${index}`)));
    const store = createStore(cache, source);
    const original = (store as any).mapRecord.bind(store);
    let appended: Promise<void> | undefined;
    (store as any).mapRecord = (record: any, location: any) => {
      if (!appended) appended = fs.appendFile(source, JSON.stringify(message("assistant", "新增正文")) + "\n", "utf8");
      return original(record, location);
    };
    assert.equal((await store.open()).messageCount, 300);
    await appended;
    const next = new HistoryDetailStore(cache + "-next", source, cache); stores.push(next);
    assert.equal((await next.open()).messageCount, 301);
    assert.ok([...next.textChunks({ other: true })].join("").includes("新增正文"));
    const oldText = await fs.readFile(source, "utf8");
    await fs.writeFile(source, oldText.replace("原文 0", "改文 0") + JSON.stringify(message("assistant", "再增加")) + "\n", "utf8");
    const replacement = new HistoryDetailStore(cache + "-replaced", source, cache); stores.push(replacement);
    assert.equal((await replacement.open()).messageCount, 302);
    const text = [...replacement.textChunks({ other: true })].join("");
    assert.ok(text.includes("改文 0")); assert.ok(!text.includes("原文 0"));
  });
});
