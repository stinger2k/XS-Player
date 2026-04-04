param(
    [switch]$Release,
    [switch]$SkipLaunch
)

$ErrorActionPreference = 'Stop'
$Host.UI.RawUI.WindowTitle = 'XStream Player - Setup'

function Write-Step { param($msg) Write-Host "  $msg" -ForegroundColor Cyan }
function Write-OK   { param($msg) Write-Host "  [OK] $msg" -ForegroundColor Green }
function Write-WARN { param($msg) Write-Host "  [!!] $msg" -ForegroundColor Yellow }
function Write-ERR  { param($msg) Write-Host "  [XX] $msg" -ForegroundColor Red }
function Write-INFO { param($msg) Write-Host "       $msg" -ForegroundColor Gray }
function Write-Header { param($msg) Write-Host "`n=== $msg ===" -ForegroundColor White }

Write-Host ""
Write-Host "  XStream Player - Dependency Check & Release Prep" -ForegroundColor Cyan
Write-Host "  $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" -ForegroundColor Gray
Write-Host ""

function Test-Command {
    param($cmd)
    return $null -ne (Get-Command $cmd -ErrorAction SilentlyContinue)
}

function Get-Version {
    param($cmd, $argsList)
    try { return (& $cmd $argsList 2>&1 | Select-Object -First 1).Trim() } catch { return '?' }
}

$allOk = $true

Write-Header 'Node.js / npm'
if (Test-Command 'node') {
    $nodeVer = Get-Version 'node' '--version'
    if ($nodeVer -match '^v(\d+)') {
        $major = [int]$Matches[1]
        if ($major -ge 18) {
            Write-OK "Node.js $nodeVer"
        } else {
            Write-WARN "Node.js $nodeVer gefunden (v18+ benötigt)"
            $allOk = $false
        }
    } else {
        Write-WARN "Node.js gefunden, Version konnte nicht analysiert werden: $nodeVer"
        $allOk = $false
    }
} else {
    Write-ERR 'Node.js nicht gefunden. Bitte installieren: https://nodejs.org'
    $allOk = $false
}

if (Test-Command 'npm') {
    Write-OK "npm $(Get-Version 'npm' '--version')"
} else {
    Write-ERR 'npm nicht gefunden'
    $allOk = $false
}

Write-Header 'mpv'
$mpvPath = $null
try { $mpvPath = (where.exe mpv 2>$null | Select-Object -First 1).Trim() } catch {}
if (-not $mpvPath) {
    $possible = @(
        "$env:LOCALAPPDATA\Microsoft\WindowsApps\mpv.exe",
        "$env:LOCALAPPDATA\Microsoft\WinGet\Links\mpv.exe",
        'C:\Program Files\mpv\mpv.exe',
        'C:\mpv\mpv.exe'
    )
    foreach ($loc in $possible) { if (Test-Path $loc) { $mpvPath = $loc; break } }
}

if ($mpvPath) {
    Write-OK "mpv: $mpvPath"
    Write-INFO "Version: $(Get-Version $mpvPath '--version')"
} else {
    Write-WARN 'mpv nicht gefunden'
    if (Test-Command 'winget') {
        Write-Step 'Installiere mpv via winget...'
        winget install mpv.io.mpv --silent --accept-package-agreements --accept-source-agreements
        if ($LASTEXITCODE -eq 0) {
            Write-OK 'mpv installiert'
            try { $mpvPath = (where.exe mpv 2>$null | Select-Object -First 1).Trim() } catch {}
        } else {
            Write-ERR 'mpv Installation fehlgeschlagen'
            $allOk = $false
        }
    } else {
        Write-ERR 'winget nicht gefunden; mpv manuell installieren'
        $allOk = $false
    }
}

Write-Header 'npm Packages'
Push-Location $PSScriptRoot
try {
    npm install
    Write-OK 'npm install abgeschlossen'
    $builderVersion = (& npx electron-builder --version 2>&1).Trim()
    if ($LASTEXITCODE -eq 0) {
        Write-OK "electron-builder $builderVersion"
    } else {
        Write-ERR "electron-builder nicht verfügbar: $builderVersion"
        $allOk = $false
    }
} catch {
    Write-ERR "npm install fehlgeschlagen: $_"
    $allOk = $false
}
Pop-Location

if (-not $allOk) {
    Write-ERR 'Einige Dependencies fehlen. Bitte erst Fehler beheben.'
    exit 1
}

if ($Release) {
    Write-Header 'Release Build'
    Push-Location $PSScriptRoot
    try {
        npm run package
        Write-OK 'Release-Build abgeschlossen'
        Write-INFO 'Output: release/'
    } catch {
        Write-ERR "Release-Build fehlgeschlagen: $_"
        exit 1
    } finally {
        Pop-Location
    }
} elseif (-not $SkipLaunch) {
    Write-Header 'Start'
    Push-Location $PSScriptRoot
    try {
        npm run dev
    } catch {
        Write-ERR "Start fehlgeschlagen: $_"
        exit 1
    } finally {
        Pop-Location
    }
}
