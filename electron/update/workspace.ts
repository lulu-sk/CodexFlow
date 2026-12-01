import path from "node:path";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { disk, readJson, rejectReparsePoints, samePath, statPath, UpdateFailure, windowsUpdateQuery, writeJson } from "./files";
import { newerVersion, portableName, UPDATE_DIGEST, UPDATE_EXE, UPDATE_TASK, UPDATE_VERSION, type ApplyJobV1, type ProcessIdentity, type ReadyUpdate, type UpdateResult } from "./types";

export type Workspace = { target: string; root: string; key: string; proofs: string };
export type Registration = ProcessIdentity & { leaving?: boolean };
export type Transfer = { taskId: string; helper?: ProcessIdentity };
export type PackageProof = { version: string; size: number; digest: string; manifest: string };

/** 按真实安装目录统一计算更新路径与所有 profile 共用的互斥名。 */
export function workspace(target: string, appData: string): Workspace {
  if (!statPath(target)?.isDirectory()) throw new UpdateFailure("file_conflict", target);
  rejectReparsePoints([target]);
  const key = createHash("sha256").update(target.toLowerCase()).digest("hex");
  return { target, root: path.join(target, ".cf-update"), key, proofs: path.join(appData, "CodexFlow-update-v1", key) };
}

/** 获取 Windows 内核自动释放的安装目录短锁，避免 PID 锁文件失效后的争抢。 */
export async function withUpdateLock<T>(work: Workspace, action: () => T | Promise<T>, timeout = 8_000): Promise<T> {
  const address = process.platform === "win32" ? `\\\\.\\pipe\\codexflow-update-v1-${work.key}` : `\0codexflow-update-v1-${work.key}`;
  const end = Date.now() + timeout;
  for (;;) {
    const server = createServer((socket) => socket.destroy());
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(address, resolve);
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      if (Date.now() >= end) throw new UpdateFailure("busy");
      await delay(100);
      continue;
    }
    try {
      return await action();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
}

/** 原子认领新工作区，已有无主目录由用户自行处理。 */
export function ensureWorkspace(work: Workspace, create: boolean): boolean {
  const current = statPath(work.root);
  if (!current && !create) return false;
  const marker = path.join(work.root, "owner.json");
  if (!current) {
    disk.mkdirSync(work.root);
    writeJson(marker, { v: 1, owner: "CodexFlow", key: work.key });
  }
  rejectReparsePoints([work.root, marker]);
  if (!statPath(work.root)?.isDirectory()) throw new UpdateFailure("file_conflict", work.root);
  const owner = readJson(marker) as { v?: unknown; key?: unknown; owner?: unknown } | undefined;
  if (owner?.v !== 1 || owner.key !== work.key || owner.owner !== "CodexFlow") {
    throw new UpdateFailure("file_conflict", work.root);
  }
  return true;
}

/** 一次查询多个进程的创建时间，已经退出的 PID 不进入结果。 */
export function processIdentities(pids: number[]): Map<number, string> {
  if (!pids.length) return new Map();
  const output = windowsUpdateQuery(["--update-processes"], [...new Set(pids)].join("\n"));
  return new Map(output.split(/\r?\n/).filter(Boolean).map((line) => {
    const [pid, time] = line.split(" ");
    return [Number(pid), time];
  }));
}

/** 判断持久化的进程身份是否具有 v1 结构。 */
export function isIdentity(value: unknown): value is ProcessIdentity {
  const identity = value as Partial<ProcessIdentity> | undefined;
  return !!identity && Number.isSafeInteger(identity.pid) && identity.pid! > 0
    && typeof identity.startedAt === "string" && /^\d{15,20}$/.test(identity.startedAt);
}

/** 取得当前 Electron 主进程的真实创建时间。 */
export function currentIdentity(): ProcessIdentity {
  const pid = process.pid;
  const startedAt = processIdentities([pid]).get(pid);
  if (!startedAt) throw new UpdateFailure("busy");
  return { pid, startedAt };
}

/** 过滤已退出或 PID 已被重用的记录。 */
export function liveIdentities<T extends ProcessIdentity>(entries: T[]): T[] {
  const actual = processIdentities(entries.map(({ pid }) => pid));
  return entries.filter(({ pid, startedAt }) => actual.get(pid) === startedAt);
}

/** 计算当前进程独有的登记文件，避免 PID 重用时删除新进程的登记。 */
export function registrationPath(work: Workspace, identity: ProcessIdentity): string {
  return path.join(work.root, `instance-${identity.pid}-${identity.startedAt}.json`);
}

/** 在互斥期间读取存活实例并清除过期的登记。 */
export function liveRegistrations(work: Workspace): Registration[] {
  const entries = disk.readdirSync(work.root).filter((name) => /^instance-\d+-\d+\.json$/.test(name)).map((name) => {
    const file = path.join(work.root, name);
    const record = readJson(file) as Registration;
    if (!isIdentity(record) || (record.leaving !== undefined && typeof record.leaving !== "boolean")
      || !samePath(file, registrationPath(work, record))) throw new UpdateFailure("file_conflict", file);
    return record;
  });
  const live = liveIdentities(entries);
  for (const record of entries) {
    if (!live.includes(record)) disk.rmSync(registrationPath(work, record));
  }
  return live;
}

/** 校验就绪记录。所有后续磁盘路径从版本号和固定工作区推导。 */
export function readReady(work: Workspace): ReadyUpdate | undefined {
  const ready = readJson(path.join(work.root, "ready.json")) as ReadyUpdate | undefined;
  if (ready === undefined) return undefined;
  if (!ready || typeof ready.version !== "string" || !UPDATE_VERSION.test(ready.version)
    || typeof ready.digest !== "string" || !UPDATE_DIGEST.test(ready.digest)
    || typeof ready.taskId !== "string" || !UPDATE_TASK.test(ready.taskId)) throw new UpdateFailure("corrupt", "ready.json");
  return ready;
}

/** 仅接受由运行实例的 profile 和 userData 重建的参数。 */
export function validRelaunchArgs(args: unknown): args is string[] {
  return Array.isArray(args) && args.length === 4 && args[0] === "--profile" && typeof args[1] === "string"
    && /^[a-z0-9._-]{1,48}$/.test(args[1]) && args[2] === "--user-data-dir"
    && typeof args[3] === "string" && path.isAbsolute(args[3]) && !/["\x00-\x1f]/.test(args[3]);
}

/** 校验固定位置的 v1 任务，禁止以参数指向外部文件或降级。 */
export function readJob(work: Workspace): ApplyJobV1 | undefined {
  const job = readJson(path.join(work.root, "job.json")) as ApplyJobV1 | undefined;
  if (job === undefined) return undefined;
  if (!isIdentity(job) || job.v !== 1 || typeof job.target !== "string" || !path.isAbsolute(job.target) || !samePath(job.target, work.target)
    || typeof job.taskId !== "string" || !UPDATE_TASK.test(job.taskId)
    || typeof job.from !== "string" || typeof job.to !== "string" || !newerVersion(job.to, job.from)
    || typeof job.relaunch !== "boolean" || !validRelaunchArgs(job.args)
    || typeof job.locale !== "string" || !/^[a-zA-Z0-9-]{1,35}$/.test(job.locale)) throw new UpdateFailure("corrupt", "job.json");
  return job;
}

/** 核对接管记录属于当前任务。 */
export function readTransfer(work: Workspace, job: ApplyJobV1): Transfer | undefined {
  const entry = readJson(path.join(work.root, "transfer.json")) as Transfer | undefined;
  if (entry === undefined) return undefined;
  if (!entry || entry.taskId !== job.taskId || (entry.helper !== undefined && !isIdentity(entry.helper))) {
    throw new UpdateFailure("corrupt", "transfer.json");
  }
  return entry;
}

/** 返回已持久化的更新或回滚结果。 */
export function readResult(work: Workspace): UpdateResult | undefined {
  const result = readJson(path.join(work.root, "result.json")) as UpdateResult | undefined;
  if (result === undefined) return undefined;
  if (!result || typeof result.taskId !== "string" || !UPDATE_TASK.test(result.taskId)
    || (result.status !== "success" && result.status !== "rolledBack")
    || typeof result.from !== "string" || typeof result.to !== "string" || !newerVersion(result.to, result.from)
    || (result.acknowledged !== undefined && typeof result.acknowledged !== "boolean")
    || (result.error !== undefined && typeof result.error !== "string")) throw new UpdateFailure("corrupt", "result.json");
  return result;
}

/** 返回绿色包的固定暂存根目录；兼容 zip 自带和不带一层根目录。 */
export function stagedRoot(work: Workspace, version: string): string {
  const stage = path.join(work.root, `staging-${version}`);
  if (!statPath(stage)?.isDirectory()) throw new UpdateFailure("incompatible_package", stage);
  if (statPath(path.join(stage, UPDATE_EXE))?.isFile()) return stage;
  const child = portableName(version);
  const entries = disk.readdirSync(stage);
  if (entries.length !== 1 || entries[0] !== child || !statPath(path.join(stage, child))?.isDirectory()) {
    throw new UpdateFailure("incompatible_package", stage);
  }
  return path.join(stage, child);
}

/** 返回保留的官方附件绝对路径。 */
export function zipPath(work: Workspace, version: string): string {
  return path.join(work.root, "download", `${portableName(version)}.zip`);
}

/** 读取存放在安装目录之外的官方摘要和已验清单摘要。 */
export function readProof(work: Workspace, ready: ReadyUpdate): PackageProof | undefined {
  const proof = readJson(path.join(work.proofs, `${ready.taskId}.json`)) as PackageProof | undefined;
  if (proof?.version === ready.version && proof.digest === ready.digest
    && Number.isSafeInteger(proof.size) && proof.size > 0 && typeof proof.manifest === "string"
    && UPDATE_DIGEST.test(proof.manifest)) return proof;
  return undefined;
}
