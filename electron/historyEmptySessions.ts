// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { fork, type ChildProcess, type ForkOptions } from "node:child_process";
import path from "node:path";
import type { EmptyHistorySessionCandidate } from "../web/src/types/host";
import type { HistorySummary } from "./history";

export type EmptyHistoryScanSource = Pick<HistorySummary, "id" | "title" | "date" | "rawDate" | "filePath" | "preview" | "providerId">;
export type EmptyHistoryScanTask = { sources: EmptyHistoryScanSource[] };
export type EmptyHistoryScanResult =
  | { ok: true; candidates: EmptyHistorySessionCandidate[]; networkIncomplete?: true }
  | { ok: false; error: string };
export type EmptyHistoryScanMessage = EmptyHistoryScanResult | { networkProgress: EmptyHistorySessionCandidate[] };
export const MAX_EMPTY_HISTORY_CANDIDATES = 200;

let active: { child: ChildProcess; result: Promise<EmptyHistoryScanResult> } | undefined;

/** 合并多窗口的重复请求，并在单独进程中完成文件访问与解析。 */
export function scanEmptyHistorySessions(
  getSummaries: () => readonly EmptyHistoryScanSource[],
  userData: string,
): Promise<EmptyHistoryScanResult> {
  if (active) return active.result;
  const sources = getSummaries().filter(({ filePath, preview }) =>
    typeof filePath === "string" && filePath && (typeof preview !== "string" || !preview.trim()));
  if (!sources.length) return Promise.resolve({ ok: true, candidates: [] });
  const options: ForkOptions & { windowsHide: boolean } = {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", CODEXFLOW_HISTORY_USER_DATA: userData },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    windowsHide: true,
  };
  const child = fork(path.join(__dirname, "history-empty-sessions-worker.cjs"), [], options);
  const result = new Promise<EmptyHistoryScanResult>((resolve) => {
    let response: EmptyHistoryScanResult | undefined;
    let networkProgress: EmptyHistorySessionCandidate[] | undefined;
    let networkTimeout: NodeJS.Timeout | undefined;
    /** 按输入顺序合并已核验的结果，保持原来的候选数量上限。 */
    const orderedCandidates = (candidates: EmptyHistorySessionCandidate[]) => {
      const byPath = new Map(candidates.map((candidate) => [candidate.filePath, candidate]));
      const ordered: EmptyHistorySessionCandidate[] = [];
      for (const { filePath } of sources) {
        const candidate = byPath.get(filePath);
        if (candidate) ordered.push(candidate);
        if (ordered.length === MAX_EMPTY_HISTORY_CANDIDATES) break;
      }
      return ordered;
    };
    /** 结束卡住的文件访问，仅返回已经完成核验的候选。 */
    const onTimeout = () => {
      resolve(networkProgress
        ? { ok: true, candidates: orderedCandidates(networkProgress), networkIncomplete: true }
        : { ok: false, error: "空会话扫描超时" });
      child.kill();
    };
    const timeout = setTimeout(onTimeout, 60_000).unref();
    child.on("message", (message: EmptyHistoryScanMessage) => {
      clearTimeout(networkTimeout);
      if ("networkProgress" in message) {
        networkProgress ??= [];
        networkProgress.push(...message.networkProgress);
        // 只在网络访问失去进展时中断，正常的长列表可以继续逐个检查。
        networkTimeout = setTimeout(onTimeout, 3000).unref();
      } else {
        response = message.ok ? { ...message, candidates: orderedCandidates(message.candidates) } : message;
      }
    });
    child.once("error", (error) => { response ??= { ok: false, error: String(error) }; });
    child.once("close", () => {
      clearTimeout(timeout);
      clearTimeout(networkTimeout);
      if (active?.child === child) active = undefined;
      resolve(response ?? { ok: false, error: "空会话扫描进程已退出" });
    });
    child.send({ sources } satisfies EmptyHistoryScanTask, (error) => {
      if (!error) return;
      response ??= { ok: false, error: String(error) };
      child.kill();
    });
  });
  active = { child, result };
  return result;
}

/** 应用退出时关闭正在扫描的子进程。 */
export function stopEmptyHistoryScan(): void {
  active?.child.kill();
}
