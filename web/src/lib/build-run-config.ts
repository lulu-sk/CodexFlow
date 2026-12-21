import type { BuildRunCommandConfig } from "@/types/host";
import type { BuildRunActionRequest } from "../../../electron/aiControl/protocol";

/**
 * 中文说明：构造一个空的 Build/Run 命令草稿，作为对话框默认值。
 */
export function createEmptyBuildRunCommandConfig(): BuildRunCommandConfig {
  return {
    mode: "simple",
    commandText: "",
    cwd: "",
    env: [],
    backend: { kind: "system" },
  };
}

/**
 * 中文说明：复制一份可编辑的 Build/Run 命令配置，避免直接复用缓存对象。
 */
export function cloneBuildRunCommandConfig(cfg?: BuildRunCommandConfig | null): BuildRunCommandConfig {
  if (!cfg || typeof cfg !== "object")
    return createEmptyBuildRunCommandConfig();
  return {
    ...cfg,
    env: Array.isArray(cfg.env)
      ? cfg.env.map((row) => ({ key: String(row?.key || ""), value: String(row?.value ?? "") }))
      : [],
    args: Array.isArray(cfg.args) ? cfg.args.map((arg) => String(arg ?? "")) : cfg.args,
    backend: cfg.backend && typeof cfg.backend === "object" ? { ...(cfg.backend as any) } : { kind: "system" },
  };
}

/**
 * 中文说明：判断一条 Build/Run 配置是否包含可执行命令。
 */
export function hasBuildRunCommand(cfg?: BuildRunCommandConfig | null): cfg is BuildRunCommandConfig {
  if (!cfg || typeof cfg !== "object")
    return false;
  if (cfg.mode === "advanced")
    return String(cfg.cmd || "").trim().length > 0;
  return String(cfg.commandText || "").trim().length > 0;
}

/**
 * 中文说明：将对话框草稿标准化为可持久化的 Build/Run 配置。
 */
export function normalizeBuildRunCommandDraft(
  draft: Partial<BuildRunCommandConfig> | null | undefined,
  advanced: boolean,
): BuildRunCommandConfig {
  const nextCmd = cloneBuildRunCommandConfig(draft as BuildRunCommandConfig | null | undefined);
  nextCmd.cwd = String(draft?.cwd || "").trim();
  nextCmd.backend = draft?.backend && typeof draft.backend === "object" ? { ...(draft.backend as any) } : { kind: "system" };
  nextCmd.env = Array.isArray(draft?.env)
    ? draft.env.map((row) => ({ key: String(row?.key || ""), value: String(row?.value ?? "") }))
    : [];

  if (advanced) {
    nextCmd.mode = "advanced";
    nextCmd.commandText = undefined;
    nextCmd.cmd = String(draft?.cmd || "").trim();
    nextCmd.args = Array.isArray(draft?.args)
      ? draft.args.map((item) => String(item ?? "").trim()).filter((item) => item.length > 0)
      : [];
    return nextCmd;
  }

  nextCmd.mode = "simple";
  nextCmd.cmd = undefined;
  nextCmd.args = undefined;
  nextCmd.commandText = String(draft?.commandText || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
  return nextCmd;
}

/** 每次操作读最新设置，读取失败时不能当成空命令继续继承或覆盖。 */
export async function readBuildRunCommand(dir: string, action: "build" | "run") {
  const result = await window.host.buildRun?.get(dir);
  if (!result?.ok) throw new Error("Build/run settings unavailable");
  return result.cfg?.[action] ?? null;
}

/** 按字段修改生效命令，沿用界面的模式切换和保存规则。 */
export function applyBuildRunChange(current: BuildRunCommandConfig | null, change: BuildRunActionRequest) {
  const draft = cloneBuildRunCommandConfig(current);
  if (change.command !== undefined) {
    draft.mode = "simple";
    draft.commandText = change.command;
  }
  if (change.cmd !== undefined) {
    draft.mode = "advanced";
    draft.cmd = change.cmd;
  }
  if (change.args) {
    if (draft.mode !== "advanced") throw new Error("args requires an advanced command");
    draft.args = change.args;
  }
  if (change.cwd !== undefined) draft.cwd = change.cwd;
  if (change.backend) draft.backend = change.backend === "wsl"
    ? { kind: "wsl", distro: change.distro ?? (draft.backend?.kind === "wsl" ? draft.backend.distro : undefined) }
    : { kind: change.backend };
  if (change.env) {
    const env = change.env;
    draft.env = draft.env?.filter(row => !Object.prototype.hasOwnProperty.call(env, row.key.trim())) ?? [];
    for (const [key, value] of Object.entries(env)) if (value !== null) draft.env.push({ key, value });
  }
  if (!hasBuildRunCommand(draft)) throw new Error("Missing command");
  return normalizeBuildRunCommandDraft(draft, draft.mode === "advanced");
}
