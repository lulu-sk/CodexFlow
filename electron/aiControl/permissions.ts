// SPDX-License-Identifier: Apache-2.0

// 只有明确列出的操作才能自动允许。新增权限默认先问用户。
export const DEFAULT_CONTROL_AUTO_ALLOW = {
  create: true,
  local: true,
  save: true,
  crossMessage: true,
  crossCreate: true,
  nested: true,
  read: true,
  continuous: true,
  followUp: true,
  answer: true,
  approve: true,
  addProject: false,
  command: false,
  readCommand: false,
  manageSetup: false,
  setup: false,
  admin: false,
  interrupt: false,
  close: false,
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
