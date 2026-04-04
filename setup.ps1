# XStream Player - Dependency Checker & Auto-Installer
# Ausgabe im stdout mit farbigen Status-Meldungen

param(
    [switch]$SkipLaunch  # Nur prüfen, nicht starten
)

$ErrorActionPreference = "Continue"
$Host.UI.RawUI.WindowTitle = "XStream Player - Setup"

# ── Farb-Hilfsfunktionen ──────────────────────────────────────────────────────

function Write-Step   { param($msg) Write-Host "  $msg" -ForegroundColor Cyan }
function Write-OK     { param($msg) Write-Host "  [OK] $msg" -ForegroundColor Green }
function Write-WARN   { param($msg) Write-Host "  [!!] $msg" -ForegroundColor Yellow }
function Write-ERR    { param($msg) Write-Host "  [XX] $msg" -ForegroundColor Red }
function Write-INFO   { param($msg) Write-Host "       $msg" -ForegroundColor Gray }
function Write-Header { param($msg) Write-Host "`n=== $msg ===" -ForegroundColor White }

Write-Host ""
Write-Host "  XStream Player - Dependency Check" -ForegroundColor Cyan
Write-Host "  $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" -ForegroundColor Gray
Write-Host ""

$allOk = $true

# ── Hilfsfunktion: Befehl vorhanden? ─────────────────────────────────────────

function Test-Command {
    param($cmd)
    return $null -ne (Get-Command $cmd -ErrorAction SilentlyContinue)
}

function Get-Version {
    param($cmd, $args_)
    try {
        $out = & $cmd $args_ 2>&1 | Select-Object -First 1
        return "$out".Trim()
    } catch { return "?" }
}

# ── 1. Node.js ────────────────────────────────────────────────────────────────

Write-Header "Node.js"

if (Test-Command "node") {
    $nodeVer = Get-Version "node" "--version"
    $major = [int]($nodeVer -replace 'v(\d+)\..*','$1')
    if ($major -ge 18) {
        Write-OK "Node.js $nodeVer"
    } else {
        Write-WARN "Node.js $nodeVer gefunden (v18+ benötigt)"
        Write-Step "Installiere Node.js via winget..."
        winget install OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
        if ($LASTEXITCODE -eq 0) { Write-OK "Node.js installiert" }
        else { Write-ERR "Node.js Installation fehlgeschlagen - bitte manuell installieren: https://nodejs.org"; $allOk = $false }
    }
} else {
    Write-WARN "Node.js nicht gefunden"
    Write-Step "Installiere Node.js via winget..."
    winget install OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -eq 0) {
        # PATH neu laden
        $env:PATH = [System.Environment]::GetEnvironmentVariable("PATH","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("PATH","User")
        Write-OK "Node.js installiert - $(Get-Version 'node' '--version')"
    } else {
        Write-ERR "Node.js Installation fehlgeschlagen"; $allOk = $false
    }
}

# ── 2. npm ────────────────────────────────────────────────────────────────────

Write-Header "npm"

if (Test-Command "npm") {
    Write-OK "npm $(Get-Version 'npm' '--version')"
} else {
    Write-ERR "npm nicht gefunden (sollte mit Node.js installiert sein)"; $allOk = $false
}

# ── 3. Rust + Cargo ───────────────────────────────────────────────────────────

Write-Header "Rust"

if (Test-Command "rustc") {
    Write-OK "Rust $(Get-Version 'rustc' '--version')"
    Write-OK "Cargo $(Get-Version 'cargo' '--version')"
} else {
    Write-WARN "Rust nicht gefunden"
    Write-Step "Installiere Rust via rustup..."
    Write-INFO "Download: https://win.rustup.rs/x86_64"

    $rustupPath = "$env:TEMP\rustup-init.exe"
    try {
        Invoke-WebRequest -Uri "https://win.rustup.rs/x86_64" -OutFile $rustupPath -UseBasicParsing
        Start-Process -FilePath $rustupPath -ArgumentList "-y --default-toolchain stable" -Wait -NoNewWindow
        # PATH aktualisieren
        $env:PATH += ";$env:USERPROFILE\.cargo\bin"
        if (Test-Command "rustc") {
            Write-OK "Rust installiert: $(Get-Version 'rustc' '--version')"
        } else {
            Write-WARN "Rust installiert - bitte Terminal neu starten und Setup erneut ausführen"
            $allOk = $false
        }
    } catch {
        Write-ERR "Rust Installation fehlgeschlagen: $_"
        Write-INFO "Manuell installieren: https://rustup.rs"
        $allOk = $false
    }
}

# ── 4. Tauri CLI ──────────────────────────────────────────────────────────────

Write-Header "Tauri CLI"

$tauriOk = $false
if (Test-Command "cargo-tauri") {
    Write-OK "Tauri CLI $(Get-Version 'cargo' 'tauri --version')"
    $tauriOk = $true
} elseif (Test-Command "cargo") {
    $tauriCheck = cargo tauri --version 2>&1
    if ($LASTEXITCODE -eq 0) {
        Write-OK "Tauri CLI: $tauriCheck"
        $tauriOk = $true
    } else {
        Write-WARN "Tauri CLI nicht gefunden"
        Write-Step "Installiere Tauri CLI via cargo..."
        Write-INFO "Das kann einige Minuten dauern..."
        cargo install tauri-cli --version "^2"
        if ($LASTEXITCODE -eq 0) {
            Write-OK "Tauri CLI installiert"
            $tauriOk = $true
        } else {
            Write-ERR "Tauri CLI Installation fehlgeschlagen"; $allOk = $false
        }
    }
} else {
    Write-ERR "Cargo nicht verfügbar - Rust zuerst installieren"; $allOk = $false
}

# ── 5. WebView2 (Windows) ─────────────────────────────────────────────────────

Write-Header "WebView2 Runtime"

$wv2Key = "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
$wv2Key2 = "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

if ((Test-Path $wv2Key) -or (Test-Path $wv2Key2)) {
    Write-OK "WebView2 Runtime vorhanden"
} else {
    Write-WARN "WebView2 Runtime nicht gefunden"
    Write-Step "Installiere WebView2 Runtime..."
    $wv2Installer = "$env:TEMP\MicrosoftEdgeWebview2Setup.exe"
    try {
        Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile $wv2Installer -UseBasicParsing
        Start-Process -FilePath $wv2Installer -ArgumentList "/silent /install" -Wait
        Write-OK "WebView2 Runtime installiert"
    } catch {
        Write-ERR "WebView2 Installation fehlgeschlagen: $_"
        Write-INFO "Manuell: https://developer.microsoft.com/microsoft-edge/webview2/"
        $allOk = $false
    }
}

# ── 6. mpv ────────────────────────────────────────────────────────────────────

Write-Header "mpv"

$mpvPath = $null
$mpvLocations = @(
    "$env:LOCALAPPDATA\Microsoft\WindowsApps\mpv.exe",
    "$env:LOCALAPPDATA\Microsoft\WinGet\Links\mpv.exe",
    "C:\Program Files\mpv\mpv.exe",
    "C:\mpv\mpv.exe",
    "$env:USERPROFILE\scoop\apps\mpv\current\mpv.exe"
)

foreach ($loc in $mpvLocations) {
    if (Test-Path $loc) { $mpvPath = $loc; break }
}

if (-not $mpvPath) {
    try {
        $mpvPath = (where.exe mpv 2>$null | Select-Object -First 1).Trim()
    } catch {}
}

if ($mpvPath) {
    $mpvVer = & $mpvPath --version 2>&1 | Select-Object -First 1
    Write-OK "mpv: $mpvVer"
    Write-INFO "Pfad: $mpvPath"
} else {
    Write-WARN "mpv nicht gefunden"
    Write-Step "Installiere mpv via winget..."
    winget install mpv.io.mpv --silent --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -eq 0) {
        $env:PATH = [System.Environment]::GetEnvironmentVariable("PATH","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("PATH","User")
        Write-OK "mpv installiert"
    } else {
        Write-ERR "mpv Installation fehlgeschlagen"
        Write-INFO "Manuell installieren: https://mpv.io/installation/"
        $allOk = $false
    }
}

# ── 7. libmpv DLLs ───────────────────────────────────────────────────────────

Write-Header "libmpv DLLs (für Tauri-Plugin)"

$libDir = "$PSScriptRoot\src-tauri\lib"
$wrapperDll = "$libDir\libmpv-wrapper.dll"
$mpvDll     = "$libDir\libmpv-2.dll"

if ((Test-Path $wrapperDll) -and (Test-Path $mpvDll)) {
    Write-OK "libmpv-wrapper.dll vorhanden"
    Write-OK "libmpv-2.dll vorhanden"
} else {
    Write-WARN "libmpv DLLs fehlen"
    Write-Step "Erstelle lib-Verzeichnis: $libDir"
    New-Item -ItemType Directory -Force -Path $libDir | Out-Null

    # libmpv-wrapper.dll herunterladen
    if (-not (Test-Path $wrapperDll)) {
        Write-Step "Lade libmpv-wrapper.dll herunter..."
        try {
            $wrapperUrl = "https://github.com/nini22P/libmpv-wrapper/releases/latest/download/libmpv-wrapper-windows-x86_64.zip"
            $wrapperZip = "$env:TEMP\libmpv-wrapper.zip"
            Invoke-WebRequest -Uri $wrapperUrl -OutFile $wrapperZip -UseBasicParsing
            Expand-Archive -Path $wrapperZip -DestinationPath "$env:TEMP\libmpv-wrapper" -Force
            Copy-Item "$env:TEMP\libmpv-wrapper\libmpv-wrapper.dll" $wrapperDll -Force
            Write-OK "libmpv-wrapper.dll heruntergeladen"
        } catch {
            Write-ERR "libmpv-wrapper.dll Download fehlgeschlagen: $_"
            Write-INFO "Manuell: https://github.com/nini22P/libmpv-wrapper/releases"
            $allOk = $false
        }
    }

    # libmpv-2.dll herunterladen (zhongfly builds)
    if (-not (Test-Path $mpvDll)) {
        Write-Step "Lade libmpv-2.dll herunter (zhongfly builds)..."
        try {
            # Neueste Release-URL via GitHub API
            $apiUrl  = "https://api.github.com/repos/zhongfly/mpv-winbuild/releases/latest"
            $headers = @{ "User-Agent" = "XStreamPlayer-Setup" }
            $release = Invoke-RestMethod -Uri $apiUrl -Headers $headers
            $asset   = $release.assets | Where-Object { $_.name -like "mpv-dev-lgpl-*x86_64*.7z" -and $_.name -notlike "*v3*" } | Select-Object -First 1

            if ($asset) {
                Write-INFO "Release: $($asset.name)"
                $sevenZipPath = "$env:TEMP\mpv-dev.7z"
                Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $sevenZipPath -UseBasicParsing

                # 7-Zip extrahieren
                if (Test-Command "7z") {
                    7z e $sevenZipPath "libmpv-2.dll" -o"$env:TEMP\mpv-dev" -y | Out-Null
                } else {
                    # Fallback: winget 7zip
                    winget install 7zip.7zip --silent --accept-package-agreements --accept-source-agreements | Out-Null
                    & "$env:ProgramFiles\7-Zip\7z.exe" e $sevenZipPath "libmpv-2.dll" -o"$env:TEMP\mpv-dev" -y | Out-Null
                }

                if (Test-Path "$env:TEMP\mpv-dev\libmpv-2.dll") {
                    Copy-Item "$env:TEMP\mpv-dev\libmpv-2.dll" $mpvDll -Force
                    Write-OK "libmpv-2.dll heruntergeladen"
                } else {
                    Write-ERR "libmpv-2.dll nicht in Archiv gefunden"; $allOk = $false
                }
            } else {
                Write-ERR "Kein passendes Release gefunden"; $allOk = $false
            }
        } catch {
            Write-ERR "libmpv-2.dll Download fehlgeschlagen: $_"
            Write-INFO "Manuell: https://github.com/zhongfly/mpv-winbuild/releases"
            $allOk = $false
        }
    }
}

# ── 8. npm Dependencies ───────────────────────────────────────────────────────

Write-Header "npm Packages"

if (Test-Path "$PSScriptRoot\node_modules") {
    Write-OK "node_modules vorhanden"
} else {
    Write-Step "Installiere npm packages..."
    Push-Location $PSScriptRoot
    npm install --silent
    if ($LASTEXITCODE -eq 0) { Write-OK "npm install abgeschlossen" }
    else { Write-ERR "npm install fehlgeschlagen"; $allOk = $false }
    Pop-Location
}

# ── Zusammenfassung ───────────────────────────────────────────────────────────

Write-Host ""
Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Gray

if ($allOk) {
    Write-Host "  Alle Dependencies vorhanden!" -ForegroundColor Green
    Write-Host ""

    if (-not $SkipLaunch) {
        Write-Host "  Starte XStream Player..." -ForegroundColor Cyan
        Write-Host ""
        Push-Location $PSScriptRoot
        npm run dev
        Pop-Location
    }
} else {
    Write-Host "  Einige Dependencies fehlen." -ForegroundColor Yellow
    Write-Host "  Bitte fehlende Pakete manuell installieren" -ForegroundColor Yellow
    Write-Host "  und dieses Script erneut ausführen." -ForegroundColor Yellow
    Write-Host ""
    exit 1
}
