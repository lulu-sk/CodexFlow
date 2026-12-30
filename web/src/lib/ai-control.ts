// SPDX-License-Identifier: Apache-2.0
import type { Project, ProviderEnv } from "@/types/host";
import { hasEvents, type AgentPlan, type CompletionPlan, type ControlAction, type ControlResult } from "../../../electron/aiControl/protocol";
import type { ControlAutoAllow, ControlPermission } from "../../../electron/aiControl/permissions";
import type { AgentModel } from "../../../electron/providers/modelCatalog";
import { isBuiltInAgentProviderId, type BuiltInAgentProviderId } from "./providers/ids";
import { canChooseModel, canRestoreModel, chooseModel, parseModelChoice, type ModelChoice } from "./providers/model-selection";
import { resolveTabWindowId } from "./tab-window";
import { normalizePathScopeKey } from "./path-scope";
import type { ConsoleTab } from "@/app/app-shared";
import type { CodexSpeedCheck } from "./providers/model-terminal";

export type ControlLaunch = {
  index: number;
  attach?: (project: Project, tabId: string, verifySpeed?: CodexSpeedCheck) => Promise<ControlResult>;
  providerId: BuiltInAgentProviderId;
  envOverride: Required<ProviderEnv>;
  launchModel?: ModelChoice;
  prompt?: string;
  remark?: string;
  reuse?: Project;
  controlId?: string;
  authorized: () => Promise<boolean>;
};

/** 一次请求可能涉及多项授权，批量创建也只问一次。范围由实际匹配到的项目和终端决定。 */
export function controlReviews(action: ControlAction, allowed: ControlAutoAllow,
  context: { outside?: boolean; adding?: boolean; admin?: boolean; child?: boolean; resume?: "open" | "reuse" | "read"; crossGroup?: boolean } = {}) {
  const pending = new Set<ControlPermission>();
  /** 单项放行不能连带授权同一请求中的其他操作。 */
  const check = (key: ControlPermission) => {
    if (allowed[key] !== true) pending.add(key);
  };
  /** 随任务返回一次结果和主动读取其他轮的内容分开授权。 */
  const reviewPlan = (plan: CompletionPlan, prompt?: string) => {
    if (/^\s*[/!]/.test(prompt ?? "")) check("command");
    if (plan.continuous && (action.op === "send" || hasEvents(plan, "reply"))) check("continuous");
    if (!prompt && !plan.continuous && (plan.onComplete === "reply" || plan.onError === "reply")) check("read");
    if (plan.onQuestion === "reply") check("answer");
    if (plan.onApproval === "reply") check("approve");
  };
  if (context.admin || (action.op === "session" || action.op === "terminal") && action.admin) check("admin");
  if (action.op === "resume") {
    check("history");
    if (context.outside) check("crossMessage");
    if (context.resume === "read") check("read");
    if (context.resume === "open") {
      if (context.child || !context.crossGroup) check("create");
      if (context.crossGroup) check("crossCreate");
    }
    if (context.resume && action.task) {
      if (!context.outside) check("local");
      reviewPlan(action, action.task);
    }
  } else if (action.op === "session" || action.op === "terminal" || action.op === "workspace") {
    if (context.child || (!context.adding && !context.outside && action.op !== "terminal")) check("create");
    if (context.adding) check("addProject");
    else if (context.outside) check("crossCreate");
    if (action.op === "session") reviewPlan(action, action.agent.task);
    if (action.op === "workspace") for (const item of action.items) reviewPlan(item, item.task);
  } else if (action.op === "setup") {
    check(action.change ? "manageSetup" : "readSettings");
  } else if (action.op === "build" || action.op === "run") {
    if (action.read) check("readSettings");
    if (action.save) check("save");
  } else {
    if (context.outside) check("crossMessage");
    else if (action.op === "send" || action.op === "watch" || action.op === "rename" || action.op === "close") check("local");
    if (action.op === "latest") check("read");
    if (action.op === "interrupt") check("interrupt");
    if (action.op === "send" || action.op === "watch") reviewPlan(action, action.op === "send" ? action.text : undefined);
  }
  return [...pending];
}

/** 只接受当前组中精确匹配的节点，找不到时绝不改用前台项目。 */
export function controlProject(group: Project[], id: string): Project {
  const project = group.find(item => item.id === id);
  if (!project) throw new Error("Unknown project ID. Check status first.");
  return project;
}

/** Windows 盘符与挂载路径按同一目录处理，Linux 文件名保留大小写。 */
function directoryKey(path: string) {
  const value = path.replace(/\\/g, "/");
  if (/^(?:[a-z]:\/|\/mnt\/[a-z](?:\/|$))/i.test(value)) return normalizePathScopeKey(value);
  return value.replace(/\/+$/, "") || "/";
}

/** 只精确匹配目录或显示名，新路径单独检查添加项目的授权。 */
export function findControlProject(projects: Project[], dir: string, label: (p: Project) => string): Project | undefined {
  const key = directoryKey(dir);
  const matches = projects.filter(p => [p.winPath, p.wslPath].some(path => path && directoryKey(path) === key)
    || (!/[\\/]/.test(dir) && (p.name === dir || label(p) === dir)));
  if (matches.length > 1) throw new Error("Ambiguous project. Specify its absolute path");
  return matches[0];
}

/** 新项目沿用项目选择器的宿主路径，只接受本地绝对路径及当前 WSL 发行版。 */
export function controlDirectory(dir: string, env: Required<ProviderEnv>, windows: boolean): string {
  const path = dir.replace(/\\/g, "/");
  if (/(?:^|\/)\.{1,2}(?:\/|$)|[\u202a-\u202e\u2066-\u2069]/i.test(path) || path.startsWith("//")) throw new Error("Invalid directory");
  if (windows) {
    const mount = /^\/mnt\/([a-z])(?:\/(.*))?$/i.exec(path);
    if (mount) return (mount[1].toUpperCase() + ":/" + (mount[2] || "")).replace(/\//g, "\\");
    if (/^[a-z]:\//i.test(path)) return path.replace(/\//g, "\\");
    if (path.startsWith("/") && env.terminal === "wsl" && /^[\w.-]+$/.test(env.distro))
      return "\\\\wsl.localhost\\" + env.distro + path.replace(/\//g, "\\");
  } else if (path.startsWith("/")) return path;
  throw new Error("Use an existing project name or an absolute local directory for this environment");
}

/** 固定编号跟随标签，窗口位置仍计入普通终端、工具页和已退出的会话。 */
export function controlTabs(tabs: ConsoleTab[], bindings: Record<string, string>) {
  const positions = new Map<string, number>();
  return tabs.flatMap(tab => {
    const windowId = resolveTabWindowId(tab);
    const index = (positions.get(windowId) || 0) + 1;
    positions.set(windowId, index);
    if (tab.kind === "git" || !isBuiltInAgentProviderId(tab.providerId) || !bindings[tab.id]) return [];
    return [{ tabNumber: tab.tabNumber, index, windowId, tabId: tab.id, name: tab.name, provider: tab.providerId, admin: !!tab.admin }];
  });
}

/** 编号失效时禁止改按位置查找，跨窗口的同名或同位置也不能猜测。 */
export function resolveControlTab(tabs: ReturnType<typeof controlTabs>, action: Extract<ControlAction, { op: "send" | "watch" | "latest" }>) {
  const matches = tabs.filter(tab => (!action.windowId || tab.windowId === action.windowId)
    && (action.tabId ? tab.tabId === action.tabId : action.name ? tab.name === action.name
      : action.tabNumber !== undefined ? tab.tabNumber === action.tabNumber : tab.index === action.index));
  if (matches.length !== 1) throw new Error("No unique agent for this target. Do not substitute another tab. Check tabs and specify tabId");
  return matches[0];
}

/** 按目标目录校验显式选择。未指定模型时，同引擎优先继承会话已知的选择。 */
export async function controlModel(item: AgentPlan, provider: BuiltInAgentProviderId, inherited: ModelChoice | undefined,
  load: () => Promise<AgentModel[]>): Promise<ModelChoice | undefined> {
  const previous = parseModelChoice(inherited, provider);
  if (!item.model && !item.effort && !item.speed) return previous;
  if (item.speed && !item.model && !previous) throw new Error("Specify a model with speed");
  const models = await load();
  const model = item.model ? models.find(m => m.id === item.model)
    : previous && models.find(m => canRestoreModel(provider, m, previous));
  if (!model || (item.effort && (!model.efforts.includes(item.effort) || provider === "gemini"
    || (provider === "antigravity" && !model.variants?.[item.effort]))))
    throw new Error("Unsupported model or effort. Check models " + provider);
  const choice = parseModelChoice(chooseModel(model, item.effort ?? (model.id === previous?.id ? previous.effort : undefined)), provider);
  if (!choice) throw new Error("Invalid model ID");
  if (item.speed) {
    if (provider !== "codex") throw new Error("Speed requires Codex");
    if (item.speed !== "standard" && !model.speeds?.includes(item.speed))
      throw new Error("Unsupported speed for " + model.id + ". Use " + ["standard", ...(model.speeds ?? [])].join(", "));
    choice.speed = item.speed;
  }
  return choice;
}

/** 在产生任何副作用前校验整份计划，同一引擎和目录共用一次查询。 */
export async function resolveControlPlan(
  action: Extract<ControlAction, { op: "session" | "workspace" }>,
  source: { provider: BuiltInAgentProviderId; model?: ModelChoice; env: Required<ProviderEnv> },
  children: Project[],
  getEnv: (provider: string) => Required<ProviderEnv>,
  command: (provider: string) => string,
  load: (provider: BuiltInAgentProviderId, projectId?: string) => Promise<AgentModel[]>,
  authorized: ControlLaunch["authorized"],
  controlId?: string,
): Promise<ControlLaunch[]> {
  const catalogs = new Map<string, Promise<AgentModel[]>>();
  const items = action.op === "session" ? [action.agent] : action.items;
  return Promise.all(items.map(async (item, index) => {
    const providerId = item.provider ?? source.provider;
    const same = providerId === source.provider;
    const envOverride = same ? source.env : getEnv(providerId);
    if (!canChooseModel(providerId, command(providerId))) throw new Error("Custom launch command: " + providerId);
    if (item.task?.trimStart().startsWith("-")) throw new Error("Task must not start with an option");
    const reuse = item.reuse ? controlProject(children, item.reuse) : undefined;
    const launchModel = await controlModel(item, providerId, same ? source.model : undefined, () => {
      const key = providerId + ":" + (reuse?.id ?? "");
      if (!catalogs.has(key)) catalogs.set(key, load(providerId, reuse?.id));
      return catalogs.get(key)!;
    });
    return { index, providerId, envOverride, launchModel, prompt: item.task, remark: item.remark, reuse, authorized, controlId };
  }));
}

/** 只给缺少启动提示的引擎补充应用内操作说明，不改写原生命令。 */
export function needsControlHint(provider: string, text: string): boolean {
  if (!isBuiltInAgentProviderId(provider) || /^\s*[/!]/.test(text)) return false;
  return /保留项|初始化命令|重置后|(?:构建|运行|编译|build|run)\s*(?:命令|配置|设置|参数|按钮|工作目录|环境变量)|\b(?:build|run|setup) (?:commands?|settings?|config)|retained (?:files?|folders?)\b/i.test(text)
    || /(?:新建|创建|新增|打开|启动|开|建|加|删|重置|合并|复用|回收|改|设置|配置|管理|查看|列出).{0,12}(?:工作区|工作空间|工作树|worktrees?|workspaces?)|(?:工作区|工作树|worktrees?).{0,6}(?:保留|初始化|设置|配置|重置|合并|删除|继承)|(?:工作区|工作空间|工作树|wt\d+).{0,12}备注/i.test(text)
    || /会话|对话|标签页?|页签|终端|管理员|订阅|智能体|刚才那个|刚新开的|(?:新建|创建|打开|启动|开|跟|给|告诉|问|转告|发给|让|联系|通知|找|纠正|中断|关闭|改名|\b(?:tell|ask|message|send to)\b).{0,8}(?:codex|claude|gemini|grok|antigravity|\d+\s*号|#\d+)|(?:\d+\s*号|#\d+).{0,8}(?:回复|进度|任务|改名|纠正|说)|\b(?:agents?|tabs?|terminals?|subscribe|worktrees?|workspaces?|sessions?|chats?|threads?)\b/i.test(text);
}
