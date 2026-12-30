// SPDX-License-Identifier: Apache-2.0

/** 只读探测到期即放行，避免子进程收到终止请求后迟迟不回调。 */
export function withProbeTimeout<T>(probe: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Probe timed out")), timeoutMs);
  });
  return Promise.race([probe, timeout]).finally(() => clearTimeout(timer));
}
