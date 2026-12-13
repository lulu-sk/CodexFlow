// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs, { promises as fsp } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { shell } from "electron";
import {
  type AntigravityAnchor,
  getSqliteDatabaseConstructor,
  isAntigravityIdeAnchor,
} from "../agentSessions/antigravity/transcript";

/**
 * 按 agy 自身删除的实测范围列出会话文件：brain/<id> 目录与 conversations 下的会话库（含 SQLite 辅助文件）。
 */
function listConversationTargets(anchor: AntigravityAnchor): string[] {
  const conversations = path.join(anchor.dataDir, "conversations", anchor.conversationId);
  return [
    path.join(anchor.dataDir, "brain", anchor.conversationId),
    ...[".db", ".db-wal", ".db-shm", ".db-journal", ".pb"].map((ext) => `${conversations}${ext}`),
  ];
}

/** 只在确认删除时核对实际删除范围，包含新建的数据库、辅助文件及目录内的改写。 */
export async function antigravityDeleteVersion(anchor: AntigravityAnchor): Promise<string> {
  const hash = createHash("sha256");
  /** 不跟随链接。扫描期间目标消失或不可读时中止本次计划。 */
  async function collect(target: string, optional = false): Promise<void> {
    const stat = await fsp.lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (optional && error.code === "ENOENT") return;
      throw error;
    });
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new Error("会话删除目录包含链接，请检查文件来源");
    hash.update(JSON.stringify([target, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]));
    if (stat.isDirectory())
      for (const name of (await fsp.readdir(target)).sort())
        await collect(path.join(target, name));
  }
  for (const target of listConversationTargets(anchor)) await collect(target, true);
  return hash.digest("hex");
}

/**
 * 原地改名再改回，探测文件或目录是否被 agy 占用（Windows 上被打开的文件无法改名）。
 */
async function isPathBusy(target: string): Promise<boolean> {
  const probe = `${target}.cf-delete-probe`;
  try {
    await fsp.rename(target, probe);
  } catch (error: any) {
    return error?.code !== "ENOENT";
  }
  await fsp.rename(probe, target);
  return false;
}

/**
 * 从 agy 的会话索引中删除该会话（含全文搜索记录），与 agy 自身删除一致。
 */
function deleteIndexRows(anchor: AntigravityAnchor): void {
  const dbPath = path.join(anchor.dataDir, "conversation_summaries.db");
  if (!fs.existsSync(dbPath)) return;
  const Database = getSqliteDatabaseConstructor();
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    db.pragma("busy_timeout = 3000");
    const tables = new Set<string>(db.prepare("select name from sqlite_master where type in ('table')").all().map((row: any) => String(row.name)));
    db.transaction(() => {
      if (tables.has("conversation_summaries"))
        db.prepare("delete from conversation_summaries where conversation_id = ?").run(anchor.conversationId);
      if (tables.has("conversations_fts"))
        db.prepare("delete from conversations_fts where conversation_id = ?").run(anchor.conversationId);
    })();
  } finally {
    try { db.close(); } catch {}
  }
}

/**
 * 删除一个 Antigravity CLI 会话：确认未被占用后删索引记录，再把文件移入回收站（回收站不可用时直接删除）。
 */
export async function deleteAntigravityConversation(anchor: AntigravityAnchor): Promise<{ ok: boolean; error?: string }> {
  if (isAntigravityIdeAnchor(anchor))
    return { ok: false, error: "This is an Antigravity IDE conversation; delete it in Antigravity IDE (Agent Manager)." };
  const targets: string[] = [];
  for (const target of listConversationTargets(anchor)) {
    if (!(await fsp.stat(target).then(() => true, () => false))) continue;
    if (await isPathBusy(target))
      return { ok: false, error: "This conversation is open in a running agy; close it and try again." };
    targets.push(target);
  }
  try {
    deleteIndexRows(anchor);
  } catch (error: any) {
    return { ok: false, error: `Failed to update the agy conversation index: ${String(error?.message || error)}` };
  }
  for (const target of targets) {
    try {
      await shell.trashItem(target);
    } catch {
      // WSL 等网络路径没有回收站。
      await fsp.rm(target, { recursive: true, force: true });
    }
  }
  return { ok: true };
}
