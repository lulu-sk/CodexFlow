// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { inputSkill, listInputSkills, parseInputWindows } from "./inputTools";
import * as wsl from "./wsl";

it("应用列表保留同进程的多个窗口、换行标题和无窗口进程，拒绝截断记录", () => {
  const data = ["示例\n窗口", "100", "Test", "31", "demo.exe", "", "", "101", "Test", "31", "demo.exe", "",
    "", "", "", "32", "worker.exe", "", ""].join("\0");
  expect(parseInputWindows(data)).toMatchObject([
    { title: "示例\n窗口", handle: "100", pid: 31 }, { title: "", handle: "101", pid: 31 },
    { title: "", handle: "", pid: 32, app: "worker.exe", path: "" },
  ]);
  expect(parseInputWindows("")).toEqual([]);
  expect(() => parseInputWindows(data.slice(0, -1))).toThrow();
  expect(() => parseInputWindows(data.replace("31", "NaN"))).toThrow();
});

it("技能只解析头部，尊重引擎的手动调用限制", () => {
  const header = "\uFEFF---\r\nname: review\r\ndescription: '检查修改'\r\ndisable-slash-command: true\r\n---\r\nuser-invocable: false";
  expect(inputSkill(header, "demo", "antigravity", true)).toEqual({ name: "review", description: "检查修改", disabled: true, project: true });
  expect(inputSkill(header, "demo", "claude", false)?.disabled).toBe(false);
  expect(inputSkill("---\nuser-invocable: false\n---", "demo", "grok", false)?.disabled).toBe(true);
  expect(inputSkill("---\nname: /exit\n---", "demo", "codex", true)).toBeNull();
  expect(inputSkill("---\nname: 'exit review'\n---", "demo", "claude", true)).toBeNull();
  expect(inputSkill("---\nname: review\nuser-invocable: false", "demo", "claude", true)).toBeNull();
  expect(inputSkill("---\nname: 'review' # note\n---", "demo", "claude", true)?.name).toBe("review");
});

it("拒绝未登记的项目和不合法的发行版名", async () => {
  await expect(listInputSkills({ provider: "claude", root: "unknown" }, [])).rejects.toThrow();
  await expect(listInputSkills({ provider: "codex", wsl: true, distro: "../outside" }, [])).rejects.toThrow();
});

let home: string;
let repo: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "input-skills-"));
  repo = path.join(home, "repo");
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.stubEnv("ProgramData", path.join(home, "system"));
  vi.stubEnv("ProgramFiles", path.join(home, "apps"));
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_CLI_HOME", "GROK_HOME", "GROK_CLAUDE_SKILLS_ENABLED", "GROK_CURSOR_SKILLS_ENABLED",
    "GROK_WORKSPACE_SERVER_SKILLS_DIR", "GROK_WORKSPACE_BUNDLED_SKILLS_DIR", "GROK_WORKSPACE_BUNDLED_SKILLS_ALLOWLIST"])
    vi.stubEnv(key, undefined);
  await mkdir(path.join(repo, ".git"), { recursive: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

/** 测试数据只放在隔离的临时目录。 */
async function put(file: string, text: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

/** 创建带有效头部和正文的技能。 */
async function skill(dir: string, name: string, description = "说明") {
  await put(path.join(dir, "SKILL.md"), "---\nname: " + name + "\ndescription: " + description + "\n---\n正文");
}

it("Claude 关联工作树缺少技能目录才回退到主仓库，兼容目录联接和嵌套命令", async () => {
  const tree = path.join(home, "checkout");
  const git = path.join(repo, ".git/worktrees/checkout");
  const shared = path.join(repo, ".agents/skills/shared");
  await skill(shared, "delivery");
  await mkdir(path.join(repo, ".claude/skills"), { recursive: true });
  await symlink(shared, path.join(repo, ".claude/skills/delivery"), "junction");
  await put(path.join(tree, ".git"), "gitdir: " + git);
  await put(path.join(git, "gitdir"), path.join(tree, ".git"));
  await put(path.join(tree, ".claude/commands/tools/check.md"), "---\nname: ignored name\n---\n检查\n下一行");
  await put(path.join(tree, ".claude/commands/anthropic-skills/reserved.md"), "保留名称");
  const args = { provider: "claude", root: tree } as const;
  expect((await listInputSkills(args, [tree])).map(s => s.name)).toEqual(["delivery", "tools:check"]);
  await mkdir(path.join(tree, ".claude/skills"));
  expect(await listInputSkills(args, [tree])).toEqual([{ name: "tools:check", description: "检查", project: true, disabled: false }]);
});

it("Claude 个人优先，保留子项目重名项，仅读取启用且作用域匹配的插件", async () => {
  const config = path.join(home, "custom");
  const root = path.join(repo, "apps/web");
  vi.stubEnv("CLAUDE_CONFIG_DIR", config);
  await skill(path.join(config, "skills/review"), "review", "个人");
  await skill(path.join(repo, ".claude/skills/review"), "review", "项目");
  await skill(path.join(root, ".claude/skills/review"), "review", "嵌套");
  await skill(path.join(repo, ".agents/skills/shared"), "not-claude");
  const installPath = path.join(config, "plugins/cache/plugin");
  await put(path.join(installPath, ".claude-plugin/plugin.json"), '{"name":"tools","displayName":"Tools Suite"}');
  await skill(path.join(installPath, "skills/check"), "tools:check");
  await put(path.join(config, "settings.json"), JSON.stringify({ enabledPlugins: { "tools@local": true, "other@local": true }, skillOverrides: { "tools:check": "off" } }));
  await put(path.join(config, "plugins/installed_plugins.json"), JSON.stringify({ plugins: {
    "tools@local": [{ scope: "user", installPath }], "other@local": [{ scope: "project", projectPath: home, installPath }],
  } }));
  const list = await listInputSkills({ provider: "claude", root }, [root]);
  expect(list).toEqual([expect.objectContaining({ name: "apps/web:review", project: true }),
    expect.objectContaining({ name: "review", description: "个人", project: false }),
    expect.objectContaining({ name: "tools:check", sourceName: "Tools Suite", disabled: true })]);
});

it.runIf(process.platform === "win32")("Claude 组织技能按管理目录识别并优先于个人技能", async () => {
  await skill(path.join(home, "apps/ClaudeCode/skills/check"), "check", "组织");
  await skill(path.join(home, ".claude/skills/check"), "check", "个人");
  expect(await listInputSkills({ provider: "claude" }, [])).toEqual([
    expect.objectContaining({ name: "check", origin: "managed", description: "组织" }),
  ]);
});

it("长头部补读手动调用限制，超出上限、损坏配置与无效文件不影响其他候选", async () => {
  const base = path.join(repo, ".claude/skills");
  await put(path.join(repo, ".claude/settings.json"), "{");
  await put(path.join(base, "long/SKILL.md"), "---\n# " + "x".repeat(9000) + "\nuser-invocable: 'false'\n---\n");
  await put(path.join(base, "huge/SKILL.md"), "---\n# " + "x".repeat(66000) + "\n---\n");
  await mkdir(path.join(base, "bad/SKILL.md"), { recursive: true });
  await skill(path.join(base, "ok"), "ok");
  const args = { provider: "claude", root: repo } as const;
  const [first, second] = await Promise.all([listInputSkills(args, [repo]), listInputSkills(args, [repo])]);
  expect(first).toBe(second);
  expect(first).toEqual([expect.objectContaining({ name: "ok" }), expect.objectContaining({ name: "long", disabled: true })]);
});

it("WSL 使用发行版返回的目录，无法查询时不混入宿主机技能", async () => {
  const linux = path.join(home, "guest");
  const config = path.join(linux, "custom");
  await skill(path.join(home, ".gemini/skills/host"), "host");
  await skill(path.join(config, ".gemini/skills/guest"), "guest");
  const probe = vi.spyOn(wsl, "execInWslAsync").mockResolvedValueOnce(linux + "\n" + config).mockResolvedValueOnce(null);
  const args = { provider: "gemini", wsl: true, distro: "test" } as const;
  expect((await listInputSkills(args, [])).map(s => s.name)).toEqual(["guest"]);
  expect(await listInputSkills(args, [])).toEqual([]);
  expect(probe).toHaveBeenCalledTimes(2);
});

it("Codex 递归到仓库边界和系统目录，按配置选择插件版本并标记禁用项", async () => {
  const root = path.join(repo, "sub");
  const config = path.join(home, "config");
  vi.stubEnv("CODEX_HOME", config);
  const group = path.join(repo, ".agents/skills/group");
  await skill(path.join(group, "nested"), "nested");
  await symlink(group, path.join(group, "cycle"), "junction");
  await skill(path.join(group, ".hidden"), "hidden");
  await put(path.join(group, "plugin/.codex-plugin/plugin.json"), '{"name":"local"}');
  await skill(path.join(group, "plugin/skills/demo"), "demo");
  await skill(path.join(root, ".codex/skills/other"), "other");
  await skill(path.join(config, "skills/.system/builtin"), "builtin");
  const plugin = path.join(config, "plugins/cache/local/tools");
  await skill(path.join(plugin, "1.2.0/skills/check"), "old");
  await skill(path.join(plugin, "1.10.0/skills/check"), "check");
  await put(path.join(config, "config.toml"), '\uFEFF[plugins."tools@local"]\nenabled=true\n[[skills.config]]\nname="tools:check"\nenabled=false\n[[skills.config]]\npath="skills/.system/builtin/SKILL.md"\nenabled=false');
  const list = await listInputSkills({ provider: "codex", root }, [root]);
  expect(list.map(s => s.name)).toEqual(["local:demo", "nested", "other", "tools:check", "builtin"]);
  expect(list.filter(s => s.disabled).map(s => s.name)).toEqual(["tools:check", "builtin"]);
  expect(list[0]).toMatchObject({ sourceName: "local", project: true });
  expect(list[1].skillPath).toBe(path.join(group, "nested", "SKILL.md"));
  expect(list.at(-1)?.origin).toBe("system");
});

it("Codex 独立读取界面名与简介，元数据无效时回退，其他引擎不读取界面文件", async () => {
  const dir = path.join(repo, ".agents/skills/check");
  await put(path.join(dir, "SKILL.md"), "---\nname: test-check\ndescription: 完整说明\nmetadata:\n  short-description: 备用简介\n---");
  const ui = path.join(dir, "agents/openai.yaml");
  await put(ui, '\uFEFFinterface:\r\n  display_name: "检查 #1" # 注释\r\n  short_description: >-\r\n    检查\r\n    代码\r\npolicy:\r\n  display_name: 错误\r\n');
  const args = { provider: "codex", root: repo } as const;
  const [first] = await listInputSkills(args, [repo]);
  expect(first).toMatchObject({ name: "test-check", displayName: "检查 #1", shortDescription: "检查 代码", description: "完整说明" });
  await put(ui, "interface:\n  display_name: " + "字".repeat(65) + "\n  short_description: " + "a".repeat(1025));
  const [second] = await listInputSkills(args, [repo]);
  expect(second.displayName).toBeUndefined();
  expect(second.shortDescription).toBe("备用简介");
  await put(ui, "interface:\n  display_name: 测试\n  short_description: " + "a".repeat(1025));
  expect((await listInputSkills(args, [repo]))[0]).toMatchObject({ displayName: "测试", shortDescription: "备用简介" });
  expect(await listInputSkills({ provider: "gemini", root: repo }, [repo])).toEqual([
    { name: "test-check", description: "完整说明", project: true, disabled: false },
  ]);
});

it("Codex 由市场区分内置和独立插件，按调用名排序，配置工具开关仅影响系统目录", async () => {
  const config = path.join(home, ".codex");
  const system = path.join(config, "skills/.system");
  await skill(path.join(system, "aaa"), "aaa");
  await skill(path.join(system, "match-settings-to-the-task"), "match-settings-to-the-task");
  await skill(path.join(home, ".agents/skills/bbb"), "bbb");
  const settings = [];
  for (const [market, name] of [["openai-bundled", "a"], ["openai-bundled-alpha", "c"], ["openai-primary-runtime", "d"]]) {
    const plugin = path.join(config, "plugins/cache", market, name, "1.0.0");
    await put(path.join(plugin, ".codex-plugin/plugin.json"), JSON.stringify({ name, interface: { displayName: "名称" + name } }));
    await skill(path.join(plugin, "skills/group/example"), "run");
    settings.push('[plugins."' + name + '@' + market + '"]\nenabled=true');
  }
  await put(path.join(config, "config.toml"), settings.join("\n"));
  const args = { provider: "codex" } as const;
  const list = await listInputSkills(args, []);
  expect(list.map(s => [s.name, s.origin, s.sourceName])).toEqual([
    ["a:run", "bundled", "名称a"], ["bbb", undefined, undefined], ["c:run", "bundled", "名称c"],
    ["d:run", undefined, "名称d"], ["aaa", "system", undefined],
  ]);
  await put(path.join(config, "config.toml"), "[features]\nconfig_tools=true");
  expect((await listInputSkills(args, [])).at(-1)?.name).toBe("match-settings-to-the-task");
});

it("Gemini 只读当前项目的根和一级目录，优先 .agents 并应用扩展和禁用设置", async () => {
  await skill(path.join(repo, ".agents/skills"), "root");
  await skill(path.join(repo, ".agents/skills/a"), "my task", ">-\n  一行\n  二行");
  await skill(path.join(repo, ".gemini/skills/a"), "my task", "旧");
  await skill(path.join(repo, ".gemini/skills/sub/deep"), "deep");
  await put(path.join(home, ".gemini/settings.json"), '{"skills":{"disabled":["ROOT"]}}');
  await put(path.join(home, ".gemini/extensions/demo/gemini-extension.json"), '{"name":"demo"}');
  await skill(path.join(home, ".gemini/extensions/demo/skills/extra"), "extra");
  const list = await listInputSkills({ provider: "gemini", root: repo }, [repo]);
  expect(list).toEqual([expect.objectContaining({ name: "my-task", description: "一行 二行" }),
    expect.objectContaining({ name: "extra", sourceName: "demo" }), expect.objectContaining({ name: "root", disabled: true })]);
});

it("Codex 标准插件只读一级，旧版插件优先原生技能并补充迁移命令", async () => {
  const config = path.join(home, ".codex");
  const portable = path.join(config, "plugins/cache/test/portable/1.0.0");
  const legacy = path.join(config, "plugins/cache/test/legacy/1.0.0");
  await put(path.join(config, "config.toml"), '[plugins."portable@test"]\nenabled=true\n[plugins."legacy@test"]\nenabled=true');
  await put(path.join(portable, "plugin.json"), '{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"portable"}');
  await skill(path.join(portable, "skills/a"), "a");
  await skill(path.join(portable, "skills/a/hidden"), "hidden");
  await put(path.join(legacy, ".codex-plugin/plugin.json"), '{"name":"legacy"}');
  await skill(path.join(legacy, "skills/b"), "b", "原生");
  await skill(path.join(legacy, ".codex-plugin/migrated-command-skills/b"), "b", "迁移");
  await skill(path.join(legacy, ".codex-plugin/migrated-command-skills/c"), "c", "迁移");
  const list = await listInputSkills({ provider: "codex" }, []);
  expect(list.map(s => [s.name, s.description])).toEqual([["legacy:b", "原生"], ["legacy:c", "迁移"], ["portable:a", "说明"]]);
});

it("Grok 兼容开关、命令、递归、额外路径和屏蔽项分别生效", async () => {
  await skill(path.join(repo, ".grok/skills/group/check"), "My_Check");
  await skill(path.join(repo, ".cursor/skills/shell"), "shell");
  await skill(path.join(repo, ".cursor/skills/cursor"), "cursor");
  await skill(path.join(repo, ".claude/skills/private"), "private");
  await put(path.join(repo, ".agents/commands/legacy.md"), "# 命令");
  await skill(path.join(home, "external/skip"), "skip");
  await skill(path.join(home, "external/extra"), "extra");
  const installed = path.join(home, ".grok/installed-plugins");
  await put(path.join(installed, "registry.json"), JSON.stringify({ repos: { example: { path: installed, plugins: { tools: { subdir: "tools" } } } } }));
  await skill(path.join(installed, "tools/skills/test_plugin"), "display");
  await put(path.join(home, ".grok/config.toml"), '[compat.claude]\nskills=false\n[skills]\npaths=["~/external"]\nignore=["~/external/skip"]\ndisabled=["extra"]\n[plugins]\nenabled=["tools"]');
  const list = await listInputSkills({ provider: "grok", root: repo }, [repo]);
  expect(list.map(s => s.name)).toEqual(["my-check", "legacy", "cursor", "tools:test-plugin", "extra"]);
  expect(list[1].description).toBe("命令");
  expect(list[3]).toMatchObject({ displayName: "display", sourceName: "tools" });
  expect(list.at(-1)).toMatchObject({ origin: "configured", disabled: true });
});

it("Grok 区分服务端与内置来源，按注入清单过滤目录，优先正文首段", async () => {
  const server = path.join(home, "server");
  const bundled = path.join(home, "platform");
  vi.stubEnv("GROK_WORKSPACE_SERVER_SKILLS_DIR", server);
  vi.stubEnv("GROK_WORKSPACE_BUNDLED_SKILLS_DIR", bundled);
  vi.stubEnv("GROK_WORKSPACE_BUNDLED_SKILLS_ALLOWLIST", "one");
  await put(path.join(server, "cmd/SKILL.md"), "# 标题\n\n说明第一行\n第二行\n\n后续内容");
  await skill(path.join(bundled, "bundled__one"), "allowed");
  await skill(path.join(bundled, "two"), "hidden");
  await skill(path.join(home, ".grok/bundled/skills/item"), "default");
  const list = await listInputSkills({ provider: "grok" }, []);
  expect(list.map(s => [s.name, s.origin])).toEqual([["cmd", "server"], ["default", "bundled"], ["allowed", "bundled"]]);
  expect(list[0].description).toBe("说明第一行 第二行");
});

it("Grok 同范围重名项按目录名调用，同一文件和跨范围重名项不重复", async () => {
  const dir = path.join(repo, ".grok/skills");
  await skill(path.join(dir, "copy"), "review", "副本");
  await skill(path.join(dir, "review"), "review", "原件");
  await skill(path.join(home, ".grok/skills/other"), "review", "个人");
  await put(path.join(home, ".grok/config.toml"), '[skills]\ndisabled=["copy"]');
  await symlink(path.join(dir, "review"), path.join(dir, "second"), "junction");
  const list = await listInputSkills({ provider: "grok", root: repo }, [repo]);
  expect(list.map(s => [s.name, s.displayName, s.description, s.disabled])).toEqual([
    ["review", undefined, "原件", false], ["copy", "review", "副本", true],
  ]);
});

it("Grok 重复配置同一技能只更新来源，插件命令与插件技能各自保留调用名", async () => {
  const config = path.join(home, ".grok");
  await skill(path.join(config, "skills/deploy"), "deploy");
  await skill(path.join(config, "plugins/demo/skills/check"), "verify");
  await put(path.join(config, "plugins/demo/commands/old.md"), "---\nname: audit\n---\n说明");
  await put(path.join(config, "config.toml"), '[skills]\npaths=["~/.grok/skills/deploy"]\ndisabled=["check"]\n[plugins]\nenabled=["demo"]');
  const list = await listInputSkills({ provider: "grok" }, []);
  expect(list.map(s => [s.name, s.origin, s.displayName, s.disabled])).toEqual([
    ["deploy", "configured", undefined, false], ["demo:audit", undefined, "audit", false], ["demo:check", undefined, "verify", true],
  ]);
});

it("Antigravity 选择稳定版本和清单指定的子目录，拒绝越界路径与联接", async () => {
  const root = path.join(repo, "sub");
  const group = path.join(repo, ".agents/skills/package");
  await skill(path.join(group, "stable"), "stable");
  await skill(path.join(group, "2.0.0"), "ignored");
  await skill(path.join(repo, "shared/sub/item"), "extra");
  await skill(path.join(home, "outside"), "outside");
  await symlink(path.join(home, "outside"), path.join(repo, "escape"), "junction");
  await put(path.join(repo, ".agents/skills.json"), JSON.stringify({ entries: [{ path: "shared", include_only: ["sub/item"] }, { path: "../outside" }, { path: "escape" }] }));
  await skill(path.join(home, ".gemini/config/skills/tool"), "personal", "正确");
  await skill(path.join(home, ".agents/skills/tool"), "personal", "被覆盖");
  const plugin = path.join(repo, ".agents/plugins/installed");
  await put(path.join(plugin, ".antigravity-plugin/plugin.json"), '{"name":"tools","displayName":"Tools Suite"}');
  await put(path.join(plugin, "skills.json"), '{"entries":[{"path":"extras"}],"exclude":["skip"]}');
  await skill(path.join(plugin, "skills/skip"), "skip");
  await skill(path.join(plugin, "extras/check"), "check");
  const list = await listInputSkills({ provider: "antigravity", root }, [root]);
  expect(list.map(s => s.name)).toEqual(["stable", "extra", "tools:check", "personal"]);
  expect(list[2]).toMatchObject({ sourceName: "Tools Suite", project: true });
  expect(list.at(-1)?.description).toBe("正确");
});

it("Antigravity 命令行全局与共享技能保留来源并优先于工作区", async () => {
  await skill(path.join(home, ".gemini/antigravity-cli/skills/a"), "first");
  await skill(path.join(home, ".gemini/skills/b"), "second");
  await skill(path.join(repo, ".agents/skills/first"), "first");
  const list = await listInputSkills({ provider: "antigravity", root: repo }, [repo]);
  expect(list.map(s => [s.name, s.origin])).toEqual([["first", "global"], ["second", "shared"]]);
});

it("Antigravity 继承插件清单，按目录选择插件，保留排除和项目边界", async () => {
  await put(path.join(repo, ".agents/plugins.json"), '{"inherits":[{"path":"collection.json"}],"exclude":["hidden"]}');
  await put(path.join(repo, "collection.json"), '{"entries":[{"path":"extras","include_only":["tools","hidden","escape"]}]}');
  for (const name of ["tools", "hidden", "unused"]) {
    await put(path.join(repo, "extras", name, "plugin.json"), JSON.stringify({ name }));
    await skill(path.join(repo, "extras", name, "skills/check"), "check");
  }
  await put(path.join(home, "outside/plugin.json"), '{"name":"outside"}');
  await skill(path.join(home, "outside/skills/extra"), "extra");
  await symlink(path.join(home, "outside"), path.join(repo, "extras/escape"), "junction");
  expect(await listInputSkills({ provider: "antigravity", root: repo }, [repo])).toEqual([
    expect.objectContaining({ name: "tools:check", sourceName: "tools", project: true }),
  ]);
});
