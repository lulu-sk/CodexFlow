// SPDX-License-Identifier: Apache-2.0
import { toFsPathKey } from "./pathKey";

type Access = {
  key: string;
  kind: "terminal" | "change" | "merge";
  history?: string;
  valid?: () => boolean;
  ptyId?: string;
};
const active = new Set<Access>();

/** 两种 WSL 共享名指向同一目录。 */
function directoryKey(dir: string) {
  return toFsPathKey(dir).replace(/^\/\/wsl\$\//i, "//wsl.localhost/");
}

/** 只匹配本目录和子目录，排除同名前缀的相邻目录。 */
function covers(root: string, child: string) {
  return !!root && (child === root || child.startsWith(root + "/"));
}

/** 联动恢复按引擎与原生编号防重，终端移交后由退出事件释放。 */
export function reserveTerminalOpen(dir: string, history?: string, valid?: () => boolean) {
  const key = directoryKey(dir);
  for (const row of active) {
    if (row.kind === "change" && covers(row.key, key)) return;
    if (history && history === row.history && (!row.valid || row.valid())) return;
  }
  const entry: Access = { key, kind: "terminal", history, valid };
  active.add(entry);
  return {
    /** 交付后不再依赖发起请求的生命周期。 */
    bind(ptyId: string) { entry.ptyId = ptyId; delete entry.valid; },
    /** 失败或撤权只清理本次启动记录。 */
    [Symbol.dispose]() { if (!entry.ptyId) active.delete(entry); },
  };
}

/** 关闭标签或终端自行退出时解除目录与历史会话占用。 */
export function releaseTerminalAccess(ptyId: string) {
  for (const row of active) if (row.ptyId === ptyId) active.delete(row);
}

/** 合并沿用基底队列。删除、重置不能与同目录的写入或终端启动交错，自动删除还要避开存活的终端。 */
export function reserveWorktreeChange(dir: string, mode: "change" | "autoRemove" | "merge" = "change"): Disposable | undefined {
  const key = directoryKey(dir);
  for (const row of active) {
    if (row.kind === "change" && covers(row.key, key)) return;
    if (mode === "merge" || !covers(key, row.key)) continue;
    if (row.ptyId && mode !== "autoRemove" || row.valid && !row.valid()) continue;
    return;
  }
  const entry: Access = { key, kind: mode === "merge" ? "merge" : "change" };
  active.add(entry);
  return { [Symbol.dispose]() { active.delete(entry); } };
}
