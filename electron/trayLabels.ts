// SPDX-License-Identifier: Apache-2.0
import { app } from "electron";
import { join } from "node:path";

/** 仅在初始化和切换语言时加载，右键路径不访问磁盘。 */
export function trayLabels(locale: string) {
  const root = join(app.getAppPath(), "web", "src", "locales", locale.startsWith("zh") ? "zh" : "en");
  const common = require(join(root, "common.json"));
  const capture = require(join(root, "capture.json"));
  return { ...common.tray, draftFailed: common.quitConfirm.draftFailed, cancel: common.cancel, settings: require(join(root, "settings.json")).title,
    input: capture.title, pin: capture.pin, restorePin: capture.restorePin, stop: capture.rec.stop, pause: capture.rec.pause, resume: capture.rec.resume } as Record<string, string>;
}
