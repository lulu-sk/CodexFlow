import { execFile } from 'node:child_process';
import path from 'node:path';

type WindowsDesktopVersion = 'win10' | 'win11' | null;

let cachedVersion: Promise<WindowsDesktopVersion> | undefined;

/** 在进程中只查询一次 Windows 桌面版类型，查询失败时沿用默认终端宿主。 */
export function readWindowsDesktopVersion(): Promise<WindowsDesktopVersion> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return cachedVersion ??= new Promise((resolve) => {
    const powershell = path.win32.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe',
    );
    const script = 'Get-CimInstance -ClassName Win32_OperatingSystem -Property Version,BuildNumber,ProductType -ErrorAction Stop | '
      + 'Select-Object Version,BuildNumber,ProductType | ConvertTo-Json -Compress';
    execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: 3000, maxBuffer: 4096,
    }, (error, stdout) => {
      if (error) return resolve(null);
      try {
        const info = JSON.parse(stdout.replace(/^\uFEFF/, ''));
        const build = Number(info?.BuildNumber);
        if (info?.ProductType !== 1 || typeof info.Version !== 'string' || !info.Version.startsWith('10.0.')
          || !Number.isInteger(build) || build < 10240) return resolve(null);
        resolve(build >= 22000 ? 'win11' : 'win10');
      } catch {
        resolve(null);
      }
    });
  });
}
