[CmdletBinding()]
param(
    [string]$Output,
    [switch]$KeepStage,
    # 仅本机自用包：把 app/assets/dream、app/local 与 app/themes 一并打入（这些素材不入库、不上传）
    [switch]$IncludePrivate
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$version = (Get-Content (Join-Path $here 'package.json') -Raw | ConvertFrom-Json).version
if (-not $Output) { $Output = Join-Path (Split-Path -Parent $here) "release\AIGO-Studio-$version-win-x64.exe" }

foreach ($need in 'node.exe', 'node_modules\@napi-rs\canvas', 'AigoStudio.exe', 'DirectHid.exe', 'Discover.exe') {
    if (-not (Test-Path -LiteralPath (Join-Path $here $need))) {
        throw "缺少打包所需文件：$need。请先执行 npm ci、复制 node.exe 并运行 build.ps1。"
    }
}
$hostVersion = (Select-String -LiteralPath (Join-Path $here 'AppHost.cs') -Pattern 'const string Version = "([^"]+)"').Matches[0].Groups[1].Value
if ($hostVersion -ne $version) { throw "AppHost.cs 版本 $hostVersion 与 package.json 版本 $version 不一致" }

$csc = @(
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $csc) { throw '找不到 .NET Framework 4.x 的 csc.exe' }

$stage = Join-Path $env:TEMP ("aigo-sfx-" + [Guid]::NewGuid().ToString('N'))
$payload = Join-Path $stage 'payload'
New-Item -ItemType Directory -Path $payload, (Join-Path $payload 'public'), (Join-Path $payload 'assets') | Out-Null
try {
    # 运行时源码
    Get-ChildItem $here -File -Filter '*.js' | Where-Object { $_.Name -notlike '*.test.js' } | Copy-Item -Destination $payload
    Copy-Item (Join-Path $here 'package.json'), (Join-Path $here 'NODE-LICENSE.txt'), (Join-Path $here 'node.exe'), (Join-Path $here 'AigoStudio.exe'), (Join-Path $here 'DirectHid.exe'), (Join-Path $here 'Discover.exe') -Destination $payload
    Copy-Item (Join-Path $here 'public\*') (Join-Path $payload 'public') -Recurse
    # 公共素材：不含 assets/dream（个人片源）、不含 local、不含厂商派生片段
    Get-ChildItem (Join-Path $here 'assets') -File | Copy-Item -Destination (Join-Path $payload 'assets')
    Copy-Item (Join-Path $here 'node_modules') (Join-Path $payload 'node_modules') -Recurse
    # 若本机放有 themes 片段目录，一并打入；公开仓库默认不带
    if (Test-Path -LiteralPath (Join-Path $here 'themes')) { Copy-Item (Join-Path $here 'themes') (Join-Path $payload 'themes') -Recurse }
    if ($IncludePrivate) {
        if (Test-Path -LiteralPath (Join-Path $here 'assets\dream')) { Copy-Item (Join-Path $here 'assets\dream') (Join-Path $payload 'assets\dream') -Recurse }
        if (Test-Path -LiteralPath (Join-Path $here 'local')) { Copy-Item (Join-Path $here 'local') (Join-Path $payload 'local') -Recurse }
    } elseif ((Test-Path -LiteralPath (Join-Path $here 'themes')) -or (Test-Path -LiteralPath (Join-Path $here 'local'))) {
        Write-Warning '检测到本机个人素材；未带 -IncludePrivate，本次仅生成公开版（不含个人片源与原厂片段）。'
    }

    $zip = Join-Path $stage 'payload.zip'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory($payload, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

    $stub = Join-Path $stage 'stub.exe'
    & $csc /nologo /target:winexe /optimize+ /platform:anycpu /reference:System.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll "/win32icon:$here\assets\studio.ico" "/out:$stub" "$here\AppHost.cs"
    if ($LASTEXITCODE -ne 0) { throw "启动壳编译失败 ($LASTEXITCODE)" }

    $outDir = Split-Path -Parent $Output
    if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }
    if (Test-Path -LiteralPath $Output) { Remove-Item -LiteralPath $Output -Force }
    $stream = [IO.File]::Create($Output)
    try {
        $stubBytes = [IO.File]::ReadAllBytes($stub)
        $stream.Write($stubBytes, 0, $stubBytes.Length)
        $zipBytes = [IO.File]::ReadAllBytes($zip)
        $stream.Write($zipBytes, 0, $zipBytes.Length)
    } finally { $stream.Close() }
    $hash = (Get-FileHash -LiteralPath $Output -Algorithm SHA256).Hash
    "$hash  $(Split-Path -Leaf $Output)" | Set-Content -LiteralPath "$Output.sha256" -Encoding ascii
    Write-Output "已生成单文件 EXE：$Output"
    Write-Output "大小：$([math]::Round((Get-Item -LiteralPath $Output).Length / 1MB, 1)) MB"
    Write-Output "SHA256：$hash"
} finally {
    if (-not $KeepStage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
