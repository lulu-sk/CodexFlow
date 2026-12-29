import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createClaudeModelSession, parseClaudeReceipt } from "./modelReceipt";

it("只给内置新会话分配独立编号，保留历史恢复和自定义参数", () => {
  const launch = "claude --dangerously-skip-permissions --model fable --effort xhigh";
  const first = createClaudeModelSession(launch, "sample", false);
  expect(first?.command).toBe(launch + " --session-id " + first?.id);
  expect(first?.command).toMatch(/ --session-id [a-f0-9-]{36}$/);
  expect(first?.command).not.toBe(createClaudeModelSession(launch, "sample", false)?.command);
  expect(createClaudeModelSession("claude --resume existing", "sample", false)).toBeUndefined();
  expect(createClaudeModelSession("claude --settings custom", "sample", false)).toBeUndefined();
});

it("长上下文模型用带引号的完整编号启动后仍能绑定回执", () => {
  const command = 'claude --model "sonnet[1m]" --effort high';
  const session = createClaudeModelSession(command, "sample", true);
  expect(session?.command).toBe(command + " --session-id " + session?.id);
  for (const id of ['"opus[1m][1m]"', '"opus[other]"', '"opus;exit[1m]"', '"opus[1m]" --settings custom'])
    expect(createClaudeModelSession("claude --model " + id, "sample", false)).toBeUndefined();
});

it("只绑定恢复参数指定的会话，拒绝回退命令、其他编号和路径", () => {
  const id = "00112233-4455-6677-8899-aabbccddeeff";
  for (const command of [`claude --resume ${id} || claude --continue`, `claude --resume '${id}' || claude --continue`,
    `& 'claude' '--resume' '${id}'; if ($LASTEXITCODE -ne 0) { & 'claude' '--continue' }`])
    expect(createClaudeModelSession(command, "sample", false, undefined, id)?.command).toBe(command);
  for (const command of ["claude --continue", `claude --resume other ${id}`, `claude --resume ${id}-more`])
    expect(createClaudeModelSession(command, "sample", false, undefined, id)).toBeUndefined();
  expect(createClaudeModelSession("claude --resume ../other", "sample", false, undefined, "../other")).toBeUndefined();
});

it("长会话仅参考主线最近回复，忽略旧命令和其他终端，切换后以新回执为准", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "model-resume-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", root);
  try {
    const sessionId = "00112233-4455-6677-8899-aabbccddeeff";
    const dir = path.join(root, "projects", "sample");
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, sessionId + ".jsonl");
    const assistant = { type: "assistant", sessionId, message: { role: "assistant", model: "claude-opus-5-5[1m]", content: "x".repeat(32000) } };
    const old = { rowSource: "local", sessionId, timestamp: new Date(1000).toISOString(), type: "user",
      message: { role: "user", content: "<local-command-stdout>Set model to Sonnet 5.5</local-command-stdout>" } };
    const session = createClaudeModelSession("claude --resume " + sessionId, "sample", false, undefined, sessionId)!;
    await writeFile(file, ["x".repeat(50000), assistant, old, { ...assistant, isSidechain: true, message: { role: "assistant", model: "other" } },
      { ...assistant, sessionId: "other" }].map(row => JSON.stringify(row)).join("\n") + "\n");
    expect(await session.read()).toEqual({ at: 0, resumedModel: "claude-opus-5-5", longContext: true });
    const now = new Date();
    await appendFile(file, JSON.stringify({ ...old, timestamp: now.toISOString() }) + "\n");
    expect(await session.read()).toEqual({ at: now.getTime(), model: "Sonnet 5.5", followsDefault: false });
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it("只取当前主会话的本地命令结果，跳过用户文本、其他会话及未写完的行", () => {
  const timestamp = "2026-01-01T00:00:00.000Z";
  /** 模拟真实终端的本地命令记录。 */
  const line = (content: string, changes = {}) => JSON.stringify({
    rowSource: "local", sessionId: "one", timestamp, type: "user",
    message: { role: "user", content: "<local-command-stdout>" + content + "</local-command-stdout>" }, ...changes,
  });
  const effort = "Set effort level to xhigh (saved as your default for new sessions)";
  const text = [line("Set model to `Opus 5.5 (1M context) (default)`"), line(effort, { sessionId: "two" }),
    line(effort, { rowSource: "human" }), line(effort, { isSidechain: true }), line(effort).slice(0, -5)].join("\n");
  expect(parseClaudeReceipt(text, "one")).toEqual({ at: Date.parse(timestamp), model: "Opus 5.5", followsDefault: true });
  for (const [name, model] of [["Sonnet 4.6 (1M context)", "Sonnet 4.6"], ["Sonnet[1m]", "Sonnet"], ["claude-sonnet-4-6[1m]", "claude-sonnet-4-6"]])
    expect(parseClaudeReceipt(line("Set model to " + name), "one"))
      .toEqual({ at: Date.parse(timestamp), model, followsDefault: false, longContext: true });
  expect(parseClaudeReceipt(line(effort), "one")).toEqual({ at: Date.parse(timestamp), effort: "xhigh" });
  const legacy = line(effort, { rowSource: undefined, promptId: "turn", parentUuid: "parent" });
  const command = JSON.stringify({ uuid: "parent", promptId: "turn", sessionId: "one", message: { content: "<command-name>/effort</command-name>" } });
  expect(parseClaudeReceipt(legacy, "one")).toBeUndefined();
  expect(parseClaudeReceipt(command + "\n" + legacy, "one")?.effort).toBe("xhigh");
});
