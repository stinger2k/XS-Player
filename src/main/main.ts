import { app, BrowserWindow, ipcMain, shell, Menu, screen } from "electron";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { spawn, ChildProcess, execSync } from "child_process";

// ─── MPV Path Resolver ───────────────────────────────────────────────────────

let mpvBinCache: string | null = null;

function findMpvWindowsFromRegistry(): string | null {
  if (process.platform !== "win32") return null;
  const queries = [
    "HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*",
    "HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*"
  ];
  for (const keyPath of queries) {
    try {
      const ps = `Get-ItemProperty \"${keyPath}\" | Where-Object DisplayName -like \"*mpv*\" | Select-Object -First 1 -ExpandProperty InstallLocation`;
      const out = execSync(`powershell -NoProfile -NonInteractive -Command \"${ps}\"`, { encoding: "utf8", timeout: 5000, windowsHide: true }).trim();
      const installLocation = out.split(/\r?\n/).map(l => l.trim()).filter(Boolean)[0];
      if (installLocation) {
        const candidate = path.join(installLocation, "mpv.exe");
        if (fs.existsSync(candidate)) return candidate;
        if (fs.existsSync(installLocation) && installLocation.toLowerCase().endsWith("mpv.exe")) return installLocation;
      }
    } catch {}
  }
  return null;
}

function findMpv(): string {
  if (mpvBinCache) return mpvBinCache;
  if (process.platform === "win32") {
    const regPath = findMpvWindowsFromRegistry();
    if (regPath) { mpvBinCache = regPath; return regPath; }
  }
  try {
    const cmd = process.platform === "win32" ? "where.exe mpv" : "which mpv";
    const r = execSync(cmd, { encoding: "utf8", timeout: 5000, windowsHide: true }).trim();
    const first = r.split(/\r?\n/)[0].trim();
    if (first) { mpvBinCache = first; return first; }
  } catch {}
  for (const p of [
    (process.env.LOCALAPPDATA || "") + "\\Microsoft\\WindowsApps\\mpv.exe",
    "C:\\Program Files\\MPV Player\\mpv.exe",
    "C:\\Program Files\\mpv\\mpv.exe",
    "C:\\mpv\\mpv.exe",
    "/usr/bin/mpv", "/usr/local/bin/mpv", "/opt/homebrew/bin/mpv",
  ]) { try { if (p && fs.existsSync(p)) { mpvBinCache = p; return p; } } catch {} }
  return (mpvBinCache = "mpv");
}

// ─── Profile Store ───────────────────────────────────────────────────────────

interface Profile { id: string; name: string; url: string; username: string; password: string; createdAt: number; lastUsed: number; }
interface ProfileStore { profiles: Profile[]; activeProfileId: string | null; }

const profilesPath = path.join(app.getPath("userData"), "profiles.json");
function loadProfiles(): ProfileStore {
  try { if (fs.existsSync(profilesPath)) return JSON.parse(fs.readFileSync(profilesPath, "utf8")); } catch {}
  return { profiles: [], activeProfileId: null };
}
function saveProfiles(s: ProfileStore) {
  try { fs.mkdirSync(path.dirname(profilesPath), { recursive: true }); fs.writeFileSync(profilesPath, JSON.stringify(s, null, 2), "utf8"); } catch {}
}

// ─── Window State Store (before showing window) ──────────────────────────────

interface WindowState { x?: number; y?: number; width?: number; height?: number; windowDecoration?: boolean; }

const windowStatePath = path.join(app.getPath("userData"), "window-state.json");
let _windowStateCached: WindowState = { windowDecoration: true }; // In-Memory Cache für Race-Condition Vermeidung

function loadWindowState(): WindowState {
  try {
    if (fs.existsSync(windowStatePath)) {
      const loaded = JSON.parse(fs.readFileSync(windowStatePath, "utf8"));
      // Validiere geladene Werte
      const validated: WindowState = { windowDecoration: loaded.windowDecoration !== false };
      if (typeof loaded.width === "number" && loaded.width >= 900) validated.width = loaded.width;
      if (typeof loaded.height === "number" && loaded.height >= 600) validated.height = loaded.height;
      if (typeof loaded.x === "number" && loaded.x >= -1920) validated.x = loaded.x; // Negative OK (Multimonitor)
      if (typeof loaded.y === "number" && loaded.y >= -1080) validated.y = loaded.y; // Negative OK (Multimonitor)
      _windowStateCached = validated; // Update Cache
      return validated;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[WindowState] loadWindowState() failed:", msg);
  }
  return _windowStateCached; // Fallback zu letztem bekanntem State
}

function saveWindowState(state: WindowState) {
  try {
    // Merge mit Cache statt Datei zu lesen (verhindert Race Conditions)
    const merged: WindowState = { ..._windowStateCached, ...state };
    // Stelle sicher windowDecoration IMMER gespeichert wird
    if (merged.windowDecoration === undefined) merged.windowDecoration = true;
    _windowStateCached = merged; // Update Cache SOFORT
    
    fs.mkdirSync(path.dirname(windowStatePath), { recursive: true });
    fs.writeFileSync(windowStatePath, JSON.stringify(merged, null, 2), "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[WindowState] saveWindowState() failed:", msg, "- using cached state");
    // Cache bleibt valid, File schreiben wird beim nächsten Event versucht
  }
}

// ─── Window Bounds Validator (für Multi-Monitor und Off-Screen Recovery) ────
//
// Ensures, dass gespeicherte Fensterpositionen noch gültig sind.
// Falls Monitor entfernt wurde oder Position außerhalb liegt → primary display.

function validateAndCorrectWindowBounds(state: WindowState): WindowState {
  if (!state.width || !state.height || state.x === undefined || state.y === undefined) {
    return state;
  }

  const displays = screen.getAllDisplays();
  if (displays.length === 0) {
    console.warn("[WindowBounds] No displays found, using default position");
    return { ...state, x: 0, y: 0 };
  }

  const windowRect = {
    left: state.x,
    top: state.y,
    right: state.x + state.width,
    bottom: state.y + state.height,
  };

  const MIN_VISIBLE_PX = 50;
  let isValid = false;

  for (const display of displays) {
    const bounds = display.bounds;
    const intersection = {
      left: Math.max(windowRect.left, bounds.x),
      top: Math.max(windowRect.top, bounds.y),
      right: Math.min(windowRect.right, bounds.x + bounds.width),
      bottom: Math.min(windowRect.bottom, bounds.y + bounds.height),
    };

    const overlapWidth = Math.max(0, intersection.right - intersection.left);
    const overlapHeight = Math.max(0, intersection.bottom - intersection.top);

    if (overlapWidth >= MIN_VISIBLE_PX && overlapHeight >= MIN_VISIBLE_PX) {
      isValid = true;
      break;
    }
  }

  if (isValid) {
    console.log(`[WindowBounds] Position valid: (${state.x}, ${state.y}) on display`);
    return state;
  }

  const primaryDisplay = screen.getPrimaryDisplay();
  const bounds = primaryDisplay.bounds;
  const correctedX = bounds.x + Math.max(0, (bounds.width - (state.width || 1280)) / 2);
  const correctedY = bounds.y + Math.max(0, (bounds.height - (state.height || 800)) / 2);

  console.warn(`[WindowBounds] Position off-screen: (${state.x}, ${state.y}) => moved to (${correctedX}, ${correctedY})`);

  return { ...state, x: correctedX, y: correctedY };
}

// ─── PS Script Runner ────────────────────────────────────────────────────────

function runPs(lines: string[], filename: string, timeout = 5000): string {
  const psFile = path.join(os.tmpdir(), filename);
  fs.writeFileSync(psFile, lines.join("\r\n"), "utf8");
  try {
    return execSync(
      `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${psFile}"`,
      { encoding: "utf8", timeout, windowsHide: true }
    );
  } catch { return ""; }
}

// ─── MPV Manager (Persistent Embed) ─────────────────────────────────────────
//
// mpv wird EINMAL beim App-Start mit --idle gestartet und sofort eingebettet.
// Stream-Wechsel erfolgen nur über IPC (loadfile) → kein Neustart, kein Re-Embed.

class MpvManager {
  private process:   ChildProcess | null = null;
  private win:       BrowserWindow | null = null;
  private mpvHwnd:   string | null = null;
  private existingPid: number | null = null;
  private embedded   = false;
  private vp = { x: 0, y: 40, width: 1024, height: 600 };
  private readonly ipcPath = "\\\\.\\pipe\\mpvsocket";
  private lastPlayUrl: string | null = null;
  private lastPlayTitle: string = "";
  private _playing = false;   // Guard: verhindert doppelten play()-Aufruf
  private _mpvHidden = false; // true wenn mpv nach stopStream ausgeblendet ist
  private _quitting = false;  // true während quit() läuft → kein Auto-Restart
  private parentCheckInterval: ReturnType<typeof setInterval> | null = null;
  private electronHwndCache: string | null = null;
  private initAbort: AbortController | null = null;
  private windowDecorated = true;
  private lastAppliedBounds: { x: number; y: number; width: number; height: number } | null = null;

  setWindow(win: BrowserWindow) { this.win = win; console.log("[MPV] setWindow"); }

  setViewport(v: { x: number; y: number; width: number; height: number }) {
    this.vp = v;
    this.applyBounds();
  }

  syncBoundsFromWindow() {
    this.applyBounds();
  }
  
  private moveTimer: ReturnType<typeof setTimeout> | null = null;

  private applyBounds() {
    if (!this.mpvHwnd) return;
    if (this.moveTimer) clearTimeout(this.moveTimer);
    this.moveTimer = setTimeout(() => {
      this.moveTimer = null;
      if (this.mpvHwnd) {
        console.log("[MPV] applyBounds vp=", JSON.stringify(this.vp));
        this.doMoveWindow(this.mpvHwnd);
      }
    }, 10);
  }

  // ── Cancellable sleep (bricht sofort ab wenn initAbort signalisiert) ─────

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.initAbort?.signal.aborted) return resolve();
      const t = setTimeout(resolve, ms);
      this.initAbort?.signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
    });
  }

  // ── Electron HWND lesen ────────────────────────────────────────────────────

  private getElectronHwnd(): string | null {
    if (this.electronHwndCache) return this.electronHwndCache;
    if (!this.win) return null;
    try {
      const buf = this.win.getNativeWindowHandle();
      if (process.arch === "x64") {
        const lo = buf.readUInt32LE(0);
        const hi = buf.readUInt32LE(4);
        this.electronHwndCache = (BigInt(hi) * BigInt(0x100000000) + BigInt(lo)).toString();
      } else {
        this.electronHwndCache = buf.readUInt32LE(0).toString();
      }
      return this.electronHwndCache;
    } catch { return null; }
  }

  toggleWindowDecorations(): boolean {
    this.windowDecorated = !this.windowDecorated;
    this.setWindowDecorations(this.windowDecorated);
    return this.windowDecorated;
  }

  setWindowDecorationsState(enabled: boolean): boolean {
    this.windowDecorated = enabled;
    this.setWindowDecorations(enabled);
    return this.windowDecorated;
  }

  private setWindowDecorations(enabled: boolean): void {
    const electronHwnd = this.getElectronHwnd();
    if (!electronHwnd) return;
    const flags = enabled
      ? "($s -bor [WD]::WS_CAPTION -bor [WD]::WS_THICKFRAME -bor [WD]::WS_SYSMENU -bor [WD]::WS_MINIMIZEBOX -bor [WD]::WS_MAXIMIZEBOX)"
      : "($s -band (-bnot [WD]::WS_CAPTION)) -bor [WD]::WS_THICKFRAME -bor [WD]::WS_BORDER";

    runPs([
      "Add-Type -Language CSharp -TypeDefinition @'",
      "using System; using System.Runtime.InteropServices;",
      "public class WD {",
      "  public const int GWL_STYLE = -16;",
      "  public const int WS_CAPTION = 0x00C00000;",
      "  public const int WS_THICKFRAME = 0x00040000;",
      "  public const int WS_BORDER = 0x00800000;",
      "  public const int WS_SYSMENU = 0x00080000;",
      "  public const int WS_MINIMIZEBOX = 0x00020000;",
      "  public const int WS_MAXIMIZEBOX = 0x00010000;",
      "  public const uint SWP_NOMOVE = 0x0002;",
      "  public const uint SWP_NOSIZE = 0x0001;",
      "  public const uint SWP_NOZORDER = 0x0004;",
      "  public const uint SWP_FRAMECHANGED = 0x0020;",
      "  public const uint SWP_NOOWNERZORDER = 0x0200;",
      "  [DllImport(\"user32.dll\")] public static extern long GetWindowLong(IntPtr h, int nIndex);",
      "  [DllImport(\"user32.dll\")] public static extern long SetWindowLong(IntPtr h, int nIndex, long dwNewLong);",
      "  [DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr h, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);",
      "}",
      "'@",
      `$h = [IntPtr]${electronHwnd}`,
      `$s = [WD]::GetWindowLong($h, [WD]::GWL_STYLE)`,
      `$s = ${flags}`,
      ` [WD]::SetWindowLong($h, [WD]::GWL_STYLE, $s) | Out-Null`,
      ` [WD]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 0, 0, [WD]::SWP_NOMOVE -bor [WD]::SWP_NOSIZE -bor [WD]::SWP_NOZORDER -bor [WD]::SWP_FRAMECHANGED -bor [WD]::SWP_NOOWNERZORDER) | Out-Null`,
    ], "xs_window_decor.ps1", 2000);
    
    // KRITISCH: Nach Dekoration-Wechsel mpv-Grenzen neu berechnen
    // Die Titelleistenhöhe hat sich geändert → Viewport muss angepasst werden
    // Dies ist notwendig für Konsistenz mit renderer.js sendBounds() Logic
    setTimeout(() => {
      this.applyBounds();
    }, 50);
  }

  // ── mpv HWND via PowerShell EnumWindows suchen ────────────────────────────

  private findMpvHwnd(pid: number): string | null {
    // Nur Fenster akzeptieren die zum gestarteten mpv-Prozess gehören (exakte PID).
    // Kein Title-Matching — verhindert dass Browser/andere Fenster eingebettet werden.
    const out = runPs([
      "Add-Type -Language CSharp -TypeDefinition @'",
      "using System;",
      "using System.Runtime.InteropServices;",
      "using System.Text;",
      "public class WF {",
      "  public delegate bool EP(IntPtr h, IntPtr l);",
      "  [DllImport(\"user32.dll\")] public static extern bool EnumWindows(EP cb, IntPtr l);",
      "  [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);",
      "  [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr h);",
      "  [DllImport(\"user32.dll\")] public static extern int GetClassName(IntPtr h, StringBuilder s, int m);",
      "}",
      "'@",
      // Alle mpv.exe PIDs sammeln (WinGet-Shim hat andere PID als der Spawn)
      `$mpvPids = @(${pid}) + @(Get-Process -Name mpv -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)`,
      "$result = 0",
      "$cb = [WF+EP]{ param($h,$l)",
      "  if ([WF]::IsWindowVisible($h)) {",
      "    $p=[uint32]0; [WF]::GetWindowThreadProcessId($h,[ref]$p)|Out-Null",
      "    if ($script:mpvPids -contains [int]$p) {",
      // Klasse prüfen: mpv nutzt eine eigene Fensterklasse, nie "Chrome_WidgetWin"
      "      $cls=New-Object System.Text.StringBuilder(256)",
      "      [WF]::GetClassName($h,$cls,256)|Out-Null",
      "      $cn=$cls.ToString()",
      "      if ($cn -notmatch 'Chrome|Electron|Edge') {",
      "        $script:result=$h.ToInt64(); return $false",
      "      }",
      "    }",
      "  }",
      "  return $true }",
      "[WF]::EnumWindows($cb,[IntPtr]::Zero)|Out-Null",
      "$result",
    ], "xs_find_hwnd.ps1", 5000);

    const hwnd = out.split("\n").map((l: string) => l.trim()).filter((l: string) => /^[0-9]+$/.test(l)).pop();
    return (hwnd && hwnd !== "0") ? hwnd : null;
  }

  // ── SetParent via PowerShell ──────────────────────────────────────────────

  private async isIpcAvailable(timeout = 200): Promise<boolean> {
    return new Promise(resolve => {
      try {
        const net = require("net");
        const s = net.createConnection(this.ipcPath);
        s.on("connect", () => { try { s.end(); } catch {} resolve(true); });
        s.setTimeout(timeout, () => { try { s.destroy(); } catch {} resolve(false); });
        s.on("error", () => resolve(false));
      } catch {
        resolve(false);
      }
    });
  }

  private async findExistingMpvPid(): Promise<number | null> {
    if (!(await this.isIpcAvailable())) return null;
    const out = runPs([
      "try { Get-Process -Name mpv -ErrorAction Stop | Select-Object -ExpandProperty Id } catch { }"
    ], "xs_find_pid.ps1", 5000);
    const pids = out.split(/\r?\n/)
      .map((l: string) => l.trim())
      .filter((l: string) => /^[0-9]+$/.test(l))
      .map(Number);
    if (!pids.length) return null;
    for (const pid of pids) {
      if (this.findMpvHwnd(pid)) return pid;
    }
    return pids[0];
  }

  private hideWindow(hwnd: string): void {
    runPs([
      "Add-Type -Language CSharp -TypeDefinition @'",
      "using System;",
      "using System.Runtime.InteropServices;",
      "public class HM {",
      "  [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int cmd);",
      "}",
      "'@",
      ` [HM]::ShowWindow([IntPtr]${hwnd}, 0) | Out-Null`,
    ], "xs_hide_before_embed.ps1", 1000);
  }

  private doSetParent(mpvHwnd: string, electronHwnd: string): void {
    runPs([
      "Add-Type -Language CSharp -TypeDefinition @'",
      "using System;",
      "using System.Runtime.InteropServices;",
      "public class Emb {",
      "  public const int GWL_STYLE = -16;",
      "  public const int GWL_EXSTYLE = -20;",
      "  public const long WS_CHILD      = 0x40000000L;",
      "  public const long WS_POPUP      = 0x80000000L;",
      "  public const long WS_VISIBLE    = 0x10000000L;",
      "  public const long WS_CAPTION    = 0x00C00000L;",
      "  public const long WS_THICKFRAME = 0x00040000L;",
      "  public const long WS_EX_NOACTIVATE = 0x08000000L;",
      "  [DllImport(\"user32.dll\")] public static extern IntPtr SetParent(IntPtr c, IntPtr p);",
      "  [DllImport(\"user32.dll\")] public static extern long GetWindowLong(IntPtr h, int n);",
      "  [DllImport(\"user32.dll\")] public static extern long SetWindowLong(IntPtr h, int n, long v);",
      "  [DllImport(\"user32.dll\")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int ht, bool r);",
      "  [DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);",
      "  [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int cmd);",
      "  [DllImport(\"user32.dll\")] public static extern IntPtr GetParent(IntPtr h);",
      "}",
      "'@",
      "$c = [IntPtr]" + mpvHwnd,
      "$p = [IntPtr]" + electronHwnd,
      "$s = [Emb]::GetWindowLong($c, [Emb]::GWL_STYLE)",
      "$s = ($s -band (-bnot [Emb]::WS_POPUP) -band (-bnot [Emb]::WS_CAPTION) -band (-bnot [Emb]::WS_THICKFRAME) -band (-bnot [Emb]::WS_VISIBLE))",
      "$s = $s -bor [Emb]::WS_CHILD",
      "[Emb]::SetWindowLong($c, [Emb]::GWL_STYLE, $s) | Out-Null",
      "$ex = [Emb]::GetWindowLong($c, [Emb]::GWL_EXSTYLE)",
      "$ex = $ex -bor [Emb]::WS_EX_NOACTIVATE",
      "[Emb]::SetWindowLong($c, [Emb]::GWL_EXSTYLE, $ex) | Out-Null",
      "[Emb]::SetParent($c, $p) | Out-Null",
      "[Emb]::ShowWindow($c, 0) | Out-Null",
      "[Emb]::MoveWindow($c, " + this.vp.x + ", " + this.vp.y + ", " + this.vp.width + ", " + this.vp.height + ", $true) | Out-Null",
      "[Emb]::SetWindowPos($c, [IntPtr]::Zero, 0, 0, 0, 0, 0x0037) | Out-Null",
    ], "xs_embed.ps1");

    console.log("[EMBED] SetParent OK: mpv=" + mpvHwnd + " -> electron=" + electronHwnd);
  }

  // ── MoveWindow — relative Koordinaten, auf Content-Area geclamp ──────────

  private doMoveWindow(mpvHwnd: string): void {
    // WICHTIG: Wenn mpv versteckt ist (_mpvHidden=true), darf Viewport NICHT geändert werden!
    // setViewport() wird auch beim UI-Toggle aufgerufen, könnte mpv sichtbar machen
    if (this._mpvHidden) {
      console.log("[MPV] doMoveWindow: SKIPPED because _mpvHidden=true (mpv hidden, protecting from viewport changes)");
      return;
    }

    // Clamp: mpv darf nie außerhalb des Content-Bereichs liegen
    const x = Math.max(0, this.vp.x);
    const y = Math.max(0, this.vp.y);
    const w = Math.max(10, this.vp.width);
    const h = Math.max(10, this.vp.height);

    // Change Detection: Vergleiche mit letzten angewendeten Bounds
    const currentBounds = { x, y, width: w, height: h };
    if (this.lastAppliedBounds &&
        this.lastAppliedBounds.x === x &&
        this.lastAppliedBounds.y === y &&
        this.lastAppliedBounds.width === w &&
        this.lastAppliedBounds.height === h) {
      // Keine Änderung - Skip
      return;
    }

    // Speichere neue Bounds
    this.lastAppliedBounds = currentBounds;

    this.sendIpc({ command: ["set_property", "geometry", w + "x" + h] });

    const ts = Date.now();
    const ps = [
      "Add-Type -Language CSharp -TypeDefinition @'",
      "using System; using System.Runtime.InteropServices;",
      "public class MW" + ts + " { [DllImport(\"user32.dll\")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int ht, bool r); }",
      "'@",
      `[MW${ts}]::MoveWindow([IntPtr]${mpvHwnd}, ${x}, ${y}, ${w}, ${h}, $true) | Out-Null`,
    ];
    const psFile = require("path").join(require("os").tmpdir(), "xs_move_" + ts + ".ps1");
    try {
      require("fs").writeFileSync(psFile, ps.join("\r\n"), "utf8");
      require("child_process").execFile("powershell", [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", psFile
      ], { windowsHide: true }, () => {
        try { require("fs").unlinkSync(psFile); } catch {}
      });
    } catch {}
  }

  // ── Periodischer Parent-Check: re-embed wenn Parent verloren ──────────────

  private startParentCheck(): void {
    if (this.parentCheckInterval) return;
    this.parentCheckInterval = setInterval(() => {
      if (!this.mpvHwnd || !(this.process?.pid || this.existingPid)) return;
      const electronHwnd = this.getElectronHwnd();
      if (!electronHwnd) return;
      // Prüfen ob mpv noch Child des Electron-Fensters ist
      try {
        const out = runPs([
          "Add-Type -Language CSharp -TypeDefinition @'",
          "using System; using System.Runtime.InteropServices;",
          "public class PC { [DllImport(\"user32.dll\")] public static extern IntPtr GetParent(IntPtr h); }",
          "'@",
          `[PC]::GetParent([IntPtr]${this.mpvHwnd}).ToInt64()`,
        ], "xs_pchk.ps1", 2000);
        const parentHwnd = out.trim().split("\n").pop()?.trim();
        if (parentHwnd && parentHwnd !== "0" && parentHwnd !== electronHwnd) {
          console.log("[EMBED] Parent verloren! Re-embed…");
          this.doSetParent(this.mpvHwnd, electronHwnd);
          this.doMoveWindow(this.mpvHwnd);
        }
      } catch {}
    }, 6000); // Alle 6s prüfen
  }

  private stopParentCheck(): void {
    if (this.parentCheckInterval) { clearInterval(this.parentCheckInterval); this.parentCheckInterval = null; }
  }

  // ── Haupt-Embed-Routine (einmalig beim App-Start) ─────────────────────────

  private async embedMpv(pid: number): Promise<void> {
    console.log("[EMBED] Start, PID=" + pid);

    const electronHwnd = this.getElectronHwnd();
    if (!electronHwnd) { console.log("[EMBED] Kein Electron HWND"); return; }
    console.log("[EMBED] Electron HWND: " + electronHwnd);

    let mpvHwnd: string | null = null;
    await this.sleep(150);
    for (let i = 0; i < 60; i++) {
      if (this.initAbort?.signal.aborted) return;
      mpvHwnd = this.findMpvHwnd(pid);
      if (mpvHwnd) { console.log("[EMBED] HWND nach " + (150 + i * 80) + "ms: " + mpvHwnd); break; }
      await this.sleep(80);
    }

    if (!mpvHwnd) {
      console.error("[EMBED] KRITISCH: mpv-Fenster nicht gefunden nach 5 Sekunden Suche — embedMpv fehlgeschlagen!");
      console.error("[EMBED] mpv-Prozess mit PID " + pid + " läuft möglicherweise noch, wurde aber nicht eingebettet");
      // WICHTIG: this.mpvHwnd bleibt null — showMpv() wird versuchen, das HWND später zu reparieren
      return;
    }

    this.mpvHwnd = mpvHwnd;
    const attachedPid = this.process?.pid ?? this.existingPid;
    console.log("[EMBED] mpv attached PID=" + attachedPid + " HWND=" + mpvHwnd + " IPC=" + this.ipcPath);

    this.hideWindow(mpvHwnd);
    this.doSetParent(mpvHwnd, electronHwnd);

    await this.sleep(50);
    if (this.process?.pid || this.existingPid) {
      this.doMoveWindow(mpvHwnd);
      await this.sleep(50);
      runPs([
        "Add-Type -Language CSharp -TypeDefinition @'",
        "using System; using System.Runtime.InteropServices;",
        "public class SW { [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int cmd); }",
        "'@",
        `[SW]::ShowWindow([IntPtr]${mpvHwnd}, 8) | Out-Null`,
      ], "xs_show.ps1", 2000);
      
      // ── KRITISCH: Setze mpv-Fenster HINTER alle anderen (HWND_BOTTOM = -1) ──
      // Nach ShowWindow wird die Z-Order neu berechnet — wir müssen das korrigieren,
      // damit HTML-UI (insbesondere #epg-overlay) über mpv liegt
      await this.sleep(100);
      
      // Z-Order Fix mehrfach aufrufen um sicherzustellen dass es funktioniert
      for (let i = 0; i < 3; i++) {
        runPs([
          "Add-Type -Language CSharp -TypeDefinition @'",
          "using System; using System.Runtime.InteropServices;",
          "public class ZO {",
          "  public const int HWND_BOTTOM = -1;",
          "  public const uint SWP_NOSIZE = 0x0001;",
          "  public const uint SWP_NOMOVE = 0x0002;",
          "  public const uint SWP_NOACTIVATE = 0x0010;",
          "  [DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr h, int hWndInsertAfter, int x, int y, int cx, int cy, uint f);",
          "}",
          "'@",
          `[ZO]::SetWindowPos([IntPtr]${mpvHwnd}, [ZO]::HWND_BOTTOM, 0, 0, 0, 0, [ZO]::SWP_NOSIZE -bor [ZO]::SWP_NOMOVE -bor [ZO]::SWP_NOACTIVATE) | Out-Null`,
        ], `xs_zorder_${i}.ps1`, 300 + (i * 100));
        await this.sleep(150);
      }
      this.embedded = true;
      this.startParentCheck();
      console.log("[EMBED] ✓ Fenster erfolgreich eingebettet (HWND=" + mpvHwnd + ") - Z-Order korrigiert");

      // ── Resize-Bounce: Electron-Fenster um 1px vergrößern und zurück ──
      // Dies triggert ein natives WM_SIZE-Event das Windows an alle
      // Child-Windows propagiert und das Re-Layout erzwingt.
      // Das ist exakt derselbe OS-Pfad wie bei manuellem Resize.
      if (this.win && !this.win.isDestroyed()) {
        const bounds = this.win.getBounds();
        console.log("[EMBED] Resize-Bounce triggern");
        this.win.setBounds({ ...bounds, width: bounds.width + 1 });
        setTimeout(() => {
          if (this.win && !this.win.isDestroyed()) {
            this.win.setBounds(bounds);
          }
        }, 100);
      }
    }
  }

  // ── Init: mpv beim App-Start starten und einbetten (--idle) ───────────────

  async init(): Promise<void> {
    if (this.process || this.existingPid) { console.log("[MPV] init: already running or attached"); return; }
    console.log("[MPV] init: starting");
    if (this.initAbort) this.initAbort.abort();
    this.initAbort = new AbortController();

    const existingPid = await this.findExistingMpvPid();
    if (existingPid) {
      console.log("[MPV] existing mpv instance found PID=" + existingPid + " IPC=" + this.ipcPath);
      this.existingPid = existingPid;
      await this.embedMpv(existingPid);
      await this.sleep(20);
      this.disableMpvInput();
      return;
    }

    this.existingPid = null;
    const bin = findMpv();
    console.log("[MPV-INIT] " + bin);

    const args = [
      "--idle=yes",
      "--really-quiet=no",
      "--msg-level=all=debug",
      "--geometry=" + this.vp.width + "x" + this.vp.height + "+32000+32000",
      "--no-border",
      "--focus-on=never",
      "--keep-open=yes",
      "--panscan=1.0",
      "--hwdec=auto",
      "--vo=gpu",
      "--gpu-api=auto",
      "--audio-channels=stereo",
      "--volume=80",
      "--cache=yes",
      "--cache-secs=30",
      "--demuxer-readahead-secs=5",
      "--osd-level=0",
      "--no-osc",
      "--no-input-default-bindings",
      "--input-ipc-server=" + this.ipcPath,
    ];

    const proc = spawn(bin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      detached: false,
      env: { ...process.env },
      shell: false,
    });
    this.process = proc;
    this._playing = false;  // Guard gegen Doppel-Play

    proc.stderr?.on("data", (d: Buffer) => {
      try {
        const m = d.toString();
        if (m.includes("Video:") || m.includes("Audio:") || m.includes("hwdec"))
          this.emit("mpv:codec-info", m.trim());

        // HTTP-Fehler: mpv gibt z.B. "[http] HTTP error 403" oder
        // "Failed to open ... HTTP error 404" aus — kein Crash, aber
        // _playing muss zurückgesetzt werden damit der nächste Kanal
        // nicht durch den Dedup-Guard blockiert wird.
        const httpErrorMatch = m.match(/HTTP\s+error\s+(\d{3})|http\s+\d{3}|Failed to open|No stream found/i);
        if (httpErrorMatch) {
          console.log("[MPV] HTTP-Fehler erkannt:", m.trim());
          this._playing = false;
          this.emit("mpv:error", { message: "Stream-Fehler: " + m.trim().split("\n")[0] });
        }

        // Auto-Restart bei "Stream ends prematurely"
        if (m.includes("Stream ends prematurely") && this.lastPlayUrl) {
          console.log("[MPV] Stream ends prematurely → auto-restart");
          this._playing = false;
          setTimeout(() => {
            if (this.lastPlayUrl) {
              this._playing = true;
              this.sendIpc({ command: ["loadfile", this.lastPlayUrl, "replace"] });
            }
          }, 1000);
        }

        // mpv stderr → an Renderer für mpv-Log Panel
        this.emit("mpv:stderr", m);
      } catch {}
    });
    proc.stdout?.on("data", (d: Buffer) => { try { this.emit("mpv:stderr", d.toString()); } catch {} });
    proc.on("exit", (code) => {
      try {
        console.log("[MPV] Beendet (" + code + ")");
        // Nur State der gestorbenen Instanz räumen — kein globales Reset.
        // Wenn mpv unerwartet stirbt, versuchen wir einmalig einen Neustart.
        // Keinen neuen Spawn hier direkt auslösen (verhindert Endlosschleife),
        // stattdessen State bereinigen damit der nächste play()-Aufruf
        // eine saubere init() auslöst.
        const wasPlaying = this._playing;
        const wasOwnProcess = !this.existingPid && !this._quitting;
        this.process = null;
        this.mpvHwnd = null;
        this.embedded = false;
        this._playing = false;
        // WICHTIG: _mpvHidden NICHT zurücksetzen! Wenn mpv abstürzt, sollte Renderer-Overlay-State beibehalten werden
        // _mpvHidden wird nur durch explicite showMpv()/stopStream() Aufrufe geändert
        this.electronHwndCache = null;
        this.stopParentCheck();
        this.emit("mpv:stopped", { code });
        // Automatischer Neustart nur wenn mpv unerwartet abbrach,
        // wir die Instanz selbst gestartet haben und quit() nicht läuft.
        if (wasPlaying && wasOwnProcess) {
          console.log("[MPV] Unerwarteter Exit während Wiedergabe — starte mpv neu");
          setTimeout(() => this.init().then(() => {
            if (this.lastPlayUrl) {
              this.sleep(200).then(() => {
                this.sendIpc({ command: ["loadfile", this.lastPlayUrl, "replace"] });
                this._playing = true;
                this.emit("mpv:playing", { url: this.lastPlayUrl, title: this.lastPlayTitle });
              });
            }
          }).catch(e => console.warn("[MPV] Neustart nach Exit fehlgeschlagen:", e)), 500);
        }
      } catch {}
    });
    proc.on("error", (e: any) => {
      try { this.emit("mpv:error", { message: e.code === "ENOENT" ? "mpv nicht gefunden: " + bin : e.message }); } catch {}
    });

    if (proc.pid) await this.embedMpv(proc.pid);
	
	await this.sleep(20);
    this.disableMpvInput();
	

  }

  // ── Maus- und Tastatur-Bindings in mpv deaktivieren ───────────────────────

  private disableMpvInput(): void {
    const keys = [
      "MBTN_RIGHT", "MBTN_LEFT", "MBTN_MID",
      "MBTN_LEFT_DBL", "MBTN_RIGHT_DBL",
      "WHEEL_UP", "WHEEL_DOWN",
      "SPACE", "q", "Q", "f", "ESC", "m", "p",
    ];
    for (const k of keys) {
      this.sendIpc({ command: ["keybind", k, "ignore"] });
    }
    console.log("[MPV] Input-Bindings deaktiviert");
  }

  // ── Play: Stream per IPC loadfile wechseln (kein Neustart!) ───────────────

  async play(url: string, title: string = ""): Promise<void> {
    // Dedup: wenn exakt derselbe URL schon aktiv abgespielt wird, ignorieren.
    // _playing wird bei HTTP-Fehler zurückgesetzt → kein ewiger Deadlock.
    if (this._playing && url === this.lastPlayUrl) {
      console.log("[MPV] play: SKIP (already playing same URL)");
      return;
    }
    this.lastPlayUrl = url;
    this.lastPlayTitle = title;
    // _playing auf false setzen bis loadfile bestätigt ist, damit ein
    // Folgeaufruf für dieselbe URL nicht geblockt wird (z.B. nach Fehler).
    this._playing = false;
    console.log("[MPV] play:", url);

    // mpv-Prozess fehlt komplett → frisch initialisieren
    if (!this.process && !this.existingPid) {
      console.log("[MPV] play: kein Prozess — initialisiere…");
      await this.init();
      await this.sleep(200);
    }

    // Prozess läuft, aber IPC-Socket noch nicht erreichbar → kurz warten
    if (this.process || this.existingPid) {
      const ipcOk = await this.isIpcAvailable(300);
      if (!ipcOk) {
        console.log("[MPV] play: IPC noch nicht bereit, warte 300 ms…");
        await this.sleep(300);
      }
    }

    // HWND vorhanden aber embed verloren → re-embed (z.B. nach OS-Fenster-Move)
    if (this.mpvHwnd && !this.embedded) {
      console.log("[MPV] play: re-embed needed");
      const electronHwnd = this.getElectronHwnd();
      if (electronHwnd) {
        this.doSetParent(this.mpvHwnd, electronHwnd);
        this.doMoveWindow(this.mpvHwnd);
        this.embedded = true;
      }
    }

    // mpv nach stopStream wieder sichtbar machen
    if (this._mpvHidden && this.embedded) {
      console.log(`[MPV] play: _mpvHidden was TRUE, calling showMpv() to restore mpv visibility`);
      this.showMpv();
    }

    // Unpause falls pausiert
    this.sendIpc({ command: ["set_property", "pause", false] });

    this._playing = true;
    this.sendIpc({ command: ["loadfile", url, "replace"] });
    this.emit("mpv:playing", { url, title });
  }

  // ── Replay: letzten Stream erneut abspielen ───────────────────────────────

  async replay(): Promise<void> {
    console.log("[MPV] replay:", this.lastPlayUrl);
    if (this.lastPlayUrl) {
      await this.play(this.lastPlayUrl, this.lastPlayTitle);
    }
  }

  getLastPlay(): { url: string; title: string } | null {
    if (!this.lastPlayUrl) return null;
    return { url: this.lastPlayUrl, title: this.lastPlayTitle };
  }

  private emit(ch: string, data: unknown) {
    try {
      if (!this.win || this.win.isDestroyed()) return;
      const wc = this.win.webContents;
      if (!wc || wc.isDestroyed()) return;
      wc.send(ch, data);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn("[MPV] emit failed", message);
    }
  }

  private sendIpc(cmd: object) {
    try {
      const net = require("net");
      const s = net.createConnection(this.ipcPath);
      s.setTimeout(200, () => { try { s.destroy(); } catch {} });
      s.on("connect", () => { try { s.write(JSON.stringify(cmd) + "\n"); s.end(); } catch {} });
      s.on("error", () => {});
    } catch {}
  }

  pause()           {
    console.log("[MPV] pause");
    this.sendIpc({ command: ["cycle", "pause"] });
  }

  async isPaused(): Promise<boolean> {
    const val = await this.getProperty("pause");
    return val === true;
  }
  mute()            { console.log("[MPV] mute"); this.sendIpc({ command: ["cycle",        "mute"]  }); }
  volume(v: number) { console.log("[MPV] volume", v); this.sendIpc({ command: ["set_property", "volume", v] }); }
  seek(s: number)   { console.log("[MPV] seek", s); this.sendIpc({ command: ["seek",         s, "relative"] }); }
  seekAbsolute(s: number) { console.log("[MPV] seekAbs", s); this.sendIpc({ command: ["seek", s, "absolute"] }); }

  // Playback-Position und Dauer abfragen via IPC (für Zeitleiste)
  getProperty(prop: string): Promise<any> {
    return new Promise((resolve) => {
      try {
        const net = require("net");
        const s = net.createConnection(this.ipcPath);
        let buf = "";
        s.on("connect", () => {
          s.write(JSON.stringify({ command: ["get_property", prop], request_id: 1 }) + "\n");
        });
        s.on("data", (d: Buffer) => {
          buf += d.toString();
          try {
            const lines = buf.split("\n").filter(l => l.trim());
            for (const line of lines) {
              const j = JSON.parse(line);
              if (j.request_id === 1) { s.end(); resolve(j.data ?? null); return; }
            }
          } catch {}
        });
        s.on("error", (err: NodeJS.ErrnoException) => {
          console.warn("[MPV] getProperty error", prop, err?.message || err);
          resolve(null);
        });
        s.setTimeout(500, () => {
          console.warn("[MPV] getProperty timeout", prop);
          s.destroy();
          resolve(null);
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn("[MPV] getProperty failed", prop, message);
        resolve(null);
      }
      
    });
  }

  stopStream(): void {
    console.log("[MPV] stopStream (pause + hide)");
    this._playing = false;
    this.sendIpc({ command: ["set_property", "pause", true] });
    this._mpvHidden = true;
    console.log(`[MPV] _mpvHidden set to TRUE (mpv hidden, Overlay visible)`);
    this.hideMpv();
    this.emit("mpv:stopped", { code: 0 });
  }

  hideMpv(): void {
    console.log("[MPV] hideMpv hwnd=" + this.mpvHwnd);
    if (!this.mpvHwnd) return;
    // WICHTIG: Setze _mpvHidden Flag BEVOR ShowWindow() aufgerufen wird
    // Dies verhindert, dass doMoveWindow() die Viewport ändert während mpv versteckt ist
    this._mpvHidden = true;
    console.log(`[MPV] _mpvHidden set to TRUE (mpv hidden, overlay visible)`);
    runPs([
      "Add-Type -Language CSharp -TypeDefinition @'",
      "using System; using System.Runtime.InteropServices;",
      "public class HM { [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int cmd); }",
      "'@",
      `[HM]::ShowWindow([IntPtr]${this.mpvHwnd}, 0) | Out-Null`,
    ], "xs_hide.ps1", 1000);
  }

  showMpv(): void {
    console.log("[MPV] showMpv hwnd=" + this.mpvHwnd);
    
    // KRITISCH: Wenn HWND vorhanden, nutze es direkt
    if (this.mpvHwnd) {
      this._mpvHidden = false;
      console.log(`[MPV] _mpvHidden set to FALSE (mpv visible, Overlay hidden)`);
      runPs([
        "Add-Type -Language CSharp -TypeDefinition @'",
        "using System; using System.Runtime.InteropServices;",
        "public class SM { [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int cmd); }",
        "'@",
        `[SM]::ShowWindow([IntPtr]${this.mpvHwnd}, 8) | Out-Null`,
      ], "xs_showm.ps1", 1000);
      return;
    }
    
    // FALLBACK: HWND nicht vorhanden — versuche, mpv neu zu initialisieren
    // Dies passiert nach Crashes oder wenn embedMpv() fehlgeschlagen ist
    console.log("[MPV] showMpv called but hwnd is NULL — attempting to recover");
    
    // Schritt 1: Prüfe ob mpv-Prozess noch läuft
    const pid = this.process?.pid ?? this.existingPid;
    if (pid) {
      // mpv läuft noch — versuche, das HWND neu zu finden
      console.log("[MPV] showMpv: mpv still running (pid=" + pid + ") — searching for HWND");
      const hwnd = this.findMpvHwnd(pid);
      if (hwnd) {
        console.log("[MPV] showMpv: Found HWND via recovery: " + hwnd);
        this.mpvHwnd = hwnd;
        this._mpvHidden = false;
        runPs([
          "Add-Type -Language CSharp -TypeDefinition @'",
          "using System; using System.Runtime.InteropServices;",
          "public class SM { [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int cmd); }",
          "'@",
          `[SM]::ShowWindow([IntPtr]${hwnd}, 8) | Out-Null`,
        ], "xs_showm.ps1", 1000);
        return;
      } else {
        console.warn("[MPV] showMpv: mpv running but HWND not found — may have crashed");
      }
    } else {
      console.log("[MPV] showMpv: no mpv process running");
    }
    
    // FALLBACK 2: Starte mpv neu wenn nicht vorhanden
    // Dies ist die letzte Rettung um Overlay sichtbar zu machen
    console.log("[MPV] showMpv: Attempting to initialize mpv");
    this.init().catch(err => {
      console.error("[MPV] showMpv: init() failed:", err);
      console.warn("[MPV] showMpv: COULD NOT RECOVER - mpv is not available, overlay will remain visible");
    });
  }

  quit(): Promise<void> {
    this._quitting = true;
    this.stopParentCheck();
    return new Promise(resolve => {
      const proc = this.process;
      const pid  = proc?.pid;
      this.process = null; this.existingPid = null; this.mpvHwnd = null; this.embedded = false;
      if (this.initAbort) { this.initAbort.abort(); this.initAbort = null; }
      if (!proc || !pid) {
        // Falls kein Process vorhanden: Alle mpv.exe Prozesse killen
        try { execSync("taskkill /IM mpv.exe /F /T", { windowsHide: true, timeout: 3000, stdio: "ignore" } as any); } catch {}
        return resolve();
      }
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      proc.once("exit", finish);
      this.sendIpc({ command: ["quit"] });
      setTimeout(() => {
        try { 
          // Kill spezifische PID
          execSync("taskkill /PID " + pid + " /F /T", { windowsHide: true, timeout: 3000, stdio: "ignore" } as any);
          // Zusätzlich alle mpv.exe Prozesse killieren
          execSync("taskkill /IM mpv.exe /F /T", { windowsHide: true, timeout: 3000, stdio: "ignore" } as any);
        } catch {}
        finish();
      }, 1000);
    });
  }

  isReady(): boolean { return this.embedded && (!!this.process || !!this.existingPid); }
  isMpvHidden(): boolean { 
    const hidden = this._mpvHidden;
    console.log(`[MPV] isMpvHidden() → ${hidden}`);
    return hidden; 
  }
}

// ─── Electron App ─────────────────────────────────────────────────────────────

const mpv = new MpvManager();
let mainWindow: BrowserWindow | null = null;

const _originalMainLog = console.log.bind(console);
const _originalMainWarn = console.warn.bind(console);
const _originalMainError = console.error.bind(console);

function getCallerName(): string | null {
  const stack = new Error().stack;
  if (!stack) return null;
  const lines = stack.split("\n").map(l => l.trim());
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.includes("getCallerName") || line.includes("_mainConsoleOutput") || line.includes("console.log =") || line.includes("console.warn =") || line.includes("console.error =") || line.includes("at new ") || line.includes("at <anonymous>") || line.includes("at Object.<anonymous>")) continue;
    const match = line.match(/at\s+(.*?)\s+\(/);
    if (match) {
      const name = match[1];
      if (name.startsWith("console.")) continue;
      return name;
    }
  }
  return null;
}

function sendMainDebug(message: string) {
  if (!message || typeof message !== "string") return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send("main:debug", message);
  } catch {
    // ignore if window or webcontents get destroyed while sending
  }
}

function _mainConsoleOutput(level: string, args: any[]) {
  const text = args.map(a => typeof a === "object" ? JSON.stringify(a) : String(a)).join(" ");
  const caller = getCallerName();
  const message = caller ? `${text} [${caller}]` : text;
  if (level === "log") _originalMainLog(message);
  else if (level === "warn") _originalMainWarn(message);
  else if (level === "error") _originalMainError(message);
  sendMainDebug(`[MAIN ${level.toUpperCase()}] ${message}`);
}

console.log = (...args: any[]) => _mainConsoleOutput("log", args);
console.warn = (...args: any[]) => _mainConsoleOutput("warn", args);
console.error = (...args: any[]) => _mainConsoleOutput("error", args);

function createWindow() {
  // Kein OS-Fenstermenü
  Menu.setApplicationMenu(null);

  const appIcon = path.join(__dirname, "..", "..", "ressources", "logo.ico");

  // Lade gespeicherte Window-State vor Fenster-Erstellung (inkl. windowDecoration)
  let savedState = loadWindowState();
  // Validiere und korrigiere Bounds (falls Monitor entfernt oder Position off-screen)
  savedState = validateAndCorrectWindowBounds(savedState);
  
  const windowDecorationEnabled = savedState.windowDecoration !== false; // Default: true
  console.log(`[WINDOW-CREATE] windowDecoration from window-state.json: ${savedState.windowDecoration}, computed: ${windowDecorationEnabled}`);
  
  const windowConfig: any = {
    minWidth: 900, minHeight: 600,
    width: savedState.width || 1280,
    height: savedState.height || 800,
    backgroundColor: "#000000",
    frame: windowDecorationEnabled, // Frameless wenn windowDecoration disabled
    autoHideMenuBar: true,
    icon: appIcon,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
      sandbox: false,
    },
    show: false,
  };

  // Wende Position an, wenn gespeichert und validiert
  if (typeof savedState.x === "number" && Number.isFinite(savedState.x) && 
      typeof savedState.y === "number" && Number.isFinite(savedState.y)) {
    windowConfig.x = Math.round(savedState.x);
    windowConfig.y = Math.round(savedState.y);
  }

  mainWindow = new BrowserWindow(windowConfig);

  mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  mainWindow.once("ready-to-show", () => {
    mainWindow!.show();
    // mpv persistent starten und einbetten
    mpv.init();
  });
  mainWindow.on("closed", async () => { 
    // Sofort mpv.quit() aufrufen und dann app.quit()
    await mpv.quit(); 
    mainWindow = null;
    // Stelle sicher dass die App beendet wird (nicht nur Fenster schließen)
    console.log("[MAIN] window-closed: Triggering app.quit()");
    app.quit();
  });

  const notify = () => {
    mainWindow?.webContents.send("mpv:resize");
    mpv.syncBoundsFromWindow();
  };
  mainWindow.on("resize", () => {
    notify();
    // Speichere Window-State bei jeder Größenänderung
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const bounds = mainWindow.getBounds();
    // WICHTIG: Merge mit aktueller windowDecoration um Konsistenz zu bewahren
    // Validiere Bounds vor dem Speichern, um konsistente Werte zu garantieren
    const validatedBounds = validateAndCorrectWindowBounds({ 
      x: bounds.x, 
      y: bounds.y, 
      width: bounds.width, 
      height: bounds.height, 
      windowDecoration: _windowStateCached.windowDecoration 
    });
    saveWindowState(validatedBounds);
  });
  mainWindow.on("move", () => {
    notify();
    // Speichere Window-State bei jeder Positionsänderung
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const bounds = mainWindow.getBounds();
    // WICHTIG: Merge mit aktueller windowDecoration um Konsistenz zu bewahren
    // Validiere Bounds vor dem Speichern, um konsistente Werte zu garantieren
    const validatedBounds = validateAndCorrectWindowBounds({ 
      x: bounds.x, 
      y: bounds.y, 
      width: bounds.width, 
      height: bounds.height, 
      windowDecoration: _windowStateCached.windowDecoration 
    });
    saveWindowState(validatedBounds);
  });

  mpv.setWindow(mainWindow);
  console.log("[MPV] Pfad: " + findMpv());
  
  // Debug: Fensterposition und -größe protokollieren
  const finalBounds = mainWindow.getBounds();
  console.log(`[WINDOW-CREATE] Final bounds: (${finalBounds.x}, ${finalBounds.y}) ${finalBounds.width}x${finalBounds.height}`);
}

// ─── Dependency Checker: mpv & ffmpeg prüfen/installieren ───────────────────

async function checkDependencies(): Promise<void> {
  const isWin = process.platform === "win32";

  // mpv prüfen
  let mpvOk = false;
  try {
    const p = spawn(findMpv(), ["--version"], { stdio: "ignore", shell: false });
    mpvOk = await new Promise<boolean>(r => { p.on("error", () => r(false)); p.on("exit", c => r(c === 0)); });
  } catch {}

  // ffmpeg prüfen
  let ffmpegOk = false;
  try {
    const cmd = isWin ? "where.exe ffmpeg" : "which ffmpeg";
    execSync(cmd, { encoding: "utf8", timeout: 3000, windowsHide: true });
    ffmpegOk = true;
  } catch {}

  console.log("[DEPS] mpv:", mpvOk ? "OK" : "FEHLT", "| ffmpeg:", ffmpegOk ? "OK" : "FEHLT");

  if (mpvOk && ffmpegOk) return;

  // Auf Windows: winget verwenden falls verfügbar
  if (isWin) {
    let hasWinget = false;
    try { execSync("winget --version", { encoding: "utf8", timeout: 3000, windowsHide: true }); hasWinget = true; } catch {}

    if (hasWinget) {
      if (!mpvOk) {
        console.log("[DEPS] Installiere mpv via winget…");
        try { execSync("winget install --id=shinchiro.mpv -e --accept-source-agreements --accept-package-agreements", { timeout: 120000, windowsHide: true, stdio: "inherit" }); } catch (e) { console.log("[DEPS] mpv Install Fehler:", e); }
      }
      if (!ffmpegOk) {
        console.log("[DEPS] Installiere ffmpeg via winget…");
        try { execSync("winget install --id=Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements", { timeout: 120000, windowsHide: true, stdio: "inherit" }); } catch (e) { console.log("[DEPS] ffmpeg Install Fehler:", e); }
      }
      // Cache invalidieren damit neuer Pfad gefunden wird
      mpvBinCache = null;
    } else {
      console.log("[DEPS] winget nicht verfügbar. Bitte mpv und ffmpeg manuell installieren:");
      console.log("[DEPS]   mpv:    https://mpv.io/installation/");
      console.log("[DEPS]   ffmpeg: https://ffmpeg.org/download.html");
    }
  } else {
    // Linux/macOS
    const pm = fs.existsSync("/usr/bin/apt") ? "apt" : fs.existsSync("/usr/bin/brew") ? "brew" : fs.existsSync("/usr/bin/pacman") ? "pacman" : null;
    if (pm === "apt") {
      if (!mpvOk) { console.log("[DEPS] apt install mpv…"); try { execSync("sudo apt install -y mpv", { timeout: 60000, stdio: "inherit" }); } catch {} }
      if (!ffmpegOk) { console.log("[DEPS] apt install ffmpeg…"); try { execSync("sudo apt install -y ffmpeg", { timeout: 60000, stdio: "inherit" }); } catch {} }
    } else if (pm === "brew") {
      if (!mpvOk) { console.log("[DEPS] brew install mpv…"); try { execSync("brew install mpv", { timeout: 120000, stdio: "inherit" }); } catch {} }
      if (!ffmpegOk) { console.log("[DEPS] brew install ffmpeg…"); try { execSync("brew install ffmpeg", { timeout: 120000, stdio: "inherit" }); } catch {} }
    } else if (pm === "pacman") {
      if (!mpvOk) { try { execSync("sudo pacman -S --noconfirm mpv", { timeout: 60000, stdio: "inherit" }); } catch {} }
      if (!ffmpegOk) { try { execSync("sudo pacman -S --noconfirm ffmpeg", { timeout: 60000, stdio: "inherit" }); } catch {} }
    } else {
      console.log("[DEPS] Bitte mpv und ffmpeg manuell installieren.");
    }
  }
}

// ─── SSL Zertifikatsfehler umgehen ──────────────────────────────────────────
// net_error -200 = ERR_CERT_COMMON_NAME_INVALID / ERR_CERT_AUTHORITY_INVALID
// Viele IPTV-Server nutzen ungültige oder selbstsignierte SSL-Zertifikate.
app.commandLine.appendSwitch("ignore-certificate-errors");

app.whenReady().then(async () => {
  await checkDependencies();
  createWindow();
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
app.on("before-quit", async () => {
  console.log("[MAIN] before-quit: Cleaning up resources");
  // Speichere finale Window-State vor Quit
  if (mainWindow && !mainWindow.isDestroyed()) {
    const bounds = mainWindow.getBounds();
    // WICHTIG: Merge mit aktueller windowDecoration um Konsistenz zu bewahren
    saveWindowState({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, windowDecoration: _windowStateCached.windowDecoration });
  }
  
  // Warte auf mpv.quit() mit Timeout um Race Conditions zu vermeiden
  const quitPromise = mpv.quit();
  
  // Maximum 2 Sekunden für mpv.quit()
  await new Promise(resolve => {
    setTimeout(() => {
      console.log("[MAIN] mpv.quit() timeout exceeded");
      resolve(null);
    }, 2000);
    quitPromise.then(() => {
      console.log("[MAIN] mpv.quit() completed");
      resolve(null);
    }).catch(() => {
      console.log("[MAIN] mpv.quit() error caught");
      resolve(null);
    });
  });
  
  // Stelle zusätzlich sicher dass alle mpv.exe Prozesse getötet werden
  try { 
    console.log("[MAIN] Force-killing all mpv.exe processes");
    execSync("taskkill /IM mpv.exe /F /T", { windowsHide: true, timeout: 2000, stdio: "ignore" } as any); 
  } catch {}
});

// ─── IPC ──────────────────────────────────────────────────────────────────────

ipcMain.handle("mpv:play",       async (_, url: string, title: string) => mpv.play(url, title));
ipcMain.handle("mpv:replay",    async () => mpv.replay());
ipcMain.handle("mpv:stop",       async () => mpv.stopStream());
ipcMain.handle("mpv:pause",      () => mpv.pause());
ipcMain.handle("mpv:isPaused",   () => mpv.isPaused());
ipcMain.handle("mpv:mute",       () => mpv.mute());
ipcMain.handle("mpv:volume",     (_, v: number) => mpv.volume(v));
ipcMain.handle("mpv:seek",       (_, s: number) => mpv.seek(s));
ipcMain.handle("mpv:seekAbs",   (_, s: number) => mpv.seekAbsolute(s));
ipcMain.handle("mpv:getProperty", (_, p: string) => mpv.getProperty(p));
ipcMain.handle("mpv:setBounds",  (_, b) => mpv.setViewport(b));
ipcMain.handle("mpv:hide",       () => mpv.hideMpv());
ipcMain.handle("mpv:show",       () => mpv.showMpv());
ipcMain.handle("mpv:isMpvHidden", () => mpv.isMpvHidden());
ipcMain.handle("mpv:getMpvPath", () => findMpv());
ipcMain.handle("mpv:isInstalled", async () => new Promise<boolean>(resolve => {
  const p = spawn(findMpv(), ["--version"], { stdio: "ignore", shell: false, env: { ...process.env } });
  p.on("error", () => resolve(false));
  p.on("exit",  c => resolve(c === 0));
}));

ipcMain.handle("profiles:load",   () => loadProfiles());
ipcMain.handle("profiles:save",   (_, s: ProfileStore) => saveProfiles(s));
ipcMain.handle("profiles:add", (_, p: Omit<Profile, "id"|"createdAt"|"lastUsed">) => {
  const store = loadProfiles();
  const np: Profile = { ...p, id: Date.now().toString(36) + Math.random().toString(36).slice(2), createdAt: Date.now(), lastUsed: Date.now() };
  store.profiles.push(np); store.activeProfileId = np.id;
  saveProfiles(store); return np;
});
ipcMain.handle("profiles:update", (_, id: string, u: Partial<Profile>) => {
  const s = loadProfiles(); const i = s.profiles.findIndex(p => p.id === id);
  if (i >= 0) { s.profiles[i] = { ...s.profiles[i], ...u }; saveProfiles(s); }
});
ipcMain.handle("profiles:delete", (_, id: string) => {
  const s = loadProfiles(); s.profiles = s.profiles.filter(p => p.id !== id);
  if (s.activeProfileId === id) s.activeProfileId = s.profiles[0]?.id ?? null;
  saveProfiles(s); return loadProfiles();
});
ipcMain.handle("profiles:setActive", (_, id: string) => {
  const s = loadProfiles(); s.activeProfileId = id;
  const i = s.profiles.findIndex(p => p.id === id);
  if (i >= 0) s.profiles[i].lastUsed = Date.now();
  saveProfiles(s);
});
ipcMain.handle("shell:openExternal", (_, url: string) => shell.openExternal(url));
ipcMain.handle("window:toggleDecoration", () => mpv.toggleWindowDecorations());
ipcMain.handle("window:setDecoration", (_, enabled: boolean) => {
  mpv.setWindowDecorationsState(enabled);
  // Speichere auch in window-state.json für den nächsten App-Start
  // WICHTIG: Diese Speicherung ist KRITISCH für Konsistenz
  try {
    saveWindowState({ windowDecoration: enabled });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[WindowState] Failed to save windowDecoration:", msg);
  }
  return enabled;
});
ipcMain.handle("window:getDecoration", () => {
  // Lese aktuellen Status aus gecachtem window-state
  const state = _windowStateCached;
  console.log("[IPC] window:getDecoration → " + (state.windowDecoration !== false));
  return state.windowDecoration !== false;
});
ipcMain.handle("window:minimize", () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize(); });
ipcMain.handle("window:maximize", () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize(); } });
ipcMain.handle("window:close",    () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close(); });
ipcMain.handle("window:getBounds", () => {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  return mainWindow.getBounds();
});
ipcMain.handle("window:setBounds", (_, bounds: { x: number; y: number; width: number; height: number }) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { x, y, width, height } = bounds;
  mainWindow.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.max(220, Math.round(width)), height: Math.max(180, Math.round(height)) });
  // Speichere Window-State für nächsten Start
  saveWindowState({ x: Math.round(x), y: Math.round(y), width: Math.max(220, Math.round(width)), height: Math.max(180, Math.round(height)) });
});
ipcMain.handle("window:setPosition", (_, x: number, y: number) => {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (typeof x !== "number" || typeof y !== "number" || Number.isNaN(x) || Number.isNaN(y)) return;
    mainWindow.setPosition(Math.round(x), Math.round(y));
    // KRITISCH: Nach Position-Änderung in window-state.json speichern
    // Dies ist notwendig für Konsistenz mit renderer.js
    const bounds = mainWindow.getBounds();
    saveWindowState({ 
      x: Math.round(x), 
      y: Math.round(y), 
      width: bounds.width, 
      height: bounds.height 
    });
  } catch (err) {
    console.warn("[WINDOW] setPosition failed", err);
  }
});
