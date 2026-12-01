import path from "node:path";
import { setTimeout as delay, setImmediate as yieldLoop } from "node:timers/promises";
import {
  checkParents, disk, fileDigest, readJson, readManifest, rejectReparsePoints, safeRelative, statPath, UpdateFailure, writeJson,
} from "./files";
import { UPDATE_DIGEST, UPDATE_EXE, UPDATE_MANIFEST, type ApplyJobV1 } from "./types";
import type { Workspace } from "./workspace";

type Operation = { name: string; old?: string; next?: string };
type Journal = { v: 1; taskId: string; operations: Operation[]; mkdir: string[]; backed: number; written: number };
type Rename = (from: string, to: string) => void;

/** 备份目录由任务号唯一确定。 */
export function backupPath(work: Workspace, job: ApplyJobV1): string {
  return path.join(work.root, "backup", job.taskId);
}

/** 检查任务日志是否已经建立，正常启动和恢复均以此判断有无磁盘变更。 */
export function journalPath(work: Workspace, job: ApplyJobV1): string {
  return path.join(backupPath(work, job), "journal.json");
}

/** 把清单自身纳入操作，但独立于它记录的文件摘要。 */
function packageFiles(root: string): Map<string, string> {
  const manifest = readManifest(root);
  return new Map(Object.entries({
    ...manifest.files,
    [UPDATE_MANIFEST]: fileDigest(path.join(root, UPDATE_MANIFEST)),
  }));
}

/** 核对受管路径和它的父目录，不借用其他目录的链接。 */
function managedPath(root: string, name: string): string {
  checkParents(root, name);
  return path.join(root, name);
}

/** 收集受动作影响的普通文件与目录，补查 Windows 重解析点。 */
function checkOperationPaths(root: string, names: string[]): void {
  const affected = new Set([root]);
  for (const name of names) {
    let file = managedPath(root, name);
    while (file !== root) {
      affected.add(file);
      file = path.dirname(file);
    }
  }
  rejectReparsePoints(affected);
}

/** 在移动任何文件前确认原文件摘要、空缺路径与用户文件的冲突。 */
function planSwap(work: Workspace, job: ApplyJobV1, stage: string): Journal {
  const old = packageFiles(work.target);
  const next = packageFiles(stage);
  const names = [...new Set([...old.keys(), ...next.keys()])].sort((a, b) =>
    Number(a === UPDATE_EXE) - Number(b === UPDATE_EXE));
  const keys = new Set<string>();
  const mkdir = new Set<string>();
  const operations: Operation[] = [];
  checkOperationPaths(work.target, names);
  for (const name of names) {
    const key = name.toLowerCase();
    const file = managedPath(work.target, name);
    const stat = statPath(file);
    const expected = old.get(name);
    if (keys.has(key) || (expected ? !stat?.isFile() || fileDigest(file) !== expected : !!stat)) {
      throw new UpdateFailure("file_conflict", name);
    }
    keys.add(key);
    if (next.has(name)) {
      for (let dir = path.dirname(file); dir !== work.target && !statPath(dir); dir = path.dirname(dir)) {
        mkdir.add(path.relative(work.target, dir).split(path.sep).join("/"));
      }
    }
    if (expected !== next.get(name) || name === UPDATE_EXE) {
      operations.push({ name, old: expected, next: next.get(name) });
    }
  }
  return { v: 1, taskId: job.taskId, operations, mkdir: [...mkdir].sort((a, b) => a.length - b.length), backed: 0, written: 0 };
}

/** 检查当前安装程序文件和即将引入的路径是否可以原地替换。 */
export function preflightSwap(work: Workspace, job: ApplyJobV1, stage: string): void {
  planSwap(work, job, stage);
}

/** 重读只含本次任务受管相对路径的恢复记录。 */
function readJournal(work: Workspace, job: ApplyJobV1): Journal {
  const backup = backupPath(work, job);
  checkOperationPaths(work.root, [`backup/${job.taskId}/journal.json`]);
  const journal = readJson(journalPath(work, job)) as Journal | undefined;
  if (!journal || journal.v !== 1 || journal.taskId !== job.taskId || !Array.isArray(journal.operations)
    || !Array.isArray(journal.mkdir) || !Number.isInteger(journal.backed) || !Number.isInteger(journal.written)
    || journal.backed < 0 || journal.written < 0 || journal.backed > journal.operations.length
    || journal.written > journal.operations.length || (journal.written > 0 && journal.backed !== journal.operations.length)) {
    throw new UpdateFailure("file_conflict", backup);
  }
  const keys = new Set<string>();
  const oldFields = new Set<string>();
  for (const op of journal.operations) {
    if (!op || typeof op.name !== "string" || !safeRelative(op.name) || keys.has(op.name.toLowerCase())
      || (!op.old && !op.next) || [op.old, op.next].some((hash) => hash !== undefined && (typeof hash !== "string" || !UPDATE_DIGEST.test(hash)))) {
      throw new UpdateFailure("file_conflict", backup);
    }
    if (op.old) oldFields.add(op.name);
    keys.add(op.name.toLowerCase());
  }
  if (!oldFields.has(UPDATE_EXE) || journal.operations.at(-1)?.name !== UPDATE_EXE
    || journal.mkdir.some((dir) => typeof dir !== "string" || !safeRelative(dir)
      || !journal.operations.some((op) => !op.old && op.name.startsWith(dir + "/")))) {
    throw new UpdateFailure("file_conflict", backup);
  }
  return journal;
}

/** 对 Windows 文件占用限时重试，其他错误直接交给恢复流程。 */
async function retryFile(action: () => void, retryMs: number): Promise<void> {
  const deadline = Date.now() + retryMs;
  for (;;) {
    try {
      action();
      return;
    } catch (error) {
      if (!["EBUSY", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code || "") || Date.now() >= deadline) throw error;
      await delay(250);
    }
  }
}

/** 原地替换之前先持久化恢复计划，再逐项保存操作意图。 */
export async function swapInstallDir(work: Workspace, job: ApplyJobV1, stage: string, options?: {
  rename?: Rename; retryMs?: number;
}): Promise<void> {
  const rename = options?.rename ?? disk.renameSync;
  const retryMs = options?.retryMs ?? 15_000;
  const journal = planSwap(work, job, stage);
  const backup = backupPath(work, job);
  checkOperationPaths(work.root, [`backup/${job.taskId}/journal.json`]);
  if (statPath(backup)) throw new UpdateFailure("file_conflict", backup);
  disk.mkdirSync(backup, { recursive: true });
  const record = journalPath(work, job);
  writeJson(record, journal);
  for (const op of journal.operations) {
    journal.backed++;
    writeJson(record, journal);
    if (op.old) {
      const source = managedPath(work.target, op.name);
      const saved = path.join(backup, "old", op.name);
      if (fileDigest(source) !== op.old) throw new UpdateFailure("file_conflict", op.name);
      disk.mkdirSync(path.dirname(saved), { recursive: true });
      await retryFile(() => rename(source, saved), retryMs);
    }
    await yieldLoop();
  }
  for (const dir of journal.mkdir) disk.mkdirSync(path.join(work.target, dir));
  for (const op of journal.operations) {
    journal.written++;
    writeJson(record, journal);
    if (op.next) {
      const target = managedPath(work.target, op.name);
      const temp = path.join(backup, "incoming", op.name);
      disk.mkdirSync(path.dirname(temp), { recursive: true });
      await retryFile(() => disk.copyFileSync(managedPath(stage, op.name), temp, disk.constants.COPYFILE_EXCL), retryMs);
      const fd = disk.openSync(temp, "r+");
      try { disk.fsyncSync(fd); } finally { disk.closeSync(fd); }
      if (fileDigest(temp) !== op.next || statPath(target)) throw new UpdateFailure("file_conflict", op.name);
      await retryFile(() => rename(temp, target), retryMs);
    }
    await yieldLoop();
  }
  checkRestoredFiles(work.target, packageFiles(stage));
}

/** 校验应存在的文件都在正确位置，且内容与受管清单一致。 */
function checkRestoredFiles(root: string, files: Map<string, string>): void {
  checkOperationPaths(root, [...files.keys()]);
  for (const [name, digest] of files) {
    const file = managedPath(root, name);
    if (!statPath(file)?.isFile() || fileDigest(file) !== digest) throw new UpdateFailure("file_conflict", name);
  }
}

/** 逆向恢复已记录的动作，验证失败时保留材料供下一次继续。 */
export async function restoreInstallDir(work: Workspace, job: ApplyJobV1, options?: {
  rename?: Rename; retryMs?: number;
}): Promise<void> {
  const rename = options?.rename ?? disk.renameSync;
  const retryMs = options?.retryMs ?? 15_000;
  const journal = readJournal(work, job);
  const backup = backupPath(work, job);
  const names = journal.operations.map((op) => op.name);
  checkOperationPaths(work.target, names);
  checkOperationPaths(backup, names.map((name) => "old/" + name));
  for (let i = journal.backed - 1; i >= 0; i--) {
    const op = journal.operations[i];
    const target = managedPath(work.target, op.name);
    const saved = managedPath(path.join(backup, "old"), op.name);
    const targetHash = statPath(target)?.isFile() ? fileDigest(target) : undefined;
    const hasBackup = !!statPath(saved);
    if (!hasBackup && op.old && targetHash === op.old) continue;
    if (hasBackup && (!op.old || fileDigest(saved) !== op.old)) throw new UpdateFailure("file_conflict", op.name);
    if (op.old && !hasBackup) throw new UpdateFailure("file_conflict", op.name);
    if (statPath(target)) {
      if (i >= journal.written || !op.next || targetHash !== op.next) throw new UpdateFailure("file_conflict", op.name);
      await retryFile(() => disk.unlinkSync(target), retryMs);
    }
    if (hasBackup) await retryFile(() => rename(saved, target), retryMs);
    await yieldLoop();
  }
  for (const dir of [...journal.mkdir].reverse()) {
    const target = managedPath(work.target, dir);
    if (statPath(target)?.isDirectory() && disk.readdirSync(target).length === 0) disk.rmdirSync(target);
  }
  checkRestoredFiles(work.target, packageFiles(work.target));
  for (const op of journal.operations) {
    if (!op.old && statPath(managedPath(work.target, op.name))) throw new UpdateFailure("file_conflict", op.name);
    if (op.old && fileDigest(managedPath(work.target, op.name)) !== op.old) throw new UpdateFailure("file_conflict", op.name);
  }
}
