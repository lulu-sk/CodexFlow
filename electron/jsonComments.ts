// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/** 仅移除字符串外的注释，用空格隔开两侧内容，避免把损坏的值拼成合法值。 */
export function stripJsonComments(input: string): string {
  let out = "";
  let start = 0;
  let inString = false;
  for (let i = 0; i < input.length; i++) {
    if (inString && input[i] === "\\") {
      i++;
      continue;
    }
    if (input[i] === '"') inString = !inString;
    if (inString || input[i] !== "/") continue;
    const next = input[i + 1];
    if (next !== "/" && next !== "*") continue;
    out += input.slice(start, i) + " ";
    if (next === "/") {
      while (i + 1 < input.length && input[i + 1] !== "\n" && input[i + 1] !== "\r") i++;
    } else {
      const end = input.indexOf("*/", i + 2);
      // 保留未闭合的注释，让后续 JSON 解析拒绝被截断的配置。
      if (end < 0) return input;
      i = end + 1;
    }
    start = i + 1;
  }
  return out + input.slice(start);
}
