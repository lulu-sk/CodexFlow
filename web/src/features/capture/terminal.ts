/** 只借用可见终端的行数、滚动位置和输出版本，避免读取终端正文。 */
export const terminalViews = new WeakMap<Element, {
  readonly rows: number;
  blank(row: number): boolean;
  readonly revision: number;
  readonly top: number;
  readonly bottom: number;
  scroll(line: number): void;
}>();
