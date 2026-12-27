// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import path from "node:path";

const userData = path.join(process.env.SIM_TMP!, "userData");
const app = { getPath: () => userData, getAppPath: () => userData, getVersion: () => "0", isPackaged: false, on() {} };
/** 用字节倒序代替系统加密：能查出明文落盘，又不碰系统密钥库。 */
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(text).reverse(),
  decryptString: (data: Buffer) => Buffer.from(data).reverse().toString("utf8"),
};
const ipcMain = { handle() {} };
const session = {}, BrowserWindow = {}, webContents = {}, shell = {}, dialog = {}, net = {};
export { app, safeStorage, ipcMain, session, BrowserWindow, webContents, shell, dialog, net };
export default { app, safeStorage, ipcMain, session, BrowserWindow, webContents, shell, dialog, net };
