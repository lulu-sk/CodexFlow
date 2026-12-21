import { app, dialog, protocol } from "electron";

/** 在加载正常主进程前分流，拒绝损坏任务且不触碰真实 profile。 */
async function startEntry(): Promise<void> {
  const prefix = "--cf-apply-update=";
  const args = process.argv.filter((arg) => arg === "--cf-apply-update" || arg.startsWith(prefix));
  if (args.length) {
    if (args.length !== 1 || !args[0].startsWith(prefix)) throw new Error("Invalid update argument");
    await (await import("./update/apply")).runApplyUpdate(args[0].slice(prefix.length));
    return;
  }
  // 历史图片协议必须在 Electron ready 之前声明，目录互斥可能让主进程晚于 ready 加载。
  protocol.registerSchemesAsPrivileged([{ scheme: "codexflow-history", privileges: {
    standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true,
  } }, {scheme:"cfmovie",privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true,corsEnabled:true}}]);
  await (await import("./update/startup")).startNormalApp();
}

void startEntry().catch((error) => {
  dialog.showErrorBox("CodexFlow", String(error instanceof Error ? error.message : error));
  app.exit(1);
});
