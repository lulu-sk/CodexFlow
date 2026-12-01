export type UpdateEdition = "portable" | "installer" | "dev" | "unsupported";
export type UpdatePhase = "idle" | "downloading" | "verifying" | "ready" | "error";
export type UpdateErrorCode =
  | "network" | "not_found" | "corrupt" | "extract_failed" | "not_writable"
  | "disk_full" | "busy" | "file_conflict" | "incompatible_package";

export type UpdateLatest = { version: string; notes?: string; notesLocales?: Record<string, string> };
export type UpdatePreview = { name: string; latest?: UpdateLatest; error?: string };
export type UpdateResult = {
  taskId: string; status: "success" | "rolledBack"; from: string; to: string;
  error?: string; acknowledged?: boolean;
};
export type UpdateSnapshot = {
  edition: UpdateEdition; phase: UpdatePhase;
  version?: string; received?: number; total?: number; bytesPerSec?: number;
  error?: { code: UpdateErrorCode; message?: string };
  lastResult?: UpdateResult;
  preview?: UpdatePreview;
};
export type UpdateReply = { ok: boolean; error?: UpdateSnapshot["error"]; activeSessions?: number };

export type ProcessIdentity = { pid: number; startedAt: string };
export type ReadyUpdate = { version: string; digest: string; taskId: string };
export type ApplyJobV1 = ProcessIdentity & {
  v: 1; target: string; taskId: string; relaunch: boolean; args: string[];
  from: string; to: string; locale: string;
};
export type UpdateAsset = { url: string; size: number; digest: string };

export const OFFICIAL_RELEASES = "https://github.com/lulu-sk/CodexFlow/releases";
export const UPDATE_VERSION = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
export const UPDATE_DIGEST = /^[a-f0-9]{64}$/;
export const UPDATE_TASK = /^[a-f0-9]{32}$/;
export const UPDATE_MANIFEST = "codexflow-portable-manifest.json";
export const UPDATE_EXE = "CodexFlow.exe";

/** 比较两个已验证的三段式版本号。 */
export function newerVersion(target: string, current: string): boolean {
  if (!UPDATE_VERSION.test(target) || !UPDATE_VERSION.test(current)) return false;
  const parts = target.split(".").map(Number);
  const base = current.split(".").map(Number);
  const diff = parts.findIndex((value, index) => value !== base[index]);
  return diff >= 0 && parts[diff] > base[diff];
}

/** 返回官方发布页，版本非法时回到官方发布列表。 */
export function updateReleaseUrl(version: string): string {
  return UPDATE_VERSION.test(version) ? `${OFFICIAL_RELEASES}/tag/v${version}` : OFFICIAL_RELEASES;
}

/** 返回发版约定的绿色附件根目录名。 */
export function portableName(version: string): string {
  return `CodexFlow-v${version}-win-x64-portable`;
}
