import { t as translate } from "i18next";
/** 把按键事件规范成 “Ctrl+Shift+A” 这样的文本；只按了修饰键时返回 null。 */
export function shortcutOf(e: KeyboardEvent): string | null {
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
  const key = e.code.startsWith("Key") ? e.code.slice(3) : e.code.startsWith("Digit") ? e.code.slice(5) : e.code;
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Win", key].filter(Boolean).join("+");
}

/** 应用和系统已占用的组合，录制时直接拒绝并说明原因。 */
const RESERVED = new Set([
  "Ctrl+Shift+T", "Ctrl+Shift+P", "Ctrl+Shift+W", "Ctrl+Enter",
  "Ctrl+Shift+C", "Ctrl+Shift+V", "Alt+F4", "F5", "F11", "F12",
]);


/** 校验录到的组合：需要修饰键（F1–F12 可单独用），不能占用保留键或另一个截图快捷键。 */
export function checkShortcut(combo: string, other: string | null): string | null {
  const parts = combo.split("+");
  const key = parts[parts.length - 1];
  if (parts.length === 1 && !/^F([1-9]|1[0-2])$/.test(key)) return translate("capture:modifier");
  if (parts.includes("Win") || !/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2]))$/.test(key)) return translate("capture:letter");
  if (parts.length === 2 && parts[0] === "Ctrl" && key.length === 1) return translate("capture:conflict");
  if (parts.length === 2 && parts[0] === "Shift" && key.length === 1) return translate("capture:shift");
  if (RESERVED.has(combo)) return translate("capture:reserved");
  if (combo === other) return translate("capture:duplicate");
  return null;
}
