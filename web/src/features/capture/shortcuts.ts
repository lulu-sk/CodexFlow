import { shortcutProblem } from "../../../../electron/captureSettings";
import { t as translate } from "i18next";
/** 把按键事件规范成 “Ctrl+Shift+A” 这样的文本；只按了修饰键时返回 null。 */
export function shortcutOf(e: KeyboardEvent): string | null {
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
  const key = e.code.startsWith("Key") ? e.code.slice(3) : e.code.startsWith("Digit") ? e.code.slice(5) : e.code;
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Win", key].filter(Boolean).join("+");
}

/** 返回快捷键冲突的本地化提示。 */
export function checkShortcut(combo: string, other: string | null): string | null {
  const issue = shortcutProblem(combo) ?? (combo === other ? "duplicate" : null);
  return issue ? translate(`capture:${issue}`) : null;
}
