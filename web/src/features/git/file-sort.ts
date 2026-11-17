// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const NUMBER_CHAR = /[0-9 ]/;
const NUMBER_RUN = / *0*([0-9]*)/y;

/** 折叠单个字符的大小写，保留不能表示为单字符的映射。 */
function foldFileNameChar(char: string): string {
  const upper = char.toUpperCase();
  return (upper.length === 1 ? upper : char).toLowerCase()[0];
}

/** 文件名中的空格排在数字前、常见标点后，连字符排在下划线前。 */
function fileNameCharWeight(char: string, ignoreCase: boolean): number {
  if (char === " ") return 47.5;
  if (char === "-") return 94.5;
  return (ignoreCase ? foldFileNameChar(char) : char).charCodeAt(0);
}

/** 将空格和前导零连同数字读取，供相同数值的写法继续比较。 */
function readFileNameNumber(name: string, start: number) {
  NUMBER_RUN.lastIndex = start;
  return NUMBER_RUN.exec(name)!;
}

/** 按字符和数字段比较文件名，数字长度比较可避免数值溢出。 */
function compareFileNames(left: string, right: string, ignoreCase: boolean): number {
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const a = left[i];
    const b = right[j];
    if (NUMBER_CHAR.test(a) && NUMBER_CHAR.test(b)) {
      const [fullA, digitsA] = readFileNameNumber(left, i);
      const [fullB, digitsB] = readFileNameNumber(right, j);
      if (digitsA.length !== digitsB.length) return digitsA.length - digitsB.length;
      if (digitsA !== digitsB) return digitsA < digitsB ? -1 : 1;
      if (fullA.length !== fullB.length) return fullA.length - fullB.length;
      if (fullA !== fullB) return fullA < fullB ? -1 : 1;
      i += fullA.length;
      j += fullB.length;
      continue;
    }
    if (a !== b) {
      const diff = fileNameCharWeight(a, ignoreCase) - fileNameCharWeight(b, ignoreCase);
      if (diff !== 0) return diff;
    }
    i += 1;
    j += 1;
  }
  return (left.length - i) - (right.length - j);
}

/** 用固定的自然顺序比较文件名，忽略大小写的结果相同时再区分大小写。 */
export function compareGitFileNames(left: string, right: string): number {
  return left === right ? 0 : compareFileNames(left, right, true) || compareFileNames(left, right, false);
}

/** 同名文件按首个不同的路径段排序，该层目录优先于文件。 */
export function compareGitFilePaths(left: string, right: string): number {
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && (
    left[prefix] === right[prefix] || foldFileNameChar(left[prefix]) === foldFileNameChar(right[prefix])
  )) {
    prefix += 1;
  }
  if (prefix === left.length && prefix === right.length) return 0;
  const segmentStart = prefix === 0 ? 0 : left.lastIndexOf("/", prefix - 1) + 1;
  const leftSlash = left.indexOf("/", segmentStart);
  const rightSlash = right.indexOf("/", segmentStart);
  if ((leftSlash === -1) !== (rightSlash === -1)) return leftSlash === -1 ? 1 : -1;
  return compareGitFileNames(
    left.slice(segmentStart, leftSlash === -1 ? undefined : leftSlash),
    right.slice(segmentStart, rightSlash === -1 ? undefined : rightSlash),
  );
}
