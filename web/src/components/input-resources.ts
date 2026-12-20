// SPDX-License-Identifier: Apache-2.0
import { AppWindow, BookOpen, FileText, Folder, GitBranch, History, Layers, type LucideIcon } from "lucide-react";
import { joinWinAbs } from "@/lib/wsl";
import { searchAtItems } from "@/lib/atSearch";
import type { PathReference } from "@/lib/renderer-draft-recovery";
import type { HistorySummary } from "@/types/host";
import { isBuiltInAgentProviderId } from "@/lib/providers/ids";
import i18n from "@/i18n/setup";

export type InputPage = "add" | "ref" | "skills" | "actions" | "files" | "rules" | "history" | "projects" | "excerpt" | "windows";
export type InputPath = { path: string; directory?: boolean; rule?: boolean; reference?: PathReference };
export type InputRow = {
  name: string; icon: LucideIcon; hint?: string; description?: string; disabled?: string;
  to?: InputPage; pick?: "files" | "folder"; resource?: InputPath; session?: HistorySummary;
  text?: string; skill?: string; command?: string;
};

/** 仅为当前打开的来源读取数据，历史正文等选定会话后再加载。 */
export async function inputResources(page: InputPage, query: string, provider: string, root?: string, wsl?: boolean,
  distro?: string, directory?: boolean, session?: HistorySummary): Promise<InputRow[]> {
  const t = i18n.getFixedT(null, "terminal", "inputTools");
  const { utils, history, projects, gitWorktree } = window.host;
  if (page === "windows") {
    const result = await utils.inputWindows();
    if (!result.ok) throw Error();
    return (result.items || []).map(item => {
      const description = t("windowInfo", { ...item, pid: String(item.pid), path: item.path || t("unknown") });
      return { name: item.title, icon: AppWindow, hint: item.app, description, text: description + "\n" };
    });
  }
  if (page === "skills" || page === "actions") {
    if (!isBuiltInAgentProviderId(provider)) return [];
    const result = await utils.inputSkills({ provider, root, wsl, distro });
    if (!result.ok) throw Error();
    return (result.items || []).map(skill => ({ name: skill.name, icon: Layers, description: skill.description,
      skill: (provider === "codex" ? "$" : "/") + skill.name, hint: t(skill.project ? "project" : "personal"),
      disabled: skill.disabled ? t("disabled") : undefined }));
  }
  if (page === "ref" && query) {
    const [files, rules, sessions, paths] = await Promise.all([
      inputResources("files", query, provider, root), inputResources("rules", query, provider, root),
      inputResources("history", query, provider, root).catch(() => []), inputResources("projects", query, provider, root).catch(() => []),
    ]);
    const needle = query.toLowerCase();
    const matches = paths.filter(row => (row.name + " " + row.description).toLowerCase().includes(needle));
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
    for (const p of result.projects || []) {
      entries.set(p.winPath.replaceAll("/", "\\").toLowerCase(), { name: p.name, description: p.winPath, icon: Folder, hint: t("project"),
        resource: { path: p.winPath, reference: { id: p.id, title: p.name, kind: "project" } } });
    }
    for (const tree of git?.items?.[0]?.worktrees || []) {
      if (tree.prune) continue;
      const path = tree.worktree.replaceAll("/", "\\"), key = path.toLowerCase();
      const name = tree.branch?.replace(/^refs\/heads\//, "") || path.split("\\").pop() || path;
      entries.set(key, { name, description: path, icon: GitBranch, hint: t("tree"), resource: { path,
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
