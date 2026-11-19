// SPDX-License-Identifier: Apache-2.0

/** 按 UTF-8 和 Windows 命令行引用的较大宽度分批传递路径。 */
export function splitGitPathArgs(paths: string[], toArg: (path: string) => string = (path) => path): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let width = 0;
  for (const filePath of paths) {
    const arg = toArg(filePath);
    const next = Math.max(Buffer.byteLength(arg), arg.length * 2) + 3;
    if (batch.length && width + next > 20_000) {
      batches.push(batch);
      batch = [];
      width = 0;
    }
    batch.push(filePath);
    width += next;
  }
  if (batch.length) batches.push(batch);
  return batches;
}
