import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { clearModelCatalogs, listModels } from "./modelDiscovery";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async importOriginal => ({ ...await importOriginal<typeof import("node:child_process")>(), spawn }));

it.each(process.platform === "win32" ? ["exe", "cmd"] : ["exe"])("Agy %s 带密钥配置沿用实际登录环境，按全局参数查目录，不传实际密钥", async ext => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "agy-models-"));
  const runtime = { cwd, env: { Path: cwd, HOME: cwd, USERPROFILE: cwd, GEMINI_API_KEY: "test-only" },
    providerId: "antigravity" as const, terminal: "pwsh", projectId: "test", profile: "demo" };
  spawn.mockImplementation((_: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: 0,
    });
    setImmediate(() => {
      if (/models"?$/.test(args.at(-1)!)) child.stdout.write("fixed\tDemo (Medium)\n");
      child.emit("close", 0);
    });
    return child;
  });
  try {
    const file = path.join(cwd, "agy." + ext);
    await fs.writeFile(file, "");
    expect(await listModels(runtime)).toMatchObject({ ok: true, catalog: { models: [{ id: "fixed", name: "Demo (Medium)", efforts: [] }] } });
    const args = ext === "cmd" ? ["/d", "/v:off", "/s", "/c", '""' + file + '" --settings "{\\"modelProvider\\":\\"gemini\\"}" models"']
      : ["--settings", '{"modelProvider":"gemini"}', "models"];
    expect(spawn).toHaveBeenCalledWith(ext === "cmd" ? "cmd.exe" : expect.any(String), args,
      expect.objectContaining({ cwd, env: expect.objectContaining({ HOME: cwd, USERPROFILE: cwd, GEMINI_API_KEY: "catalog-only" }) }));
  } finally {
    clearModelCatalogs();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

it("同一项目的原生终端与兼容终端按各自清单查询，刷新失败不混用其他目录", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "model-discovery-"));
  const runtime = { cwd, env: { Path: cwd, CODEX_HOME: cwd }, providerId: "codex" as const, terminal: "pwsh", projectId: "test" };
  const codexCatalog = path.join(cwd, "session models.json");
  let failed = false;
  spawn.mockImplementation((_: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: 0,
    });
    setImmediate(() => {
      if (args.includes("app-server") && !failed) {
        const model = args.includes(`model_catalog_json='${codexCatalog}'`) ? "gpt-6.2-sol" : "gpt-6.3-astra";
        child.stdout.write(JSON.stringify({ id: 2, result: { data: [{ model }] } }) + "\n");
      }
      child.emit("close", 0);
    });
    return child;
  });
  try {
    await fs.writeFile(path.join(cwd, "codex.exe"), "");
    expect(await listModels(runtime)).toMatchObject({ ok: true, catalog: { models: [{ id: "gpt-6.3-astra" }] } });
    expect(await listModels({ ...runtime, codexCatalog })).toMatchObject({ ok: true, catalog: { models: [{ id: "gpt-6.2-sol" }] } });
    failed = true;
    expect(await listModels({ ...runtime, codexCatalog, refresh: true })).toMatchObject({
      ok: true, catalog: { stale: true, models: [{ id: "gpt-6.2-sol" }] },
    });
    expect(spawn.mock.calls.some(([, args]) => args.includes("--bundled"))).toBe(false);
  } finally {
    clearModelCatalogs();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
