// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { app } from "electron";
import { describe, expect, it, vi } from "vitest";
import { buildUltrafastCatalog, canPatchUltrafastCatalog, clearCodexUltrafastCatalogCache, injectCodexCatalogArg, prepareCodexUltrafastStartupCommand, readUltrafastCliVersion, warmCodexUltrafastCatalog } from "./ultrafastCatalog";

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

  it("服务端下发了不同清单、已含 ultrafast 或输出异常时不接管", () => {
    const bundled = catalog([{ slug: "gpt-6.2-sol", service_tiers: [FAST] }]);
    const remote = catalog([{ slug: "gpt-6.2-sol", service_tiers: [FAST] }, { slug: "gpt-7", service_tiers: [] }]);
    const native = catalog([{ slug: "gpt-6.2-sol", service_tiers: [FAST, { id: "ultrafast" }] }]);
    expect(buildUltrafastCatalog(remote, bundled)).toBeNull();
    expect(buildUltrafastCatalog(native, native)).toBeNull();
    expect(buildUltrafastCatalog("not json", bundled)).toBeNull();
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
  const canPatch = (value: Parameters<typeof canPatchUltrafastCatalog>[0]) => canPatchUltrafastCatalog(value, "0.172.1");

  it.each([true, false])("第三方服务未设置远端清单时可用，远端模型发现开关为 %s", (discovery) => {
    const effectiveConfig = { ...config, features: { api_key_model_discovery: discovery, ultrafast_mode: true } };
    expect(canPatch(effectiveConfig)).toBe(true);
  });

  it("保留 CLI 对 Ultrafast 的显式禁用", () => {
    expect(canPatch(config)).toBe(true);
    expect(canPatch({ ...config, features: { ultrafast_mode: false } })).toBe(false);
  });

  it("保留官方配置、已有清单和自定义远端清单，即使探测时恰好读到内置清单", () => {
    expect(canPatch({ ...config, model_provider: "openai", model_providers: { openai: provider } })).toBe(false);
    expect(canPatch({ ...config, model_catalog_json: "models.json" })).toBe(false);
    expect(canPatch({ ...config, profile: "custom" })).toBe(false);
    expect(canPatch({ ...config, model_providers: { relay: { ...provider, requires_openai_auth: true } } })).toBe(false);
    expect(canPatch({ ...config, model_providers: { relay: { ...provider, model_catalog_url: "https://example.com/v1/models" } } })).toBe(false);
    expect(canPatch({ ...config, model_providers: { relay: { ...provider, name: "OpenAI" } } })).toBe(false);
    expect(canPatch({ ...config, model_providers: { relay: { ...provider, name: "OpenAI", base_url: "https://example.com/v1" } } })).toBe(true);
    expect(canPatch({ ...config, model_providers: { relay: { ...provider, base_url: "https://api.openai.com/v1" } } })).toBe(false);
  });

  it.each([
    ["0.172.2", "https://example.com/v1", true],
    ["0.173.0", "HTTPS://example.com/v1", true],
    ["0.174.0-alpha.5", "https://example.com/v1", true],
    ["0.174.0-alpha.6", "https://example.com/v1", false],
    ["0.174.0", "https://example.com/v1", false],
    ["0.174.0-alpha.9", "https://example.com/v1?", true],
    ["1.0.0", "https://example.com/v1?deployment=one", true],
    ["1.0.0", "http://127.0.0.1:4000/v1", true],
    ["unknown", "http://127.0.0.1:4000/v1", false],
    ["0.174.0", "invalid", false],
  ])("版本 %s 与地址 %s", (version, base_url, expected) => {
    const parsed = readUltrafastCliVersion(`CodexFlow/${version} (Test OS)`);
    expect(canPatchUltrafastCatalog({ ...config, model_providers: { relay: { ...provider, base_url } } }, parsed)).toBe(expected);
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

it("首个和后续终端直接使用预热清单，未就绪或失效时立即启动", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ultrafast-catalog-"));
  const configFile = path.join(root, "config.toml");
  const exe = path.join(root, "bin", "codex.exe");
  const runtime = { cwd: root, terminal: "cmd" as const, startupCmd: "codex --yolo" };
  const appPath = vi.spyOn(app, "getPath").mockReturnValue(root);
  let finishConfigRead!: () => void;
  const configRead = new Promise<void>(resolve => { finishConfigRead = resolve; });
  let cliVersion = "0.173.0";
  let cliInstalled = true;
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
    const command = args.join(" ");
    const exportingModels = command.includes("debug models");
    if (exportingModels && !command.includes("--bundled") && configWritesDuringProbe?.remaining) {
      configWritesDuringProbe.remaining--;
      await fs.appendFile(configWritesDuringProbe.file, "# 模拟保存界面配置\n", "utf8");
    }
    const stdout = exportingModels
      ? catalog([{ slug: "gpt-6.2-sol", service_tiers: [FAST] }])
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
    expect(duringWarmup()).toContain("model_catalog_json=");
    let count = child.spawn.mock.calls.length;
    const lookups = child.execFile.mock.calls.length;
    expect(prepareCodexUltrafastStartupCommand(runtime)()).toContain("model_catalog_json=");
    expect(prepareCodexUltrafastStartupCommand(runtime)()).toContain("model_catalog_json=");

    const primary = "codex --yolo resume 12345678-1234-1234-1234-123456789abc";
    const fallback = ' || codex --yolo -c experimental_resume="/example/session.jsonl"';
    const resume = { ...runtime, startupCmd: primary + fallback };
    const resumed = prepareCodexUltrafastStartupCommand(resume, primary)();
    expect(resumed).toContain("model_catalog_json=");
    expect(resumed.endsWith(primary.slice("codex".length) + fallback)).toBe(true);
    expect(prepareCodexUltrafastStartupCommand(resume, "codex")()).toBe(resume.startupCmd);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(child.spawn).toHaveBeenCalledTimes(count);
    expect(child.execFile).toHaveBeenCalledTimes(lookups);
    await vi.waitFor(async () => expect(await fs.readdir(path.join(root, "codex-ultrafast-catalog"))).toContainEqual(expect.stringMatching(/^v1-.*\.json$/)));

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

    cliVersion = "0.174.0-alpha.9";
    await fs.writeFile(exe, "new executable", "utf8");
    const selectAfterUpgrade = prepareCodexUltrafastStartupCommand(runtime);
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(false);
    expect(selectAfterUpgrade()).toBe(runtime.startupCmd);

    clearCodexUltrafastCatalogCache();
    cliInstalled = false;
    const probes = child.spawn.mock.calls.length;
    const selectWithoutCli = prepareCodexUltrafastStartupCommand(runtime);
    expect(selectWithoutCli()).toBe(runtime.startupCmd);
    expect(await warmCodexUltrafastCatalog(runtime)).toBe(false);
    expect(child.spawn).toHaveBeenCalledTimes(probes);
  } finally {
    clearCodexUltrafastCatalogCache();
    appPath.mockRestore();
    await fs.rm(root, { recursive: true, force: true });
  }
});
