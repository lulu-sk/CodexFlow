// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk)

const fs = require("node:fs");
const path = require("node:path");
const asar = require("@electron/asar");

const repoRoot = path.resolve(__dirname, "..");

/**
 * 将仓库相对路径解析为绝对路径。
 */
function resolveRepoPath(relativePath) {
  // 产物位于另一块盘时，path.relative 会返回绝对路径。
  return path.resolve(repoRoot, relativePath);
}

/**
 * 判断文件是否存在且是普通文件。
 */
function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * 断言仓库内文件存在。
 */
function requireRepoFile(relativePath, label) {
  const filePath = resolveRepoPath(relativePath);
  if (isFile(filePath)) {
    console.log(`[release-check] ${label}: ${relativePath}`);
    return;
  }
  throw new Error(`${label} 缺失：${relativePath}`);
}

/**
 * 断言 app.asar 内包含指定文件。
 */
function requireAsarFile(archivePath, archiveFilePath, label) {
  try {
    const content = asar.extractFile(archivePath, archiveFilePath);
    if (content && content.length > 0) {
      console.log(`[release-check] ${label}: app.asar/${archiveFilePath}`);
      return;
    }
  } catch {}
  throw new Error(`${label} 未打入 app.asar：${archiveFilePath}`);
}

/**
 * 断言归档数据全部被文件表引用，防止同一批文件经两个文件集重复写入。
 */
function assertNoUnusedArchiveData(archivePath) {
  const { header, headerSize } = asar.getRawHeader(archivePath);
  let used = 0;
  (function walk(node) {
    for (const item of Object.values(node.files)) {
      if (item.files) walk(item);
      else if (!item.unpacked) used += item.size ?? 0;
    }
  })(header);
  // 归档开头是 8 字节长度信息和文件表，其后全是文件内容。
  const unused = fs.statSync(archivePath).size - 8 - headerSize - used;
  if (unused !== 0) throw new Error(`应用归档有 ${unused} 字节无引用数据，检查 build.files 与 build.win.files 是否重复声明`);
}

/**
 * 校验 electron-builder 打包输入产物。
 */
function checkBeforePack() {
  const pkg = require("../package.json");
  if (pkg.main !== "dist/electron/entry.js" || pkg.codexflowUpdateProtocol !== 1) throw new Error("更新入口协议不匹配");
  requireRepoFile(pkg.main, "应用入口");
  requireRepoFile("dist/electron/main.js", "主进程");
  requireRepoFile("dist/electron/update/startup.js", "更新启动检查");
  requireRepoFile("dist/electron/update/apply.js", "更新助手");
  requireRepoFile("dist/electron/windows-environment.exe", "Windows 更新进程与路径检查");
  requireRepoFile("dist/electron/terminal-admin.exe", "Windows 管理员终端");
  requireRepoFile("dist/electron/cf-prompt-editor.exe", "Windows 终端编辑器");
  requireRepoFile("dist/electron/desktop-capture.exe", "Windows 桌面截图");
  for (const file of require("./hdr/dependencies.cjs").files) requireRepoFile("dist/electron/hdr/" + file, "HDR 截图");
  requireRepoFile("dist/electron/recorder.exe", "Windows 录屏");
  requireRepoFile("dist/electron/recording/mux.js", "HDR 分片写入线程");
  requireRepoFile("dist/electron/preload.js", "预加载脚本");
  requireRepoFile("web/dist/index.html", "前端入口");
}

/**
 * 校验绿色版输出产物。
 */
function checkAfterPack(root = resolveRepoPath("dist/win-unpacked")) {
  const archivePath = path.join(root, "resources", "app.asar");
  requireRepoFile(path.relative(repoRoot, path.join(root, "CodexFlow.exe")), "绿色版可执行文件");
  requireRepoFile(path.relative(repoRoot, archivePath), "应用归档");
  requireRepoFile(path.relative(repoRoot, path.join(root, "resources/icon.ico")), "Windows 快捷方式图标");
  requireRepoFile(path.relative(repoRoot, path.join(root, "resources/icon.png")), "Windows 通知图标");
  assertNoUnusedArchiveData(archivePath);
  for (const file of ["conpty.node", "conpty/conpty.dll", "conpty/OpenConsole.exe"])
    requireRepoFile(path.relative(repoRoot, path.join(root, "resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64", file)), "Windows 终端");
  const pkg = JSON.parse(asar.extractFile(archivePath, "package.json"));
  if (pkg.name !== "codexflow" || pkg.main !== "dist/electron/entry.js" || pkg.codexflowUpdateProtocol !== 1
    || !/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error("包内更新入口协议不匹配");
  requireAsarFile(archivePath, pkg.main.split("/").join(path.sep), "应用入口");
  requireAsarFile(archivePath, "dist\\electron\\main.js", "主进程");
  requireAsarFile(archivePath, "dist\\electron\\update\\startup.js", "更新启动检查");
  requireAsarFile(archivePath, "dist\\electron\\update\\apply.js", "更新助手");
  requireRepoFile(path.relative(repoRoot, path.join(root, "resources/app.asar.unpacked/dist/electron/windows-environment.exe")), "Windows 更新进程与路径检查");
  requireRepoFile(path.relative(repoRoot, path.join(root, "resources/app.asar.unpacked/dist/electron/terminal-admin.exe")), "Windows 管理员终端");
  requireRepoFile(path.relative(repoRoot, path.join(root, "resources/app.asar.unpacked/dist/electron/cf-prompt-editor.exe")), "Windows 终端编辑器");
  for (const file of ["cfctl.exe", "cfctl.exe.cjs", "cfctl.exe.json"])
    requireRepoFile(path.relative(repoRoot, path.join(root, "resources/app.asar.unpacked/dist/electron", file)), "应用内 AI 联动");
  requireRepoFile(path.relative(repoRoot, path.join(root, "resources/app.asar.unpacked/dist/electron/desktop-capture.exe")), "Windows 桌面截图");
  const recorder = path.join(root, "resources/app.asar.unpacked/dist/electron/recorder.exe");
  for (const file of require("./hdr/dependencies.cjs").files)
    requireRepoFile(path.relative(repoRoot, path.join(root, "resources/app.asar.unpacked/dist/electron/hdr", file)), "HDR 截图");
  requireRepoFile(path.relative(repoRoot, recorder), "Windows 录屏");
  requireAsarFile(archivePath, "dist\\electron\\recording\\mux.js", "HDR 分片写入线程");
  if (process.platform === "win32") require("node:child_process").execFileSync(recorder, ["probe"], { windowsHide:true, timeout:5000 });
  requireAsarFile(archivePath, "dist\\electron\\preload.js", "预加载脚本");
  requireAsarFile(archivePath, "web\\dist\\index.html", "前端入口");
  const { UPDATE_MANIFEST } = require("../dist/electron/update/types");
  const { inspectTree, readManifest, fileDigest } = require("../dist/electron/update/files");
  const manifest = readManifest(root);
  const { files, directories } = inspectTree(root);
  const listed = Object.keys(manifest.files);
  if (files.length !== listed.length + 1 || directories.some((dir) => !listed.some((file) => file.startsWith(dir + "/")))) {
    throw new Error("绿色版清单与目录不匹配");
  }
  for (const name of files) {
    if (name !== UPDATE_MANIFEST && manifest.files[name] !== fileDigest(path.join(root, name))) throw new Error(`绿色版摘要不匹配：${name}`);
  }
  assertNoLocalPaths(root, files);
  console.log(`[release-check] 绿色版清单已验证：${listed.length} 个文件`);
}

/**
 * 断言发布文件（含 asar 原始字节）不含构建机的仓库路径或用户主目录。
 */
function assertNoLocalPaths(root, files) {
  // shortcut: 只匹配原样、全小写、全大写、正斜杠、字符串转义的双反斜杠写法及其 UTF-16LE 形式，发现其他编码形式的泄漏时再扩充。
  const needles = [...new Set([repoRoot, require("node:os").homedir()].flatMap((dir) => {
    const slash = dir.split(path.sep).join("/");
    const escaped = dir.split(path.sep).join("\\\\");
    return [dir, dir.toLowerCase(), dir.toUpperCase(), slash, slash.toLowerCase(), escaped, escaped.toLowerCase()];
  }))].flatMap((text) => [Buffer.from(text, "utf8"), Buffer.from(text, "utf16le")]);
  for (const name of files) {
    const data = fs.readFileSync(path.join(root, name));
    if (needles.some((needle) => data.includes(needle))) throw new Error(`绿色版包含构建机本地路径：${name}`);
  }
}

/** 只在绿色版流程中为已完成打包的文件生成受管清单。 */
function markPortable(root) {
  const { UPDATE_MANIFEST } = require("../dist/electron/update/types");
  const { inspectTree, fileDigest, writeJson } = require("../dist/electron/update/files");
  const files = inspectTree(root).files.filter((name) => name !== UPDATE_MANIFEST).sort();
  writeJson(path.join(root, UPDATE_MANIFEST), {
    v: 1, files: Object.fromEntries(files.map((name) => [name, fileDigest(path.join(root, name))])),
  });
}

/** --win --x64 --dir 完成签名后写清单，安装包构建不经过此分支。 */
exports.afterAllArtifactBuild = ({ platformToTargets, outDir }) => {
  for (const [platform, targets] of platformToTargets) {
    // Windows 的 --dir 不在目标表中登记产物。
    if (platform.nodeName !== "win32" || targets.size !== 0) continue;
    const root = path.join(outDir, "win-unpacked");
    if (!isFile(path.join(root, "CodexFlow.exe"))) continue;
    markPortable(root);
    checkAfterPack(root);
  }
};

/**
 * 执行指定阶段的产物校验。
 */
function main() {
  const phase = String(process.argv[2] || "before-pack").trim();
  if (phase === "before-pack") {
    checkBeforePack();
    return;
  }
  if (phase === "after-pack") {
    checkAfterPack();
    return;
  }
  throw new Error(`未知校验阶段：${phase}`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`[release-check] ${error && error.message ? error.message : String(error)}`);
    process.exit(1);
  }
}
