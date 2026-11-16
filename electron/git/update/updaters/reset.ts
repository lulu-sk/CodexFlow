import { buildUpdateSuccessData, finalizeSuccessfulUpdateAsync, handleUpdateCommandFailureAsync } from "./base";
import { buildOperationProblemFromFileList, parseSmartOperationProblem } from "../conflicts";
import type {
  GitUpdateActionResult,
  GitUpdateProblemFileList,
  GitUpdatePreflightResult,
  GitUpdateResetRuntime,
  GitUpdateSaveChangesPolicy,
} from "../types";

export type GitPlannedResetUpdate = {
  saveNeeded: false;
};

/**
 * 重置分支并切换工作区时，禁止覆盖被 Git 忽略的本地文件。
 */
function buildBranchResetArgv(currentBranch: string, upstreamRef: string): string[] {
  return ["checkout", "--no-recurse-submodules", "--no-overwrite-ignore", "-B", currentBranch, upstreamRef];
}

/**
 * 把 reset 的分支重置元数据统一回填到结果中，便于前端与文档识别当前完成边界。
 */
function attachResetResultData(
  result: GitUpdateActionResult,
  smartOperationProblem?: GitUpdateProblemFileList,
): GitUpdateActionResult {
  return {
    ...result,
    data: {
      ...(result.data && typeof result.data === "object" ? result.data : {}),
      resetMode: "branch-reset",
      branchReset: true,
      operationProblem: smartOperationProblem
        ? buildOperationProblemFromFileList(smartOperationProblem, "smart-operation")
        : undefined,
      smartOperationProblem,
    },
  };
}

/**
 * 执行一次 branch reset，并统一发送进度提示。
 */
async function runBranchResetAsync(
  runtime: GitUpdateResetRuntime,
  currentBranch: string,
  upstreamRef: string,
  upstreamName: string,
  verifyTargetAsync?: () => Promise<GitUpdatePreflightResult>,
) {
  runtime.emitProgress("正在重置分支到上游", `${currentBranch} -> ${upstreamName}`);
  const target = await verifyTargetAsync?.();
  if (target && !target.ok) return { staleTarget: true as const, error: target.error };
  return { staleTarget: false as const, result: await runtime.runGitSpawnAsync(buildBranchResetArgv(currentBranch, upstreamRef), 180_000) };
}

/**
 * 规划重置更新：由重置操作按需保存本地改动。
 */
export async function planResetUpdateAsync(): Promise<GitPlannedResetUpdate> {
  return { saveNeeded: false };
}

/**
 * 执行不带 preserving 包装的 Reset 核心更新逻辑，供全局 update 主链复用。
 */
export async function runResetUpdateCoreAsync(
  runtime: GitUpdateResetRuntime,
  currentBranch: string,
  upstreamRef: string,
  saveChangesPolicy: GitUpdateSaveChangesPolicy,
  upstreamName = upstreamRef.replace(/^refs\/remotes\//, ""),
  verifyTargetAsync?: () => Promise<GitUpdatePreflightResult>,
): Promise<GitUpdateActionResult> {
  const hasLocalChanges = await runtime.hasLocalChangesAsync();
  if (hasLocalChanges)
    runtime.emitProgress("正在尝试直接保留非冲突本地改动并执行 Reset", upstreamName);

  const direct = await runBranchResetAsync(runtime, currentBranch, upstreamRef, upstreamName, verifyTargetAsync);
  if (direct.staleTarget) return { ok: false, error: direct.error };
  const directResetRes = direct.result;
  if (directResetRes.ok) {
    return attachResetResultData({
      ok: true,
      data: buildUpdateSuccessData("reset", upstreamName, {
        preservedLocalChanges: hasLocalChanges,
      }),
    });
  }

  const directProblem = parseSmartOperationProblem(directResetRes, "reset");
  if (!hasLocalChanges || directProblem?.kind !== "local-changes-overwritten") {
    const failureResult = await handleUpdateCommandFailureAsync(runtime, "更新项目失败", directResetRes, null);
    return attachResetResultData(failureResult, directProblem);
  }

  runtime.emitProgress("检测到与 Reset 冲突的本地改动，正在临时保存后重试", upstreamName);
  const targetBeforeSave = await verifyTargetAsync?.();
  if (targetBeforeSave && !targetBeforeSave.ok) return { ok: false, error: targetBeforeSave.error };
  const saveRes = await runtime.saveLocalChangesForUpdateAsync("update reset", saveChangesPolicy);
  if (!saveRes.ok) {
    return attachResetResultData({
      ok: false,
      error: saveRes.error,
    }, directProblem);
  }

  const retry = await runBranchResetAsync(runtime, currentBranch, upstreamRef, upstreamName, verifyTargetAsync);
  if (retry.staleTarget) {
    const preservingState = saveRes.saved ? runtime.notifyLocalChangesAreNotRestored(saveRes.saved, "manual-decision", retry.error) : undefined;
    return { ok: false, error: retry.error, data: { preservingState, shouldRefresh: !!preservingState } };
  }
  const resetRes = retry.result;
  if (!resetRes.ok) {
    const failureResult = await handleUpdateCommandFailureAsync(runtime, "更新项目失败", resetRes, saveRes.saved);
    return attachResetResultData(failureResult, parseSmartOperationProblem(resetRes, "reset") || directProblem);
  }

  const successResult = await finalizeSuccessfulUpdateAsync(runtime, "reset", upstreamName, saveRes.saved);
  return attachResetResultData(successResult, directProblem);
}

/**
 * 运行重置更新并按需保存和恢复本地改动。
 */
export async function executeResetUpdateAsync(
  runtime: GitUpdateResetRuntime,
  currentBranch: string,
  upstreamRef: string,
  saveChangesPolicy: GitUpdateSaveChangesPolicy,
): Promise<GitUpdateActionResult> {
  return await runResetUpdateCoreAsync(runtime, currentBranch, upstreamRef, saveChangesPolicy);
}
