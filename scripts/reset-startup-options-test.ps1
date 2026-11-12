# SPDX-License-Identifier: Apache-2.0
# Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

param([switch]$ResetOnly)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if (-not (Test-Path -LiteralPath (Join-Path $repo 'package.json') -PathType Leaf)) {
    throw '找不到 CodexFlow 工作区。'
}

# 拒绝目录联接和符号链接，避免测试文件被重定向到正式实例。
function Assert-LocalPath([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
        throw "测试路径不能是链接：$Path"
    }
}

# 在同一目录替换文件，避免中途退出留下半写入的设置。
function Write-TestJson([string]$Path, [string]$Json) {
    $temp = "$Path.$([guid]::NewGuid().ToString('N')).tmp"
    try {
        [System.IO.File]::WriteAllText($temp, $Json, [System.Text.UTF8Encoding]::new($false))
        if ([System.IO.File]::Exists($Path)) {
            [System.IO.File]::Replace($temp, $Path, [NullString]::Value)
        } else {
            [System.IO.File]::Move($temp, $Path)
        }
    } finally {
        if ([System.IO.File]::Exists($temp)) { [System.IO.File]::Delete($temp) }
    }
}

$tempRoot = Join-Path $repo '.tmp'
$testData = Join-Path $tempRoot 'startup-options-test'
Assert-LocalPath $tempRoot
Assert-LocalPath $testData
[void][System.IO.Directory]::CreateDirectory($testData)
$lockPath = Join-Path $testData 'test-launch.lock'
Assert-LocalPath $lockPath
try {
    $lock = [System.IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
} catch [System.IO.IOException] {
    throw '无法锁定测试目录。请先关闭上一次启动的测试版，再双击重试。'
}

try {
    $settingsPath = Join-Path $testData 'settings.json'
    $legacyPath = Join-Path $testData 'onboarding.json'
    $flagsPath = Join-Path $testData 'feature-flags.json'
    foreach ($path in @($settingsPath, $legacyPath, $flagsPath)) { Assert-LocalPath $path }
    if (Test-Path -LiteralPath $settingsPath -PathType Leaf) {
        $settings = Get-Content -LiteralPath $settingsPath -Encoding UTF8 -Raw | ConvertFrom-Json
        if ($settings -isnot [pscustomobject]) { throw '测试设置文件不是 JSON 对象。' }
        if ($settings.PSObject.Properties['confirmedStartupOptions']) {
            $settings.PSObject.Properties.Remove('confirmedStartupOptions')
            Write-TestJson $settingsPath (ConvertTo-Json -InputObject $settings -Depth 100)
        }
    }
    if (Test-Path -LiteralPath $legacyPath -PathType Leaf) { Remove-Item -LiteralPath $legacyPath }
    Write-TestJson $flagsPath '{"multiInstanceEnabled":true}'
    Write-Host '已清除测试版的引导确认记录。'
    if ($ResetOnly) { return }

    $env:CODEXFLOW_BASE_USERDATA = $testData
    $env:CODEXFLOW_PROFILE = 'default'
    $env:CODEXFLOW_STARTUP_OPTIONS_TEST = '1'
    Push-Location -LiteralPath $repo
    try {
        & npm.cmd run dev:dist
        if ($LASTEXITCODE -ne 0) { throw "测试版启动失败（退出码 $LASTEXITCODE）。" }
    } finally {
        Pop-Location
    }
} finally {
    $lock.Dispose()
}
