// SPDX-License-Identifier: Apache-2.0

// 只有明确设为 true 的操作才能自动允许。
export const DEFAULT_CONTROL_AUTO_ALLOW = {
  create: true,
  local: true,
  readSettings: true,
  save: true,
  crossMessage: true,
  crossCreate: true,
  read: true,
  history: false,
  continuous: true,
  answer: true,
  approve: true,
  addProject: false,
  trustProject: false,
  command: false,
  manageSetup: false,
  admin: false,
  remove: false,
  forceRemove: false,
  interrupt: false,
};
export type ControlPermission = keyof typeof DEFAULT_CONTROL_AUTO_ALLOW;
export type ControlAutoAllow = Partial<typeof DEFAULT_CONTROL_AUTO_ALLOW>;
export const CONTROL_PERMISSIONS = Object.keys(DEFAULT_CONTROL_AUTO_ALLOW) as ControlPermission[];

/** 缺少的项使用默认值，已保存的选择优先，格式错误时先询问。 */
export function controlAutoAllow(...patches: (ControlAutoAllow | undefined)[]) {
  const result = { ...DEFAULT_CONTROL_AUTO_ALLOW };
  for (const patch of patches) {
    for (const key of CONTROL_PERMISSIONS) {
      if (patch?.[key] !== undefined) result[key] = patch[key] === true;
    }
  }
  return result;
}
