import { beforeEach, describe, expect, it, vi } from 'vitest';

const execFile = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFile }));

describe.runIf(process.platform === 'win32')('Windows 桌面系统识别', () => {
  beforeEach(() => {
    vi.resetModules();
    execFile.mockReset();
  });

  it.each([
    [17763, 1, 'win10'],
    [19045, 1, 'win10'],
    [22000, 1, 'win11'],
    [26200, 1, 'win11'],
    [19042, 3, null],
    [20348, 2, null],
  ])('构建 %s、产品类型 %s 的分类为 %s，并共享查询', async (build, productType, expected) => {
    execFile.mockImplementation((_file, _args, _options, callback) => {
      queueMicrotask(() => callback(null, JSON.stringify({
        Version: `10.0.${build}`, BuildNumber: String(build), ProductType: productType,
      })));
    });
    const { readWindowsDesktopVersion } = await import('./windowsDesktopVersion');
    const pending = readWindowsDesktopVersion();
    expect(readWindowsDesktopVersion()).toBe(pending);
    await expect(pending).resolves.toBe(expected);
    await expect(readWindowsDesktopVersion()).resolves.toBe(expected);
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it('查询失败时不启用随包宿主', async () => {
    execFile.mockImplementation((_file, _args, _options, callback) => callback(new Error('WMI unavailable'), ''));
    const { readWindowsDesktopVersion } = await import('./windowsDesktopVersion');
    await expect(readWindowsDesktopVersion()).resolves.toBeNull();
  });
});
