// SPDX-License-Identifier: Apache-2.0
import { AppWindow, BookOpen, Cpu, FileText, Folder, GitBranch, History, Layers, type LucideIcon } from "lucide-react";
import { joinWinAbs } from "@/lib/wsl";
import { searchAtItems } from "@/lib/atSearch";
import type { PathReference } from "@/lib/renderer-draft-recovery";
import type { HistorySummary } from "@/types/host";
import { isBuiltInAgentProviderId } from "@/lib/providers/ids";
import i18n from "@/i18n/setup";
import { inputScorer } from "../../../electron/inputSearch";
import type { InputWindow } from "../../../electron/inputTools";

export type InputPage = "add" | "ref" | "skills" | "actions" | "files" | "rules" | "history" | "projects" | "excerpt" | "windows";
export type InputPath = { path: string; directory?: boolean; rule?: boolean; reference?: PathReference };
export type InputRow = {
  name: string; icon: LucideIcon; hint?: string; description?: string; disabled?: string;
  to?: InputPage; pick?: "files" | "folder"; resource?: InputPath; session?: HistorySummary; application?: InputWindow;
  text?: string; skill?: string; skillPath?: string; command?: string; shortDescription?: string; searchText?: string; alias?: string;
};

/** 无标题窗口用应用名兜底，只有进程的条目不虚构窗口信息。 */
export function applicationRow(item: InputWindow): InputRow {
  return { name: item.title || item.app, icon: item.handle ? AppWindow : Cpu, hint: item.title ? item.app : undefined,
    application: item, searchText: [item.title, item.app, item.pid, item.handle, item.className, item.path].join(" ").toLowerCase() };
}

/** 只为可见行和实际插入的应用生成完整说明。 */
export function applicationInfo(item: InputWindow) {
  const t = i18n.getFixedT(null, "terminal", "inputTools");
  return t(item.handle ? "windowInfo" : "processInfo", { ...item, pid: String(item.pid), path: item.path || t("unknown") });
}

/** Codex 未提供显示名时，把调用名分词展示，保留插件前缀和常见缩写。 */
function codexTitle(name: string) {
  return name.replace(/[-_]+/g, " ").replace(/:/g, ": ").replace(/\b[a-z]+\b/g, (word, index) => {
    if (word === "cli" || word === "pr") return word.toUpperCase();
    return index && word === "to" ? word : word[0].toUpperCase() + word.slice(1);
  });
}

/** 标题、命令和应用名按最高分排序，路径、进程号等仍可直接搜索。 */
export function rankInputRows(rows: InputRow[], query: string) {
  const score = inputScorer(query);
  const needle = query.trim().toLowerCase();
  return rows.map(row => {
    if (row.application && String(row.application.pid) === needle) return { row, value: Number.MAX_SAFE_INTEGER };
    const name = row.command?.slice(1) || row.skill?.slice(1) || row.hint;
    const value = Math.max(score(row.name), score(name), score(row.alias), score(row.resource?.path));
    return { row, value: value || ((row.searchText ?? row.description?.toLowerCase())?.includes(needle) ? 0.5 : 0) };
  }).filter(item => item.value > 0).sort((a, b) => b.value - a.value ||
    Number(!!b.row.application?.handle) - Number(!!a.row.application?.handle) ||
    (a.row.name < b.row.name ? -1 : a.row.name > b.row.name ? 1 : 0)).map(item => item.row);
}

/** 仅为当前打开的来源读取数据，历史正文等选定会话后再加载。 */
export async function inputResources(page: InputPage, query: string, provider: string, root?: string, wsl?: boolean,
  distro?: string, directory?: boolean, session?: HistorySummary): Promise<InputRow[]> {
  const t = i18n.getFixedT(null, "terminal", "inputTools");
  const { utils, history, projects, gitWorktree } = window.host;
  if (page === "windows") {
    const result = await utils.inputWindows();
    if (!result.ok) throw Error();
    // 有标题的窗口保持桌面前后顺序，无窗口进程按应用名排列。
    return (result.items || []).sort((a, b) => Number(!!b.handle) - Number(!!a.handle) ||
      Number(!!b.title) - Number(!!a.title) || (a.handle ? 0 : a.app.localeCompare(b.app))).map(applicationRow);
  }
  if (page === "skills" || page === "actions") {
    if (!isBuiltInAgentProviderId(provider)) return [];
    const result = await utils.inputSkills({ provider, root, wsl, distro });
    if (!result.ok) throw Error();
    const codex = provider === "codex";
    const builtin = t("builtin"), project = t("project"), personal = t(codex ? "localFile" : "personal"), disabled = t("disabled");
    return (result.items || []).map(item => {
      const name = item.displayName || (codex ? codexTitle(item.name) : item.name);
      const skill = (codex ? "$" : "/") + item.name;
      const { origin, sourceName, description, shortDescription } = item;
      const hint = origin === "system" || origin === "bundled" ? builtin
        : sourceName ? t(provider === "gemini" ? "extensionSource" : "pluginSource", { name: sourceName })
        : origin ? t(origin) : item.project ? project : personal;
      // 长介绍只在载入列表时处理一次，移动选中项和逐字筛选都复用结果。
      const searchText = [name, skill, hint, page === "skills" ? shortDescription : "", page === "skills" ? description : ""].join(" ").toLowerCase();
      return { name, icon: Layers, skill, skillPath: item.skillPath, hint, description, shortDescription, searchText,
        disabled: item.disabled ? disabled : undefined };
    });
  }
  if (page === "ref" && query) {
    const [files, rules, sessions, paths] = await Promise.all([
      inputResources("files", query, provider, root), inputResources("rules", query, provider, root),
      inputResources("history", query, provider, root).catch(() => []), inputResources("projects", query, provider, root).catch(() => []),
    ]);
    const matches = rankInputRows(paths, query);
    return [...rules, ...files.filter(file => !rules.some(rule => rule.resource?.path === file.resource?.path)).slice(0, 20),
      ...sessions.slice(0, 10), ...matches.slice(0, 10)];
  }
  if (page === "files" || page === "rules") {
    const items = await searchAtItems(query, page === "rules" ? "rule" : directory ? "dirs" : "files", 50);
    // 个人项目规则常被 Git 忽略，根目录按已知文件名额外核对。
    if (page === "rules" && root) {
      const names = ["AGENTS.override.md", "AGENTS.md", "CLAUDE.md", "GEMINI.md"].filter(name =>
        name.toLowerCase().includes(query.toLowerCase()) && !items.some(({ item }) => item.path === name));
      const found = await Promise.all(names.map(name => utils.pathExists(joinWinAbs(root, name))));
      names.forEach((name, i) => {
        if (found[i].isFile) items.unshift({ score: 0, item: { id: name, title: name, categoryId: "rule", path: name, icon: "ScrollText" } });
      });
    }
    return items.map(({ item }) => {
      const rule = item.categoryId === "rule", folder = !rule && item.isDir;
      return { name: item.title, icon: rule ? BookOpen : folder ? Folder : FileText, description: item.path,
        resource: { path: item.path || item.title, rule, directory: folder } };
    });
  }
  if (page === "projects") {
    const [result, git] = await Promise.all([projects.list(), root ? gitWorktree?.statusBatch([root]) : undefined]);
    if (!result.ok) throw Error();
    const entries = new Map<string, InputRow>();
    const projectLabel = t("project"), treeLabel = t("tree");
    for (const p of result.projects || []) {
      entries.set(p.winPath.replaceAll("/", "\\").toLowerCase(), { name: p.name, description: p.winPath, icon: Folder, hint: projectLabel,
        resource: { path: p.winPath, reference: { id: p.id, title: p.name, kind: "project" } } });
    }
    for (const tree of git?.items?.[0]?.worktrees || []) {
      if (tree.prune) continue;
      const path = tree.worktree.replaceAll("/", "\\"), key = path.toLowerCase();
      const name = tree.branch?.replace(/^refs\/heads\//, "") || path.split("\\").pop() || path;
      entries.set(key, { name, description: path, icon: GitBranch, hint: treeLabel, alias: entries.get(key)?.name, resource: { path,
        reference: { id: entries.get(key)?.resource?.reference?.id || path, title: name, kind: "worktree" } } });
    }
    return [...entries.values()];
  }
  if (page === "history") {
    const result = await history.list({ scope: "all_sessions", limit: 50, query });
    if (!result.ok) throw Error();
    return (result.sessions || []).map(item => ({ name: item.title || item.id, description: new Date(item.date).toLocaleString() + " · " + (item.preview || ""),
      hint: item.providerId, icon: History, session: item, to: "excerpt" }));
  }
  if (page === "excerpt" && session) {
    const { messages } = await history.read({ filePath: session.filePath, providerId: session.providerId });
    return messages.filter(m => m.role === "user" || m.role === "assistant").flatMap(m => {
      const text = m.content.filter(part => ["text", "input_text", "output_text"].includes(part.type) && !part.tags?.includes("developer")).map(part => part.text).join("\n");
      return text.trim() ? [{ name: t(m.role), icon: FileText, description: text, text }] : [];
    });
  }
  return [];
}
