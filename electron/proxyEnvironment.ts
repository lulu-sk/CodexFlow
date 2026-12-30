// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

export const PROXY_ENV_KEYS = new Set([
  "codexflow_proxy", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "npm_config_proxy", "npm_config_https_proxy", "npm_config_noproxy",
  "git_http_proxy", "git_https_proxy", "git_proxy_command",
]);

/** WinGet 只能整次指定代理。仅在管理员允许时传参，带凭据的地址不进命令行。 */
export function wingetProxyArgs(executable: "winget.exe" | "& $winget.Source"): string {
  return [
    "$proxyArgs = @()",
    "if ($env:NO_PROXY -eq '*') { $proxyArgs = @('--no-proxy') }",
    "elseif (!$env:NO_PROXY -and $env:HTTPS_PROXY -and !$env:HTTPS_PROXY.Contains('@')) { $proxyArgs = @('--proxy', $env:HTTPS_PROXY) }",
    "if ($proxyArgs.Count) {",
    "  try {",
    "    $settings = " + executable + " settings export 2>$null | ConvertFrom-Json",
    "    $enabled = $LASTEXITCODE -eq 0 -and [object]::Equals($settings.adminSettings.ProxyCommandLineOptions, $true)",
    "  } catch { $enabled = $false }",
    "  if (!$enabled) {",
    "    $proxyArgs = @()",
    "    Write-Output 'WinGet: ProxyCommandLineOptions unavailable. Using WinGet network settings.'",
    "  }",
    "}",
  ].join("\n");
}

/** 刷新系统环境后清除继承的代理和转发规则，默认让子进程直连。 */
export function stripTerminalProxyEnvironment(env: NodeJS.ProcessEnv, noProxy = "*"): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || PROXY_ENV_KEYS.has(key.toLowerCase())) continue;
    if (key.toLowerCase() === "wslenv") {
      const entries = value.split(":").filter(item => item && !PROXY_ENV_KEYS.has(item.split("/")[0].trim().toLowerCase()));
      if (entries.length) next.WSLENV = entries.join(":");
    } else next[key] = value;
  }
  if (noProxy) next.NO_PROXY = next.no_proxy = noProxy;
  return next;
}
