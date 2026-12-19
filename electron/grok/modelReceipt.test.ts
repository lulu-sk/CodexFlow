import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createGrokModelSession } from "./modelReceipt";

it("Grok 用新建或明确恢复的编号读取同一项目下各自的摘要", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "grok-model-"));
  vi.stubEnv("GROK_HOME", home);
  try {
    const cwd = "sample (demo)";
    const a = createGrokModelSession("grok --yolo", cwd, false)!;
    const b = createGrokModelSession("grok --model demo --effort low", cwd, false)!;
    const id = a.command.split(" --session-id ")[1];
    expect(a.id).toBe(id);
    expect(b.id).not.toBe(id);
    const dir = path.join(home, "sessions", "sample%20%28demo%29", id);
    await mkdir(dir, { recursive: true });
    const row = { info: { id }, current_model_id: "demo", reasoning_effort: "high", updated_at: new Date().toISOString() };
    const file = path.join(dir, "summary.json");
    await writeFile(file, "\uFEFF" + JSON.stringify(row));
    expect(await a.read()).toMatchObject({ model: "demo", effort: "high", provider: "grok" });
    expect(await b.read()).toBeUndefined();
    const resume = "& 'grok' '--resume' '" + id + "'";
    const restored = createGrokModelSession(resume, cwd, false)!;
    expect(restored.command).toBe(resume);
    expect(restored.id).toBe(id);
    expect(await restored.read()).toEqual(await a.read());
    await writeFile(file, JSON.stringify({ ...row, info: { id: "other" } }));
    expect(await a.read()).toBeUndefined();
    for (const command of ["grok --continue", "grok --resume ../other", "grok --custom"])
      expect(createGrokModelSession(command, cwd, false)).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});
