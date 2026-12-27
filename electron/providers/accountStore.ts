// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

import { app, safeStorage } from "electron";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { readStoredJson, writeStoredJson } from "../stores/jsonFileStore";

/** 生成稳定标识，文件名和界面均无需携带本地路径或原始用户编号。 */
export function accountId(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

/** 只在应用主进程打开账号库，按引擎和认证来源分开保存。 */
export function accountStore<T>(provider: string, scope: string) {
  if (!provider || !scope) throw new Error("ACCOUNT_STORE_UNAVAILABLE");
  const key = accountId(provider, scope);
  const file = path.join(app.getPath("userData"), "subscription-accounts", key + ".json");
  type Entry = { id: string; value: T };

  /** 系统密钥库不可用、文件损坏或来源不符时停止操作，绝不覆盖原记录。 */
  function list(): Entry[] {
    try {
      if (!safeStorage.isEncryptionAvailable() || (process.platform === "linux" && safeStorage.getSelectedStorageBackend?.() === "basic_text"))
        throw new Error();
      const sealed = readStoredJson(file, undefined);
      if (sealed === undefined) return [];
      if (typeof sealed !== "string") throw new Error();
      const data = JSON.parse(safeStorage.decryptString(Buffer.from(sealed, "base64")));
      if (data?.version !== 1 || data.key !== key || !Array.isArray(data.entries)
        || !data.entries.every((entry: Entry) => typeof entry?.id === "string" && entry.id && entry.value !== undefined))
        throw new Error();
      return data.entries;
    } catch {
      throw new Error("ACCOUNT_STORE_UNAVAILABLE");
    }
  }

  /** 同步完成读改写，先加密整份数据，临时文件也只包含密文。 */
  function update(id: string, value?: T): void {
    if (!id || typeof id !== "string") throw new Error("ACCOUNT_ID_INVALID");
    const entries = list();
    const index = entries.findIndex(entry => entry.id === id);
    if (value === undefined) {
      if (index < 0) return;
      entries.splice(index, 1);
    } else if (index < 0) {
      entries.push({ id, value });
    } else {
      if (JSON.stringify(entries[index].value) === JSON.stringify(value)) return;
      entries[index].value = value;
    }
    try {
      const sealed = safeStorage.encryptString(JSON.stringify({ version: 1, key, entries }));
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      writeStoredJson(file, sealed.toString("base64"), 0o600);
    } catch {
      throw new Error("ACCOUNT_STORE_UNAVAILABLE");
    }
  }

  return {
    list,
    /** 只返回当前来源中的指定账号。 */
    get: (id: string) => list().find(entry => entry.id === id)?.value,
    /** 保存登录或更新已经刷新的凭据。 */
    save: (id: string, value: T) => update(id, value),
    /** 删除应用副本，不清除引擎登录。 */
    remove: (id: string) => update(id),
  };
}
