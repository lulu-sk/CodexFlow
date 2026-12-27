// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  dir: "", available: true,
  encrypt: vi.fn((text: string) => Buffer.from(text, "utf8").reverse()),
}));
vi.mock("electron", () => ({
  app: { getPath: () => storage.dir },
  safeStorage: {
    isEncryptionAvailable: () => storage.available,
    encryptString: storage.encrypt,
    decryptString: (data: Buffer) => data.reverse().toString("utf8"),
  },
}));

import { accountId, accountStore } from "./accountStore";
import { isUsageRuntimeCurrent, readSubscriptionUsage, rememberUsage, resolveUsageRuntime, usageHistory } from "./usageHistory";
import { usesProviderApiKey } from "./usageAuth";

vi.mock("./usageAuth", () => ({ usesProviderApiKey: vi.fn() }));
const distros = vi.hoisted(() => vi.fn());
vi.mock("../wsl", () => ({ listDistrosAsync: distros }));

beforeEach(() => {
  distros.mockReset();
  vi.mocked(usesProviderApiKey).mockReset().mockResolvedValue(false);
  storage.dir = fs.mkdtempSync(path.join(os.tmpdir(), "test-accounts-"));
  storage.available = true;
  storage.encrypt.mockClear();
});

afterEach(() => fs.rmSync(storage.dir, { recursive: true, force: true }));

describe("订阅账号加密存储", () => {
  it("切换默认发行版后不复用旧账号，也不读写未绑定发行版的历史", async () => {
    const env = { terminal: "wsl" } as const;
    distros.mockResolvedValueOnce([{ name: "LinuxA", isDefault: true }])
      .mockResolvedValueOnce([{ name: "LinuxB", isDefault: true }]).mockResolvedValue([]);
    const first = await resolveUsageRuntime(env);
    rememberUsage(first, { providerId: "gemini", accountEmail: "one@example.test", collectedAt: 100, buckets: [] });
    expect(usageHistory("gemini", await resolveUsageRuntime(env)).list()).toHaveLength(0);
    expect(usageHistory("gemini", first).list()).toHaveLength(1);
    await expect(resolveUsageRuntime(env)).rejects.toThrow("ACCOUNT_STORE_UNAVAILABLE");
    expect(() => usageHistory("gemini", env)).toThrow("ACCOUNT_STORE_UNAVAILABLE");
  });

  it("必须有唯一有效的默认发行版，探测失败或名称损坏时停止访问", async () => {
    const env = { terminal: "wsl" } as const;
    const bound = { ...env, distro: "LinuxA" };
    distros.mockResolvedValueOnce([{ name: "LinuxA" }])
      .mockResolvedValueOnce([{ name: "LinuxA", isDefault: true }, { name: "LinuxB", isDefault: true }])
      .mockRejectedValueOnce(new Error("unavailable"));
    await expect(resolveUsageRuntime(env)).rejects.toThrow("ACCOUNT_STORE_UNAVAILABLE");
    await expect(resolveUsageRuntime(env)).rejects.toThrow("ACCOUNT_STORE_UNAVAILABLE");
    expect(await isUsageRuntimeCurrent(bound, env)).toBe(false);
    for (const distro of [" ", "Linux\nA", "Linux/A", "Linux\uFFFD"]) {
      distros.mockResolvedValueOnce([{ name: distro, isDefault: true }]);
      await expect(resolveUsageRuntime(env)).rejects.toThrow("ACCOUNT_STORE_UNAVAILABLE");
      await expect(resolveUsageRuntime({ ...env, distro })).rejects.toThrow("ACCOUNT_STORE_UNAVAILABLE");
      expect(() => usageHistory("gemini", { ...env, distro })).toThrow("ACCOUNT_STORE_UNAVAILABLE");
    }
    await expect(readSubscriptionUsage("gemini", env, true, () => true, vi.fn())).rejects.toThrow("ACCOUNT_STORE_UNAVAILABLE");
    expect(usesProviderApiKey).not.toHaveBeenCalled();
  });

  it("显式发行版不依赖系统默认值，也不会与其他终端混用", async () => {
    const env = { terminal: "wsl", distro: "Linux A" } as const;
    const bound = await resolveUsageRuntime(env);
    expect(await isUsageRuntimeCurrent(bound, { ...env, distro: "linux a" })).toBe(true);
    expect(await isUsageRuntimeCurrent(bound, { ...env, distro: "LinuxB" })).toBe(false);
    expect(await isUsageRuntimeCurrent(bound, { terminal: "pwsh" })).toBe(false);
    expect(distros).not.toHaveBeenCalled();
  });

  it("默认发行版变化后丢弃鉴权和用量结果，不污染新旧环境的历史", async () => {
    const env = { terminal: "wsl" } as const;
    const first = { name: "LinuxA", isDefault: true };
    const second = { name: "LinuxB", isDefault: true };
    const read = vi.fn().mockResolvedValue({ providerId: "gemini", accountEmail: "one@example.test", collectedAt: 100, buckets: [] });
    distros.mockResolvedValueOnce([first]).mockResolvedValueOnce([first]).mockResolvedValue([second]);
    const bound = await resolveUsageRuntime(env);
    /** 按主进程的调用方式，每次复核都读取当前默认发行版。 */
    const check = () => readSubscriptionUsage("gemini", bound, true, () => isUsageRuntimeCurrent(bound, env), read);
    expect(await check()).toEqual({ ok: false });
    vi.mocked(usesProviderApiKey).mockResolvedValueOnce(true);
    expect(await check()).toEqual({ ok: false });
    expect(await check()).toEqual({ ok: false });
    expect(read).toHaveBeenCalledTimes(1);
    expect(usageHistory("gemini", bound).list()).toHaveLength(0);
    expect(usageHistory("gemini", await resolveUsageRuntime(env)).list()).toHaveLength(0);
  });

  it("已用密钥不查询，读取期间改用密钥或更换环境也不返回、保存订阅用量", async () => {
    const env = { terminal: "pwsh" } as const;
    const snapshot = { providerId: "gemini" as const, accountEmail: "one@example.test", collectedAt: 100, buckets: [] };
    const read = vi.fn().mockResolvedValue(snapshot);
    const valid = vi.fn().mockReturnValue(true);
    vi.mocked(usesProviderApiKey).mockResolvedValue(false).mockResolvedValueOnce(true);
    const check = () => readSubscriptionUsage("gemini", env, true, valid, read);
    expect(await check()).toEqual({ ok: true, apiKey: true });
    expect(read).not.toHaveBeenCalled();
    vi.mocked(usesProviderApiKey).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await check()).toEqual({ ok: true, apiKey: true });
    valid.mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(await check()).toEqual({ ok: false });
    expect(usageHistory("gemini", env).list()).toHaveLength(0);
    expect(await check()).toEqual({ ok: true, snapshot });
    expect(usageHistory("gemini", env).list()).toHaveLength(1);
  });

  it("历史用量按引擎、环境和邮箱区分，匿名和晚到的旧读数不能覆盖已核实数据", () => {
    const env = { terminal: "pwsh" } as const;
    const snapshot = { providerId: "gemini" as const, accountEmail: "one@example.test", collectedAt: 100, buckets: [] };
    rememberUsage(env, snapshot);
    rememberUsage(env, { ...snapshot, accountEmail: "ONE@example.test", collectedAt: 90 });
    rememberUsage(env, { ...snapshot, accountEmail: "" });
    rememberUsage(env, { ...snapshot, accountEmail: "two@example.test" });
    const history = usageHistory("gemini", env);
    expect(history.list()).toHaveLength(2);
    expect(history.list().map(item => item.value)).toContainEqual(snapshot);
    expect(usageHistory("claude", env).list()).toHaveLength(0);
    expect(usageHistory("gemini", { terminal: "wsl", distro: "Linux" }).list()).toHaveLength(0);
    storage.available = false;
    expect(() => rememberUsage(env, snapshot)).not.toThrow();
  });

  it("旧存储可读，跨发行版和引擎的同邮箱删除请求不能互相命中", () => {
    const original = { terminal: "wsl", distro: "LinuxA" } as const;
    const second = { ...original, distro: "LinuxB" };
    const info = { accountEmail: "one@example.test", collectedAt: 100 };
    const snapshot = { ...info, providerId: "gemini" as const, buckets: [] };
    const oldId = accountId(info.accountEmail);
    accountStore("gemini", "wsl:linuxa").save(oldId, snapshot);
    rememberUsage(second, snapshot);
    const win = { remainingPercent: 75, usedPercent: 25 };
    rememberUsage(original, { ...info, providerId: "claude", source: "oauth-api", windows: { fiveHour: win, sevenDay: win } });
    const first = usageHistory("gemini", original);
    const id = first.list()[0].id;
    expect(id).not.toBe(oldId);
    expect(usageHistory("gemini", { ...original, distro: "linuxa" }).list()).toEqual([{ id, value: snapshot }]);
    for (const other of [usageHistory("gemini", second), usageHistory("claude", original)]) {
      expect(() => other.remove(id)).toThrow("ACCOUNT_ID_INVALID");
      expect(other.list()).toHaveLength(1);
    }
    expect(() => first.remove(oldId)).toThrow("ACCOUNT_ID_INVALID");
    first.remove(id);
    expect(first.list()).toHaveLength(0);
  });

  it("Claude 缓存和 Antigravity 的匿名汇总不得覆盖已核实归属的历史用量", () => {
    const env = { terminal: "windows" } as const;
    const win = { remainingPercent: 75, usedPercent: 25 };
    const info = { accountEmail: "one@example.test", collectedAt: 100 };
    const claude = { ...info, providerId: "claude", source: "oauth-api", windows: { fiveHour: win, sevenDay: win } } as const;
    const agy = { ...info, providerId: "antigravity" as const, source: "agy-cli" as const, rawSource: "user-status" as const,
      windows: [{ ...win, label: "Model", usageKnown: true }] };
    rememberUsage(env, claude);
    rememberUsage(env, agy);
    rememberUsage(env, { ...claude, source: "oauth-api-cache", collectedAt: 200 });
    rememberUsage(env, { ...agy, rawSource: "quota-summary", collectedAt: 200 });
    rememberUsage(env, { ...agy, rawSource: "command-model-configs", collectedAt: 300 });
    expect(usageHistory("claude", env).list()).toEqual([{ id: expect.any(String), value: claude }]);
    expect(usageHistory("antigravity", env).list()).toEqual([{ id: expect.any(String), value: agy }]);
  });

  it("按引擎和来源分开保存，未变化时不重写，移除只影响指定账号", () => {
    const saved = accountStore<string>("grok", "first");
    const id = accountId("alpha", "beta");
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    expect(id).not.toBe(accountId("alphabeta"));
    saved.save(id, "private-fixture");
    saved.save(id, "private-fixture");
    expect(storage.encrypt).toHaveBeenCalledTimes(1);
    expect(accountStore("grok", "second").list()).toEqual([]);
    expect(accountStore("other", "first").list()).toEqual([]);
    const folder = path.join(storage.dir, "subscription-accounts");
    expect(fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]), "utf8")).not.toContain("private-fixture");
    saved.save("b", "other");
    saved.remove("b");
    expect(saved.list()).toEqual([{ id, value: "private-fixture" }]);
  });

  it("拒绝明文回退、损坏存储和跨来源替换，保留原文件", () => {
    const saved = accountStore<string>("grok", "first");
    storage.available = false;
    expect(() => saved.save("a", "secret")).toThrow("ACCOUNT_STORE_UNAVAILABLE");
    expect(fs.readdirSync(storage.dir)).toEqual([]);
    storage.available = true;
    saved.save("a", "first");
    const folder = path.join(storage.dir, "subscription-accounts");
    const file = path.join(folder, accountId("grok", "first") + ".json");
    fs.copyFileSync(file, path.join(folder, accountId("grok", "second") + ".json"));
    expect(() => accountStore("grok", "second").list()).toThrow("ACCOUNT_STORE_UNAVAILABLE");
    fs.writeFileSync(file, "{}", "utf8");
    expect(() => saved.save("b", "second")).toThrow("ACCOUNT_STORE_UNAVAILABLE");
    expect(fs.readFileSync(file, "utf8")).toBe("{}");
  });
});
