// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authTestHelperPath } from "../providers/authTestHelper";

const state = vi.hoisted(() => ({
  cli: vi.fn(), probe: vi.fn(),
  home: "", env: {} as Record<string, string>, available: true, wsl: vi.fn(), uncToWsl: vi.fn(), fetch: vi.fn(),
}));
vi.mock("./cli", () => ({ runGrokCli: state.cli, probeGrokLogin: state.probe }));
vi.mock("../windowsPathEnvironment", () => ({
  refreshWindowsEnvironment: async () => state.env,
  get windowsHelperPath() { return authTestHelperPath; },
}));
vi.mock("../wsl", () => ({ execInWslAsync: state.wsl, uncToWsl: state.uncToWsl }));
vi.mock("electron", () => ({
  // 模拟应用数据目录与官方登录目录各自独立，清缓存只操作临时应用目录。
  app: { getPath: () => path.join(state.home, "app-data") },
  session: {}, BrowserWindow: {}, webContents: {},
  safeStorage: {
    isEncryptionAvailable: () => state.available,
    encryptString: (data: string) => Buffer.from(data).reverse(),
    decryptString: (data: Buffer) => data.reverse().toString("utf8"),
  },
}));

import { grokAccounts } from "./accounts";
import storage from "../storage";
import { readOptionalAuthFile } from "../providers/authFile";
import * as files from "../providers/authReplace";

const scope = "https://auth.x.ai::test-client";
const accounts = grokAccounts({ terminal: "pwsh" });
let auth: string;
let runtime: string;

/** 生成虚构的个人登录，标记不同用户、令牌和非登录字段。 */
function fixture(id: string, token = id) {
  return {
    [scope]: { auth_mode: "oidc", user_id: id, email: id + "@example.test", key: "token-" + token, refresh_token: "refresh-" + id },
    metadata: { preserve: id },
  };
}

/** 只在临时文件内模拟引擎登录。 */
async function login(id: string, token = id) {
  await fs.writeFile(auth, JSON.stringify(fixture(id, token)), "utf8");
  const { current } = await accounts.list();
  if (!current) throw new Error("测试账号缺失");
  return current;
}

/** 将 A 存入加密库，再由引擎登录 B。 */
async function twoAccounts() {
  const a = await login("a");
  await accounts.beforeLogin(a, runtime);
  const b = await login("b");
  state.fetch.mockClear();
  return { a, b };
}

beforeEach(async () => {
  state.home = await fs.mkdtemp(path.join(os.tmpdir(), "grok-accounts-"));
  auth = path.join(state.home, "custom.json");
  state.env = { GROK_HOME: state.home, GROK_AUTH_PATH: auth };
  state.available = true;
  state.cli.mockReset().mockResolvedValue(null);
  state.probe.mockReset().mockResolvedValue("legacy");
  state.wsl.mockReset().mockResolvedValue(null);
  state.uncToWsl.mockReset().mockReturnValue(null);
  state.fetch.mockReset().mockImplementation(async (_url, request) => new Response(JSON.stringify({
    subscriptionTier: "Test", config: { creditUsagePercent: request.headers["x-userid"] === "a" ? 20 : 70 },
  })));
  vi.stubGlobal("fetch", state.fetch);
  runtime = (await accounts.list()).runtimeId;
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(state.home, { recursive: true, force: true });
});

describe("Grok 文件订阅账号", () => {
  it.each([true, false])("新版未登录不展示或恢复旧备份，仍能启动官方登录（残留旧条目 %s）", async remains => {
    const { a, b } = await twoAccounts();
    if (!remains) await fs.unlink(auth);
    const original = await readOptionalAuthFile(auth);
    state.probe.mockResolvedValue("signedOut");
    expect(await accounts.list()).toMatchObject({ current: null, currentEmail: null, items: [] });
    await expect(accounts.apply(a, null, runtime)).rejects.toThrow("GROK_ACCOUNT_REAUTH");
    await expect(accounts.apply(a, b, runtime)).rejects.toThrow("GROK_ACCOUNT_REAUTH");
    await expect(accounts.remove(a, null, runtime)).rejects.toThrow();
    const login = await accounts.beforeLogin(null, runtime);
    await expect(login.run(async () => true)).resolves.toBe(true);
    expect(state.fetch).not.toHaveBeenCalled();
    expect(await readOptionalAuthFile(auth)).toEqual(original);
    state.probe.mockResolvedValue("legacy");
    expect((await accounts.list()).items.map(item => item.id)).toEqual([a]);
  });

  it("核对旧登录期间出现新会话，拒绝沿用迟到的退出结果", async () => {
    const { a } = await twoAccounts();
    const updated = JSON.stringify({ ...fixture("b"), "cursor::session": { key: "new-session" } });
    state.probe.mockImplementationOnce(async () => {
      await fs.writeFile(auth, updated);
      return "signedOut";
    });
    await expect(accounts.apply(a, null, runtime)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    expect(await fs.readFile(auth, "utf8")).toBe(updated);
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it("探测失败不误报退出，也不能让旧文件覆盖更新的备份", async () => {
    const { a, b } = await twoAccounts();
    await accounts.beforeLogin(b, runtime);
    const stale = JSON.stringify(fixture("b", "stale"));
    await fs.writeFile(auth, stale);
    state.probe.mockResolvedValue("unknown");
    await expect(accounts.list()).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await expect(accounts.beforeLogin(b, runtime)).rejects.toThrow();
    await expect(accounts.apply(a, b, runtime)).rejects.toThrow();
    await expect(accounts.remove(a, b, runtime)).rejects.toThrow();
    expect(state.fetch).not.toHaveBeenCalled();
    expect(await fs.readFile(auth, "utf8")).toBe(stale);
    state.probe.mockResolvedValue("legacy");
    await fs.unlink(auth);
    await accounts.apply(b, null, runtime);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))[scope]).toEqual(fixture("b")[scope]);
    expect((await accounts.list()).items.map(item => item.id)).toEqual([a]);
  });

  it.each([true, false])("官方续期持有同目录的 auth.json.lock 时禁止换号或首次恢复（已登录 %s）", async active => {
    const { a, b } = await twoAccounts();
    if (!active) await fs.unlink(auth);
    const original = await readOptionalAuthFile(auth);
    // 独立进程使用默认文件名，实际登录文件使用自定义名称，两者只共享官方锁。
    const lockOwner = path.join(state.home, "auth.json");
    await expect(files.publishAuthFile("grok", lockOwner, Buffer.from("{}"), null, async () => {
      expect((await fs.readdir(state.home)).filter(name => name.endsWith(".lock"))).toEqual(["auth.json.lock"]);
      await expect(accounts.apply(a, active ? b : null, runtime)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
      expect(await readOptionalAuthFile(auth)).toEqual(original);
      throw new Error("结束续期");
    })).rejects.toThrow("结束续期");
    await accounts.apply(a, active ? b : null, runtime);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))[scope]).toEqual(fixture("a")[scope]);
  });

  it.each([true, false])("等待计费时清缓存，仅保留账号记录时继续切换（保留设置 %s）", async preserveSettings => {
    const { a, b } = await twoAccounts();
    let cleaned = false;
    state.fetch.mockImplementationOnce(async () => {
      const result = await storage.clearAppData({ preserveSettings });
      cleaned = result.ok && result.path === path.join(state.home, "app-data");
      return new Response(JSON.stringify({ subscriptionTier: "Test", config: { creditUsagePercent: 20 } }));
    });
    const success = await accounts.apply(a, b, runtime).then(() => true, () => false);
    const active = JSON.parse(await fs.readFile(auth, "utf8"))[scope].user_id;
    const saved = await accounts.list();
    expect({ cleaned, success, active, canRestoreB: saved.items.some(item => item.id === b) })
      .toEqual({ cleaned: true, success: preserveSettings, active: preserveSettings ? "a" : "b", canRestoreB: preserveSettings });
  });

  it.each(["登录启动前", "备用续期中", "写入后核对前"])("%s 清除备份时保留原登录，不重建已删除的记录", async stage => {
    const { a, b } = await twoAccounts();
    if (stage === "登录启动前") {
      const prepared = await accounts.beforeLogin(b, runtime);
      await storage.clearAppData({ preserveSettings: false });
      const launch = vi.fn();
      await expect(prepared.run(launch)).rejects.toThrow();
      expect(launch).not.toHaveBeenCalled();
    } else {
      if (stage === "备用续期中") {
        state.fetch.mockResolvedValueOnce(new Response("", { status: 401 }));
        state.cli.mockImplementationOnce(async (_env, _action, _home, file) => {
          await fs.writeFile(file, JSON.stringify(fixture("a", "rotated")));
          await storage.clearAppData({ preserveSettings: false });
          return "";
        });
      } else {
        const write = files.publishAuthFile;
        vi.spyOn(files, "publishAuthFile").mockImplementationOnce(async (...args) => {
          await write(...args);
          await storage.clearAppData({ preserveSettings: false });
        });
      }
      await expect(accounts.apply(a, b, runtime)).rejects.toThrow();
    }
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture("b"));
    expect(await accounts.list()).toMatchObject({ current: b, items: [] });
    await expect(fs.stat(path.join(state.home, "app-data", "subscription-accounts"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("未登录时固定默认认证文件，只把核对后的环境交给启动器", async () => {
    delete state.env.GROK_AUTH_PATH;
    const { current, runtimeId } = await accounts.list();
    expect(current).toBeNull();
    const prepared = await accounts.beforeLogin(current, runtimeId);
    const launch = vi.fn(async (_environment?: NodeJS.ProcessEnv) => true);
    await expect(prepared.run(launch)).resolves.toBe(true);
    expect(launch.mock.calls).toEqual([[{ GROK_HOME: state.home, GROK_AUTH_PATH: path.join(state.home, "auth.json") }]]);
    expect(state.env).toEqual({ GROK_HOME: state.home });
  });

  it("只在手动登录前新建备份，刷新旧令牌，按各自账号查额度且不改当前登录", async () => {
    const a = await login("a");
    expect(await fs.readdir(state.home)).toEqual(["custom.json"]);
    await accounts.beforeLogin(a, runtime);
    expect(await login("a", "fresh")).toBe(a);
    const b = await login("b");
    await accounts.beforeLogin(b, runtime);
    const c = await login("c");
    state.fetch.mockClear();
    const result = await accounts.list();
    expect(result).toMatchObject({ current: c, currentEmail: "c@example.test", items: [
      { id: a, email: "a@example.test", plan: "Test", snapshot: { quota: { usedPercent: 20 } } },
      { id: b, email: "b@example.test", snapshot: { quota: { usedPercent: 70 } } },
    ] });
    expect(state.fetch).toHaveBeenCalledTimes(2);
    expect(state.fetch).toHaveBeenCalledWith("https://cli-chat-proxy.grok.com/v1/billing?format=credits", expect.objectContaining({
      redirect: "error", headers: expect.objectContaining({ Authorization: "Bearer token-fresh", "x-userid": "a" }),
    }));
    expect(JSON.stringify(result)).not.toMatch(/token-|refresh-/);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture("c"));
  });

  it("读数和账号列表使用相同标识，读取备用额度期间退出则丢弃列表", async () => {
    const { b } = await twoAccounts();
    const snapshot = await accounts.usage();
    expect(snapshot.accountId).toBe(b);
    expect(snapshot.runtimeId).toBe((await accounts.list()).runtimeId);
    state.fetch.mockImplementationOnce(async () => {
      await fs.unlink(auth);
      return new Response(JSON.stringify({ config: { creditUsagePercent: 20 } }));
    });
    await expect(accounts.list()).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
  });

  it("切换只替换官方登录，保留无关字段，退出后也能恢复，不删除当前登录", async () => {
    const { a, b } = await twoAccounts();
    await accounts.apply(a, b, runtime);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual({ ...fixture("b"), [scope]: fixture("a")[scope] });
    expect(await accounts.list()).toMatchObject({ current: a, items: [{ id: b }] });
    await expect(accounts.remove(a, a, runtime)).rejects.toThrow();
    await fs.unlink(auth);
    await accounts.apply(b, null, runtime);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual({ [scope]: fixture("b")[scope] });
    await accounts.remove(a, b, runtime);
    expect(await accounts.list()).toEqual({ current: b, currentEmail: "b@example.test", items: [], runtimeId: expect.any(String) });
    await expect(accounts.apply(a, b, runtime)).rejects.toThrow();
  });

  it("更换 GROK_HOME 但共用同一登录文件，旧页面不能切换、删除备份或发起登录", async () => {
    const { a, b } = await twoAccounts();
    const previous = await accounts.list();
    state.env.GROK_HOME = path.join(state.home, "second");
    await fs.mkdir(state.env.GROK_HOME);
    const next = await accounts.list();
    expect(previous.current).toBe(b);
    expect(next.current).toBe(b);
    expect(next.runtimeId).not.toBe(previous.runtimeId);
    state.fetch.mockClear();
    await expect(accounts.beforeLogin(b, previous.runtimeId)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await expect(accounts.apply(a, b, previous.runtimeId)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await expect(accounts.remove(a, b, previous.runtimeId)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    expect(state.fetch).not.toHaveBeenCalled();
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture("b"));
    await accounts.apply(a, b, next.runtimeId);
    await expect(accounts.remove(b, b, next.runtimeId)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await accounts.remove(b, a, next.runtimeId);
    expect(await accounts.list()).toMatchObject({ current: a, items: [] });
  });

  it("等待备用账号校验期间切换运行环境，不写入旧环境", async () => {
    const { a, b } = await twoAccounts();
    let current = true;
    const guarded = grokAccounts({ terminal: "pwsh" }, async () => current);
    state.fetch.mockImplementationOnce(async () => {
      current = false;
      return new Response(JSON.stringify({ creditUsagePercent: 25 }));
    });
    await expect(guarded.apply(a, b, runtime)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture("b"));
  });

  it("运行环境已切换时不访问备用额度、不新增备份、不删除原记录", async () => {
    const { a, b } = await twoAccounts();
    const stale = grokAccounts({ terminal: "pwsh" }, async () => false);
    await expect(stale.beforeLogin(b, runtime)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await expect(stale.remove(a, b, runtime)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await expect(stale.list()).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await expect(stale.apply(a, b, runtime)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await expect(stale.usage()).rejects.toThrow("GROK_USAGE_ACCOUNT_CHANGED");
    expect(state.fetch).not.toHaveBeenCalled();
    await fs.unlink(auth);
    expect((await accounts.list()).items.map(item => item.id)).toEqual([a]);
  });

  it.each(["list", "whoami", "usage"])("等待 %s 时切换发行版不返回旧环境数据", async action => {
    let current = true;
    const guarded = grokAccounts({ terminal: "pwsh" }, async () => current);
    if (action === "list") {
      await twoAccounts();
      state.fetch.mockImplementationOnce(async () => {
        current = false;
        return new Response(JSON.stringify({ creditUsagePercent: 10 }));
      });
    } else {
      await fs.writeFile(auth, JSON.stringify({ "cursor::session": { key: "fixture" } }));
      state.cli.mockImplementationOnce(async () => {
        current = false;
        return JSON.stringify({ status: "ok", usedPercent: 10 });
      });
    }
    if (action === "usage") await expect(guarded.usage()).rejects.toThrow("GROK_USAGE_ACCOUNT_CHANGED");
    else await expect(guarded.list()).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
  });

  it.each(["before", "during", "path"])("备用登录续期时切换环境或实际目录（%s），保留原登录和原备份", async action => {
    const { a, b } = await twoAccounts();
    let current = true;
    const guarded = grokAccounts({ terminal: "pwsh" }, async () => current);
    state.fetch.mockImplementationOnce(async () => {
      if (action === "before") current = false;
      return new Response("", { status: 401 });
    });
    state.cli.mockImplementationOnce(async (_env, _action, _home, file) => {
      await fs.writeFile(file, JSON.stringify(fixture("a", "new")));
      if (action === "path") state.env.GROK_HOME = path.join(state.home, "different");
      else current = false;
      return "";
    });
    await expect(guarded.apply(a, b, runtime)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    expect(state.cli).toHaveBeenCalledTimes(action === "before" ? 0 : 1);
    expect(state.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture("b"));
    expect((await fs.readdir(state.home)).some(name => name.startsWith(".cf-login-"))).toBe(false);
    state.env.GROK_HOME = state.home;
    await accounts.apply(a, b, runtime);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))[scope]).toEqual(fixture("a")[scope]);
  });

  it("密钥、团队、未知登录、配置不明和加密不可用均保留原文件", async () => {
    const { a, b } = await twoAccounts();
    const entry = fixture("b");
    for (const text of ["{invalid", "[]", JSON.stringify({ ...entry, "xai::api_key": { key: "fixture" } }),
      JSON.stringify({ [scope]: { ...entry[scope], team_id: "team" } }),
      JSON.stringify({ [scope]: { ...entry[scope], oidc_issuer: "https://other.example.test" } }),
      JSON.stringify({ ...entry, "https://auth.x.ai::other-client": entry[scope] })]) {
      await fs.writeFile(auth, text);
      await expect(accounts.beforeLogin(b, runtime)).rejects.toThrow();
      await expect(accounts.apply(a, b, runtime)).rejects.toThrow();
      expect(await fs.readFile(auth, "utf8")).toBe(text);
    }
    await fs.writeFile(auth, JSON.stringify(entry));
    for (const name of ["XAI_API_KEY", "GROK_API_KEY", "CURSOR_API_KEY", "GROK_CLI_CHAT_PROXY_BASE_URL", "GROK_OIDC_ISSUER", "GROK_OIDC_CLIENT_ID", "CURSOR_AUTH_TOKEN"]) {
      state.env[name] = "fixture";
      await expect(accounts.list()).rejects.toThrow();
      delete state.env[name];
    }
    const config = path.join(state.home, "config.toml");
    for (const text of ["[invalid", 'base_url = "https://example.test"', 'models.default = " relay "\nmodel.relay.api_key = "fixture"',
      'auth.auth_provider_command = "fixture"', 'grok_com_config.oidc.issuer = "https://example.test"',
      'models.default = "relay"\nmodel.relay.api_key = "fixture"', 'models.default = "relay"\nmodel.relay.env_key = "RELAY_KEY"']) {
      await fs.writeFile(config, text);
      await expect(accounts.apply(a, b, runtime)).rejects.toThrow();
    }
    await fs.unlink(config);
    state.available = false;
    await expect(accounts.beforeLogin(b, runtime)).rejects.toThrow();
    await expect(accounts.apply(a, b, runtime)).rejects.toThrow();
    await expect(grokAccounts({ terminal: "wsl" }).list()).rejects.toThrow();
    expect(state.fetch).not.toHaveBeenCalled();
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(entry);
  });

  it("不把未识别的令牌、团队或密钥登录当成已退出", async () => {
    const { a } = await twoAccounts();
    for (const data of [{ access_token: "fixture" }, { custom: { refresh_token: "fixture" } }, { team_id: "team" }, { XAI_API_KEY: "fixture" },
      { "https://auth.x.ai": null }, { "cursor::session": { key: "fixture" }, "xai::api_key": { key: "fixture" } }]) {
      const text = JSON.stringify(data);
      await fs.writeFile(auth, text);
      await expect(accounts.beforeLogin(null, runtime)).rejects.toThrow();
      await expect(accounts.apply(a, null, runtime)).rejects.toThrow();
      expect(await fs.readFile(auth, "utf8")).toBe(text);
    }
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it("WSL 未指定发行版时也不能跨发行版读写认证文件", async () => {
    const { a, b } = await twoAccounts();
    const wsl = grokAccounts({ terminal: "wsl" });
    state.wsl.mockResolvedValue("HOME_PATH=" + state.home + "\nAUTH_PATH=" + auth + "\nPROXY=");
    state.uncToWsl.mockImplementation((file: string) => ({ distro: file === state.home ? "TestA" : "TestB" }));
    await expect(wsl.list()).rejects.toThrow();
    await expect(wsl.apply(a, b, runtime)).rejects.toThrow();
    expect(state.fetch).not.toHaveBeenCalled();
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture("b"));
  });

  it("仅短期令牌失效仍能点切换，明确切换时才尝试续期，离线和无权限均不覆盖当前登录", async () => {
    const { a, b } = await twoAccounts();
    state.fetch.mockResolvedValueOnce(new Response("", { status: 401 }));
    expect((await accounts.list()).items).toEqual([{ id: a, email: "a@example.test" }]);
    state.fetch.mockResolvedValueOnce(new Response("", { status: 403 }));
    await expect(accounts.apply(a, b, runtime)).rejects.toThrow("GROK_USAGE_FORBIDDEN");
    state.fetch.mockRejectedValue(new Error("offline"));
    expect((await accounts.list()).items).toEqual([{ id: a, email: "a@example.test" }]);
    await expect(accounts.apply(a, b, runtime)).rejects.toThrow();
    expect(state.cli).not.toHaveBeenCalled();
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture("b"));
  });

  it("没有续期凭据且令牌失效才提示重新登录，兼容不带客户端后缀的官方条目", async () => {
    await fs.writeFile(auth, JSON.stringify({ "https://auth.x.ai": { ...fixture("a")[scope], refresh_token: undefined } }));
    const { current } = await accounts.list();
    await accounts.beforeLogin(current, runtime);
    await fs.unlink(auth);
    state.fetch.mockImplementation(async () => new Response("", { status: 401 }));
    expect((await accounts.list()).items).toEqual([{ id: current, email: "a@example.test", expired: true }]);
    await expect(accounts.apply(current!, null, runtime)).rejects.toThrow("GROK_ACCOUNT_REAUTH");
    expect(state.cli).not.toHaveBeenCalled();
    await expect(fs.access(auth)).rejects.toThrow();
  });

  it("用单独的临时文件续期，核对新令牌后才切换，原账号和更新后的备份都能恢复", async () => {
    const { a, b } = await twoAccounts();
    const renewed = { ...fixture("a", "fresh")[scope], refresh_token: "rotated" };
    state.fetch.mockResolvedValueOnce(new Response("", { status: 401 }));
    state.cli.mockImplementationOnce(async (_env, action, home, file) => {
      expect(action).toBe("refresh");
      expect(home).not.toBe(state.home);
      expect(file).toBe(path.join(home, "auth.json"));
      expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ [scope]: fixture("a")[scope] });
      expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture("b"));
      await fs.writeFile(file, JSON.stringify({ [scope]: renewed }));
      return "";
    });
    await accounts.apply(a, b, runtime);
    expect(state.fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer token-fresh");
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual({ ...fixture("b"), [scope]: renewed });
    expect((await fs.readdir(state.home)).some(name => name.startsWith(".cf-login-"))).toBe(false);
    await fs.unlink(auth);
    await accounts.apply(a, null, runtime);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual({ [scope]: renewed });
    await accounts.apply(b, a, runtime);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual({ [scope]: fixture("b")[scope] });
    expect(state.cli).toHaveBeenCalledTimes(1);
  });

  it.each(["timeout", "other", "concurrent", "rejected", "offline"])("备用登录续期异常 %s 时清理临时目录，保留原文件或外部新登录", async reason => {
    const { a, b } = await twoAccounts();
    state.fetch.mockResolvedValueOnce(new Response("", { status: 401 }));
    if (reason === "rejected") state.fetch.mockResolvedValueOnce(new Response("", { status: 401 }));
    if (reason === "offline") state.fetch.mockRejectedValueOnce(new Error("offline"));
    state.cli.mockImplementationOnce(async (_env, _action, _home, file) => {
      if (reason === "timeout") return null;
      if (reason === "concurrent") await fs.writeFile(auth, JSON.stringify(fixture("c")));
      await fs.writeFile(file, JSON.stringify(fixture(reason === "other" ? "c" : "a", "fresh")));
      return "";
    });
    await expect(accounts.apply(a, b, runtime)).rejects.toThrow();
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture(reason === "concurrent" ? "c" : "b"));
    expect((await fs.readdir(state.home)).some(name => name.startsWith(".cf-login-"))).toBe(false);
    expect(state.cli).toHaveBeenCalledTimes(1);
    if (reason === "offline") {
      await accounts.apply(a, b, runtime);
      expect(JSON.parse(await fs.readFile(auth, "utf8"))[scope].key).toBe("token-fresh");
    }
  });

  it.each([true, false])("顶栏续期后直接退出也能恢复最新凭据，未保存过的账号不自动记录（已保存 %s）", async saved => {
    const a = await login("a");
    if (saved) await accounts.beforeLogin(a, runtime);
    state.fetch.mockResolvedValueOnce(new Response("", { status: 401 }));
    state.cli.mockImplementationOnce(async () => {
      await fs.writeFile(auth, JSON.stringify(fixture("a", "rotated")));
      return "";
    });
    expect((await accounts.usage()).accountEmail).toBe("a@example.test");
    await fs.unlink(auth);
    if (!saved) {
      expect((await accounts.list()).items).toEqual([]);
      return;
    }
    await accounts.apply(a, null, runtime);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))[scope].key).toBe("token-rotated");
  });

  it("自动续期期间发起切换会等待，并备份刚续期的登录", async () => {
    const { a, b } = await twoAccounts();
    const previous = fixture("b");
    await fs.writeFile(auth, JSON.stringify({ ...previous, [scope]: { ...previous[scope], expires_at: new Date().toISOString() } }));
    let switching: Promise<void> | undefined;
    state.cli.mockImplementationOnce(async () => {
      switching = accounts.apply(a, b, runtime);
      await fs.writeFile(auth, JSON.stringify(fixture("b", "fresh")));
      return "";
    });
    await accounts.usage().catch(error => expect(error.message).toBe("GROK_USAGE_ACCOUNT_CHANGED"));
    expect(switching).toBeDefined();
    await switching;
    expect(JSON.parse(await fs.readFile(auth, "utf8"))[scope].key).toBe("token-a");
    await accounts.apply(b, a, runtime);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))[scope].key).toBe("token-fresh");
  });

  it.each([false, true])("写后环境改变且文件未被他人更改时，回到原登录状态（原已退出 %s）", async signedOut => {
    const { a, b } = await twoAccounts();
    if (signedOut) await fs.unlink(auth);
    const write = files.publishAuthFile;
    vi.spyOn(files, "publishAuthFile").mockImplementationOnce(async (...args) => {
      await write(...args);
      state.env.XAI_API_KEY = "fixture";
    });
    await expect(accounts.apply(a, signedOut ? null : b, runtime)).rejects.toThrow("GROK_ACCOUNT_RESTORED");
    expect(await readOptionalAuthFile(auth)).toEqual(signedOut ? null : Buffer.from(JSON.stringify(fixture("b"))));
  });

  it.each(["无", "个人", "团队", "多个授权范围"])("新版服务保留用量和官方登录，不使用旧备份（旧登录：%s）", async mixed => {
    const { a, b } = await twoAccounts();
    const legacy = fixture("b")[scope];
    const content = JSON.stringify({
      ...(mixed === "无" ? {} : { [scope]: mixed === "团队" ? { ...legacy, team_id: "team", user_id: undefined } : legacy }),
      ...(mixed === "多个授权范围" ? { "https://auth.x.ai::second": fixture("c")[scope] } : {}),
      "cursor::session": { auth_mode: "oidc", key: "service-token" },
    });
    await fs.writeFile(auth, content);
    state.cli.mockResolvedValueOnce(JSON.stringify({ status: "ok", usedPercent: 17 }));
    expect(await accounts.usage()).toMatchObject({ source: "grok-cli", accountEmail: null, quota: { usedPercent: 17 } });
    const result = await accounts.list();
    expect(result).toMatchObject({ service: true, currentEmail: null, items: [] });
    expect(JSON.stringify(result)).not.toContain("service-token");
    await expect(accounts.beforeLogin(b, runtime)).rejects.toThrow();
    const prepared = await accounts.beforeLogin(result.current, result.runtimeId);
    const launch = vi.fn(async () => true);
    await expect(prepared.run(launch)).resolves.toBe(true);
    expect(launch).toHaveBeenCalledOnce();
    await expect(accounts.apply(a, result.current, runtime)).rejects.toThrow();
    await expect(accounts.remove(a, result.current, runtime)).rejects.toThrow();
    expect(state.fetch).not.toHaveBeenCalled();
    expect(await fs.readFile(auth, "utf8")).toBe(content);
  });

  it("新版服务与旧授权共存也拒绝密钥，未知授权来源不能打开登录", async () => {
    const service = { "cursor::session": { key: "service-token" } };
    await fs.writeFile(auth, JSON.stringify(service));
    const { current } = await accounts.list();
    state.cli.mockClear();
    await fs.writeFile(auth, JSON.stringify({ ...service, [scope]: { ...fixture("a")[scope], api_key: "fixture" } }));
    await expect(accounts.usage()).rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
    await expect(accounts.list()).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await expect(accounts.beforeLogin(current, runtime)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await fs.writeFile(auth, JSON.stringify({ ...service, "unknown::login": fixture("a")[scope] }));
    await expect(accounts.beforeLogin(current, runtime)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    expect(state.cli).not.toHaveBeenCalled();
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it("新版官方登录不覆盖同文件的旧版备份，服务身份改变后不能启动", async () => {
    const a = await login("a", "fresh");
    await accounts.beforeLogin(a, runtime);
    const old = fixture("a", "stale");
    await fs.writeFile(auth, JSON.stringify({ ...old, "cursor::session": { key: "first" } }));
    const { current, runtimeId } = await accounts.list();
    const prepared = await accounts.beforeLogin(current, runtimeId);
    const launch = vi.fn(async () => true);
    await fs.writeFile(auth, JSON.stringify({ ...old, "cursor::session": { key: "second" } }));
    await expect(prepared.run(launch)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    expect(launch).not.toHaveBeenCalled();
    await fs.unlink(auth);
    await accounts.apply(a, null, runtime);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))[scope].key).toBe("token-fresh");
  });

  it("官方身份只返回核实过的登录邮箱，不使用旧凭据或泄露命令原文", async () => {
    await fs.writeFile(auth, JSON.stringify({ ...fixture("a"), "cursor::session": { key: "service-token" } }));
    const info = { status: "authenticated", isAuthenticated: true, userInfo: { email: "b@example.test", userId: "private" } };
    state.cli.mockResolvedValue(JSON.stringify(info));
    const result = await accounts.list();
    expect(result).toMatchObject({ service: true, currentEmail: "b@example.test", items: [] });
    expect(state.cli).toHaveBeenCalledWith({ terminal: "pwsh" }, "whoami", state.home, auth, expect.any(Function));
    expect(JSON.stringify(result)).not.toMatch(/private|service-token|a@example/);
    for (const value of [null, "{invalid", { ...info, isAuthenticated: false }, { ...info, status: "unauthenticated" },
      { ...info, userInfo: null }, { ...info, userInfo: { email: "a@example.test\ninvalid" } }, { ...info, userInfo: { email: "token" } }]) {
      state.cli.mockResolvedValue(typeof value === "string" ? value : JSON.stringify(value));
      expect((await accounts.list()).currentEmail).toBeNull();
    }
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it("帮助探测后新增 GROK_API_KEY，停止查询身份和已准备的登录", async () => {
    await fs.writeFile(auth, JSON.stringify({ "cursor::session": { key: "first" } }));
    const { current, runtimeId } = await accounts.list();
    const prepared = await accounts.beforeLogin(current, runtimeId);
    const launch = vi.fn(async () => true);
    state.cli.mockImplementationOnce(async (_env, _action, _home, _file, checkService) => {
      state.env.GROK_API_KEY = "fixture";
      await checkService();
      return launch();
    });
    await expect(accounts.list()).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await expect(prepared.run(launch)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    await expect(accounts.beforeLogin(current, runtimeId)).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    expect(launch).not.toHaveBeenCalled();
  });

  it("核对期间登录变化时舍弃旧邮箱，密钥模式不启动身份命令", async () => {
    await fs.writeFile(auth, JSON.stringify({ "cursor::session": { key: "first" } }));
    state.cli.mockImplementationOnce(async () => {
      await fs.writeFile(auth, JSON.stringify({ "cursor::session": { key: "second" } }));
      return JSON.stringify({ status: "authenticated", isAuthenticated: true, userInfo: { email: "a@example.test" } });
    });
    await expect(accounts.list()).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    state.env.XAI_API_KEY = "fixture";
    await expect(accounts.list()).rejects.toThrow();
    expect(state.cli).toHaveBeenCalledTimes(1);
  });

  it.each(["切换", "恢复旧登录", "撤销首次恢复"])("%s 最后一次读取后仍保留外部更新", async action => {
    const { a, b } = await twoAccounts();
    const signedOut = action === "撤销首次恢复";
    if (signedOut) await fs.unlink(auth);
    const external = JSON.stringify(fixture(action === "切换" ? "b" : "other", "renewed"));
    const read = fs.readFile;
    let armed = false;
    let changed = false;
    const guarded = grokAccounts({ terminal: "pwsh" }, async () => {
      if (action === "切换") {
        armed = (await fs.readdir(state.home)).some(name => name.startsWith("custom.json.tmp-"));
        return true;
      }
      // 新账号已写入时模拟环境失效，让最后一次读取发生在回滚阶段。
      const current = await read(auth, "utf8").catch(() => "");
      armed = !!current && JSON.parse(current)[scope].user_id === "a";
      return !armed;
    });
    vi.spyOn(fs, "readFile").mockImplementation(async (file, options) => {
      const data = await read(file, options);
      if (file === auth && armed && !changed) {
        await fs.writeFile(auth + ".other", external);
        await fs.rename(auth + ".other", auth);
        changed = true;
      }
      return data;
    });
    const result = await guarded.apply(a, signedOut ? null : b, runtime).catch(error => error.message);
    expect(changed).toBe(true);
    expect(await read(auth, "utf8")).toBe(external);
    expect(result).toBe("GROK_ACCOUNT_UNAVAILABLE");
    expect(await fs.readdir(state.home)).not.toContainEqual(expect.stringContaining(".tmp-"));
  });

  it("拒绝界面过期及查询期间的并发登录，写后核验失败时也不覆盖外部更新", async () => {
    const { a, b } = await twoAccounts();
    await expect(accounts.beforeLogin(null, runtime)).rejects.toThrow();
    await expect(accounts.apply(a, "stale", runtime)).rejects.toThrow();
    expect(state.fetch).not.toHaveBeenCalled();
    state.fetch.mockImplementationOnce(async () => {
      await fs.writeFile(auth, JSON.stringify(fixture("b", "renewed")));
      return new Response(JSON.stringify({ config: { creditUsagePercent: 50 } }));
    });
    await expect(accounts.apply(a, b, runtime)).rejects.toThrow();
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture("b", "renewed"));
    const original = files.publishAuthFile;
    vi.spyOn(files, "publishAuthFile").mockImplementationOnce(async (...args) => {
      await original(...args);
      await fs.writeFile(auth, JSON.stringify(fixture("other")));
    });
    await expect(accounts.apply(a, b, runtime)).rejects.toThrow();
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toEqual(fixture("other"));
  });
});
