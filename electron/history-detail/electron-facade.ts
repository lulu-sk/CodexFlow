// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/** 向纯协议解析器提供主进程传入的配置目录，不在历史子进程启动应用服务。 */
export const app = {
  isPackaged: false,
  /** 使用启动时固定的配置档案目录，禁止跨档案读取设置。 */
  getPath: (_name: string): string => process.env.CODEXFLOW_HISTORY_USER_DATA || process.cwd(),
  /** 返回固定应用路径，仅用于解析模块既有的只读路径计算。 */
  getAppPath: (): string => process.env.CODEXFLOW_HISTORY_APP_PATH || process.cwd(),
};
