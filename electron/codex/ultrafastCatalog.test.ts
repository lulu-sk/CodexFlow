// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { app } from "electron";
import { describe, expect, it, vi } from "vitest";
import { buildUltrafastCatalog, clearCodexUltrafastCatalogCache, getCodexLaunchCatalog, getUltrafastCatalogSource, injectCodexCatalogArg, prepareCodexUltrafastStartupCommand, readUltrafastCliVersion, refreshDueUltrafastCatalogs, warmCodexUltrafastCatalog } from "./ultrafastCatalog";

const child = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => {
  const { promisify } = await import("node:util");
  return {
    ...await importOriginal<typeof import("node:child_process")>(),
    spawn: child.spawn,
    execFile: Object.assign(vi.fn(), { [promisify.custom]: child.execFile }),
  };
});

const FAST = { id: "priority", name: "Fast", description: "fast" };

/**
 * 构造最小模型清单 JSON。
 *
 * @param models 模型列表
 */
function catalog(models: unknown[]): string {
  return JSON.stringify({ models });
}

describe("Ultrafast 补丁清单", () => {
  it("实际清单等于内置清单时，只给支持的模型补 ultrafast", () => {
    const raw = catalog([
      { slug: "gpt-6.2-sol", service_tiers: [FAST], default_service_tier: "priority" },
      { slug: "gpt-6.2-astra", service_tiers: [FAST] },
      { slug: "gpt-5.5", service_tiers: [FAST] },
    ]);
    const models = JSON.parse(buildUltrafastCatalog(raw, raw)!).models;
    expect(models[0].default_service_tier).toBe("priority");
    expect(models.map((m: any) => m.service_tiers.map((t: any) => t.id))).toEqual([
      ["priority", "ultrafast"],
      ["priority", "ultrafast"],
      ["priority"],
    ]);
  });

  it("保留服务端下发的模型、已有档位和默认值，只补缺少的 ultrafast", () => {
    const bundled = catalog([{ slug: "gpt-6.2-sol", service_tiers: [FAST] }]);
    const sol = { slug: "gpt-6.2-sol", display_name: "Gateway Sol", service_tiers: [FAST], default_service_tier: "priority" };
    const astra = { slug: "gpt-6.2-astra", service_tiers: [{ id: "ultrafast", name: "Gateway Ultra" }] };
    const other = { slug: "provider-model", service_tiers: [] };
    const remote = catalog([sol, astra, other]);
    expect(buildUltrafastCatalog(remote, bundled)).toBeNull();
    expect(JSON.parse(buildUltrafastCatalog(remote)!)).toEqual({
      models: [{ ...sol, service_tiers: [FAST, expect.objectContaining({ id: "ultrafast" })] }, astra, other],
    });
    expect(buildUltrafastCatalog(catalog([astra, other]))).toBeNull();
    expect(buildUltrafastCatalog("not json")).toBeNull();
  });

  it("清单的 JSON 字段顺序变化时仍然能补档位", () => {
    const effective = catalog([{ slug: "gpt-6.2-sol", service_tiers: [] }]);
    const bundled = catalog([{ service_tiers: [], slug: "gpt-6.2-sol" }]);
    expect(buildUltrafastCatalog(effective, bundled)).toContain('"id":"ultrafast"');
  });
});

describe("是否接管模型清单", () => {
  const provider = { requires_openai_auth: false, env_key: "EXAMPLE_API_KEY" };
  const config = {
    model_provider: "relay",
    model_providers: { relay: provider },
  };
  /** 使用仍只读取内置清单的版本测试现有条件。 */
  const getSource = (value: Parameters<typeof getUltrafastCatalogSource>[0]) => getUltrafastCatalogSource(value, "0.172.1");

  it.each([true, false])("第三方服务未设置远端清单时可用，远端模型发现开关为 %s", (discovery) => {
    const effectiveConfig = { ...config, features: { api_key_model_discovery: discovery, ultrafast_mode: true } };
    expect(getSource(effectiveConfig)).toBe("bundled");
  });

  it("保留 CLI 对 Ultrafast 的显式禁用", () => {
    expect(getSource(config)).toBe("bundled");
    expect(getSource({ ...config, features: { ultrafast_mode: false } })).toBeUndefined();
  });

  it("保留官方和自定义本地清单，识别显式配置的服务端清单", () => {
    expect(getSource({ ...config, model_provider: "openai", model_providers: { openai: provider } })).toBeUndefined();
    expect(getSource({ ...config, model_catalog_json: "models.json" })).toBeUndefined();
    expect(getSource({ ...config, profile: "custom" })).toBeUndefined();
    expect(getSource({ ...config, model_providers: { relay: { ...provider, requires_openai_auth: true } } })).toBeUndefined();
    expect(getSource({ ...config, model_providers: { relay: { ...provider, model_catalog_url: "https://example.com/v1/models" } } })).toBe("remote");
    expect(getSource({ ...config, model_providers: { relay: { ...provider, name: "OpenAI" } } })).toBeUndefined();
    expect(getSource({ ...config, model_providers: { relay: { ...provider, name: "OpenAI", base_url: "https://example.com/v1" } } })).toBe("bundled");
    expect(getSource({ ...config, model_providers: { relay: { ...provider, base_url: "https://api.openai.com/v1" } } })).toBeUndefined();
    expect(getSource({ ...config, model_catalog_url: "https://chatgpt.com/models" })).toBeUndefined();
    expect(getSource({ ...config, model_providers: { relay: { ...provider, model_catalog_url: "https://api.openai.com/models" } } })).toBeUndefined();
  });

  it.each([
    ["0.172.2", "https://example.com/v1", "bundled"],
    ["0.173.0", "HTTPS://example.com/v1", "bundled"],
    ["0.174.0-alpha.5", "https://example.com/v1", "bundled"],
    ["0.174.0-alpha.6", "https://example.com/v1", "remote"],
    ["0.174.0", "https://example.com/v1", "remote"],
    ["0.174.0-alpha.9", "https://example.com/v1?", "bundled"],
    ["1.0.0", "https://example.com/v1?deployment=one", "bundled"],
    ["1.0.0", "http://127.0.0.1:4000/v1", "bundled"],
    ["unknown", "http://127.0.0.1:4000/v1", undefined],
    ["0.174.0", "invalid", undefined],
  ])("版本 %s 与地址 %s", (version, base_url, expected) => {
    const parsed = readUltrafastCliVersion(`CodexFlow/${version} (Test OS)`);
    expect(getUltrafastCatalogSource({ ...config, model_providers: { relay: { ...provider, base_url } } }, parsed)).toBe(expected);
  });
});

describe("启动命令注入清单参数", () => {
  const arg = `-c "model_catalog_json='/data/c.json'"`;
  it.each([
    ["codex", `codex ${arg}`],
    ["codex --yolo", `codex ${arg} --yolo`],
    ["codex resume 12345678-1234-1234-1234-123456789abc", `codex ${arg} resume 12345678-1234-1234-1234-123456789abc`],
    ["RUST_LOG=codex_tui=trace codex", `RUST_LOG=codex_tui=trace codex ${arg}`],
    ["$env:RUST_LOG='codex_tui=trace'; codex", `$env:RUST_LOG='codex_tui=trace'; codex ${arg}`],
    ['set "RUST_LOG=codex_tui=trace" && codex', `set "RUST_LOG=codex_tui=trace" && codex ${arg}`],
    ["& 'C:/Program Files/Codex/codex.exe' --yolo", `& 'C:/Program Files/Codex/codex.exe' ${arg} --yolo`],
    ["& 'codex' '--yolo' 'resume' '12345678-1234-1234-1234-123456789abc'", `& 'codex' ${arg} '--yolo' 'resume' '12345678-1234-1234-1234-123456789abc'`],
  ])("%s", (command, expected) => {
    expect(injectCodexCatalogArg(command, "/data/c.json")).toBe(expected);
  });

  it("用户已指定清单或路径含特殊字符时原样返回", () => {
    expect(injectCodexCatalogArg("codex -c model_catalog_json=x", "/data/c.json")).toBe("codex -c model_catalog_json=x");
    expect(injectCodexCatalogArg("codex --model example -c model_reasoning_effort=high", "/data/c.json"))
      .toContain("model_catalog_json=");
    expect(injectCodexCatalogArg("codex", "/data/it's.json")).toBe("codex");
    expect(injectCodexCatalogArg("npx @openai/codex", "/data/c.json")).toBe("npx @openai/codex");
  });

  it.each([
    'codex "explain; codex --yolo"',
    'codex --profile official',
    'CODEX_HOME=/home/other/.codex codex',
    'codex resume 12345678-1234-1234-1234-123456789abc || codex -c experimental_resume="/x"',
    'cd /work/codex && codex',
  ])("无法确认配置来源时保留命令 %s", (command) => {
    expect(injectCodexCatalogArg(command, "/data/c.json")).toBe(command);
  });
});

it.runIf(process.platform === "win32")("WSL 协作变量及转发标记不影响预热，其他环境差异仍隔离", () => {
  const runtime = { cwd: "/work", terminal: "wsl" as const, startupCmd: "codex" };
  const env = { CODEX_HOME: "/config", WSLENV: "CODEX_HOME/p" };
  try {
    const warming = warmCodexUltrafastCatalog({ ...runtime, env });
    const session = { ...env, CFCTL: "client", CF_LINK: "session", WSLENV: "CODEX_HOME/p:CFCTL/p:CF_LINK" };
    expect(warmCodexUltrafastCatalog({ ...runtime, env: session })).toBe(warming);
    expect(warmCodexUltrafastCatalog({ ...runtime, env: { ...env, CODEX_HOME: "/other" } })).not.toBe(warming);
    expect(warmCodexUltrafastCatalog({ ...runtime, env: { ...env, WSLENV: "CODEX_HOME/p:CF_PROXY" } })).not.toBe(warming);
  } finally {
    clearCodexUltrafastCatalogCache();
  }
});

it("同时预热八个工作区时，发起项目、目标和工作区不会互相挤掉", () => {
  const batch = Array.from({ length: 10 }, (_, i) => ({ cwd: path.join(os.tmpdir(), "project-" + i), terminal: "cmd" as const, startupCmd: "codex" }));
  try {
    const pending = batch.map(warmCodexUltrafastCatalog);
    batch.forEach((runtime, i) => expect(warmCodexUltrafastCatalog(runtime)).toBe(pending[i]));
  } finally {
    clearCodexUltrafastCatalogCache();
  }
});

it("首个和后续终端直接使用预热清单，未就绪或失效时立即启动", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ultrafast-catalog-"));
  const configFile = path.join(root, "config.toml");
  const authFile = path.join(root, "auth.json");
  const exe = path.join(root, "bin", "codex.exe");
  const runtime = { cwd: root, terminal: process.platform === "win32" ? "windows" as const : "cmd" as const, startupCmd: "codex --yolo", env: { CODEX_HOME: root } };
  const first = { ...runtime, env: { ...runtime.env, CFCTL: "client", CF_LINK: "first" } };
  const second = { ...runtime, env: { ...first.env, CF_LINK: "second", CF_DRAFT_PIPE: "pipe", CF_DRAFT_MANUAL: "editor", EDITOR: "helper", VISUAL: "helper" } };
  const appPath = vi.spyOn(app, "getPath").mockReturnValue(root);
  let finishConfigRead!: () => void;
  const configRead = new Promise<void>(resolve => { finishConfigRead = resolve; });
  let cliVersion = "0.173.0";
  let cliInstalled = true;
  let remoteModels: string | undefined;
  let remoteReads = 0;
  let readFailure = false;
  let modelGate: Promise<void> | undefined;
  let configWritesDuringProbe: { file: string; remaining: number } | undefined;
  const config = {
    model_provider: "relay",
    model_providers: { relay: { requires_openai_auth: false, env_key: "EXAMPLE_API_KEY", base_url: "https://example.test/v1" } },
    service_tier: "priority",
  };
  const relayConfig = 'model_provider = "relay"\n';

  child.spawn.mockImplementation(() => {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn() });
    void configRead.then(() => {
      proc.stdout.write(JSON.stringify({ id: 1, result: { userAgent: `CodexFlow/${cliVersion} (Test OS)` } }) + "\n");
      proc.stdout.write(JSON.stringify({
        id: 2, result: { config, layers: [{ name: { type: "user", file: configFile }, version: "same" }] },
      }) + "\n");
    });
    return proc;
  });
  child.execFile.mockImplementation(async (_file, args: string[]) => {
    if (!cliInstalled) throw new Error("Codex 命令不存在");
    const encoded = args.indexOf("-EncodedCommand");
    const command = encoded >= 0 ? Buffer.from(args[encoded + 1], "base64").toString("utf16le") : args.join(" ");
    const exportingModels = command.includes("debug models");
    if (exportingModels && !command.includes("--bundled")) {
      remoteReads++;
      await modelGate;
      if (readFailure) throw new Error("服务端清单探测超时");
    }
    if (exportingModels && !command.includes("--bundled") && configWritesDuringProbe?.remaining) {
      configWritesDuringProbe.remaining--;
      await fs.appendFile(configWritesDuringProbe.file, "# 模拟保存界面配置\n", "utf8");
    }
    const stdout = exportingModels
      ? (!command.includes("--bundled") && remoteModels) || catalog([{ slug: "gpt-6.2-sol", service_tiers: [FAST] }])
      : exe;
    return { stdout };
  });

  try {
    await fs.writeFile(configFile, relayConfig, "utf8");
    await fs.mkdir(path.dirname(exe));
    await fs.writeFile(exe, "", "utf8");
    const warming = warmCodexUltrafastCatalog(runtime);
    const duringWarmup = prepareCodexUltrafastStartupCommand(runtime);
    expect(duringWarmup()).toBe(runtime.startupCmd);
    expect(child.spawn).not.toHaveBeenCalled();
    expect(warmCodexUltrafastCatalog(runtime)).toBe(warming);
    finishConfigRead();
    expect(await warming).toBe(true);
    if (process.platform === "win32") {
      const [, args] = child.spawn.mock.calls[0];
      expect(Buffer.from(args.at(-1), "base64").toString("utf16le"))
        .toContain("Start-Process -FilePath $codex -ArgumentList 'app-server --stdio' -NoNewWindow");
    }
    expect(duringWarmup()).toContain("model_catalog_json=");
    const speedy = { ...runtime, startupCmd: "codex --yolo -c model_reasoning_effort=high -c service_tier=ultrafast" };
    const launchCatalog = await getCodexLaunchCatalog(speedy);
    expect(launchCatalog).toBeTruthy();
    expect(prepareCodexUltrafastStartupCommand(speedy)()).toContain(launchCatalog!);
    expect(injectCodexCatalogArg("codex -c service_tier=fast;exit", "/data/c.json")).toBe("codex -c service_tier=fast;exit");
    let count = child.spawn.mock.calls.length;
    const lookups = child.execFile.mock.calls.length;
    expect(prepareCodexUltrafastStartupCommand(first)()).toBe(duringWarmup());
    expect(prepareCodexUltrafastStartupCommand(second)()).toBe(duringWarmup());

    const primary = "codex --yolo resume 12345678-1234-1234-1234-123456789abc";
    const fallback = runtime.terminal === "windows"
      ? '; if ($LASTEXITCODE -ne 0) { codex --yolo -c experimental_resume="/example/session.jsonl" }'
      : ' || codex --yolo -c experimental_resume="/example/session.jsonl"';
    const resume = { ...runtime, startupCmd: primary + fallback };
    const resumed = prepareCodexUltrafastStartupCommand(resume, primary)();
    expect(resumed).toContain("model_catalog_json=");
    expect(resumed.endsWith(primary.slice("codex".length) + fallback)).toBe(true);
    expect(prepareCodexUltrafastStartupCommand(resume, "codex")()).toBe(resume.startupCmd);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(child.spawn).toHaveBeenCalledTimes(count);
    expect(child.execFile).toHaveBeenCalledTimes(lookups);
    await vi.waitFor(async () => expect(await fs.readdir(path.join(root, "codex-ultrafast-catalog"))).toContainEqual(expect.stringMatching(/^v2-.*\.json$/)));

    const worktree = { ...runtime, cwd: await fs.mkdtemp(path.join(root, "worktree-")) };
    const worktreeConfig = path.join(worktree.cwd, ".codex", "config.toml");
    await fs.mkdir(path.dirname(worktreeConfig));
    await fs.writeFile(worktreeConfig, "# 项目配置\n", "utf8");
    configWritesDuringProbe = { file: worktreeConfig, remaining: 2 };
    const worktreeWarmup = warmCodexUltrafastCatalog(worktree);
    const prompt = ' -- "--profile official & explain this"';
    const withPrompt = { ...worktree, startupCmd: worktree.startupCmd + prompt };
    const selectWorktree = prepareCodexUltrafastStartupCommand(withPrompt, worktree.startupCmd);
    expect(selectWorktree()).toBe(withPrompt.startupCmd);
    expect(await worktreeWarmup).toBe(true);
    expect(child.spawn).toHaveBeenCalledTimes(count + 6);
    count = child.spawn.mock.calls.length;
    expect(selectWorktree()).toContain("model_catalog_json=");
    expect(selectWorktree().endsWith(prompt)).toBe(true);
    expect(prepareCodexUltrafastStartupCommand(withPrompt)()).toBe(withPrompt.startupCmd);
    expect(prepareCodexUltrafastStartupCommand(worktree)()).toContain("model_catalog_json=");
    expect(child.spawn).toHaveBeenCalledTimes(count);

    clearCodexUltrafastCatalogCache();
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
    const selectReused = prepareCodexUltrafastStartupCommand(runtime);
    expect(selectReused()).toContain("model_catalog_json=");
    expect(child.spawn).toHaveBeenCalledTimes(count);

    const reusedLookups = child.execFile.mock.calls.length;
    config.service_tier = "ultrafast";
    const benignEdit = relayConfig + [
      'service_tier = "ultrafast"',
      '[[skills.config]]',
      'path = "example-skill"',
      'enabled = true',
      '[mcp_servers.example]',
      'command = "example"',
    ].join("\n");
    await fs.writeFile(configFile, benignEdit, "utf8");
    expect(selectReused()).toContain("model_catalog_json=");
    expect(prepareCodexUltrafastStartupCommand(runtime)()).toContain("model_catalog_json=");
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
    expect(child.spawn).toHaveBeenCalledTimes(count);
    expect(child.execFile).toHaveBeenCalledTimes(reusedLookups);

    await fs.writeFile(configFile, "model_provider = [", "utf8");
    expect(prepareCodexUltrafastStartupCommand(runtime)()).toBe(runtime.startupCmd);
    await fs.writeFile(configFile, benignEdit, "utf8");
    expect(prepareCodexUltrafastStartupCommand(runtime)()).toContain("model_catalog_json=");
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
    expect(child.spawn).toHaveBeenCalledTimes(count);

    const savingConfig = path.join(root, "config.toml.saving");
    await fs.rename(configFile, savingConfig);
    expect(prepareCodexUltrafastStartupCommand(runtime)()).toBe(runtime.startupCmd);
    await fs.rename(savingConfig, configFile);
    expect(prepareCodexUltrafastStartupCommand(runtime)()).toContain("model_catalog_json=");
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
    expect(child.spawn).toHaveBeenCalledTimes(count);

    config.model_provider = "openai";
    await fs.writeFile(configFile, benignEdit.replace('"relay"', '"openai"'), "utf8");
    expect(prepareCodexUltrafastStartupCommand(runtime)()).toBe(runtime.startupCmd);
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(false);
    expect(prepareCodexUltrafastStartupCommand(runtime)()).toBe(runtime.startupCmd);

    clearCodexUltrafastCatalogCache();
    config.model_provider = "relay";
    await fs.writeFile(configFile, benignEdit, "utf8");
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);

    cliVersion = "0.174.0";
    const originalModel = { slug: "gpt-6.2-sol", service_tiers: [FAST] };
    const gatewayModel = { slug: "provider-model", display_name: "Provider Model" };
    remoteModels = catalog([originalModel, gatewayModel]);
    await fs.writeFile(exe, "new executable", "utf8");
    const onCatalog = vi.fn();
    let selectAfterUpgrade = prepareCodexUltrafastStartupCommand(runtime, undefined, onCatalog);
    expect(selectAfterUpgrade()).toBe(runtime.startupCmd);
    expect(onCatalog).not.toHaveBeenCalled();
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
    const patchedPath = /model_catalog_json='([^']+)'/.exec(selectAfterUpgrade())?.[1];
    expect(patchedPath).toBeTruthy();
    expect(onCatalog).toHaveBeenCalledWith(patchedPath);
    expect(JSON.parse(await fs.readFile(patchedPath!, "utf8")).models).toEqual([
      { ...originalModel, service_tiers: [FAST, expect.objectContaining({ id: "ultrafast" })] },
      gatewayModel,
    ]);

    const interval = 5 * 60_000 + 1;
    let now = Date.now() + interval * 10;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      clearCodexUltrafastCatalogCache();
      const readsBeforeRefresh = remoteReads;
      let finishModels!: () => void;
      modelGate = new Promise(resolve => { finishModels = resolve; });
      remoteModels = undefined;
      expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
      // 过期的磁盘副本在打开终端之前就开始刷新，慢请求不能阻塞后续启动。
      await vi.waitFor(() => expect(remoteReads).toBe(readsBeforeRefresh + 1));
      onCatalog.mockClear();
      selectAfterUpgrade = prepareCodexUltrafastStartupCommand(runtime, undefined, onCatalog);
      expect(selectAfterUpgrade()).toContain(patchedPath);
      const refresh = warmCodexUltrafastCatalog(runtime);
      for (const session of [first, second]) {
        expect(warmCodexUltrafastCatalog(session)).toBe(refresh);
        expect(prepareCodexUltrafastStartupCommand(session)()).toContain(patchedPath);
      }
      expect(onCatalog).toHaveBeenCalledWith(patchedPath);
      const requested = { ...runtime, startupCmd: "codex --model gpt-6.3-astra" };
      onCatalog.mockClear();
      expect(prepareCodexUltrafastStartupCommand(requested, undefined, onCatalog)()).toBe(requested.startupCmd);
      expect(onCatalog).not.toHaveBeenCalled();
      finishModels();
      modelGate = undefined;
      expect(await refresh).toBe(true);
      expect(selectAfterUpgrade()).toContain(patchedPath);
      expect(remoteReads).toBe(readsBeforeRefresh + 1);

      now += interval;
      remoteModels = catalog([]);
      expect(selectAfterUpgrade()).toContain(patchedPath);
      expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
      expect(selectAfterUpgrade()).toContain(patchedPath);

      now += interval;
      readFailure = true;
      expect(selectAfterUpgrade()).toContain(patchedPath);
      expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
      const readsAfterFailure = remoteReads;
      expect(selectAfterUpgrade()).toContain(patchedPath);
      expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
      expect(remoteReads).toBe(readsAfterFailure);
      readFailure = false;

      now += interval;
      remoteModels = catalog([originalModel, { ...gatewayModel, display_name: "New description" }]);
      expect(selectAfterUpgrade()).toContain(patchedPath);
      expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
      const newPath = /model_catalog_json='([^']+)'/.exec(selectAfterUpgrade())?.[1];
      expect(newPath).toBeTruthy();
      expect(newPath).not.toBe(patchedPath);
      expect(onCatalog).toHaveBeenLastCalledWith(newPath);
      expect(JSON.parse(await fs.readFile(newPath!, "utf8")).models[1].display_name).toBe("New description");

      now += interval;
      remoteModels = catalog([{ ...originalModel, service_tiers: [FAST, { id: "ultrafast" }] }, gatewayModel]);
      expect(selectAfterUpgrade()).toContain(newPath);
      expect(await warmCodexUltrafastCatalog(runtime)).toBe(false);
      expect(prepareCodexUltrafastStartupCommand(runtime)()).toBe(runtime.startupCmd);

      // 显式指定新型号时绕开旧副本，刷新后的副本只给服务商现有型号补档。
      now += interval;
      remoteModels = catalog([originalModel, gatewayModel]);
      expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
      now += interval;
      const astra = { slug: "gpt-6.3-astra", default_service_tier: "priority", service_tiers: [FAST] };
      remoteModels = catalog([astra]);
      const beforeFocus = remoteReads;
      refreshDueUltrafastCatalogs();
      refreshDueUltrafastCatalogs();
      await vi.waitFor(() => expect(remoteReads).toBe(beforeFocus + 1));
      expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
      expect(remoteReads).toBe(beforeFocus + 1);
      onCatalog.mockClear();
      const removed = { ...runtime, startupCmd: "& 'codex' '-m' 'gpt-6.2-sol'" };
      expect(prepareCodexUltrafastStartupCommand(removed, undefined, onCatalog)()).toBe(removed.startupCmd);
      expect(onCatalog).not.toHaveBeenCalled();
      expect(prepareCodexUltrafastStartupCommand(requested, undefined, onCatalog)()).toContain("model_catalog_json=");
      const astraPath = onCatalog.mock.calls[0][0];
      expect(prepareCodexUltrafastStartupCommand(runtime)()).toContain(astraPath);
      expect(JSON.parse(await fs.readFile(astraPath, "utf8"))).toEqual({
        models: [{ ...astra, service_tiers: [FAST, expect.objectContaining({ id: "ultrafast" })] }],
      });
    } finally {
      clock.mockRestore();
    }

    clearCodexUltrafastCatalogCache();
    remoteModels = catalog([originalModel, gatewayModel]);
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);
    await fs.writeFile(authFile, '{"account":"different"}', "utf8");
    expect(prepareCodexUltrafastStartupCommand(runtime)()).toBe(runtime.startupCmd);
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(true);

    clearCodexUltrafastCatalogCache();
    cliInstalled = false;
    const probes = child.spawn.mock.calls.length;
    const selectWithoutCli = prepareCodexUltrafastStartupCommand(runtime);
    expect(selectWithoutCli()).toBe(runtime.startupCmd);
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(false);
    const lookupsWithoutCli = child.execFile.mock.calls.length;
    refreshDueUltrafastCatalogs();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(child.execFile).toHaveBeenCalledTimes(lookupsWithoutCli);
    expect(child.spawn).toHaveBeenCalledTimes(probes);
  } finally {
    clearCodexUltrafastCatalogCache();
    appPath.mockRestore();
    await fs.rm(root, { recursive: true, force: true });
  }
});
