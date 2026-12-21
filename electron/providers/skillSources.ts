// SPDX-License-Identifier: Apache-2.0
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { toFsPathKey } from "../git/pathKey";
import { execInWslAsync, listDistrosAsync, wslToUNC } from "../wsl";
import type { BuiltInAgentProviderId } from "./yolo-presets";
import { insideProject, mapSkills, readSkillText, scanSkills, skillConfig, skillDirectories, skillLabel, skillVersion, withinSkillRoot,
  type SkillOptions, type SkillSource } from "./skillFiles";

export type SkillRequest = { provider: BuiltInAgentProviderId; root?: string; distro?: string; wsl?: boolean };
type Context = { home: string; config: string; projects: string[]; distro?: string };

/** 配置项只接受字符串或字符串列表。 */
function strings(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter((s): s is string => typeof s === "string" && !!s);
}

/** 仅读取当前目录到最近仓库根的固定路径。非仓库不继承任意上级目录。 */
async function projectChain({ root, provider }: SkillRequest, markers = provider === "antigravity" ? [".git", ".jj"] : [".git"]) {
  if (!root) return [];
  if (provider === "gemini" || !markers.length) return [root];
  const dirs: string[] = [];
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    dirs.push(dir);
    const hits = await Promise.all(markers.map(marker => stat(path.join(dir, marker)).catch(() => null)));
    if (hits.some(Boolean)) return dirs;
    if (path.dirname(dir) === dir) return [root];
  }
}

/** 按会话环境取主目录和引擎配置目录。WSL 只查询一次，不读 Windows 同名环境变量。 */
async function skillHome({ provider, wsl, distro }: SkillRequest) {
  const vars = { codex: "CODEX_HOME", claude: "CLAUDE_CONFIG_DIR", grok: "GROK_HOME", gemini: "GEMINI_CLI_HOME", antigravity: "HOME" };
  const variable = vars[provider];
  let home = os.homedir();
  let custom = provider === "antigravity" ? "" : process.env[variable];
  if (wsl) {
    distro ||= (await listDistrosAsync()).find(d => d.isDefault)?.name;
    const output = distro && await execInWslAsync(distro, 'wslpath -w "$HOME"; if [ -n "$' + variable + '" ]; then wslpath -w "$' + variable + '"; fi', { timeoutMs: 2500 });
    [home, custom] = (output || "").split(/\r?\n/);
  }
  if (provider === "gemini" && custom) home = custom;
  const config = provider === "gemini" || provider === "antigravity" ? path.join(home, ".gemini") : custom || path.join(home, "." + provider);
  return { home, config: home ? config : "", distro: wsl ? distro : undefined };
}

/** 路径只用于本地文件读取，不送入命令行。 */
function resolvePath(raw: string, context: Context, base: string) {
  if (/^~([\\/]|$)/.test(raw)) return path.join(context.home, raw.slice(1));
  if (context.distro && raw.startsWith("/")) {
    const mounted = raw.match(/^\/mnt\/([a-z])\/(.*)$/i);
    return mounted ? path.normalize(mounted[1] + ":/" + mounted[2]) : wslToUNC(raw, context.distro);
  }
  return path.resolve(base, raw);
}

/** 只信任有反向登记的标准关联工作树，避免为每次展开菜单启动 Git。 */
async function mainCheckout(repo: string, context: Context) {
  const marker = path.join(repo, ".git");
  const reference = (await readSkillText(marker)).trim().match(/^gitdir: (.+)$/)?.[1];
  if (!reference) return;
  const gitDir = resolvePath(reference, context, repo);
  const common = path.dirname(path.dirname(gitDir));
  if (path.basename(common) !== ".git" || path.basename(path.dirname(gitDir)) !== "worktrees") return;
  const back = (await readSkillText(path.join(gitDir, "gitdir"))).trim();
  if (back && toFsPathKey(resolvePath(back, context, gitDir)) === toFsPathKey(marker)) return path.dirname(common);
}

/** 插件只从启用的安装位置读取，清单列出的组件必须留在插件内。 */
async function pluginSources(provider: BuiltInAgentProviderId, root: string, name: string, project: boolean): Promise<SkillSource[]> {
  const manifests = provider === "codex" ? ["", ".codex-plugin", ".claude-plugin", ".cursor-plugin"]
    : provider === "claude" ? [".claude-plugin"] : provider === "antigravity" ? ["", ".antigravity-plugin", ".gemini-plugin"]
    : ["", ".grok-plugin", ".claude-plugin"];
  let manifest: Record<string, any> = {};
  for (const dir of manifests) {
    const file = path.join(root, dir, "plugin.json");
    if (project && provider === "antigravity" && !await insideProject(file, root)) continue;
    manifest = await skillConfig(file);
    if (provider === "codex" && !dir && !(typeof manifest.$schema === "string" && manifest.$schema.startsWith("https://agent-plugins.org/schemas/"))) continue;
    if (manifest.name || (provider === "antigravity" && Object.keys(manifest).length)) break;
  }
  const portable = typeof manifest.$schema === "string" && manifest.$schema.startsWith("https://agent-plugins.org/schemas/");
  if (portable && provider === "codex" && manifest.$schema !== "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json") return [];
  const plugin = typeof manifest.name === "string" ? manifest.name : name;
  if (!plugin || (provider === "antigravity" && !Object.keys(manifest).length)) return [];
  const sourceName = skillLabel(provider === "codex" ? manifest.interface?.displayName ?? manifest.extensions?.["com.openai"]?.interface?.displayName
    : manifest.displayName);
  const sources: SkillSource[] = [];
  const custom = portable && (provider === "codex" || provider === "antigravity") ? [] : strings(manifest.skills);
  const recursive = provider === "grok" || (provider === "codex" && !portable);
  const dirs = provider === "claude" || !custom.length ? ["skills", ...custom] : custom;
  // 旧版插件将迁移的命令放在隐藏目录，同名时优先使用原生技能。
  if (provider === "codex" && !portable) dirs.push(".codex-plugin/migrated-command-skills");
  for (const relative of new Set(dirs)) {
    const dir = path.resolve(root, relative);
    if (withinSkillRoot(root, dir)) sources.push({ dir, project, plugin, sourceName, depth: recursive ? 6 : 1,
      self: recursive || relative !== "skills",
      boundary: (project && provider === "antigravity") || (provider === "codex" && portable) ? root : undefined });
  }
  if (provider === "claude" && !custom.length && !await stat(path.join(root, "skills")).catch(() => null))
    sources.push({ dir: root, project, plugin, sourceName, depth: 0, self: true });
  if (provider === "claude" || provider === "grok") {
    for (const relative of new Set(["commands", ...strings(manifest.commands)])) {
      const dir = path.resolve(root, relative);
      if (withinSkillRoot(root, dir)) sources.push({ dir, project, plugin, sourceName, depth: provider === "claude" ? 6 : 0, commands: true });
    }
  }
  return sources;
}

/** Claude 优先个人技能。关联工作树根没有技能目录时才借用主仓库的目录。 */
async function claudeSources(ctx: Context, options: SkillOptions) {
  const { projects, config } = ctx;
  const repo = projects.at(-1);
  const bases = projects.slice().reverse().map(dir => path.join(dir, ".claude"));
  const settings = await mapSkills([...(config ? [path.join(config, "settings.json")] : []),
    ...bases.flatMap(dir => [path.join(dir, "settings.json"), path.join(dir, "settings.local.json")])], skillConfig);
  const enabled = Object.assign(Object.create(null), ...settings.map(s => s.enabledPlugins));
  const overrides = Object.assign(Object.create(null), ...settings.map(s => s.skillOverrides));
  for (const [name, state] of Object.entries(overrides)) if (state === "off") options.disabled.add(name);
  const managed = ctx.distro ? wslToUNC("/etc/claude-code", ctx.distro) : process.platform === "win32"
    ? process.env.ProgramFiles && path.join(process.env.ProgramFiles, "ClaudeCode")
    : process.platform === "darwin" ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code";
  const locations = [...(managed ? [managed] : []), ...(config ? [config] : []), ...bases];
  for (const base of locations) {
    const project = bases.includes(base);
    let dir = path.join(base, "skills");
    if (repo && base === bases[0] && !await stat(dir).catch(() => null)) {
      const main = await mainCheckout(repo, ctx);
      if (main) dir = path.join(main, ".claude", "skills");
    }
    const nested = project && repo ? path.relative(repo, path.dirname(base)).split(path.sep).join("/") : undefined;
    options.sources.push({ dir, project, depth: 1, nested, origin: base === managed ? "managed" : undefined });
  }
  for (const base of locations) options.sources.push({ dir: path.join(base, "commands"), project: bases.includes(base),
    commands: true, depth: 6, origin: base === managed ? "managed" : undefined });
  if (!config) return;
  const ids = Object.keys(enabled).filter(id => enabled[id] === true);
  if (!ids.length) return;
  options.sources.push(...await installedClaudePlugins(ctx, config, "claude", ids));
}

/** Claude 与 Grok 共用安装清单，只选择当前项目或用户范围的版本。 */
async function installedClaudePlugins(ctx: Context, config: string, provider: "claude" | "grok", ids: string[]) {
  const { plugins } = await skillConfig(path.join(config, "plugins", "installed_plugins.json"));
  const groups = await mapSkills(Object.keys(plugins || {}).filter(id => ids.includes(id) || (provider === "grok" && ids.includes(id.split("@")[0]))), async id => {
    const entries = plugins?.[id];
    if (!Array.isArray(entries)) return [];
    const entry = entries.find(e => typeof e?.projectPath === "string" && ctx.projects.some(p => toFsPathKey(p) === toFsPathKey(resolvePath(e.projectPath, ctx, config))))
      || entries.find(e => e && !e.projectPath && (e.scope === "user" || e.scope === "managed"));
    if (typeof entry?.installPath !== "string" || !path.isAbsolute(entry.installPath)) return [];
    return pluginSources(provider, resolvePath(entry.installPath, ctx, config), id.split("@")[0], !!entry.projectPath);
  });
  return groups.flat();
}

/** Codex 分开读取递归技能、内置缓存和已启用插件，按配置顺序应用禁用规则。 */
async function codexSources(ctx: Context, options: SkillOptions) {
  const { config, home } = ctx;
  const settings = config ? await skillConfig(path.join(config, "config.toml")) : {};
  const markers = settings.project_root_markers;
  const projects = Array.isArray(markers) ? await projectChain({ provider: "codex", root: ctx.projects[0] }, strings(markers)) : ctx.projects;
  for (const base of projects) for (const dir of [".codex", ".agents"])
    options.sources.push({ dir: path.join(base, dir, "skills"), project: true, depth: 6, self: true });
  if (!home) return;
  const skills = settings.skills;
  for (const dir of [config, path.join(home, ".agents")]) options.sources.push({ dir: path.join(dir, "skills"), project: false, depth: 6, self: true });
  if (skills?.bundled?.enabled !== false) options.sources.push({ dir: path.join(config, "skills", ".system"), project: false,
    depth: 1, origin: "system", exclude: settings.features?.config_tools === true ? [] : ["match-settings-to-the-task"] });
  const admin = ctx.distro ? wslToUNC("/etc/codex", ctx.distro) : process.platform === "win32"
    ? process.env.ProgramData && path.join(process.env.ProgramData, "OpenAI", "Codex") : "/etc/codex";
  if (admin) options.sources.push({ dir: path.join(admin, "skills"), project: false, depth: 6, self: true, origin: "managed" });
  if (Array.isArray(skills?.config)) for (const rule of skills.config) {
    if (typeof rule?.enabled !== "boolean") continue;
    if (typeof rule.path === "string") options.rules.push({ path: toFsPathKey(resolvePath(rule.path, ctx, config)), enabled: rule.enabled });
    else if (typeof rule.name === "string") options.rules.push({ name: rule.name, enabled: rule.enabled });
  }
  const plugins = settings.plugins || {};
  const groups = await mapSkills(Object.keys(plugins).filter(id => plugins[id]?.enabled === true && /^[\w-][\w.-]*@[\w-][\w.-]*$/.test(id)), async id => {
    const [name, market] = id.split("@");
    const dir = path.join(config, "plugins", "cache", market, name);
    const version = skillVersion(await skillDirectories(dir), "local");
    if (!version) return [];
    const sources = await pluginSources("codex", path.join(dir, version), name, false);
    if (market === "openai-bundled" || market === "openai-bundled-alpha") {
      for (const source of sources) source.origin = "bundled";
    }
    return sources;
  });
  options.sources.push(...groups.flat());
}

/** Gemini 在每个范围内优先 .agents，扩展只补充个人和项目未提供的技能。 */
async function geminiSources(ctx: Context, options: SkillOptions) {
  const { projects, home, config } = ctx;
  const bases = [...projects, ...(home ? [home] : [])];
  const settings = await mapSkills(bases, base => skillConfig(path.join(base, ".gemini", "settings.json")));
  if (settings.some(s => s.skills?.enabled === false)) return;
  for (const s of settings) for (const name of strings(s.skills?.disabled)) options.disabled.add(name.trim().toLowerCase().replace(/\s+/g, "-"));
  for (const base of bases) for (const dir of [".agents", ".gemini"])
    options.sources.push({ dir: path.join(base, dir, "skills"), depth: 1, self: true, project: base !== home });
  if (!config) return;
  const extensions = path.join(config, "extensions");
  const [dirs, overrides] = await Promise.all([skillDirectories(extensions), skillConfig(path.join(extensions, "extension-enablement.json"))]);
  const project = ("/" + (projects[0] || "").split(path.sep).join("/") + "/").replace(/^\/+/g, "/");
  const enabled = await mapSkills(dirs, async dir => {
    const installed = path.join(extensions, dir);
    const metadata = await skillConfig(path.join(installed, ".gemini-extension-install.json"));
    const base = metadata.type === "link" && typeof metadata.source === "string" && path.isAbsolute(metadata.source)
      ? resolvePath(metadata.source, ctx, installed) : installed;
    const { name } = await skillConfig(path.join(base, "gemini-extension.json"));
    if (typeof name !== "string") return;
    let active = true;
    for (const rule of strings(overrides[name]?.overrides)) {
      const pattern = rule.replace(/^!/, "");
      if (pattern.endsWith("*") ? project.startsWith(pattern.slice(0, -1)) : project === pattern) active = !rule.startsWith("!");
    }
    if (active) return { dir: path.join(base, "skills"), sourceName: skillLabel(name) };
  });
  for (const extension of enabled) if (extension) options.sources.push({ ...extension, depth: 1, self: true, project: false });
}

/** Grok 的兼容目录、显式路径及屏蔽项来自用户配置。 */
async function grokSources(ctx: Context, options: SkillOptions) {
  const { projects, home, config } = ctx;
  const settings = config ? await skillConfig(path.join(config, "config.toml")) : {};
  const vendors = ["claude", "cursor"].filter(name => {
    const flag = !ctx.distro && process.env["GROK_" + name.toUpperCase() + "_SKILLS_ENABLED"];
    return flag ? !/^(false|0|off)$/i.test(flag) : settings.compat?.[name]?.skills !== false;
  });
  for (const base of [...projects, ...(home ? [home] : [])]) {
    const project = base !== home;
    const local = project && base === projects[0];
    const roots = [project ? path.join(base, ".grok") : config, path.join(base, ".agents"), ...vendors.map(v => path.join(base, "." + v))];
    for (const dir of roots) {
      options.sources.push({ dir: path.join(dir, "skills"), depth: 6, project, local },
        { dir: path.join(dir, "commands"), depth: 0, commands: true, project, local });
    }
  }
  if (!config) return;
  const base = projects[0] || home;
  for (const raw of strings(settings.skills?.paths)) {
    const target = resolvePath(raw, ctx, base);
    const file = path.basename(target) === "SKILL.md";
    const project = !!projects.length && withinSkillRoot(projects.at(-1)!, target);
    options.sources.push({ dir: file ? path.dirname(target) : target, project, depth: file ? 0 : 6, self: true, origin: "configured" });
  }
  // 仅接收当前进程确实拿到的注入目录，不把其他会话遗留的云端缓存当成已加载技能。
  const env = ctx.distro ? {} : process.env;
  const server = env.GROK_WORKSPACE_SERVER_SKILLS_DIR;
  const bundled = env.GROK_WORKSPACE_BUNDLED_SKILLS_DIR;
  if (server) options.sources.push({ dir: resolvePath(server, ctx, base), depth: 6, project: false, origin: "server" });
  options.sources.push({ dir: path.join(config, "bundled", "skills"), depth: 6, project: false, origin: "bundled" });
  if (bundled) {
    const allowed = env.GROK_WORKSPACE_BUNDLED_SKILLS_ALLOWLIST?.split(",").map(s => s.trim().replace(/^bundled__/, ""));
    options.sources.push({ dir: resolvePath(bundled, ctx, base), depth: 6, project: false, origin: "bundled",
      allow: allowed && new Set(allowed) });
  }
  options.ignore = strings(settings.skills?.ignore).map(dir => resolvePath(dir, ctx, base));
  options.disabled = new Set(strings(settings.skills?.disabled));
  const plugins = settings.plugins;
  const paths = strings(plugins?.paths).map(dir => resolvePath(dir, ctx, base));
  const enabled = strings(plugins?.enabled);
  for (const id of enabled) {
    if (!/^[\w-]+$/.test(id)) continue;
    for (const dir of [config, path.join(home, ".claude")]) paths.push(path.join(dir, "plugins", id));
  }
  const [registry, compatible] = enabled.length ? await Promise.all([skillConfig(path.join(config, "installed-plugins", "registry.json")),
    installedClaudePlugins(ctx, path.join(home, ".claude"), "grok", enabled)]) : [{ repos: {} }, []] as const;
  for (const repo of Object.values(registry.repos || {}) as Record<string, any>[]) {
    if (typeof repo?.path !== "string" || !path.isAbsolute(repo.path)) continue;
    const root = resolvePath(repo.path, ctx, config);
    for (const name of enabled) {
      const entry = repo.plugins?.[name];
      if (!entry || typeof entry !== "object") continue;
      const dir = path.resolve(root, typeof entry.subdir === "string" ? entry.subdir : "");
      if (withinSkillRoot(root, dir)) paths.push(dir);
    }
  }
  const groups = await mapSkills([...new Set(paths)], dir => pluginSources("grok", dir, path.basename(dir), false));
  const disabled = strings(plugins?.disabled);
  options.sources.push(...groups.flat().concat(compatible).filter(s => !disabled.includes(s.plugin!)));
}

/** Antigravity 清单附加一级目录，只有明确列出的子路径才允许深入。 */
async function agyManifest(file: string, ctx: Context, base: string, boundary: string | undefined, sources: SkillSource[],
  exclude: string[], seen: Set<string>, include: string[] = [], skip: string[] = []) {
  if (seen.has(file) || seen.size >= 32) return;
  if (boundary && !await insideProject(file, boundary)) return;
  seen.add(file);
  const manifest = await skillConfig(file);
  exclude.push(...strings(manifest.exclude));
  for (const key of ["entries", "inherits"]) {
    if (!Array.isArray(manifest[key])) continue;
    for (const entry of manifest[key].slice(0, 256)) {
      if (typeof entry?.path !== "string" || !entry.path) continue;
      let dir = resolvePath(entry.path, ctx, base);
      if (boundary && !withinSkillRoot(boundary, dir)) continue;
      if (boundary && base !== boundary && !await stat(dir).catch(() => null)) dir = resolvePath(entry.path, ctx, boundary);
      const only = strings(entry.include_only);
      const omitted = [...skip, ...strings(entry.exclude)];
      if (key === "inherits") {
        await agyManifest(dir, ctx, base, boundary, sources, exclude, seen, only.length ? only : include, omitted);
        continue;
      }
      for (const name of only.length ? only : include.length ? include : [""]) {
        if (sources.length >= 2000) return;
        if (omitted.includes(name) || (include.length && !include.includes(name))) continue;
        const target = path.resolve(dir, name);
        if (!withinSkillRoot(dir, target)) continue;
        const single = path.basename(target) === "SKILL.md";
        sources.push({ dir: single ? path.dirname(target) : target, depth: single || name ? 0 : 1, self: true,
          project: !!boundary, exclude: omitted, boundary });
      }
    }
  }
}

/** 插件清单与技能清单共用路径规则，插件自己的附加技能继承该插件的名称。 */
async function agyPlugins(ctx: Context, locations: SkillSource[]) {
  const sources: SkillSource[] = [];
  const seen = new Set<string>();
  for (const { dir, depth, self, project, boundary, exclude } of locations) {
    if (boundary && !await insideProject(dir, boundary)) continue;
    const roots = self ? [dir] : [];
    if (depth) for (const name of await skillDirectories(dir)) roots.push(path.join(dir, name));
    for (const root of roots) {
      if (seen.size >= 2000) return sources;
      const name = path.basename(root);
      if (exclude?.includes(name) || seen.has(root)) continue;
      if (boundary && !await insideProject(root, boundary)) continue;
      const components = await pluginSources("antigravity", root, name, project);
      const plugin = components[0]?.plugin;
      if (!plugin || exclude?.includes(plugin)) continue;
      seen.add(root);
      const hidden: string[] = [];
      await agyManifest(path.join(root, "skills.json"), ctx, root, root, components, hidden, new Set());
      for (const component of components) {
        sources.push({ ...component, plugin, sourceName: components[0].sourceName, project, exclude: [...hidden, ...(component.exclude || [])] });
      }
    }
  }
  return sources;
}

/** CLI 专用目录优先于仓库和通用个人配置。 */
async function antigravitySources(ctx: Context, options: SkillOptions) {
  const { projects, config, home } = ctx;
  const repo = projects.at(-1);
  if (config) for (const dir of ["antigravity-cli", ""]) options.sources.push({ dir: path.join(config, dir, "skills"),
    depth: 1, project: false, origin: dir ? "global" : "shared" });
  const locations = projects.flatMap(base => [".agents", ".agent", "_agents", "_agent"].map(name => ({ dir: path.join(base, name), base, project: true })));
  if (repo) {
    const { personal_customization_dir: personal } = await skillConfig(path.join(repo, ".gemini", "config.json"));
    if (typeof personal === "string" && personal) {
      const dir = path.resolve(repo, personal.replaceAll("{user}", path.basename(home)), ".agents");
      if (withinSkillRoot(repo, dir) && await insideProject(dir, repo)) locations.unshift({ dir, base: repo, project: true });
    }
  }
  if (config) locations.push({ dir: path.join(config, "config"), base: path.join(config, "config"), project: false });
  const exclude: string[] = [];
  const excludedPlugins: string[] = [];
  const groups = await mapSkills(locations, async ({ dir, base, project }) => {
    const boundary = project ? repo : undefined;
    const sources: SkillSource[] = [{ dir: path.join(dir, "skills"), depth: 1, project, exclude }];
    const plugins: SkillSource[] = [{ dir: path.join(dir, "plugins"), depth: 1, project, boundary }];
    await Promise.all([agyManifest(path.join(dir, "skills.json"), ctx, base, boundary, sources, exclude, new Set()),
      agyManifest(path.join(dir, "plugins.json"), ctx, base, boundary, plugins, excludedPlugins, new Set())]);
    return sources.concat(await agyPlugins(ctx, plugins));
  });
  for (const source of groups.flat()) {
    if (source.plugin && excludedPlugins.includes(source.plugin)) continue;
    if (exclude.length && source.exclude !== exclude) source.exclude = [...exclude, ...(source.exclude || [])];
    options.sources.push(source);
  }
  if (home) options.sources.push({ dir: path.join(home, ".agents", "skills"), depth: 1, project: false, exclude });
}

/** 仅在打开技能面板或搜索斜杠命令时运行对应引擎的发现逻辑。 */
export async function discoverInputSkills(args: SkillRequest) {
  const [projects, home] = await Promise.all([projectChain(args), skillHome(args)]);
  const options: SkillOptions = { sources: [], disabled: new Set(), ignore: [], rules: [] };
  const discover = { claude: claudeSources, codex: codexSources, grok: grokSources, gemini: geminiSources, antigravity: antigravitySources };
  await discover[args.provider]({ ...home, projects }, options);
  return scanSkills(args.provider, options);
}
