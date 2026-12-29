// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import type { Project } from "@/types/host";
import { controlDirectory, controlModel, findControlProject, needsControlHint, resolveControlPlan, resolveControlTab } from "./ai-control";

const source = { provider: "codex", env: { terminal: "pwsh", distro: "" }, model: { id: "demo", effort: "high" } } as const;
const load = vi.fn(async () => [{ id: "demo", name: "Demo", efforts: ["high", "low"] }]);

it("批量计划按请求顺序保留引擎、模型、任务、备注与复用目标", async () => {
  const child = { id: "child" } as Project;
  const plans = await resolveControlPlan({ op: "workspace", items: [
    { task: "A", remark: "一" }, { provider: "claude", reuse: "child", task: "B", model: "demo", effort: "low", continuous: true, onApproval: "reply" },
    { provider: "claude", model: "demo", task: "C" },
  ] }, source, [child], () => ({ terminal: "wsl", distro: "Linux" }), id => id, load, async () => true);
  expect(plans[0]).toMatchObject({ launchModel: source.model, envOverride: source.env, prompt: "A", remark: "一" });
  expect(plans[1]).toMatchObject({ reuse: child, providerId: "claude", launchModel: { id: "demo", effort: "low" }, prompt: "B" });
  expect(plans[2].prompt).toBe("C");
  expect(plans.filter(plan => !plan.reuse).map(plan => plan.index)).toEqual([0, 2]);
  expect(load).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledWith("claude", child.id);
  expect(load).toHaveBeenCalledWith("claude", undefined);
});

it("只为明确指定的 Codex 会话加速，模型、强度与速度分别校验", async () => {
  const previous = { ...source.model, speed: "ultrafast" };
  const catalog = vi.fn(async () => [{ id: "demo", name: "Demo", efforts: ["high", "low"], speeds: ["fast", "custom"] }]);
  expect(await controlModel({}, "codex", previous, catalog)).toEqual(source.model);
  await expect(controlModel({ speed: "fast" }, "codex", undefined, catalog)).rejects.toThrow("Specify a model with speed");
  expect(catalog).not.toHaveBeenCalled();
  expect(await controlModel({ effort: "low" }, "codex", previous, catalog)).toEqual({ id: "demo", effort: "low" });
  expect(await controlModel({ speed: "standard" }, "codex", previous, load)).toEqual({ ...source.model, speed: "standard" });
  await expect(controlModel({ speed: "fast" }, "grok", previous, catalog)).rejects.toThrow("Codex");
  await expect(controlModel({ speed: "ultrafast" }, "codex", previous, catalog)).rejects.toThrow("standard, fast, custom");
  catalog.mockClear();
  const plans = await resolveControlPlan({ op: "workspace", items: [{ speed: "fast" }, { speed: "custom" }, {}] },
    { ...source, model: previous }, [], () => source.env, id => id, catalog, async () => true);
  expect(plans.map(p => p.launchModel?.speed)).toEqual(["fast", "custom", undefined]);
  expect(catalog).toHaveBeenCalledOnce();
});

it("找不到指定工作区或模型时整批拒绝，按模型目录选用真实档位", async () => {
  await expect(resolveControlPlan({ op: "session", agent: { task: "  --option" } }, source, [], () => source.env,
    id => id, load, async () => true)).rejects.toThrow("option");
  await expect(resolveControlPlan({ op: "workspace", items: [{ reuse: "missing" }] }, source, [], () => source.env,
    id => id, load, async () => true)).rejects.toThrow("Unknown project");
  await expect(controlModel({ effort: "max" }, "codex", source.model, load)).rejects.toThrow();
  await expect(controlModel({ model: "demo", effort: "high" }, "gemini", undefined, load)).rejects.toThrow();
  await expect(controlModel({ model: "demo", effort: "high" }, "antigravity", undefined, load)).rejects.toThrow();
  expect(await controlModel({ model: "demo", effort: "high" }, "antigravity", undefined,
    async () => [{ id: "demo", name: "Demo", efforts: ["high"], variants: { high: "demo-high" } }])).toEqual({ id: "demo-high", effort: "high" });
});

it("Claude 新会话能按目录指定长上下文模型，也能继承已有选择", async () => {
  const id = "opus[1m]";
  const choice = await controlModel({ model: id }, "claude", undefined, async () => [{ id, name: "Opus (1M context)", efforts: [] }]);
  expect(choice).toMatchObject({ id });
  expect(await controlModel({}, "claude", choice, load)).toEqual(choice);
  expect(await controlModel({}, "codex", choice, load)).toBeUndefined();
});

it("不在普通消息和原生命令上附加提示", () => {
  expect(needsControlHint("gemini", "新开 3 个工作区")).toBe(true);
  expect(needsControlHint("gemini", "源码工作区的备注改成验收")).toBe(true);
  expect(needsControlHint("antigravity", "给 wt2 改个备注")).toBe(true);
  expect(needsControlHint("gemini", "修改订单备注")).toBe(false);
  expect(needsControlHint("gemini", "开个 Claude")).toBe(true);
  expect(needsControlHint("gemini", "你跟claude说BACC")).toBe(true);
  expect(needsControlHint("gemini", "让1号跟2号说话")).toBe(true);
  expect(needsControlHint("antigravity", "告诉 #2 先等一下")).toBe(true);
  expect(needsControlHint("gemini", "2号还在跑，马上纠正它：先别发布，只做检查。")).toBe(true);
  expect(needsControlHint("codex", "马上纠正 #2")).toBe(true);
  expect(needsControlHint("gemini", "纠正这段翻译")).toBe(false);
  expect(needsControlHint("antigravity", "问问 Codex 明天吃啥")).toBe(true);
  expect(needsControlHint("gemini", "BACC")).toBe(false);
  expect(needsControlHint("gemini", "新建工作空间")).toBe(true);
  expect(needsControlHint("gemini", "给第三个页签改名")).toBe(true);
  expect(needsControlHint("gemini", "start a new chat")).toBe(true);
  expect(needsControlHint("antigravity", "填写 build 命令")).toBe(true);
  expect(needsControlHint("gemini", "把缓存加到保留项")).toBe(true);
  expect(needsControlHint("antigravity", "调整初始化命令")).toBe(true);
  for (const prompt of ["把运行按钮改成执行测试", "改构建工作目录", "恢复继承父项目的运行配置", "重置后不要执行", "查看2号的回复", "刚新开的呢", "edit build settings"])
    expect(needsControlHint("gemini", prompt)).toBe(true);
  for (const prompt of ["在当前工作区修复这个函数", "阅读 CodexFlow 源码", "运行单元测试", "检查多线程代码"])
    expect(needsControlHint("gemini", prompt)).toBe(false);
  expect(needsControlHint("antigravity", "写一个函数")).toBe(false);
  expect(needsControlHint("gemini", "/session")).toBe(false);
  expect(needsControlHint("gemini", "请问一下第三个标签页")).toBe(true);
  expect(needsControlHint("antigravity", "用管理员权限启动 Agent")).toBe(true);
  expect(needsControlHint("codex", "订阅它的任务")).toBe(true);
});

it("同名项目必须给完整目录，Linux 路径区分大小写，禁止按相对路径或网络路径导入", () => {
  const projects = ["a", "A"].map(id => ({ id, name: "demo", wslPath: "/workspace/" + id })) as Project[];
  const label = (p: Project) => p.name;
  expect(() => findControlProject(projects, "demo", label)).toThrow("Ambiguous");
  expect(findControlProject(projects, "/workspace/A/", label)).toBe(projects[1]);
  expect(findControlProject(projects, "/workspace", label)).toBeUndefined();
  const env = { terminal: "wsl", distro: "Example" } as const;
  expect(controlDirectory("/workspace/a", env, true)).toBe("\\\\wsl.localhost\\Example\\workspace\\a");
  for (const dir of ["../relative", "workspace", "/workspace/../other", "//remote/share"])
    expect(() => controlDirectory(dir, env, true)).toThrow();
});

it("跨窗口序号可能重复，不能默认选第一个窗口或回退到活动标签", () => {
  const tabs = ["main", "other"].map((windowId, i) => ({ windowId, tabNumber: i + 1, index: 3, tabId: windowId, provider: "codex" as const, name: "demo", admin: false }));
  expect(resolveControlTab(tabs, { op: "watch", tabNumber: 2 })).toBe(tabs[1]);
  expect(() => resolveControlTab(tabs, { op: "watch", tabNumber: 2, windowId: "main" })).toThrow("unique");
  expect(() => resolveControlTab(tabs, { op: "watch", index: 3 })).toThrow("unique");
  expect(resolveControlTab(tabs, { op: "watch", index: 3, windowId: "other" })).toBe(tabs[1]);
  expect(() => resolveControlTab(tabs, { op: "watch", index: 4 })).toThrow("unique");
  expect(() => resolveControlTab(tabs, { op: "watch", name: "demo" })).toThrow("unique");
  expect(resolveControlTab(tabs, { op: "watch", name: "demo", windowId: "other" })).toBe(tabs[1]);
});
