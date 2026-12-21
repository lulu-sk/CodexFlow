// SPDX-License-Identifier: Apache-2.0
import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { parse } from "smol-toml";
import { toFsPathKey } from "../git/pathKey";
import type { BuiltInAgentProviderId } from "./yolo-presets";

type SkillOrigin = {
  origin?: "system" | "bundled" | "managed" | "global" | "shared" | "server" | "configured";
  sourceName?: string;
};
export type InputSkill = SkillOrigin & {
  name: string; description: string; project: boolean; disabled: boolean;
  displayName?: string; shortDescription?: string; skillPath?: string;
};
export type SkillSource = SkillOrigin & {
  dir: string; project: boolean; depth: number; self?: boolean; commands?: boolean;
  plugin?: string; nested?: string; exclude?: string[]; boundary?: string;
  allow?: Set<string>; local?: boolean;
};
export type SkillOptions = {
  sources: SkillSource[]; disabled: Set<string>; ignore: string[];
  rules: { path?: string; name?: string; enabled: boolean }[];
};

/** 小批并发，结果顺序与读取完成的先后无关。 */
export async function mapSkills<T, R>(items: T[], read: (item: T) => Promise<R>, batch = 12): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += batch) results.push(...await Promise.all(items.slice(i, i + batch).map(read)));
  return results;
}

/** 只读普通文件。技能通常只需首块，较长的头部才补读。 */
export async function readSkillText(file: string, header = false): Promise<string> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
  if (!handle) return "";
  try {
    const info = await handle.stat();
    if (!info.isFile() || (!header && info.size > 1024 * 1024)) return "";
    const first = Buffer.alloc(header ? Math.min(info.size, 8192) : info.size);
    const { bytesRead } = await handle.read(first);
    const text = first.toString("utf8", 0, bytesRead).replace(/^\uFEFF/, "");
    if (header && bytesRead < info.size && /^---[ \t]*\r?\n/.test(text) && !/\n---[ \t]*\r?\n/.test(text)) {
      const more = Buffer.alloc(Math.min(info.size, 65536) - bytesRead);
      const rest = await handle.read(more);
      return Buffer.concat([first.subarray(0, bytesRead), more.subarray(0, rest.bytesRead)]).toString().replace(/^\uFEFF/, "");
    }
    return text;
  } catch { return ""; }
  finally { await handle.close().catch(() => {}); }
}

/** 可选配置缺失或损坏时只跳过该来源。 */
export async function skillConfig(file: string): Promise<Record<string, any>> {
  const text = await readSkillText(file);
  if (!text) return {};
  try {
    const value = file.endsWith(".toml") ? parse(text) : JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/** 从技能目录挑选子目录，兼容软链接和 Windows 目录联接。 */
export async function skillDirectories(dir: string) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter(e => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith(".") && e.name !== "node_modules")
    .map(e => e.name).sort().slice(0, 2000);
}

/** 比较实际目录，拒绝清单通过相对路径或链接越过项目边界。 */
export function withinSkillRoot(root: string, file: string) {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

/** 清单中的目录、版本和最终文件都要防止通过链接越界。 */
export async function insideProject(file: string, boundary: string) {
  const resolved = await realpath(file).catch(() => "");
  return !!resolved && withinSkillRoot(boundary, resolved);
}

/** 优先指定通道，普通版本按数字段比较。 */
export function skillVersion(names: string[], channel: "stable" | "local") {
  if (names.includes(channel)) return channel;
  const versions = names.filter(name => channel === "local" || /^v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(name));
  return versions.sort((a, b) => {
    const [left, preA] = a.replace(/^v/, "").split(/-(.*)/);
    const [right, preB] = b.replace(/^v/, "").split(/-(.*)/);
    return left.localeCompare(right, "en", { numeric: true }) || Number(!preA) - Number(!preB)
      || (preA || "").localeCompare(preB || "", "en", { numeric: true });
  }).at(-1);
}

/** 展示字段不参与拼接命令，逐项丢弃无效值。 */
export function skillLabel(value: unknown, limit = 128) {
  if (typeof value !== "string") return;
  const label = value.replace(/\s+/g, " ").trim();
  return label && label.length <= limit * 2 && [...label].length <= limit ? label : undefined;
}

/** 只读取指定段落的直接子字段，避免把策略、工具或提示词里的同名字段当成简介。 */
function section(text: string, key: string) {
  const block = text.match(new RegExp("^" + key + ":[ \\t]*(?:#[^\\r\\n]*)?\\r?\\n((?:[ \\t]+[^\\r\\n]*|\\r?\\n)*)", "m"))?.[1] || "";
  const indent = block.match(/^([ \t]+)\w/m)?.[1];
  return indent ? block.replace(new RegExp("^" + indent, "gm"), "") : "";
}

/** 只提取顶层标量，支持引号、行尾注释和多行描述。 */
function field(fields: string, key: string) {
  const match = fields.match(new RegExp("^" + key + ":[ \\t]*([^\\r\\n]*(?:\\r?\\n[ \\t]+[^\\r\\n]*)*)", "im"));
  const raw = (match?.[1] || "").replace(/^[>|][+-]?[ \t]*\r?\n/, "").trim();
  const quoted = raw.match(/^(["'])([\s\S]*)\1(?:\s+#.*)?$/);
  return (quoted ? quoted[2] : raw.replace(/\s+#.*$/, "")).replace(/\s+/g, " ");
}

/** Grok 将非字母数字的连续字符折叠为一个连字符。 */
function grokName(raw: string) {
  const name = raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return name.length <= 64 ? name : "";
}

const safeName = /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,99}$/u;

/** 只解析技能头部。未读完时无法确认手动调用权限，跳过该项。 */
export function inputSkill(header: string, fallback: string, provider: BuiltInAgentProviderId, project: boolean, commands = false): InputSkill | null {
  const text = header.replace(/^\uFEFF/, "");
  const starts = /^---[ \t]*\r?\n/.test(text);
  const meta = starts && text.match(/^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m);
  if (starts && !meta) return null;
  const fields = meta ? meta[1] : "";
  const raw = provider === "claude" && commands ? "" : field(fields, "name");
  let description = field(fields, "description");
  if (provider === "gemini" && (!raw || !description)) return null;
  if (provider === "codex" && (!description || (raw || fallback).length > 64)) return null;
  const name = provider === "grok" ? grokName(raw) || grokName(fallback)
    : provider === "gemini" ? raw.replace(/[:\\/<>*?"|]|\s+/g, "-") : raw || fallback;
  if (!safeName.test(name)) return null;
  const disabled = provider === "antigravity" ? field(fields, "disable-slash-command").toLowerCase() === "true"
    : (provider === "claude" || provider === "grok") && field(fields, "(?:user-invocable|user-invokable)").toLowerCase() === "false";
  if (!description && (provider === "claude" || provider === "grok")) {
    const body = text.slice(meta ? meta[0].length : 0).trim();
    if (provider === "claude") description = body.split(/\r?\n/, 1)[0];
    else {
      const blocks = body.split(/\r?\n\s*\r?\n/);
      const prose = blocks.find(block => !/^(?:#|>|\||~~~|\x60{3}|[-*+] |\d+\. )/.test(block));
      description = (prose || body.match(/^#+\s+(.+)/m)?.[1] || name).replace(/\s+/g, " ");
    }
  }
  const skill: InputSkill = { name, description: description.slice(0, 1536), project, disabled };
  if ((provider === "codex" || provider === "grok") && fields.includes("short-description")) {
    const brief = field(section(fields, "metadata"), "short-description");
    if (brief) skill.shortDescription = brief.slice(0, 1536);
  }
  return skill;
}

const vendorDefaults = {
  ".claude": ["pdf", "docx", "xlsx", "pptx", "skill-creator"],
  ".cursor": ["babysit", "canvas", "create-hook", "create-rule", "create-skill", "create-subagent", "loop", "migrate-to-skills",
    "sdk", "shell", "split-to-prs", "statusline", "update-cli-config", "update-cursor-settings"],
};

type Candidate = { source: SkillSource; file: string; fallback: string; metadata?: string };

/** 只在指定技能目录内逐层查找。限制每个来源的目录数，链接环也不会反复遍历。 */
async function skillCandidates(provider: BuiltInAgentProviderId, sources: SkillSource[], batch: number) {
  const roots = sources.map(source => ({ source, dir: source.dir, level: 0, link: false,
    scan: { found: [] as Candidate[], visited: new Set<string>(), remaining: 1999 } }));
  let queue = roots;
  while (queue.length) {
    const next: typeof queue = [];
    await mapSkills(queue, async ({ source, dir, level, link, scan }) => {
      const { found, visited } = scan;
      const leaf = level === source.depth;
      if (source.boundary && !await insideProject(dir, source.boundary)) return;
      const target = link ? await realpath(dir).catch(() => "") : dir;
      const key = toFsPathKey(target);
      if (!key || visited.has(key)) return;
      visited.add(key);
      const entries = leaf && !source.commands ? [] : await readdir(dir, { withFileTypes: true }).catch(() => []);
      if (provider === "codex" && !source.plugin) {
        const folder = entries.find(e => [".codex-plugin", ".claude-plugin", ".cursor-plugin"].includes(e.name));
        if (folder) {
          const manifest = await skillConfig(path.join(dir, folder.name, "plugin.json"));
          if (typeof manifest.name === "string" && safeName.test(manifest.name))
            source = { ...source, plugin: manifest.name, sourceName: skillLabel(manifest.interface?.displayName) };
        }
      }
      if (!source.commands && (level || source.self) && (leaf || entries.some(e => e.name === "SKILL.md"))) {
        // 复用目录清单。只有固定布局的叶目录需要直接探测元数据。
        const metadata = provider === "codex" && (leaf || entries.some(e => e.name.toLowerCase() === "agents"))
          ? path.join(dir, "agents", "openai.yaml") : undefined;
        found.push({ source, file: path.join(dir, "SKILL.md"), fallback: path.basename(dir), metadata });
      }
      for (const entry of entries) {
        const name = entry.name;
        if (name.startsWith(".") || name === "node_modules" || source.exclude?.includes(name)) continue;
        if (!level && source.allow && !source.allow.has(name.replace(/^bundled__/, ""))) continue;
        const file = path.join(dir, name);
        if (source.commands && name.endsWith(".md") && (entry.isFile() || entry.isSymbolicLink())) {
          const fallback = path.relative(source.dir, file).slice(0, -3).split(path.sep).join(":");
          if (found.length < 20000) found.push({ source, file, fallback });
          continue;
        }
        if (leaf || (!entry.isDirectory() && !entry.isSymbolicLink()) || !scan.remaining) continue;
        if (provider === "claude" && !source.plugin && !source.commands && name.toLowerCase() === "synced") continue;
        if (source.origin === "system" && entry.isSymbolicLink()) continue;
        scan.remaining--;
        next.push({ source, dir: file, level: level + 1, link: entry.isSymbolicLink(), scan });
      }
    }, batch);
    queue = next;
  }
  return roots.flatMap(({ scan }) => scan.found.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** 对项目清单列出的文件先检查边界，缺失或无法访问时不生成候选。 */
async function readHeader(file: string, source: SkillSource, headerOnly = true) {
  if (source.boundary && !await insideProject(file, source.boundary)) return "";
  return readSkillText(file, headerOnly);
}

/** 按引擎生成可插入的名称。命令文件只取文件名，插件保留命名空间。 */
async function readCandidate(provider: BuiltInAgentProviderId, candidate: Candidate, options: SkillOptions) {
  const { source, fallback } = candidate;
  let file = candidate.file;
  const [header, metadata] = await Promise.all([readHeader(file, source),
    candidate.metadata ? readHeader(candidate.metadata, source, false) : ""]);
  let text = header;
  if (!text && provider === "antigravity") {
    const dir = path.dirname(file);
    const version = skillVersion(await skillDirectories(dir), "stable");
    if (version) {
      file = path.join(dir, version, "SKILL.md");
      text = await readHeader(file, source);
    }
  }
  if (!text) return;
  const skill = inputSkill(text, fallback, provider, source.project, source.commands);
  if (!skill || source.exclude?.includes(skill.name) || source.exclude?.includes(fallback)) return;
  if (metadata) {
    const ui = section(metadata, "interface");
    skill.displayName = skillLabel(field(ui, "display_name"), 64);
    skill.shortDescription = skillLabel(field(ui, "short_description"), 1024) || skill.shortDescription;
  }
  if (provider === "claude" && !source.plugin && [fallback, skill.name].some(name => /^anthropic-skills(?::|$)/i.test(name))) return;
  if (provider === "grok") {
    if (source.plugin) {
      skill.displayName = skill.name;
      if (!source.commands) skill.name = grokName(fallback);
    }
    const parts = file.split(path.sep);
    if (Object.entries(vendorDefaults).some(([dir, names]) => parts.includes(dir) && names.includes(skill.name))) return;
    if (options.ignore.some(dir => withinSkillRoot(dir, file))) return;
  }
  if (!safeName.test(skill.name) || (source.plugin && !safeName.test(source.plugin))) return;
  if (source.plugin && !skill.name.startsWith(source.plugin + ":")) skill.name = source.plugin + ":" + skill.name;
  if (source.origin) skill.origin = source.origin;
  if (provider === "codex") skill.skillPath = file;
  if (source.sourceName || source.plugin) skill.sourceName = source.sourceName || source.plugin;
  if (options.rules.length) {
    const key = toFsPathKey(file);
    for (const rule of options.rules) {
      if (rule.name === skill.name || rule.path === key) skill.disabled = !rule.enabled;
    }
  }
  return skill;
}

/** Codex 的随附插件仍在用户范围排序，只有系统技能目录排在用户之后。 */
function codexRank(skill: InputSkill) {
  return skill.project ? 0 : skill.origin === "system" ? 2 : skill.origin === "managed" ? 3 : 1;
}

/** Grok 同范围的重名技能改用空闲目录名，跨范围覆盖、重复链接与插件不改名。 */
async function resolveGrokNames(files: Candidate[], items: (InputSkill | undefined)[]) {
  const owners = new Map<string, number>();
  for (const [index, item] of items.entries()) {
    if (!item || item.origin === "server" || item.origin === "bundled" || item.sourceName) continue;
    const previous = owners.get(item.name);
    if (previous === undefined) {
      owners.set(item.name, index);
      continue;
    }
    const a = files[previous], b = files[index];
    const sameScope = a.source.project === b.source.project && !!a.source.local === !!b.source.local;
    const current = grokName(b.fallback);
    const move = current === item.name ? previous : index;
    const alias = grokName(files[move].fallback);
    const canMove = sameScope && alias && !owners.has(alias);
    if (!canMove && item.origin !== "configured") continue;
    const [first, second] = a.file === b.file ? [a.file, b.file]
      : await Promise.all([a, b].map(f => realpath(f.file).catch(() => f.file)));
    if (toFsPathKey(first) === toFsPathKey(second)) {
      if (item.origin === "configured") items[previous]!.origin = "configured";
      continue;
    }
    if (!canMove) continue;
    const moved = items[move]!;
    moved.displayName = moved.name;
    moved.name = alias;
    owners.set(alias, move);
    if (move === previous) owners.set(item.name, index);
  }
}

/** 按声明的优先级去重，展示排序不改变同名技能的实际归属。 */
export async function scanSkills(provider: BuiltInAgentProviderId, options: SkillOptions) {
  // 本地 Codex 每项至多同时读两个文件。网络目录维持较小批次，避免压满共享连接。
  const batch = provider === "codex" && !options.sources.some(s => s.dir.startsWith("\\\\")) ? 32 : 12;
  const files = await skillCandidates(provider, options.sources, batch);
  const items = await mapSkills(files, file => readCandidate(provider, file, options), batch);
  if (provider === "grok") await resolveGrokNames(files, items);
  const result = new Map<string, InputSkill>();
  items.forEach((item, index) => {
    if (!item) return;
    const { nested } = files[index].source;
    if (nested && result.has(item.name) && nested.split("/").every(part => safeName.test(part))) item.name = nested + ":" + item.name;
    if (!result.has(item.name)) result.set(item.name, item);
  });
  for (const item of result.values()) {
    const key = provider === "gemini" ? item.name.toLowerCase() : item.name;
    item.disabled ||= options.disabled.has(key) || (provider === "grok" && !!item.sourceName && options.disabled.has(key.split(":").at(-1)!));
  }
  return Array.from(result.values()).sort((a, b) => Number(a.disabled) - Number(b.disabled) || (provider === "codex"
    ? codexRank(a) - codexRank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    : Number(b.project) - Number(a.project)));
}
