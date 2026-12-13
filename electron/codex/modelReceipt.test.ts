import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createCodexModelReader } from "./modelReceipt";

it("只接受恢复后同一 Codex 线程最新生效的设置，忽略过期、异线程和截断行", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "codex-model-"));
  try {
    const id = "01234567-89ab-cdef-0123-456789abcdef";
    const file = path.join(dir, "rollout-" + id + ".jsonl");
    const read = createCodexModelReader("& 'codex' 'resume' '" + id + "'", file)!;
    expect(createCodexModelReader("codex resume --last", file)).toBeUndefined();
    expect(await read()).toBeUndefined();
    expect(createCodexModelReader("codex resume " + id, path.join(dir, "other.jsonl"))).toBeUndefined();
    /** 只构造终端真正写入的设置事件。 */
    const event = (effort: string, thread = id, time = Date.now()) => JSON.stringify({
      type: "event_msg", timestamp: new Date(time).toISOString(),
      payload: { type: "thread_settings_applied", thread_id: thread,
        thread_settings: { model: "gpt-demo", reasoning_effort: effort, service_tier: "priority" } },
    });
    await writeFile(file, event("low", id, 1));
    expect(await read()).toBeUndefined();
    await writeFile(file, ["x".repeat(20000), event("low"), event("ultra"), event("low", "other"), event("high").slice(0, -2)].join("\n"));
    expect(await read()).toMatchObject({ provider: "codex", model: "gpt-demo", effort: "ultra", speed: "fast" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
