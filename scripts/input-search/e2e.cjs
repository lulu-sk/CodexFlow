// SPDX-License-Identifier: Apache-2.0
// 先运行 npm run build:electron，再用 node scripts/input-search/e2e.cjs 验收。
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
// Electron 退出后才释放缓存文件锁，由父进程清理本次创建的目录。
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "input-search-"));
  try {
    const child = require("node:child_process").spawnSync(require("electron"), [__filename, dir], {
      windowsHide: true, stdio: "inherit", timeout: 130000, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    if (path.dirname(dir) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith("input-search-"))
      fs.rmSync(dir, { recursive: true, maxRetries: 3 });
  }
  return;
}
const { app, BrowserWindow, ipcMain } = require("electron");
const { createHash } = require("node:crypto");
const { build } = require("esbuild");
const root = path.resolve(__dirname, "../..");
const temp = path.resolve(process.argv[2]);
if (path.dirname(temp) !== path.resolve(os.tmpdir()) || !/^input-search-\w{6}$/.test(path.basename(temp))) throw Error("无效测试目录");
app.setPath("userData", temp);
const repo = path.join(temp, "sample");
const limit = setTimeout(() => app.exit(2), 120000);

/** 用临时索引和技能目录测试真实预加载、技能发现、文件搜索和编辑器。 */
async function run() {
  const index = require("../../dist/electron/fileIndex");
  const { listInputSkills } = require("../../dist/electron/inputTools");
  // 只在测试子进程内隔离个人技能、插件和系统目录。
  os.homedir = () => temp;
  process.env.ProgramData = process.env.ProgramFiles = temp;
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_CLI_HOME", "GROK_HOME", "GROK_WORKSPACE_SERVER_SKILLS_DIR", "GROK_WORKSPACE_BUNDLED_SKILLS_DIR"])
    delete process.env[key];
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  for (const base of [".agents", ".claude"]) for (const name of ["sample-review", "super-work", "skill-demo"]) {
    const dir = path.join(repo, base, "skills", name);
    fs.mkdirSync(path.join(dir, "agents"), { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: " + name + "\ndescription: 示例\n---\n正文");
    if (name === "super-work") fs.writeFileSync(path.join(dir, "agents/openai.yaml"), "interface:\n  display_name: 超级工作\n");
  }
  const key = createHash("sha1").update(repo.replaceAll("\\", "/").toLowerCase()).digest("hex");
  const files = Array.from({ length: 50000 }, (_, i) => "src/packages/feature-" + i + "/helper.ts");
  files.push("src/QuickPanel.tsx", "src/Build Report.md", "src/SearchOptions.ts", "other/QuickPanel.tsx");
  files.push("src/Module/Main.ts", "docs/Release Result Report.md", "src/engine/AppEntry.ts");
  for (let i = 0; i < 60; i++) files.push("src/old-" + i + ".ts");
  fs.mkdirSync(path.join(temp, "file-index"), { recursive: true });
  fs.writeFileSync(path.join(temp, "file-index", key + ".json"), JSON.stringify({ files, dirs: ["src", "Quick Panels"] }));
  const items = Array.from({ length: 500 }, (_, i) => ({ name: "helper-" + i, description: "示例" }));
  items.push({ name: "visualize:visualize", displayName: "Visualize" });
  const projects = items.map((_, i) => ({ name: i ? "Example " + i : "Quartz Garden", id: String(i), winPath: path.join(repo, String(i)) }));
  const windows = items.map((_, i) => ({ title: i ? "Example " + i : "Quick Dashboard", app: i ? "helper" : "SmartViewer", handle: String(i), className: "Sample", pid: i + 1 }));
  ipcMain.handle("debug.get", () => ({}));
  ipcMain.handle("fileIndex.activeRoots", (_, { roots }) => index.setActiveRoots(roots));
  let delayed = 0;
  ipcMain.handle("fileIndex.searchAt", async (_, args) => {
    const result = await index.searchAt(args);
    if (args.query === "helper" && args.scope === "files") {
      if (await wc.executeJavaScript("window.projectSelected()")) delayed++;
    }
    return { ok: true, ...result };
  });
  ipcMain.handle("utils.inputSkills", async (_, args) => ({ ok: true, items: items.concat(await listInputSkills(args, [repo])) }));
  ipcMain.handle("utils.inputWindows", () => ({ ok: true, items: windows }));
  ipcMain.handle("projects.list", () => ({ ok: true, projects }));
  ipcMain.handle("history.list", () => ({ ok: true, sessions: [] }));
  ipcMain.handle("gitWorktree.statusBatch", () => ({ items: [] }));
  ipcMain.handle("utils.pathExists", () => ({ isFile: false }));
  await build({ entryPoints: [path.join(__dirname, "editor.jsx")], bundle: true, outfile: path.join(temp, "editor.js"),
    alias: { "@": path.join(root, "web/src"), "@/i18n/setup": "i18next" },
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" }, jsx: "automatic" });
  fs.writeFileSync(path.join(temp, "index.html"), `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'"><link rel="stylesheet" href="editor.css"><div id="root"></div><script src="editor.js"></script>`);
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false, preload: path.join(root, "dist/electron/preload.js") } });
  const wc = win.webContents;
  wc.on("console-message", event => { if (["warning", "error"].includes(event.level)) console.error(event.message); });
  await win.loadFile(path.join(temp, "index.html"));
  const report = await wc.executeJavaScript("window.verify(" + JSON.stringify(repo) + ")");
  if (delayed !== 20) report.failures.push("延时请求数量异常");
  console.log(JSON.stringify({ ...report, delayed }));
  index.setActiveRoots([]);
  win.destroy();
  return report.failures.length ? 1 : 0;
}

app.whenReady().then(run).catch(error => { console.error(error); return 1; }).then(code => {
  clearTimeout(limit);
  app.exit(code);
});
