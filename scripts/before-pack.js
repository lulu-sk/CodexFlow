// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

const childProcess = require("node:child_process");
const path = require("node:path");

/** 按当前打包目标检查实际运行环境，返回 undefined 时由打包器照常下载。 */
function localElectronDist({ packager, platformName, arch, version }) {
  if (process.platform !== "win32" || platformName !== "win32") return;

  const dist = path.join(packager.projectDir, "node_modules", "electron", "dist");
  const result = childProcess.spawnSync(path.join(dist, "electron.exe"), ["-p", "process.versions.electron + ' ' + process.arch"], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    encoding: "utf8",
    windowsHide: true,
    timeout: 5000,
  });
  if (result.status === 0 && result.stdout.trim() === `${version} ${arch}`) return dist;
}

/** 保留用户指定的 Electron 来源，多目标打包时逐个判断能否复用。 */
exports.beforePack = function beforePack({ packager }) {
  packager.config.electronDist ??= localElectronDist;
};
