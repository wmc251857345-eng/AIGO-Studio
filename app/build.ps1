[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$csc = @(
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $csc) { throw '找不到 .NET Framework 4.x 的 csc.exe' }

# 托盘启动器（WinForms）
$launcher = @(
    '/nologo', '/target:winexe', '/optimize+', '/platform:anycpu',
    '/reference:System.dll', '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll',
    "/out:$here\AigoStudio.exe"
)
$icon = Join-Path $here 'assets\studio.ico'
if (Test-Path -LiteralPath $icon) { $launcher += "/win32icon:$icon" }
$launcher += "$here\Launcher.cs"
& $csc @launcher
if ($LASTEXITCODE -ne 0) { throw "AigoStudio.exe 编译失败 ($LASTEXITCODE)" }

# 直驱 HID 工作进程（Windows 系统 HID 栈，无第三方依赖）
& $csc /nologo /optimize+ /target:exe "/out:$here\DirectHid.exe" "$here\DirectHid.cs"
if ($LASTEXITCODE -ne 0) { throw "DirectHid.exe 编译失败 ($LASTEXITCODE)" }

# 只读设备发现助手
& $csc /nologo /optimize+ /target:exe "/out:$here\Discover.exe" "$here\Discover.cs"
if ($LASTEXITCODE -ne 0) { throw "Discover.exe 编译失败 ($LASTEXITCODE)" }

Write-Output '已生成 AigoStudio.exe / DirectHid.exe / Discover.exe'
