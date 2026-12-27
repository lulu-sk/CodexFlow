// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import os from "node:os";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __antigravityUsageTest, getAntigravityUsageSnapshotAsync, parseAntigravityUsageResponse } from "./usage";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));
vi.mock("node-pty", () => ({ spawn: vi.fn() }));
vi.mock("../windowsPathEnvironment", () => ({ refreshWindowsEnvironment: async () => ({}) }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("electron/antigravity/usage", () => {
  it("本机 HTTP 仅对进程号和监听端口匹配的 agy 发送校验头，旧版继续匿名读取", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "agy-usage-"));
    const daemon = path.join(root, ".gemini", "antigravity-cli", "daemon");
    const token = "fixture-csrf";
    const seen: unknown[] = [];
    let requireToken = false;
    let reflect = false;
    const server = http.createServer((req, res) => {
      const header = req.headers["x-codeium-csrf-token"];
      seen.push(header);
      if (requireToken && header !== token) return res.writeHead(401).end("missing CSRF token");
      if (reflect && req.url?.endsWith("RetrieveUserQuotaSummary"))
        return res.end(JSON.stringify({ groups: [{ buckets: [{ remainingFraction: 0.7 }] }] }));
      res.end(JSON.stringify({ userStatus: {
        userInfo: { email: "user@example.test" }, planStatus: { planInfo: { planName: reflect ? token : "Pro" } },
        cascadeModelConfigData: { clientModelConfigs: [{ label: "Gemini Pro", quotaInfo: { remainingFraction: 0.8 } }] },
      } }));
    });
    try {
      await fs.mkdir(daemon, { recursive: true });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("测试端口不可用");
      const { port } = address;
      const file = path.join(daemon, "cli_" + port + ".json");
      const record = { pid: process.pid, httpPort: port, httpsPort: 0, csrfToken: token };
      vi.spyOn(os, "platform").mockReturnValue("win32");
      vi.spyOn(os, "homedir").mockReturnValue(root);
      vi.stubEnv("AGY_PATH", "");
      vi.stubEnv("ANTIGRAVITY_CLI_PATH", "");
      vi.mocked(execFile).mockImplementation(((_file: string, args: string[], _opts: unknown, done: Function) => {
        const script = args.join(" ");
        if (script.includes("Get-CimInstance")) done(null, JSON.stringify({ ProcessId: process.pid, Name: "agy.exe", CommandLine: "agy" }));
        else if (script.includes("Get-NetTCPConnection")) done(null, JSON.stringify({ OwningProcess: process.pid, LocalPort: port, LocalAddress: "127.0.0.1", State: "Listen" }));
        else done(null, "");
      }) as any);
      for (const contents of [null, "{invalid", JSON.stringify({ ...record, pid: process.pid + 1 }), JSON.stringify({ ...record, httpPort: port + 1 })]) {
        if (contents) await fs.writeFile(file, contents);
        await getAntigravityUsageSnapshotAsync(true);
        expect(seen.splice(0)).toEqual([undefined]);
      }
      await fs.writeFile(file, "\uFEFF" + JSON.stringify(record));
      requireToken = true;
      const snapshot = await getAntigravityUsageSnapshotAsync(true);
      expect(seen).toEqual([token]);
      expect(snapshot).toMatchObject({ accountEmail: "user@example.test", planName: "Pro", windows: [{ remainingPercent: 80 }] });
      expect(JSON.stringify(snapshot)).not.toContain(token);
      reflect = true;
      const fallback = await getAntigravityUsageSnapshotAsync(true);
      expect(fallback.rawSource).toBe("quota-summary");
      expect(JSON.stringify(fallback)).not.toContain(token);
    } finally {
      server.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("账号页只查询默认 agy，顶栏不优先显示另一个桌面账号或密钥档案", () => {
    const { prioritizeProcessCandidates } = __antigravityUsageTest;
    const candidates = [
      { kind: "app", pid: 1, commandLine: "language_server --app_data_dir antigravity" },
      { kind: "ide", pid: 2, commandLine: "language_server --app_data_dir antigravity-ide" },
      { kind: "cli", pid: 3, commandLine: 'agy --gemini_dir "private profile" --settings settings.json' },
      { kind: "cli", pid: 4, commandLine: 'agy "--gemini_dir=other"' },
      { kind: "cli", pid: 5, commandLine: "agy server run" },
    ] as const;
    expect(prioritizeProcessCandidates([...candidates], true).map(item => item.pid)).toEqual([5]);
    expect(prioritizeProcessCandidates([...candidates], false).map(item => item.pid)).toEqual([5, 1, 2]);
    expect(prioritizeProcessCandidates(candidates.slice(0, 4), true)).toEqual([]);
  });

  it("仅账号页优先请求带身份的额度，顶栏仍然使用分组汇总", () => {
    const { usageEndpoints } = __antigravityUsageTest;
    expect(usageEndpoints(true).map(item => item.rawSource)).toEqual(["user-status", "quota-summary", "command-model-configs"]);
    expect(usageEndpoints(false)[0].rawSource).toBe("quota-summary");
  });

  it("查找 agy 时使用已刷新的子进程环境", async () => {
    vi.stubEnv("AGY_PATH", "");
    vi.stubEnv("ANTIGRAVITY_CLI_PATH", "");
    const env = { PATH: "X:\\Apps\\agy\\bin" };
    const exec = vi.mocked(execFile).mockImplementation(((_file: unknown, _args: unknown, _options: unknown, callback: Function) => {
      callback(null, "X:\\Apps\\agy\\bin\\agy.exe\r\n");
      return {};
    }) as any);
    expect(await __antigravityUsageTest.resolveAgyPathWindowsAsync(env)).toBe("X:\\Apps\\agy\\bin\\agy.exe");
    expect(exec).toHaveBeenCalledWith("where.exe", ["agy"], expect.objectContaining({ env, timeout: 5000 }), expect.any(Function));
  });

  it("parseAntigravityUsageResponse：解析 RetrieveUserQuotaSummary 分组额度", () => {
    const snapshot = parseAntigravityUsageResponse({
      response: {
        groups: [
          {
            displayName: "Gemini Models",
            buckets: [
              {
                bucketId: "five_hour",
                displayName: "Gemini Session",
                remaining: { remainingFraction: 0.42 },
                description: "Resets soon",
              },
            ],
          },
        ],
      },
    }, "quota-summary", { kind: "cli", pid: 1, commandLine: "agy" });

    expect(snapshot?.source).toBe("agy-cli");
    expect(snapshot?.windows).toHaveLength(1);
    expect(snapshot?.windows[0]).toMatchObject({
      groupName: "Gemini Models",
      label: "Gemini Session",
      remainingPercent: 42,
      usedPercent: 58,
      usageKnown: true,
    });
  });

  it("parseAntigravityUsageResponse：解析 GetUserStatus 模型额度并按模型组汇总", () => {
    const snapshot = parseAntigravityUsageResponse({
      userStatus: {
        userInfo: { email: "user@example.com" },
        planStatus: { planInfo: { planName: "Pro" } },
        cascadeModelConfigData: {
          clientModelConfigs: [
            { label: "Gemini Pro", modelOrAlias: { model: "gemini-pro" }, quotaInfo: { remainingFraction: 0.8 } },
            { label: "Claude Sonnet", modelOrAlias: { model: "claude-sonnet" }, quotaInfo: { remainingFraction: 0.3 } },
            { label: "Claude Opus", modelOrAlias: { model: "claude-opus" }, quotaInfo: { remainingFraction: 0.5 } },
          ],
        },
      },
    }, "user-status", { kind: "app", pid: 2, commandLine: "language_server --app_data_dir antigravity" });

    expect(snapshot?.source).toBe("app-local");
    expect(snapshot?.accountEmail).toBe("user@example.com");
    expect(snapshot?.planName).toBe("Pro");
    expect(snapshot?.windows.map((x) => x.groupName).sort()).toEqual(["Claude + GPT", "Gemini"]);
    expect(snapshot?.windows.find((x) => x.groupName === "Claude + GPT")?.remainingPercent).toBe(30);
  });

  it("parseAntigravityUsageResponse：解析 GetCommandModelConfigs 并过滤补全模型", () => {
    const snapshot = parseAntigravityUsageResponse({
      clientModelConfigs: [
        { label: "Autocomplete", modelOrAlias: { model: "gemini-autocomplete" }, quotaInfo: { remainingFraction: 0 } },
        { label: "GPT OSS", modelOrAlias: { model: "gpt-oss" }, quotaInfo: { remainingFraction: 0.25 } },
      ],
    }, "command-model-configs", { kind: "ide", pid: 3, commandLine: "language_server --app_data_dir antigravity-ide" });

    expect(snapshot?.source).toBe("ide-local");
    expect(snapshot?.windows).toHaveLength(1);
    expect(snapshot?.windows[0]).toMatchObject({
      groupName: "Claude + GPT",
      modelId: "gpt-oss",
      remainingPercent: 25,
      usedPercent: 75,
    });
  });

  it("buildEndpointsForCandidate：只有扩展服务 CSRF 时仍保留扩展端点", () => {
    const candidate = __antigravityUsageTest.toProcessCandidate({
      pid: 42,
      name: "language_server.exe",
      commandLine: "language_server --app_data_dir antigravity --extension_server_port 54321 --extension_server_csrf_token ext-token",
    });

    expect(candidate).toBeTruthy();
    expect(__antigravityUsageTest.buildEndpointsForCandidate(candidate!, [12345])).toEqual([
      {
        port: 54321,
        protocol: "http",
        csrfToken: "ext-token",
        candidate,
      },
    ]);
  });

  it("resolveAgyPtyCommand：Windows cmd shim 路径作为独立参数传递", () => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    const resolved = __antigravityUsageTest.resolveAgyPtyCommand("C:\\Program Files\\Antigravity\\bin\\agy.cmd");

    expect(resolved).toEqual({
      file: "cmd.exe",
      args: ["/d", "/c", "call", "C:\\Program Files\\Antigravity\\bin\\agy.cmd"],
      executable: "C:\\Program Files\\Antigravity\\bin\\agy.cmd",
    });
  });
});
