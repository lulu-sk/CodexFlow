// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { CODEX_AUTH_VARIABLES } from "../providers/usageAuth";
import { quoteShArg } from "./config";

const failed = "CodexFlow: login was not applied. Refresh accounts and retry.";

/** 仅在官方命令成功后按 Codex 的顺序持有两把写锁，等主进程核对并接收新登录。 */
export function codexLoginCommand(home: string, folder: string, configHash: string | null, shell: "windows" | "cmd" | "linux" | "wsl"): string {
  if (!/^\.cf-login-[a-zA-Z0-9-]+$/.test(folder) || (configHash !== null && !/^[a-f0-9]{64}$/.test(configHash)))
    throw new Error("无效的临时登录目录或配置");
  if (shell === "windows" || shell === "cmd") {
    // PowerShell 也把弯引号当分隔符，按字节传递路径，避免用户目录被当成脚本。
    const script = [
      "& {",
      "$ErrorActionPreference='Stop'",
      "$old=$env:CODEX_HOME",
      "$own=$false; $locks=@()",
      "try {",
      `$src=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${Buffer.from(home, "utf16le").toString("base64")}'))`,
      "$base=if($old){$old}else{[IO.Path]::Combine($HOME,'.codex')}",
      `if([IO.Path]::GetFullPath($base).TrimEnd('\\') -ne $src.TrimEnd('\\') -or ${CODEX_AUTH_VARIABLES.map(name => "$env:" + name).join(" -or ")}){throw}`,
      `$d=[IO.Path]::Combine($src,'${folder}')`,
      "if(([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint) -or [IO.Directory]::GetFileSystemEntries($d).Length){throw}",
      `New-Item -ItemType Directory -Path "$d\\running" | Out-Null`,
      "$own=$true",
      "$acl=[Security.AccessControl.DirectorySecurity]::new()",
      "$acl.SetAccessRuleProtection($true,$false)",
      "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))",
      "Set-Acl -LiteralPath $d -AclObject $acl",
      `$config="$src\\config.toml"`,
      ...(configHash ? [
        `[IO.File]::Copy($config,"$d\\config.toml")`,
        `if((Get-FileHash -LiteralPath "$d\\config.toml").Hash -ne '${configHash}'){throw}`,
      ] : ["if(Test-Path -LiteralPath $config){throw}"]),
      `if(Test-Path -LiteralPath "$src\\.env","$d\\.env","$d\\auth.json" | Where-Object {$_}){throw}`,
      "$env:CODEX_HOME=$d",
      "$global:LASTEXITCODE=1",
      "& codex login",
      'if(!$? -or $LASTEXITCODE -or ![IO.Directory]::Exists("$d\\running") -or [IO.File]::Exists("$d\\cancelled")){throw}',
      "foreach($name in 'auth.lock','auth.json.lock'){",
      `$file=[IO.File]::Open("$src\\$name",'OpenOrCreate','ReadWrite','ReadWrite')`,
      "$locks+=$file; $file.Lock(0,1)",
      "}",
      `[IO.File]::Open("$d\\success",'CreateNew').Dispose()`,
      "for($i=0;$i -lt 300;$i++){",
      `if([IO.File]::Exists("$d\\confirm") -and ![IO.File]::Exists("$d\\locked")){[IO.File]::Open("$d\\locked",'CreateNew').Dispose()}`,
      `if([IO.File]::Exists("$d\\applied")){return}`,
      "if(![IO.Directory]::Exists($d)){break}",
      "Start-Sleep -Milliseconds 100",
      "}",
      "throw",
      `} catch { Write-Warning '${failed}' } finally {`,
      "$env:CODEX_HOME=$old",
      'if($own -and [IO.Directory]::Exists("$d\\running") -and !([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint)){Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue}',
      "foreach($file in $locks){$file.Dispose()}",
      "}",
      "}",
    ].join("\n");
    if (shell === "windows") return script;
    const command = "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -EncodedCommand " + Buffer.from(script, "utf16le").toString("base64");
    if (command.length > 8000) throw new Error("CMD 登录命令过长");
    return command;
  }

  // 交互外壳里可能有未导出的同名变量，只检查执行登录的子进程真正继承的值。
  const script = [
    "set -eC",
    "umask 077",
    'src=${CODEX_HOME:-${HOME:?}/.codex}',
    // 路径探测已去掉尾斜杠，保留根目录并在比较和执行前统一路径。
    'while [ "$src" != / ] && [ "${src%/}" != "$src" ]; do src=${src%/}; done',
    `[ "${shell === "wsl" ? '$(wslpath -w "$src")' : '$src'}" = ${quoteShArg(home)} ]`,
    '[ -z "' + CODEX_AUTH_VARIABLES.map(name => '${' + name + ':-}').join("") + '" ]',
    `d="$src/${folder}"`,
    '[ -d "$d" ] && [ ! -L "$d" ] || exit 1',
    'for file in "$d"/* "$d"/.[!.]* "$d"/..?*',
    'do [ ! -e "$file" ] && [ ! -L "$file" ] || exit 1',
    "done",
    'mkdir -- "$d/running"',
    `trap 'if [ ! -L "$d" ] && [ -d "$d/running" ]; then rm -rf -- "$d"; fi' EXIT`,
    "trap 'exit 1' INT HUP TERM",
    ...(configHash ? [
      'cat "$src/config.toml" > "$d/config.toml"',
      'hash=$(sha256sum < "$d/config.toml")',
      '[ "${hash%% *}" = ' + configHash + ' ]',
    ] : ['[ ! -e "$src/config.toml" ] && [ ! -L "$src/config.toml" ] || exit 1']),
    'command -v flock >/dev/null',
    // WSL 调用 Windows 包装器时 CODEX_HOME 可能不跨系统转发，必须拒绝。
    ...(shell === "wsl" ? [
      'exe=$(command -v codex)',
      'target=$(readlink -f -- "$exe")',
      'for bin in "$exe" "$target"',
      'do case "$bin" in /mnt/[a-zA-Z]/*|*.[eE][xX][eE]) exit 1 ;; esac',
      'done',
    ] : []),
    'for file in "$d/auth.json" "$d/.env" "$src/.env"',
    'do [ ! -e "$file" ] && [ ! -L "$file" ] || exit 1',
    "done",
    shell === "wsl" ? 'CODEX_HOME="$d" "$exe" login' : 'CODEX_HOME="$d" command codex login',
    '[ -d "$d/running" ] && [ ! -e "$d/cancelled" ] || exit 1',
    'exec 8>>"$src/auth.lock" 9>>"$src/auth.json.lock"',
    "flock -n 8",
    "flock -n 9",
    ': > "$d/success"',
    "i=0",
    'while [ "$i" -lt 300 ] && [ -d "$d" ]',
    'do if [ -e "$d/confirm" ] && [ ! -e "$d/locked" ]',
    '  then : > "$d/locked"',
    '  fi',
    '  [ ! -e "$d/applied" ] || exit 0',
    '  sleep 0.1',
    '  i=$((i + 1))',
    "done",
    "exit 1",
  ].join("\n");
  return `/bin/sh -c ${quoteShArg(script)} || printf '%s\\n' '${failed}' >&2`;
}
