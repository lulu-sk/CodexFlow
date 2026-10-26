// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const path = require("node:path");
const esbuild = require("esbuild");
/** 将历史服务及共享纯数据规则打包，运行时不加载 React 界面或主进程服务。 */
async function buildHistoryWorker() {
  await esbuild.build({
    entryPoints: ["electron/history-detail/worker.ts"],
    outfile: "dist/electron/history-detail-worker.cjs",
    bundle: true, platform: "node", target: "node20", format: "cjs", packages: "external",
    tsconfig: "web/tsconfig.json",
    alias: { electron: path.resolve("electron/history-detail/electron-facade.ts"), "@": path.resolve("web/src") },
  });
}
buildHistoryWorker().catch((error) => { console.error(error); process.exitCode = 1; });
