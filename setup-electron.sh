#!/usr/bin/env bash
# XStream Player - Dependency Checker & Release Prep for Electron/mpv

set -euo pipefail

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
GRAY='\033[0;37m'
NC='\033[0m'

ok()   { echo -e "  ${GREEN}[OK]${NC} $*"; }
warn() { echo -e "  ${YELLOW}[!!]${NC} $*"; }
err()  { echo -e "  ${RED}[XX]${NC} $*"; }
step() { echo -e "  ${CYAN}-->  $*${NC}"; }
info() { echo -e "       ${GRAY}$*${NC}"; }
hdr()  { echo -e "\n=== $* ==="; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --release) RELEASE=true; shift ;; 
    --check) shift ;; 
    *) shift ;; 
  esac
done

echo ""
echo -e "  ${CYAN}XStream Player - Dependency Check & Release Prep${NC}"
echo -e "  ${GRAY}$(date '+%Y-%m-%d %H:%M:%S')${NC}"
echo ""

hdr "Node.js / npm"
if command -v node >/dev/null 2>&1; then
  NODE_VER=$(node --version)
  MAJOR=$(echo "$NODE_VER" | sed -E 's/^v([0-9]+).*/\1/')
  if [ "$MAJOR" -ge 18 ]; then
    ok "Node.js $NODE_VER"
  else
    warn "Node.js $NODE_VER gefunden (v18+ benötigt)"
  fi
else
  err "Node.js nicht gefunden. Bitte installieren: https://nodejs.org"
  exit 1
fi

if command -v npm >/dev/null 2>&1; then
  ok "npm $(npm --version)"
else
  err "npm nicht gefunden"
  exit 1
fi

hdr "mpv"
if command -v mpv >/dev/null 2>&1; then
  ok "mpv: $(mpv --version | head -1)"
else
  warn "mpv nicht gefunden"
  if [[ "$OSTYPE" == darwin* ]]; then
    step "Installiere mpv via Homebrew..."
    brew install mpv
  elif [[ "$OSTYPE" == linux-gnu* ]]; then
    if command -v apt-get >/dev/null 2>&1; then
      step "Installiere mpv via apt..."
      sudo apt-get update && sudo apt-get install -y mpv
    elif command -v pacman >/dev/null 2>&1; then
      step "Installiere mpv via pacman..."
      sudo pacman -S --noconfirm mpv
    else
      err "mpv automatisch nicht installierbar. Bitte manuell installieren."
      exit 1
    fi
  else
    err "mpv nicht gefunden. Bitte manuell installieren."
    exit 1
  fi
  ok "mpv: $(mpv --version | head -1)"
fi

hdr "npm Packages"
cd "$SCRIPT_DIR"
npm install
ok "npm install abgeschlossen"

if command -v npx >/dev/null 2>&1; then
  if npx electron-builder --version >/dev/null 2>&1; then
    ok "electron-builder $(npx electron-builder --version 2>/dev/null)"
  else
    err "electron-builder nicht verfügbar. Bitte npm install prüfen."
    exit 1
  fi
else
  err "npx nicht verfügbar"
  exit 1
fi

if [ "$RELEASE" = true ]; then
  hdr "Release Build"
  npm run package
  ok "Release-Build abgeschlossen"
  echo "Output: release/"
fi
