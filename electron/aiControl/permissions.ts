// SPDX-License-Identifier: Apache-2.0

// 只有明确列出的操作才能自动允许。新增权限默认先问用户。
export const DEFAULT_CONTROL_AUTO_ALLOW = {
  create: true,
  local: true,
  save: true,
  crossMessage: true,
  crossCreate: false,
  addProject: false,
  nested: false,
  read: false,
  continuous: true,
  followUp: false,
  answer: true,
  approve: false,
  command: false,
  setup: false,
  admin: false,
  interrupt: false,
  close: false,
};
export type ControlPermission = keyof typeof DEFAULT_CONTROL_AUTO_ALLOW;
export type ControlAutoAllow = Partial<typeof DEFAULT_CONTROL_AUTO_ALLOW>;
export const CONTROL_PERMISSIONS = Object.keys(DEFAULT_CONTROL_AUTO_ALLOW) as ControlPermission[];

/** 缺少的项使用默认值，已保存的布尔值优先，局部修改保留其余选择。 */
export function controlAutoAllow(...patches: (ControlAutoAllow | undefined)[]) {
  const result = { ...DEFAULT_CONTROL_AUTO_ALLOW };
  for (const patch of patches) {
    for (const key of CONTROL_PERMISSIONS) {
      if (typeof patch?.[key] === "boolean") result[key] = patch[key];
    }
  }
  return result;
}
