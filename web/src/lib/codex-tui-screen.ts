import { stripAnsiForCodexErrorScan } from "./codex-cli-error-classifier";

const COMPOSER_LINE_PATTERN = /^[^\S\n]*[›»][^\S\n]+[^\n]*$/gmu;
const FOLLOW_CONTROL_PATTERN = /^(?:New(?: activity)? · )?↓(?: (?:Back to bottom|Bottom)(?: · esc)?)?$/u;
const HISTORY_FOOTER_PATTERN = /(?:^|\s)(?:enter\/)?esc latest\s*$/u;
const SELECTION_FOOTER_PATTERN = /(?:^|\s)enter copy & follow · esc clear\s*$/u;
const SEARCH_QUERY_PATTERN = /^Find:/u;

/** 检查输入框附近的新版历史导航提示，避免把正在浏览的旧画面当作本轮结果。 */
export function isCodexHistoryBrowsingScreen(screenText: string): boolean {
  const text = stripAnsiForCodexErrorScan(screenText);
  const composer = Array.from(text.matchAll(COMPOSER_LINE_PATTERN)).at(-1);
  if (!composer) return false;
  const beforeComposer = text.slice(0, composer.index).split("\n").slice(-4);
  const afterComposer = text.slice(composer.index! + composer[0].length).split("\n");
  return beforeComposer.some((line) => FOLLOW_CONTROL_PATTERN.test(line.trim()))
    || afterComposer.some((line) => HISTORY_FOOTER_PATTERN.test(line.trim())
      || SELECTION_FOOTER_PATTERN.test(line.trim()) || SEARCH_QUERY_PATTERN.test(line.trim()));
}

/** 用输入框、导航页脚或鼠标报告确认自管历史，已知旧版使用终端滚动。 */
export function isCodexOwnedTranscriptScreen(
  bufferType: string,
  mouseTrackingMode: string,
  screenText: string,
  cursorLineText = "",
  supportsTranscriptJump?: boolean,
): boolean {
  if (bufferType !== "alternate" || supportsTranscriptJump === false) return false;
  const text = stripAnsiForCodexErrorScan(screenText);
  const defaultComposer = /^[^\S\n]*[›»][^\S\n]+Ask Codex to do\b/mu.test(text);
  const cursorInComposer = /^[^\S\n]*[›»][^\S\n]+\S/u.test(cursorLineText);
  if (mouseTrackingMode !== "none" && (defaultComposer || cursorInComposer)) return true;
  const composer = Array.from(text.matchAll(COMPOSER_LINE_PATTERN)).at(-1);
  if (!composer) return false;
  const footer = text.slice(composer.index + composer[0].length).trimEnd();
  return /(?:^|\n)\s*(?:(?:← for agents|(?:enter\/)?esc latest) · )?\? (?:for )?shortcuts$/u.test(footer)
    || isCodexHistoryBrowsingScreen(text);
}
