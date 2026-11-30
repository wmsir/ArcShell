$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$TargetDir = Join-Path $env:LOCALAPPDATA "arcshell-target"
$ReleaseOut = Join-Path $Root "release-local"

Write-Host "==> [1/4] Building ArcShell frontend & Tauri Windows installer (x64 NSIS)..." -ForegroundColor Cyan
Write-Host "    Using ASCII CARGO_TARGET_DIR: $TargetDir" -ForegroundColor DarkGray

$env:CARGO_TARGET_DIR = $TargetDir

Push-Location $Root
try {
    npm run tauri build -- --bundles nsis
    if ($LASTEXITCODE -ne 0) {
        throw "Tauri build failed with exit code $LASTEXITCODE"
    }

    Write-Host "==> [2/4] Collecting local release artifacts..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Path $ReleaseOut -Force | Out-Null

    $ReleaseDir = Join-Path $TargetDir "release"
    $ExeSrc = Join-Path $ReleaseDir "arcshell.exe"
    $WebViewDll = Join-Path $ReleaseDir "WebView2Loader.dll"
    $NsisDir = Join-Path $ReleaseDir "bundle\nsis"

    if (Test-Path $ExeSrc) {
        Copy-Item $ExeSrc (Join-Path $ReleaseOut "ArcShell.exe") -Force
    }
    if (Test-Path $WebViewDll) {
        Copy-Item $WebViewDll (Join-Path $ReleaseOut "WebView2Loader.dll") -Force
    }
    if (Test-Path $NsisDir) {
        Get-ChildItem $ReleaseOut -Filter "ArcShell_*setup.exe" -ErrorAction SilentlyContinue | Remove-Item -Force
        Get-ChildItem $NsisDir -Filter "*.exe" | ForEach-Object {
            Copy-Item $_.FullName (Join-Path $ReleaseOut $_.Name) -Force
        }
    }

    Write-Host "==> [3/4] Local release artifacts ready in: $ReleaseOut" -ForegroundColor Green
    Get-ChildItem $ReleaseOut | Format-Table Name, Length, LastWriteTime
}
finally {
    Pop-Location
}
