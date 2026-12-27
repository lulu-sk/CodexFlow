// SPDX-License-Identifier: Apache-2.0
import { confirmAction, showNotice } from "@/lib/message-dialog";
import { saveConsoleSession } from "@/lib/console-session";
import { filterHistoryMessages } from "@/features/history/detail-query";
import icon from "../../build/icons/icon-64.png";

const recording = new URLSearchParams(location.search).get("recording");
document.head.append(Object.assign(document.createElement("link"), { rel: "icon", href: icon }));
const demo = recording ? await import("./recording/mount.jsx") : null;
const recovery = !recording && new URLSearchParams(location.search).get("recovery") === "1";
const accounts = !demo && !recovery && new URLSearchParams(location.search).has("accounts") ? await import("./accounts/panel.jsx") : null;

const projects = ["sample-app", "docs-site", "web-client", "tools"].map((name, index) => ({
  name, id: "project-" + index, winPath: "C:\\workspace\\" + name,
  wslPath: "/mnt/c/workspace/" + name, hasDotCodex: true, explicitlyAdded: true,
  createdAt: Date.now() - 86400000, lastOpenedAt: Date.now() - index * 3600000
}));
const settings = {
  theme: "dark", terminal: "pwsh", codexCmd: "codex",
  history: { wslStartupPromptAnswered: true }, messageSendShortcut: "ctrl_enter"
};
const examples = [
  ["终端标签页的权限设计", "能不能单独打开一个管理员终端，其他标签页照常使用？", "可以。新建时选择管理员权限，确认后只在新标签页中生效。", "历史会话怎么继续？", "在右侧项目历史中右键点击会话，或打开历史详情，选择继续对话旁的箭头。"],
  ["检查构建脚本中的权限问题", "帮我定位构建失败的原因。", "构建日志显示目标目录无法写入。可以先核对目录权限。"],
  ["优化历史详情的窄栏布局", "在较窄的窗口如何保留继续对话？", "把常用操作留在工具栏，其余选项放进下拉菜单。"],
  ["项目启动流程整理", "整理一下项目的启动流程。", "先选中项目，再选择需要的引擎，点击加号新建标签页。"]
];
const records = projects.flatMap(project => examples.map(([title,...messages], i) => {
  const id = crypto.randomUUID();
  const date = Date.now() - [1000,600000,3600000,86400000][i];
  return {
    providerId:i === 1 ? "claude" : "codex", id, resumeId:id, resumeMode:"modern", runtimeShell:"windows",
    title, preview:title, dirKey:project.winPath, filePath:"history/" + id + ".jsonl", date,
    messages: messages.map((text, index) => ({
      role:index % 2 ? "assistant" : "user", timestamp:new Date(date + index * 100).toISOString(),
      content:[{type:index % 2 ? "output_text" : "input_text", text}]
    }))
  };
}));
/** 提供只存在于预览中的历史记录。 */
async function listHistory({projectWinPath,query,favoritesOnly}) {
  const sessions = records.filter(item => (!projectWinPath || item.dirKey === projectWinPath)
    && !favoritesOnly && (!query || item.title.includes(query)));
  return {ok:true, sessions};
}

const queries = new Map();
/** 用真实历史筛选器生成小型内存索引。 */
async function detailQuery({ token, query }) {
  const record = records.find(item => item.id === token);
  const { messages: views, matches } = filterHistoryMessages(record, query.filter, query.search, query.mode);
  queries.set(token, views);
  return { ok: true, value: {
    views, matches, queryId: token, groups: [], inputKeys: [],
    inlineImages: { hiddenImageItemKeys: new Set(), hiddenTextItemKeys: new Set(), matchesByTextItemKey: new Map() }
  } };
}

/** 提供详情标题和类型，正文已在查询时随结果返回。 */
async function detailOpen({ filePath }) {
  const record = records.find(item => item.filePath === filePath);
  return { ok: true, value: {
    ...record, version: "1", token: record.id, skippedLines: 0, textSize: 256, dependencies: [],
    messageCount: record.messages.length, types: { input_text: true, output_text: true }
  } };
}

/** 浏览器预览不调用本机终端或操作系统授权。 */
async function external({ admin, winPath, terminal }) {
  if (admin && !(await confirmAction({ title: "模拟授权 · 允许打开管理员窗口？", confirmLabel: "允许" }))) return { ok: false, error: "UAC_CANCELLED" };
  showNotice(["模拟外部窗口", terminal, winPath, admin ? "管理员权限" : "普通权限"].join("\n"));
  return { ok: true };
}

const sessions = new Map();
/** 只在浏览器内回显内容。 */
function output(session, text) {
  session.history += text;
  for (const callback of session.listeners) callback(text);
}
const pty = {
  /** 创建演示终端，让原有终端组件接收文本。 */
  async openWSLConsole({ winPath, terminal, startupCmd, admin }) {
    if (admin && !(await confirmAction({ title: "模拟授权 · 允许新建管理员标签页？", confirmLabel: "允许" }))) throw new Error("UAC_CANCELLED");
    const shell = !startupCmd;
    const id = crypto.randomUUID();
    const prompt = shell ? "PS " + winPath + "> " : "› ";
    const title = shell ? "PowerShell 7" : startupCmd.split(' ')[0];
    const previous = records.find(item => startupCmd?.includes(item.id));
    const banner = admin
      ? "\x1b[33m管理员权限 · 仅本次会话（模拟）\x1b[0m"
      : "普通权限 · 模拟会话";
    const identity = accounts?.terminalLabel(startupCmd);
    const history = demo && !shell && !previous && !admin ? demo.terminal : [
      "\x1b[1m" + title + "\x1b[0m  ·  " + winPath,
      ...(identity ? [identity] : []),
      banner, "",
      ...(previous ? [
        "已继续对话 · " + previous.title, "",
        ...previous.messages.map(message => (message.role === "user" ? "› " : "• ") + message.content[0].text)
      ] : shell ? [
        prompt + "whoami /groups",
        admin ? "Mandatory Label\\High Mandatory Level" : "Mandatory Label\\Medium Mandatory Level"
      ] : [
        prompt + "查看当前项目的运行权限",
        "",
        admin ? "• 当前代理以管理员身份运行。" : "• 当前代理使用普通权限。"
      ]),
      "", prompt
    ].join("\r\n");
    sessions.set(id, { prompt, history, admin, draft: "", listeners: new Set() });
    if (recovery && !shell && !previous && !admin) {
      const session = sessions.get(id);
      session.history = "";
      session.preview = modules.recoveryPreview.connect(id, text => output(session, text));
    }
    return { id, terminal };
  },
  /** 绑定现有的终端渲染器。 */
  onData(id, handler, backlog) {
    const session = sessions.get(id);
    if (backlog && session) handler(session.history);
    session?.listeners.add(handler);
    return () => session?.listeners.delete(handler);
  },
  /** 接住键盘输入和底部发送操作，任何输入都只做模拟。 */
  write(id, text) {
    const session = sessions.get(id);
    if (!session) return;
    if (session.preview?.input(text)) return;
    for (const key of text.replace(/\x1b\[[0-9;?]*[a-zA-Z~]/g, "")) {
      if (key === "\r" || key === "\n") {
        let answer = "模拟输入已接收，未执行。";
        if (/^whoami( \/groups)?$/i.test(session.draft.trim()))
          answer = session.admin ? "High Mandatory Level · 管理员权限" : "Medium Mandatory Level · 普通权限";
        output(session, "\r\n" + answer + "\r\n" + session.prompt);
        session.draft = "";
      } else if (key === "\x7f" && session.draft) {
        session.draft = session.draft.slice(0,-1);
        output(session, "\b \b");
      } else if (key >= " " && key !== "\x7f") {
        session.draft += key;
        output(session, key);
      }
    }
  },
  /** 释放已关闭会话。 */
  close(id) { sessions.get(id)?.preview?.close(); sessions.delete(id); },
  /** 尺寸由浏览器里的终端组件处理。 */
  resize() {}
};
/** 返回仅供预览的项目。 */
async function listProjects() { return { ok: true, projects }; }
const bootId = crypto.randomUUID();
const modules = {
  capture: {
    bind: async () => {}, onShortcut: () => () => {}, onShortcutConflict: () => () => {},
    /** 浏览器预览没有原生录制会话，保留主窗口的订阅和清理接口。 */
    takeRecoveryNotices: async () => [],
    onRecording: () => () => {}, recording: () => {},
    throughPins: async () => 0,
    /** 浏览器里只打开模拟选区，永远不请求桌面权限。 */
    async desktop() {
      if (demo) demo.selectArea();
      else showNotice("请在录屏交互预览中试用框选和录屏。");
      return null;
    }
  },
  app: { bootId, getBrandAssets: async () => ({ok:true, iconDataUrl:icon}) },
  settings: { get: async () => settings, update: async patch => Object.assign(settings,patch) },
  env: { getMeta: async () => ({ok:true, isDev:false}) },
  i18n: { getLocale: async () => ({ok:true,locale:"zh"}) },
  projects: { list: listProjects, scan: listProjects, touch: async () => ({ok:true}) },
  dirTree: { get: async () => ({ok:true, store:{
    version:1, rootOrder:[], parentById:{}, childOrderByParent:{}, expandedById:{}, labelById:{}
  }}) },
  utils: { openExternalConsole: external, pathExists: async () => ({ok:true,exists:true}) },
  history: {
    list: listHistory, detailOpen, detailQuery, detailCancel: async () => {}, listFavorites: async () => ({ ok: true, items: [] }),
    /** 按当前筛选结果读取正文。 */
    detailPage: async ({ queryId, indices }) => ({ ok: true, value: indices.map(index => queries.get(queryId)[index]) }),
    /** 释放已关闭详情的查询。 */
    detailClose: async ({ token }) => queries.delete(token)
  },
  gitWorktree: {
    /** 显示模拟外部终端。 */
    openTerminal: (winPath, admin) => external({ winPath, admin, terminal: "Git Bash" }),
    statusBatch: async dirs => ({ok:true,items:dirs.map(dir => ({
      dir, exists:true, isDirectory:true, isInsideWorkTree:true, isRepoRoot:true,
      repoRoot:dir, branch:"main", detached:false, isWorktree:false
    }))})
  },
  pty
};
if (window.host || !import.meta.env.DEV) throw new Error("只能在独立开发浏览器中预览");
if (accounts) {
  settings.providers = { activeId: accounts.firstEngine, items: [], env: {} };
  Object.assign(modules, accounts.previewHost);
  if (new URLSearchParams(location.search).has("v1")) accounts.useAccountFixtures(modules);
  modules.app.onTrayCommand = accounts.openSettings;
  document.title = "CodexFlow · 账号与额度交互预览";
}
window.host = modules;
if (recovery) {
  if (new URLSearchParams(location.search).get("theme") === "light") settings.theme = "light";
  settings.gitWorktree = { autoCommitEnabled: false };
  modules.previewImage = path => /[\\/]icon-64[.]png$/i.test(path) ? icon : "";
  modules.recoveryPreview = await import("./recovery");
  modules.recoveryPreview.prepare(projects[0]);
}
saveConsoleSession({
  version: 1, bootId, savedAt: Date.now(), tabsByProject: {}, ptyByTab: {},
  windowUiStateById: { main: { selectedProjectId: projects[0].id, activeTabIdByProject: {}, showHistoryPanel: true } }
});
await import("../src/main.tsx");
demo?.mount(recording);
modules.recoveryPreview?.mount();
