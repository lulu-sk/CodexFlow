// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import path from "node:path";
import { app } from "electron";
import { toFsPathAbs, toFsPathKey } from "../git/pathKey";
import { readStoredJson, writeStoredJson } from "./jsonFileStore";

export type BuildRunBackend =
  | { kind: "system" }
  | { kind: "pwsh" }
  | { kind: "git_bash" }
  | { kind: "wsl"; distro?: string }
  | { kind: "custom"; command: string };

export type EnvRow = { key: string; value: string };

export type BuildRunCommandConfig = {
  /** 配置模式：simple=脚本文本；advanced=cmd/args 结构化 */
  mode: "simple" | "advanced";
  /** simple 模式命令文本（允许换行） */
  commandText?: string;
  /** advanced 模式命令 */
  cmd?: string;
  /** advanced 模式参数 */
  args?: string[];
  /** 可选工作目录（为空则默认使用目录节点本身） */
  cwd?: string;
  /** 环境变量表（空 key 忽略；同名以最后一项为准） */
  env?: EnvRow[];
  /** 外部终端后端选择（仅影响 Build/Run，不影响其它模块） */
  backend?: BuildRunBackend;
};

export type DirBuildRunConfig = {
  build?: BuildRunCommandConfig;
  run?: BuildRunCommandConfig;
};

type StoreShape = {
  version: 1;
  items: Record<string, DirBuildRunConfig>;
};

/**
 * 获取 Build/Run 配置存储文件路径（位于 userData，避免写入仓库）。
 */
function getStorePath(): string {
  const dir = app.getPath("userData");
  return path.join(dir, "build-run.json");
}

/**
 * 兼容旧记录；读取失败或未知版本时停止回写，防止清空其他目录。
 */
function loadStore(): StoreShape {
  const parsed = readStoredJson(getStorePath(), { version: 1, items: {} }) as StoreShape;
  if (!parsed || (parsed.version != null && parsed.version !== 1) || !parsed.items || typeof parsed.items !== "object" || Array.isArray(parsed.items))
    throw new Error("构建运行配置格式或版本无效");
  return { ...parsed, version: 1 };
}

/**
 * 原子保存 Build/Run 配置，失败交由调用方报告。
 */
function saveStore(next: StoreShape): void {
  writeStoredJson(getStorePath(), next);
}

/**
 * 读取指定目录的 Build/Run 配置（按“目录绝对路径 key”查找）。
 */
export function getDirBuildRunConfig(dirPath: string): DirBuildRunConfig | null {
  const abs = toFsPathAbs(dirPath);
  const key = toFsPathKey(abs);
  if (!key) return null;
  const store = loadStore();
  const hit = store.items[key];
  return hit && typeof hit === "object" ? (hit as DirBuildRunConfig) : null;
}

/**
 * 按目录写入配置，单项保存基于磁盘最新值合并。
 */
export function setDirBuildRunConfig(dirPath: string, cfg: DirBuildRunConfig, only?: "build" | "run"): DirBuildRunConfig {
  const abs = toFsPathAbs(dirPath);
  const key = toFsPathKey(abs);
  if (!key) throw new Error("无效目录");
  const store = loadStore();
  store.items[key] = only ? { ...store.items[key], [only]: cfg[only] } : cfg;
  saveStore(store);
  return store.items[key];
}
