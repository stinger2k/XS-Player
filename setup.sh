#!/usr/bin/env bash
# XStream Player - Dependency Checker & Auto-Installer (Linux/macOS)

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
hdr()  { echo -e "\n${NC}=== $* ==="; }

ALL_OK=true
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo ""
echo -e "  ${CYAN}XStream Player - Dependency Check${NC}"
echo -e "  ${GRAY}$(date '+%Y-%m-%d %H:%M:%S')${NC}"
echo ""

# ── Node.js ──────────────────────────────────────────────────────────────────
hdr "Node.js"
if command -v node &>/dev/null; then
    NODE_VER=$(node --version)
    MAJOR=$(echo "$NODE_VER" | sed 's/v\([0-9]*\).*/\1/')
    if [ "$MAJOR" -ge 18 ]; then
        ok "Node.js $NODE_VER"
    else
        warn "Node.js $NODE_VER (v18+ benötigt)"
        ALL_OK=false
    fi
else
    warn "Node.js nicht gefunden"
    if [[ "$OSTYPE" == "darwin"* ]]; then
        step "Installiere via Homebrew..."
        brew install node
    else
        step "Installiere via apt/nvm..."
        curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
        sudo apt-get install -y nodejs
    fi
    ok "Node.js $(node --version)"
fi

# ── npm ───────────────────────────────────────────────────────────────────────
hdr "npm"
if command -v npm &>/dev/null; then
    ok "npm $(npm --version)"
else
    err "npm nicht gefunden"; ALL_OK=false
fi

# ── Rust ──────────────────────────────────────────────────────────────────────
hdr "Rust"
if command -v rustc &>/dev/null; then
    ok "Rust $(rustc --version)"
    ok "Cargo $(cargo --version)"
else
    warn "Rust nicht gefunden"
    step "Installiere via rustup..."
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
    source "$HOME/.cargo/env"
    ok "Rust $(rustc --version)"
fi

# ── Tauri CLI ─────────────────────────────────────────────────────────────────
hdr "Tauri CLI"
if cargo tauri --version &>/dev/null 2>&1; then
    ok "Tauri CLI: $(cargo tauri --version 2>&1)"
else
    warn "Tauri CLI nicht gefunden"
    step "Installiere via cargo (kann einige Minuten dauern)..."
    cargo install tauri-cli --version "^2"
    ok "Tauri CLI installiert"
fi

# ── mpv / libmpv ─────────────────────────────────────────────────────────────
hdr "mpv / libmpv"
if command -v mpv &>/dev/null; then
    ok "mpv: $(mpv --version | head -1)"
else
    warn "mpv nicht gefunden"
    if [[ "$OSTYPE" == "darwin"* ]]; then
        step "Installiere via Homebrew..."
        brew install mpv
    else
        step "Installiere via apt..."
        sudo apt-get install -y mpv libmpv-dev
    fi
    ok "mpv installiert"
fi

# libmpv-wrapper.so
LIB_DIR="$SCRIPT_DIR/src-tauri/lib"
mkdir -p "$LIB_DIR"

if [[ "$OSTYPE" == "darwin"* ]]; then
    WRAPPER_FILE="$LIB_DIR/libmpv-wrapper.dylib"
    WRAPPER_URL="https://github.com/nini22P/libmpv-wrapper/releases/latest/download/libmpv-wrapper-macos.zip"
else
    WRAPPER_FILE="$LIB_DIR/libmpv-wrapper.so"
    ARCH=$(uname -m)
    WRAPPER_URL="https://github.com/nini22P/libmpv-wrapper/releases/latest/download/libmpv-wrapper-linux-${ARCH}.zip"
fi

if [ -f "$WRAPPER_FILE" ]; then
    ok "libmpv-wrapper vorhanden"
else
    warn "libmpv-wrapper fehlt"
    step "Lade herunter..."
    TMP=$(mktemp -d)
    curl -L "$WRAPPER_URL" -o "$TMP/wrapper.zip"
    unzip -q "$TMP/wrapper.zip" -d "$TMP"
    cp "$TMP"/libmpv-wrapper.* "$LIB_DIR/" 2>/dev/null || true
    rm -rf "$TMP"
    ok "libmpv-wrapper installiert"
fi

# ── npm Packages ──────────────────────────────────────────────────────────────
hdr "npm Packages"
if [ -d "$SCRIPT_DIR/node_modules" ]; then
    ok "node_modules vorhanden"
else
    step "Installiere npm packages..."
    cd "$SCRIPT_DIR" && npm install --silent
    ok "npm install abgeschlossen"
fi

# ── Zusammenfassung ───────────────────────────────────────────────────────────
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

if $ALL_OK; then
    echo -e "  ${GREEN}Alle Dependencies vorhanden!${NC}"
    echo ""
    if [ "${1:-}" != "--check" ]; then
        echo -e "  ${CYAN}Starte XStream Player...${NC}"
        echo ""
        cd "$SCRIPT_DIR" && npm run dev
    fi
else
    echo -e "  ${YELLOW}Einige Dependencies fehlen.${NC}"
    echo -e "  ${YELLOW}Bitte manuell installieren und erneut ausführen.${NC}"
    exit 1
fi
