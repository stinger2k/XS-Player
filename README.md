# XStream Player

Cross-Platform Xtream Codes Media Player mit GPU-beschleunigtem NV12-Decoding via mpv.

## Voraussetzungen

### 1. mpv installieren
- **Windows**: https://mpv.io/installation/ → `mpv.exe` in PATH legen
  ```
  winget install mpv.io.mpv
  ```
- **macOS**:  `brew install mpv`
- **Linux**:  `sudo apt install mpv` / `sudo pacman -S mpv`

### 2. Node.js (v18+) und npm

## Projekt-Struktur

```
xtream-player/
  src/
    main/
      main.ts       ← Electron Main Process + mpv-Manager
      preload.ts    ← Sichere IPC-Brücke
    renderer/
      index.html    ← UI
      style.css     ← Dark-Theme Styles
      renderer.js   ← Player-Logik + Xtream API Client
  dist/             ← Kompilierter TypeScript-Output
  package.json
  tsconfig.json
```

## Setup & Start

```bash
npm run setup
npm run dev
```

On Windows you can also use:

```powershell
./setup-electron.ps1
```

On Linux/macOS:

```bash
./setup-electron.sh
```

To run a release build from the setup script:

```powershell
./setup-electron.ps1 -Release
```

```bash
./setup-electron.sh --release
```

## Release Build

```bash
npm run package:win
npm run package:mac
npm run package:linux
```

## GPU-Decoding

mpv wird automatisch mit folgenden Flags gestartet:

| Flag | Bedeutung |
|------|-----------|
| `--hwdec=auto` | DXVA2 (Win) / VAAPI (Linux) / VideoToolbox (Mac) |
| `--vo=gpu` | GPU-Videoausgabe |
| `--vd-lavc-dr=yes` | Direct Rendering → NV12 bleibt auf GPU |
| `--video-output-levels=full` | Voller RGB-Bereich |

## Stream-Formate

| Format | URL-Endung | Empfehlung |
|--------|-----------|------------|
| MPEG-TS | `.ts` | **Beste Wahl** für NV12/GPU |
| HLS | `.m3u8` | Fallback |
| RTMP | `.rtmp` | Legacy |

## IPC-Steuerung

mpv wird über einen Unix-/Named-Pipe-Socket gesteuert:
- **Windows**: `\\.\pipe\mpvsocket`
- **Linux/Mac**: `/tmp/mpvsocket`

Befehle: play/pause, stop, volume, seek ±30s, mute.

## Build (Distributable)

```bash
npm run package
# → release/XStream Player Setup.exe (Windows)
# → release/XStream Player.dmg (macOS)
# → release/XStream Player.AppImage (Linux)
```
