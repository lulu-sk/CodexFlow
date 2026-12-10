// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const path = require("node:path");
const esbuild = require("esbuild");
/** 打包按需启动的历史服务，复用解析器和工作进程的应用接口。 */
async function buildHistoryWorker() {
  await esbuild.build({
    entryPoints: {
      "history-detail-worker": "electron/history-detail/worker.ts",
      "history-session-search-worker": "electron/historySessionSearchWorker.ts",
      "history-empty-sessions-worker": "electron/historyEmptySessionsWorker.ts",
    },
    outdir: "dist/electron",
    outExtension: { ".js": ".cjs" },
    bundle: true, platform: "node", target: "node20", format: "cjs", packages: "external",
    tsconfig: "web/tsconfig.json",
    alias: { electron: path.resolve("electron/history-detail/electron-facade.ts"), "@": path.resolve("web/src") },
  });
}
buildHistoryWorker().catch((error) => { console.error(error); process.exitCode = 1; });
