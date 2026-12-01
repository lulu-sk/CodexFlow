import path from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { app, shell } from "electron";
import { checkSpace, extractZip, matchesAsset, resolveAsset } from "./download";
import { disk, rejectReparsePoints, rejectReparsePointsAsync, samePath, statPath, UpdateFailure, verifyPackage, writeJson } from "./files";
import { journalPath } from "./swap";
import { runUpdateCheck } from "./verification";
import { newerVersion, UPDATE_EXE, type ApplyJobV1, type ReadyUpdate } from "./types";
import { ensureWorkspace, processIdentities, readJob, readProof, readReady, stagedRoot, workspace, zipPath, type PackageProof, type Workspace } from "./workspace";

/** 判断普通入口是否来自打包后的 Windows x64 绿色版。 */
export function detectEdition(): "dev" | "unsupported" | "installer" | "portable" {
  if (!app.isPackaged) return "dev";
  if (process.platform !== "win32" || process.arch !== "x64") return "unsupported";
  const target = path.dirname(process.execPath);
  if (disk.existsSync(path.join(target, "Uninstall CodexFlow.exe"))) return "installer";
  if (disk.existsSync(path.join(target, "codexflow-portable-manifest.json"))
    || disk.existsSync(path.join(target, ".cf-update", "job.json"))) return "portable";
  return "unsupported";
}

/** 用独立于安装目录的摘要记录绑定太早或太晚启动的 helper。 */
export async function saveProof(work: Workspace, ready: ReadyUpdate, proof: PackageProof, signal?: AbortSignal): Promise<void> {
  const base = path.dirname(work.proofs);
  await rejectReparsePointsAsync([base, work.proofs, path.join(work.proofs, `${ready.taskId}.json`)], signal);
  signal?.throwIfAborted();
  disk.mkdirSync(work.proofs, { recursive: true });
  writeJson(path.join(work.proofs, `${ready.taskId}.json`), proof);
}

/** 交接前再次校验 ZIP 和暂存文件，可信记录缺失时从官方附件重建信任。 */
export async function verifyReady(work: Workspace, ready: ReadyUpdate): Promise<{ root: string; size: number }> {
  const zip = zipPath(work, ready.version);
  const root = stagedRoot(work, ready.version);
  const download = path.dirname(zip);
  if (!statPath(download)?.isDirectory()) throw new UpdateFailure("corrupt", download);
  await rejectReparsePointsAsync([download, zip, path.dirname(work.proofs), work.proofs]);
  let proof = readProof(work, ready);
  if (!proof) {
    const asset = await resolveAsset(ready.version);
    if (asset.digest !== ready.digest || !await matchesAsset(zip, asset)) throw new UpdateFailure("corrupt");
    const temp = path.join(work.root, `verify-${ready.taskId}-${randomBytes(8).toString("hex")}`);
    checkSpace(work.root, await runUpdateCheck("inspectZip", [zip]));
    disk.mkdirSync(temp);
    try {
      await extractZip(zip, temp);
      const unpacked = statPath(path.join(temp, UPDATE_EXE)) ? temp : path.join(temp, path.basename(root));
      const verified = await runUpdateCheck("verifyPackage", [unpacked, ready.version]);
      proof = { ...asset, version: ready.version, manifest: verified.manifestDigest };
      await saveProof(work, ready, proof);
    } finally {
      await runUpdateCheck("removeUpdateTree", [temp]);
    }
  } else if (!await matchesAsset(zip, proof)) {
    throw new UpdateFailure("corrupt");
  }
  const verified = await runUpdateCheck("verifyPackage", [root, ready.version, proof.manifest]);
  return { root, size: verified.size };
}

/** 启动阶段只接受自身确实在该任务固定暂存路径里的 helper。 */
export function validateHelper(jobArgument: string): { work: Workspace; job: ApplyJobV1; ready: ReadyUpdate; stage: string } {
  if (!app.isPackaged || process.platform !== "win32" || process.arch !== "x64" || !path.isAbsolute(jobArgument)) {
    throw new UpdateFailure("incompatible_package");
  }
  const exe = disk.realpathSync.native(process.execPath);
  if (!samePath(exe, process.execPath) || path.basename(exe) !== UPDATE_EXE) throw new UpdateFailure("incompatible_package");
  const stage = path.dirname(exe);
  const parent = path.dirname(stage);
  const workRoot = path.basename(parent) === ".cf-update" ? parent : path.dirname(parent);
  if (path.basename(workRoot) !== ".cf-update" || !samePath(jobArgument, path.join(workRoot, "job.json"))) {
    throw new UpdateFailure("file_conflict", jobArgument);
  }
  const work = workspace(path.dirname(workRoot), app.getPath("appData"));
  if (!ensureWorkspace(work, false)) throw new UpdateFailure("incompatible_package");
  const job = readJob(work);
  const ready = readReady(work);
  if (!job || !ready || job.taskId !== ready.taskId || job.to !== ready.version
    || job.to !== app.getVersion() || !samePath(stage, stagedRoot(work, ready.version))) {
    throw new UpdateFailure("incompatible_package");
  }
  const proof = readProof(work, ready);
  if (!proof) throw new UpdateFailure("corrupt");
  verifyPackage(stage, job.to, proof.manifest);
  return { work, job, ready, stage };
}

/** 在真正移动文件前写出恢复入口，直接运行已校验的暂存程序。 */
export function writeRecoveryShortcut(work: Workspace, stage: string): void {
  const link = path.join(work.root, "Recover CodexFlow.lnk");
  rejectReparsePoints([link]);
  statPath(link);
  if (!shell.writeShortcutLink(link, "create", {
    target: path.join(stage, UPDATE_EXE), cwd: stage,
    args: `"--cf-apply-update=${path.join(work.root, "job.json")}"`,
    description: "Recover CodexFlow / 恢复 CodexFlow",
  })) throw new UpdateFailure("not_writable", link);
}

/** 在短锁内移交唯一任务，并记录新进程身份以拒绝第二个 helper。 */
export async function launchHelper(work: Workspace, job: ApplyJobV1, stage: string): Promise<void> {
  const file = path.join(work.root, "job.json");
  const transfer = path.join(work.root, "transfer.json");
  const recovery = !!statPath(journalPath(work, job));
  if (!recovery) writeJson(file, job);
  const child = spawn(path.join(stage, UPDATE_EXE), [`--cf-apply-update=${file}`], {
    cwd: stage, detached: true, stdio: "ignore", windowsHide: false,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.on("error", reject);
    });
    if (!child.pid) throw new UpdateFailure("busy");
    const startedAt = processIdentities([child.pid]).get(child.pid);
    if (!startedAt) throw new UpdateFailure("busy");
    writeJson(transfer, { taskId: job.taskId, helper: { pid: child.pid, startedAt } });
    child.unref();
  } catch (error) {
    if (!recovery) {
      disk.rmSync(file, { force: true });
      disk.rmSync(transfer, { force: true });
    }
    throw error;
  }
}

/** 就绪任务必须严格高于当前版本，已消费的任务由结果记录排除。 */
export function readyForVersion(work: Workspace, current: string): ReadyUpdate | undefined {
  const ready = readReady(work);
  return ready && newerVersion(ready.version, current) ? ready : undefined;
}
