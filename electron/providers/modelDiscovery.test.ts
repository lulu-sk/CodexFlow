import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { clearModelCatalogs, listModels } from "./modelDiscovery";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async importOriginal => ({ ...await importOriginal<typeof import("node:child_process")>(), spawn }));

it.runIf(process.platform === "win32").each(["claude", "codex", "gemini", "grok", "antigravity"] as const)(
  "%s 经过真实批处理后仍收到完整模型查询参数", async providerId => {
    const { spawn: run } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    spawn.mockImplementation(run);
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "model query "));
    const bin = path.join(cwd, "npm bin");
    const dir = path.join(cwd, "demo & test");
    const catalog = path.join(dir, "session models.json");
    const cases = {
      claude: { args: ["-p", "--settings", '{"disableAllHooks":true}', "--input-format", "stream-json", "--output-format", "stream-json",
        "--verbose", "--no-session-persistence", "--strict-mcp-config", "--tools", ""],
        output: { type: "control_response", response: { request_id: "models", response: { models: [{ value: "demo" }] } } } },
      codex: { args: ["-c", `model_catalog_json='${catalog}'`, "app-server", "--stdio"], output: { id: 2, result: { data: [{ model: "demo" }] } } },
      gemini: { args: ["models", "list", "--output-format", "json"], output: [{ id: "demo" }] },
      grok: { args: ["agent", "stdio"], output: { id: 1, result: { _meta: { modelState: { availableModels: [{ modelId: "demo" }] } } } } },
      antigravity: { args: ["--gemini_dir", dir, "--settings", '{"modelProvider":"gemini"}', "models"], output: "demo\tDemo" },
    };
    const { args, output } = cases[providerId];
    const SystemRoot = process.env.SystemRoot!;
    const env = { Path: bin, SystemRoot, GROK_HOME: cwd, NODE_DIR: path.dirname(process.execPath),
      RESPONSE: typeof output === "string" ? output : JSON.stringify(output) };
    const runtime = { cwd, env, providerId, terminal: "pwsh", projectId: "test", codexCatalog: providerId === "codex" ? catalog : undefined,
      agy: providerId === "antigravity" ? { dir, customKey: true } : undefined };
    try {
      // 由接收进程记录最终参数，避免只检查 cmd.exe 的输入字符串。
      const file = providerId === "antigravity" ? "agy" : providerId;
      await fs.mkdir(bin);
      await fs.writeFile(path.join(cwd, "node.cmd"), "@exit /b 1\r\n");
      await fs.writeFile(path.join(bin, file + ".cmd"), '@set "PATH=%NODE_DIR%"\r\n@node probe.cjs %*\r\n');
      await fs.writeFile(path.join(cwd, "probe.cjs"), `
        if (process.argv[2] === "--version") console.log("1.0.0");
        else {
          require("node:fs").writeFileSync("args.json", JSON.stringify(process.argv.slice(2)));
          console.log(process.env.RESPONSE);
        }`);
      expect(await listModels(runtime)).toMatchObject({ ok: true, catalog: { models: [{ id: "demo" }], version: "1.0.0" } });
      expect(JSON.parse(await fs.readFile(path.join(cwd, "args.json"), "utf8"))).toEqual(args);
    } finally {
      spawn.mockReset();
      clearModelCatalogs();
      await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);

it.each(process.platform === "win32" ? ["exe", "cmd"] : ["exe"])("Agy %s 自定义密钥隔离全局网关与模型缓存，不传真实密钥", async ext => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "agy-models-"));
  const agyKeyDir = path.join(cwd, "demo & test");
  spawn.mockClear();
  const runtime = { cwd, env: { Path: cwd, HOME: cwd, USERPROFILE: cwd, GEMINI_API_KEY: "test-only", AGY_LLM_GATEWAY_URL: "test" },
    providerId: "antigravity" as const, terminal: "pwsh", projectId: "test", agy: { dir: agyKeyDir, customKey: true } };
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
    const args = ext === "cmd" ? ["/d", "/v:off", "/s", "/c", '""' + file + '" --gemini_dir "%CODEXFLOW_AGY_DIR%" --settings "{\\"modelProvider\\":\\"gemini\\"}" models"']
      : ["--gemini_dir", agyKeyDir, "--settings", '{"modelProvider":"gemini"}', "models"];
    expect(spawn).toHaveBeenCalledWith(ext === "cmd" ? path.join(process.env.SystemRoot!, "System32", "cmd.exe") : expect.any(String), args,
      expect.objectContaining({ cwd, env: expect.objectContaining({ HOME: cwd, USERPROFILE: cwd, GEMINI_API_KEY: "catalog-only", CODEXFLOW_AGY_DIR: agyKeyDir }) }));
    expect(spawn.mock.calls.every(([, , opts]) => !opts.env.AGY_LLM_GATEWAY_URL)).toBe(true);
    await listModels(runtime);
    expect(spawn).toHaveBeenCalledTimes(2);
    await listModels({ ...runtime, agy: undefined });
    expect(spawn).toHaveBeenCalledTimes(4);
    expect(spawn.mock.calls[2][2].env.AGY_LLM_GATEWAY_URL).toBe("test");
    await listModels({ ...runtime, agy: undefined, env: { ...runtime.env, AGY_LLM_GATEWAY_URL: "changed" } });
    expect(spawn).toHaveBeenCalledTimes(6);
    await listModels({ ...runtime, agy: { dir: agyKeyDir, customKey: false } });
    expect(spawn).toHaveBeenCalledTimes(8);
    expect(spawn.mock.calls[6][1].join(" ")).toContain("--gemini_dir");
    expect(spawn.mock.calls[6][1].join(" ")).not.toContain("--settings");
    expect(spawn.mock.calls[6][2].env.AGY_LLM_GATEWAY_URL).toBe("test");
  } finally {
    clearModelCatalogs();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

it.each(["early", "late", "unsupported", "silent"])("Codex 同一后台进程并行核对速度开关，分页和缓存不丢失 %s", async timing => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "model-discovery-"));
  const runtime = { cwd, env: { Path: cwd }, providerId: "codex" as const, terminal: "pwsh", projectId: "test" };
  const requests: string[] = [];
  spawn.mockClear();
  spawn.mockImplementation((_: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: 0,
    });
    child.stdin.on("data", chunk => requests.push(JSON.parse(chunk.toString()).method));
    setImmediate(() => {
      if (!args.includes("app-server")) return child.emit("close", 0);
      const settings = { id: 3, result: { data: [{ name: "fast_mode", enabled: false }] } };
      const serviceTiers = [{ id: "priority" }, { id: "ultrafast" }];
      const messages: object[] = [{ id: 1, result: {} }];
      if (timing === "early") messages.push(settings);
      if (timing === "unsupported") messages.push({ id: 3, error: { code: -32601 } });
      messages.push({ id: 2, result: { data: [{ model: "one", serviceTiers }], nextCursor: "next" } },
        { id: 2, result: { data: [{ model: "two", serviceTiers }] } });
      if (timing === "late") messages.push(settings);
      for (const message of messages) child.stdout.write(JSON.stringify(message) + "\n");
    });
    return child;
  });
  try {
    await fs.writeFile(path.join(cwd, "codex.exe"), "");
    const [first, second] = await Promise.all([listModels(runtime), listModels(runtime)]);
    const speeds = timing === "late" || timing === "early" ? ["ultrafast"] : ["fast", "ultrafast"];
    expect(first).toMatchObject({ ok: true, catalog: { models: [{ id: "one", speeds }, { id: "two", speeds }] } });
    expect(second).toEqual(first);
    expect(await listModels(runtime)).toEqual(first);
    expect(requests).toEqual(["initialize", "initialized", "experimentalFeature/list", "model/list", "model/list"]);
    expect(spawn).toHaveBeenCalledTimes(2);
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
    spawn.mockClear();
    for (const invalid of ['bad"name', "bad'name", "%TEMP%", "line\nbreak"])
      expect(await listModels({ ...runtime, codexCatalog: invalid })).toEqual({ ok: false, error: "unsupported" });
    expect(spawn.mock.calls.every(([, args]) => args.includes("--version"))).toBe(true);
  } finally {
    clearModelCatalogs();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
