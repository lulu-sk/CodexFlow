import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { clearModelCatalogs, listModels } from "./modelDiscovery";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async importOriginal => ({ ...await importOriginal<typeof import("node:child_process")>(), spawn }));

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
