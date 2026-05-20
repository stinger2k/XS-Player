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
  try { 
    fs.mkdirSync(path.dirname(profilesPath), { recursive: true }); 
    // OPTIMIERUNG: Kein pretty-printing für Konfigdateien
    fs.writeFileSync(profilesPath, JSON.stringify(s), "utf8"); 
  } catch {}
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
    // OPTIMIERUNG: JSON.stringify OHNE pretty-printing (null, 2 entfernen)
    // Pretty-printing kostet CPU bei jedem Speichern - für Konfigdatei nicht nötig
    fs.writeFileSync(windowStatePath, JSON.stringify(merged), "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[WindowState] saveWindowState() failed:", msg, "- using cached state");
    // Cache bleibt valid, File schreiben wird beim nächsten Event versucht
  }
}

// ─── Window Bounds Validator (for Multi-Monitor and Off-Screen Recovery) ────
//
// Ensures that saved window positions are still valid.
// If monitor was removed or position is outside → primary display.

// Cache für screen.getAllDisplays() um Hardware-Abfragen zu reduzieren
let _displaysCache: Electron.Display[] | null = null;
let _displaysCacheTime = 0;
const DISPLAYS_CACHE_MS = 5000;  // 5 Sekunden cachen

function getDisplaysCached(): Electron.Display[] {
  const now = Date.now();
  // Cache-Validität prüfen
  if (_displaysCache && (now - _displaysCacheTime) < DISPLAYS_CACHE_MS) {
    return _displaysCache;
  }
  // Hardware-Abfrage nur wenn Cache abgelaufen
  _displaysCache = screen.getAllDisplays();
  _displaysCacheTime = now;
  return _displaysCache;
}

function validateAndCorrectWindowBounds(state: WindowState): WindowState {
  if (!state.width || !state.height || state.x === undefined || state.y === undefined) {
    return state;
  }

  const displays = getDisplaysCached();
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
  private _mpvHidden = false; // true if mpv is hidden after stopStream
  private _quitting = false;  // true während quit() läuft → kein Auto-Restart
  private parentCheckInterval: ReturnType<typeof setInterval> | null = null;
  private electronHwndCache: string | null = null;
  private initAbort: AbortController | null = null;
  private _initPromise: Promise<void> | null = null; // Lock: verhindert parallele init()-Aufrufe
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
  private embedFailureCount = 0;      // Counter for failed embedMpv attempts (Safeguard against infinite loops)
  private readonly MAX_EMBED_FAILURES = 3;  // Max. 3 failed attempts before we give up

  private applyBounds() {
    if (!this.mpvHwnd) return;
    if (this.moveTimer) clearTimeout(this.moveTimer);
    this.moveTimer = setTimeout(() => {
      this.moveTimer = null;
      if (this.mpvHwnd) {
        // Debug-Log entfernt: console.log verursacht Hängenbleiben beim schnellen Verschieben
        // [MPV] applyBounds vp= {...} trigger zu viele Kontextwechsel zwischen V8 + System
        this.doMoveWindow(this.mpvHwnd);
      }
    }, 50);  // ← Erhöht von 10ms auf 50ms um PowerShell-Aufrufe zu debounce
  }

  // ── Cancellable sleep (aborts immediately if initAbort is signaled) ─────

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
    
    // CRITICAL: After decoration change, recalculate mpv boundaries
    // Title bar height has changed → Viewport must be adjusted
    // This is necessary for consistency with renderer.js sendBounds() logic
    setTimeout(() => {
      this.applyBounds();
    }, 50);
  }

  // ── Find mpv HWND via PowerShell EnumWindows ────────────────────────────

  private findMpvHwnd(pid: number): string | null {
    // Only accept windows that belong to the started mpv process (exact PID).
    // No title-matching — prevents browser/other windows from being embedded.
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
      // Only accept windows that belong to the EXACT started mpv process (exact PID matching)
      // Do NOT accept other mpv instances — prevents embedding wrong window if user opened mpv elsewhere
      `$targetPid = ${pid}`,
      "$result = 0",
      "$cb = [WF+EP]{ param($h,$l)",
      "  if ([WF]::IsWindowVisible($h)) {",
      "    $p=[uint32]0; [WF]::GetWindowThreadProcessId($h,[ref]$p)|Out-Null",
      "    if ([int]$p -eq $script:targetPid) {",
      // Check class: mpv uses its own window class, never "Chrome_WidgetWin"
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

  // ── Re-Embed: Vollständige SetParent+Z-Order Wiederherstellung (z.B. nach idle) ────────────

  private async reEmbed(): Promise<void> {
    if (!this.mpvHwnd || this._mpvHidden) return;
    const electronHwnd = this.getElectronHwnd();
    if (!electronHwnd) return;
    console.log("[EMBED] reEmbed: Vollständiges Re-Embedding HWND=" + this.mpvHwnd);
    this.doSetParent(this.mpvHwnd, electronHwnd);
    await this.sleep(50);
    this.lastAppliedBounds = null;
    this.doMoveWindow(this.mpvHwnd);
    await this.sleep(50);
    const mpvHwnd = this.mpvHwnd;
    const ts = Date.now();
    runPs([
      "Add-Type -Language CSharp -TypeDefinition @'",
      "using System; using System.Runtime.InteropServices;",
      "public class ZR" + ts + " {",
      "  public const int HWND_BOTTOM = -1;",
      "  public const uint SWP_NOSIZE = 0x0001;",
      "  public const uint SWP_NOMOVE = 0x0002;",
      "  public const uint SWP_NOACTIVATE = 0x0010;",
      "  [DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr h, int a, int x, int y, int cx, int cy, uint f);",
      "  [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int cmd);",
      "}",
      "'@",
      `[ZR${ts}]::ShowWindow([IntPtr]${mpvHwnd}, 8) | Out-Null`,
      `[ZR${ts}]::SetWindowPos([IntPtr]${mpvHwnd}, [ZR${ts}]::HWND_BOTTOM, 0, 0, 0, 0, [ZR${ts}]::SWP_NOSIZE -bor [ZR${ts}]::SWP_NOMOVE -bor [ZR${ts}]::SWP_NOACTIVATE) | Out-Null`,
    ], "xs_reembed_" + ts + ".ps1", 2000);
    console.log("[EMBED] reEmbed: Abgeschlossen");
  }

  // ── LAZY Parent-Check: Asynchron statt blockierend, selten statt alle 2 Sekunden ──────────

  private startParentCheck(): void {
    // OPTIMIERUNG OPTION D+B: 
    // - Vorher: setInterval alle 2 Sekunden (blockiert Main-Thread!)
    // - Nachher: Asynchrone Prüfung mit 20s Interval (5x weniger häufig)
    // - Nutzt setImmediate statt direkt im Timer zu laufen
    
    if (this.parentCheckInterval) return;
    
    this.parentCheckInterval = setInterval(() => {
      // Nicht blockierend ausführen - scheduler gibt anderen Tasks Priorität
      setImmediate(() => {
        if (!this.mpvHwnd || !(this.process?.pid || this.existingPid)) return;
        const electronHwnd = this.getElectronHwnd();
        if (!electronHwnd) return;
        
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
            console.log("[EMBED] Parent lost! Re-embed…");
            // Type-safe: Check mpvHwnd ist nicht null
            if (this.mpvHwnd) {
              this.doSetParent(this.mpvHwnd, electronHwnd);
              this.doMoveWindow(this.mpvHwnd);
            }
          }
        } catch {
          // Fehler ignorieren - wird bei nächster Prüfung nochmal versucht
        }
      });
    }, 20000); // 20 Sekunden statt 2 Sekunden = 90% weniger Checks! (OPTION B)
  }

  private stopParentCheck(): void {
    if (this.parentCheckInterval) { clearInterval(this.parentCheckInterval); this.parentCheckInterval = null; }
  }

  // ── Haupt-Embed-Routine (einmalig beim App-Start) ─────────────────────────

  private async embedMpv(pid: number): Promise<void> {
    console.log("[EMBED] Start, PID=" + pid);

    const electronHwnd = this.getElectronHwnd();
    if (!electronHwnd) { console.log("[EMBED] No Electron HWND"); return; }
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
      console.error("[EMBED] CRITICAL: mpv window not found after 5 seconds search — embedMpv failed!");
      console.error("[EMBED] mpv process with PID " + pid + " may still be running but was not embedded");
      
      // ── ERROR HANDLING: Cleanup & Restart with Safeguard ──────────────────
      // This is a critical situation: mpv is running but not embedded.
      // The window might be visible outside the embedding area.
      // We must clean up completely and start a fresh init.
      
      this.embedFailureCount++;
      console.error("[EMBED] Failure count: " + this.embedFailureCount + "/" + this.MAX_EMBED_FAILURES);
      
      // Safeguard: Give up after MAX_EMBED_FAILURES attempts (prevents infinite loops)
      if (this.embedFailureCount >= this.MAX_EMBED_FAILURES) {
        console.error("[EMBED] ✗ FATAL: Max embed failures (" + this.MAX_EMBED_FAILURES + ") reached — giving up!");
        console.error("[EMBED] mpv process will be terminated but re-init will not be attempted");
        console.error("[EMBED] User should restart the app");
        
        // Cleanup trotzdem durchführen
        try {
          if (this.process?.pid) {
            execSync("taskkill /PID " + this.process.pid + " /F /T", { 
              windowsHide: true, 
              timeout: 3000, 
              stdio: "ignore" 
            } as any);
          }
          execSync("taskkill /IM mpv.exe /F /T", { 
            windowsHide: true, 
            timeout: 3000, 
            stdio: "ignore" 
          } as any);
        } catch (err) {
          console.warn("[EMBED] taskkill failed:", err instanceof Error ? err.message : String(err));
        }
        
        this.process = null;
        this.existingPid = null;
        this.mpvHwnd = null;
        this.embedded = false;
        this._playing = false;
        return;
      }
      
      try {
        // 1. Try to gracefully shutdown mpv process via IPC
        console.log("[EMBED] Attempting graceful shutdown via IPC...");
        this.sendIpc({ command: ["quit"] });
      } catch (err) {
        console.warn("[EMBED] IPC shutdown attempt failed:", err instanceof Error ? err.message : String(err));
      }
      
      // 2. Reset state — mark as not embedded
      this.mpvHwnd = null;
      this.embedded = false;
      this.stopParentCheck();
      
      // 3. Wait briefly, then force kill if IPC didn't work
      await this.sleep(500);
      
      try {
        // Kill specific PID (our instance)
        if (this.process?.pid) {
          console.log("[EMBED] Force-killing mpv process PID=" + this.process.pid);
          execSync("taskkill /PID " + this.process.pid + " /F /T", { 
            windowsHide: true, 
            timeout: 3000, 
            stdio: "ignore" 
          } as any);
        }
        // Additionally: Kill ALL mpv.exe processes (guard against orphaned processes)
        // This is aggressive but necessary on embedding failure
        console.log("[EMBED] Force-killing all remaining mpv.exe processes");
        execSync("taskkill /IM mpv.exe /F /T", { 
          windowsHide: true, 
          timeout: 3000, 
          stdio: "ignore" 
        } as any);
      } catch (err) {
        console.warn("[EMBED] taskkill failed:", err instanceof Error ? err.message : String(err));
      }
      
      // 4. State vollständig bereinigen
      this.process = null;
      this.existingPid = null;
      this.mpvHwnd = null;
      this.embedded = false;
      this._playing = false;
      this._mpvHidden = false;
      this.electronHwndCache = null;
      this.lastAppliedBounds = null;
      
      // 5. Start recovery re-init after brief delay
      console.log("[EMBED] Starting recovery re-init (attempt " + this.embedFailureCount + "/" + this.MAX_EMBED_FAILURES + ") in 1 second...");
      await this.sleep(1000);
      
      if (this.initAbort?.signal.aborted) {
        console.log("[EMBED] Re-init aborted (initAbort signal)");
        return;
      }
      
      console.log("[EMBED] Attempting recovery re-init...");
      try {
        await this.init();
        console.log("[EMBED] ✓ Recovery re-init successful");
      } catch (err) {
        console.error("[EMBED] ✗ Recovery re-init failed:", err instanceof Error ? err.message : String(err));
      }
      return;
    }
    
    // ── Successful Embedding: Reset counter ──────────────────────────
    this.embedFailureCount = 0;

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
      
      // ── CRITICAL: Place mpv window BEHIND all others (HWND_BOTTOM = -1) ──
      // After ShowWindow the Z-Order is recalculated — we must fix this,
      // so that HTML-UI (especially #epg-overlay) sits above mpv
      await this.sleep(100);
      
      // Call Z-Order fix multiple times to ensure it works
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
      console.log("[EMBED] ✓ Window successfully embedded (HWND=" + mpvHwnd + ") - Z-Order corrected");

      // ── Resize-Bounce: Enlarge Electron window by 1px and back ──
      // This triggers a native WM_SIZE event that Windows propagates to all
      // child windows and forces re-layout.
      // This is exactly the same OS code path as manual resize.
      if (this.win && !this.win.isDestroyed()) {
        const bounds = this.win.getBounds();
        console.log("[EMBED] Triggering Resize-Bounce");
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

    // Wenn bereits ein Init läuft → max. 10s warten, dann abbrechen
    if (this._initPromise) {
      console.log("[MPV] init: already in progress — waiting (max 10s)");
      const timeout = new Promise<void>((_, reject) => setTimeout(() => reject(new Error("init timeout")), 10000));
      try { await Promise.race([this._initPromise, timeout]); } catch (e) { console.warn("[MPV] init wait aborted:", e); }
      return;
    }

    console.log("[MPV] init: starting");
    if (this.initAbort) this.initAbort.abort();
    this.initAbort = new AbortController();

    let _initResolve!: () => void;
    this._initPromise = new Promise<void>(res => { _initResolve = res; });
    
    // Reset Embed-Failure-Counter für neuen Init-Versuch
    this.embedFailureCount = 0;

    const existingPid = await this.findExistingMpvPid();
    if (existingPid) {
      console.log("[MPV] existing mpv instance found PID=" + existingPid + " IPC=" + this.ipcPath);
      this.existingPid = existingPid;
      await this.embedMpv(existingPid);
      await this.sleep(20);
      this.disableMpvInput();
      _initResolve(); this._initPromise = null;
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
          const maskedMessage = maskSensitiveData(m.trim());
          console.log("[MPV] HTTP-Fehler erkannt:", maskedMessage);
          this._playing = false;
          this.emit("mpv:error", { message: "Stream-Fehler: " + maskSensitiveData(m.trim().split("\n")[0]) });
        }

        // mpv stderr → an Renderer für mpv-Log Panel (maskiere sensitive Daten)
        this.emit("mpv:stderr", maskSensitiveData(m));
      } catch {}
    });
    proc.stdout?.on("data", (d: Buffer) => { try { this.emit("mpv:stderr", maskSensitiveData(d.toString())); } catch {} });
    proc.on("exit", (code) => {
      try {
        console.log("[MPV] Terminated (" + code + ")");
        // Only clean up state of the dead instance — no global reset.
        // If mpv unexpectedly dies, we try a single restart.
        // Don't trigger a new spawn here directly (prevents infinite loop),
        // instead clean up state so the next play() call
        // triggers a fresh init().
        const wasPlaying = this._playing;
        const wasOwnProcess = !this.existingPid && !this._quitting;
        this.process = null;
        this.mpvHwnd = null;
        this.embedded = false;
        this._playing = false;
        // IMPORTANT: Don't reset _mpvHidden! If mpv crashes, the renderer overlay state should be preserved
        // _mpvHidden is only changed by explicit showMpv()/stopStream() calls
        this.electronHwndCache = null;
        this.stopParentCheck();
        this.emit("mpv:stopped", { code });
        // Auto-restart only if mpv unexpectedly crashed,
        // we started the instance ourselves, and quit() isn't running.
        if (wasPlaying && wasOwnProcess) {
          console.log("[MPV] Unexpected exit during playback — restarting mpv");
          setTimeout(() => this.init().then(() => {
            if (this.lastPlayUrl) {
              this.sleep(200).then(() => {
                this.sendIpc({ command: ["loadfile", this.lastPlayUrl, "replace"] });
                this._playing = true;
                this.emit("mpv:playing", { url: maskSensitiveData(this.lastPlayUrl), title: this.lastPlayTitle });
              });
            }
          }).catch(e => console.warn("[MPV] Restart after exit failed:", e)), 500);
        }
      } catch {}
    });
    proc.on("error", (e: any) => {
      try { this.emit("mpv:error", { message: e.code === "ENOENT" ? "mpv not found: " + bin : e.message }); } catch {}
    });

    if (proc.pid) await this.embedMpv(proc.pid);
	
	await this.sleep(20);
    this.disableMpvInput();
    this.startIpcListener();
    _initResolve(); this._initPromise = null;
	
  }

  // ── Persistente IPC-Listener-Verbindung für mpv-Events ────────────────────
  private _ipcListenerSocket: import("net").Socket | null = null;

  private startIpcListener(): void {
    if (this._ipcListenerSocket) return; // Bereits aktiv
    const net = require("net") as typeof import("net");
    const connect = () => {
      const s = net.createConnection(this.ipcPath);
      this._ipcListenerSocket = s;
      let buf = "";

      s.on("connect", () => {
        console.log("[MPV-IPC] Persistenter Event-Listener verbunden");
      });

      s.on("data", (d: Buffer) => {
        buf += d.toString();
        const lines = buf.split("\n");
        buf = lines.pop() ?? ""; // Unvollständige letzte Zeile aufheben
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          // Rohdaten ans Renderer-IPC-Log schicken
          this.emit("mpv:ipc-rx", trimmed);
          try {
            const msg = JSON.parse(trimmed);
            if (msg.event === "end-file") {
              const reason = msg.reason ?? "unknown";
              console.log("[MPV-IPC] end-file event:", reason);
              // _playing zurücksetzen damit play(sameUrl) nicht durch Dedup geblockt wird
              this._playing = false;
              this.emit("mpv:eof", { reason });
              if (reason === "error") {
                this.emit("mpv:error", { message: msg.file_error ?? "Stream-Fehler (end-file: error)" });
              }
            } else if (msg.event === "idle") {
              // mpv ist in Idle-State → vollständiges Re-Embedding (SetParent + Z-Order + MoveWindow)
              // doMoveWindow allein reicht nicht, da der Parent-Bezug verloren gehen kann.
              console.log("[MPV-IPC] idle event → vollständiges Re-Embedding");
              if (this.mpvHwnd && this.embedded && !this._mpvHidden) {
                this.reEmbed();
              }
            } else if (msg.event === "playback-restart") {
              // Neuer Stream läuft — Embedding-Position nochmals korrigieren.
              // lastAppliedBounds zurücksetzen damit doMoveWindow nicht durch Change-Detection
              // übersprungen wird wenn die Fenstergröße dieselbe ist wie vor dem Idle-State.
              if (this.mpvHwnd && this.embedded && !this._mpvHidden) {
                this.lastAppliedBounds = null;
                setTimeout(() => {
                  if (this.mpvHwnd && this.embedded) this.doMoveWindow(this.mpvHwnd);
                }, 50);
              }
            }
          } catch { /* kein gültiges JSON — ignorieren */ }
        }
      });

      s.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT" && err.code !== "ECONNREFUSED") {
          console.warn("[MPV-IPC] Listener-Fehler:", err.message);
        }
        this._ipcListenerSocket = null;
      });

      s.on("close", () => {
        this._ipcListenerSocket = null;
        // Reconnect nur wenn mpv noch läuft
        if (this.process || this.existingPid) {
          setTimeout(connect, 1000);
        }
      });
    };
    // Kurze Verzögerung — IPC-Socket braucht Moment nach Init
    setTimeout(connect, 200);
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
    // Dedup: if the exact same URL is already playing, ignore it.
    // _playing is reset on HTTP error → no eternal deadlock.
    if (this._playing && url === this.lastPlayUrl) {
      console.log("[MPV] play: SKIP (already playing same URL)");
      return;
    }
    this.lastPlayUrl = url;
    this.lastPlayTitle = title;
    // Set _playing to false until loadfile is confirmed, so that
    // a follow-up call for the same URL is not blocked (e.g. after error).
    this._playing = false;
    console.log("[MPV] play:", url);

    // mpv process missing completely → initialize fresh
    if (!this.process && !this.existingPid) {
      console.log("[MPV] play: no process — initializing…");
      await this.init();
      await this.sleep(200);
    }

    // Process is running but IPC socket not reachable yet → wait briefly
    if (this.process || this.existingPid) {
      const ipcOk = await this.isIpcAvailable(300);
      if (!ipcOk) {
        console.log("[MPV] play: IPC not ready yet, waiting 300ms…");
        await this.sleep(300);
      }
    }

    // HWND present but embed lost → re-embed (e.g. after OS window move)
    if (this.mpvHwnd && !this.embedded) {
      console.log("[MPV] play: re-embed needed");
      const electronHwnd = this.getElectronHwnd();
      if (electronHwnd) {
        try {
          this.doSetParent(this.mpvHwnd, electronHwnd);
          this.doMoveWindow(this.mpvHwnd);
          this.embedded = true;
          console.log("[MPV] play: ✓ Re-Embed erfolgreich!");
        } catch (err) {
          console.error("[MPV] play: ✗ Re-Embed fehlgeschlagen!", err instanceof Error ? err.message : String(err));
          this._playing = false;
          this.emit("mpv:error", { message: "Fenster-Einbettung fehlgeschlagen - Stream nicht verfügbar" });
          return;  // ← KRITISCH: Stoppe hier, sende keine IPC-Befehle!
        }
      } else {
        console.error("[MPV] play: Electron HWND konnte nicht ermittelt werden");
        this._playing = false;
        this.emit("mpv:error", { message: "Electron-Fenster nicht verfügbar" });
        return;
      }
    }

    // Make mpv visible again after stopStream
    if (this._mpvHidden && this.embedded) {
      console.log(`[MPV] play: _mpvHidden was TRUE, calling showMpv() to restore mpv visibility`);
      this.showMpv();
    }

    // Unpause falls pausiert
    this.sendIpc({ command: ["set_property", "pause", false] });

    this._playing = true;
    this.sendIpc({ command: ["loadfile", url, "replace"] });
    this.emit("mpv:playing", { url: maskSensitiveData(url), title });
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
      const raw = JSON.stringify(cmd);
      this.emit("mpv:ipc-tx", raw);
      const net = require("net");
      const s = net.createConnection(this.ipcPath);
      s.setTimeout(200, () => { try { s.destroy(); } catch {} });
      s.on("connect", () => { try { s.write(raw + "\n"); s.end(); } catch {} });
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

// ── Sensible Daten maskieren (Passwörter, Token, Secrets) ──────────────────
function maskSensitiveData(data: any): any {
  if (!data) return data;
  
  if (typeof data === "string") {
    let masked = data;
    
    // 1. Maskiere Basic-Auth URLs (user:pass@host) - MUSS ZUERST KOMMEN!
    // Pattern: http(s):// → benutzername : passwort @ host
    masked = masked.replace(/(https?:\/\/)([^:/@]+):([^@\/]+)@/g, "$1$2:*****@");
    
    // 2. Maskiere Passwörter in Query-Parametern (password=, pass=, pwd=)
    masked = masked.replace(/([?&])(password|pass|pwd)=([^&\s]*)/gi, "$1$2=*****");
    
    // 3. Maskiere Username/User in Query-Parametern
    masked = masked.replace(/([?&])(username|user)=([^&\s]*)/gi, "$1$2=*****");
    
    // 4. Maskiere Tokens/Keys/Secrets/Auth in Query-Parametern
    masked = masked.replace(/([?&])(token|auth|secret|apikey|key|m3u8_token)=([^&\s]*)/gi, "$1$2=*****");
    
    // 5. Maskiere Passwörter in JSON-ähnlichen Strings (password: value, pass: value, etc.)
    masked = masked.replace(/(password|pass|pwd)[\s]*[:=][\s]*["']([^"']*?)["']/gi, '$1: "*****"');
    
    // 6. Maskiere Passwörter ohne Anführungszeichen in JSON
    masked = masked.replace(/(password|pass|pwd)[\s]*[:=][\s]*([^,}\s]+)/gi, '$1: "*****"');
    
    // 7. Maskiere Authorization-Header (Basic XXXX, Bearer XXXX)
    masked = masked.replace(/(Authorization|Authorization:)\s+(Basic|Bearer)\s+\S+/gi, '$1 $2 *****');
    
    // 8. Maskiere M3U8 Parameter die verbreitet sind
    masked = masked.replace(/(?:(?:http|https):\/\/)([^:/@]+):([^@\/]+)@/gi, (match, user) => {
      return match.replace(/([^:]+):[^@]+@/, '$1:*****@');
    });
    
    // 9. Maskiere M3U8-Stream-URLs mit Pattern /username/password/streamid
    // Beispiel: http://ip.sltv.be:8080/stinger2k0/bit6o747z8/173450
    // Wird zu: http://ip.sltv.be:8080/stinger2k0/*****/173450
    masked = masked.replace(/(https?:\/\/[^\/:]+(?::\d+)?\/[^\/]+\/)([^\/\s]+)(\/)(?=\d)/gi, "$1*****$3");
    
    return masked;
  }
  
  if (typeof data === "object") {
    const masked = Array.isArray(data) ? [...data] : { ...data };
    for (const key in masked) {
      const lowerKey = key.toLowerCase();
      // Maskiere sensitive Keys
      if (lowerKey.includes("password") || 
          lowerKey.includes("token") || 
          lowerKey.includes("auth") ||
          lowerKey.includes("secret") ||
          lowerKey.includes("pass") ||
          lowerKey.includes("key") ||
          lowerKey.includes("m3u8") ||
          lowerKey.includes("apikey") ||
          lowerKey.includes("username") ||
          lowerKey.includes("user")) {
        masked[key] = "*****";
      }
    }
    return masked;
  }
  
  return data;
}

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
  // Maskiere sensitive Daten vor dem Logging
  const maskedArgs = args.map(a => {
    if (typeof a === "object") {
      const masked = maskSensitiveData(a);
      return JSON.stringify(masked);
    }
    return maskSensitiveData(String(a));
  });
  const text = maskedArgs.join(" ");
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
  
  let lastSavedBounds: { x: number; y: number; width: number; height: number } | null = null;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;
  
  // Initialisiere mit aktueller Größe um unnötige erste Speicherung zu vermeiden
  const initialBounds = mainWindow.getBounds();
  lastSavedBounds = { x: initialBounds.x, y: initialBounds.y, width: initialBounds.width, height: initialBounds.height };
  
  mainWindow.on("resize", () => {
    // OPTIMIERUNG: notify() NICHT direkt aufrufen - debounce!
    // notify() sendet IPC und ruft applyBounds() auf
    // Bei schnellem Resize: 10 resize-Events/sec × notify() = 10 IPC/sec
    // Nur die LETZTE Größe ist interessant, daher: debounce 50ms
    if (notifyTimer) clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      notify();
    }, 50);
    
    // OPTIMIERUNG: Speichere nur wenn sich wirklich etwas geändert hat
    // Und mit Debounce 1000ms um SSD-Schreibvorgänge zu reduzieren
    // validateAndCorrectWindowBounds() wird NICHT aufgerufen (Hardware-Abfrage sparen)
    // Die finale Position wird sowieso beim App-Exit mit validateAndCorrectWindowBounds() gespeichert
    
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      
      const bounds = mainWindow.getBounds();
      
      // Change-Detection: Speichere NUR wenn sich wirklich etwas geändert hat
      if (lastSavedBounds &&
          lastSavedBounds.width === bounds.width &&
          lastSavedBounds.height === bounds.height) {
        // Keine Größenänderung - skip
        return;
      }
      
      lastSavedBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      
      // WICHTIG: KEINE validateAndCorrectWindowBounds() hier!
      // screen.getAllDisplays() ist eine Hardware-Abfrage die teuer ist.
      // Bei Resize ist die Position meist noch gültig.
      // Die finale Validierung erfolgt beim App-Exit (before-quit).
      saveWindowState({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        windowDecoration: _windowStateCached.windowDecoration
      });
    }, 1000);  // 1000ms debounce: Nur nach Resize-Ende speichern
  });
  
  // ENTFERNT: mainWindow.on("move") 
  // GRUND: Position ist unkritisch. Wird beim App-Exit (before-quit) gespeichert.
  // Spart ~60 Schreibvorgänge pro Sekunde beim Fenster-Verschieben.
  // SSD-freundlich: Nur finale Position matters, nicht Zwischenschritte.

  mpv.setWindow(mainWindow);
  console.log("[MPV] Pfad: " + findMpv());
  
  // Debug: Fensterposition und -größe protokollieren
  const finalBounds = mainWindow.getBounds();
  console.log(`[WINDOW-CREATE] Final bounds: (${finalBounds.x}, ${finalBounds.y}) ${finalBounds.width}x${finalBounds.height}`);
}

// ─── Dependency Checker: check/install mpv & ffmpeg ───────────────────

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

  console.log("[DEPS] mpv:", mpvOk ? "OK" : "MISSING", "| ffmpeg:", ffmpegOk ? "OK" : "MISSING");

  if (mpvOk && ffmpegOk) return;

  // On Windows: use winget if available
  if (isWin) {
    let hasWinget = false;
    try { execSync("winget --version", { encoding: "utf8", timeout: 3000, windowsHide: true }); hasWinget = true; } catch {}

    if (hasWinget) {
      if (!mpvOk) {
        console.log("[DEPS] Installing mpv via winget…");
        try { execSync("winget install --id=shinchiro.mpv -e --accept-source-agreements --accept-package-agreements", { timeout: 120000, windowsHide: true, stdio: "inherit" }); } catch (e) { console.log("[DEPS] mpv install error:", e); }
      }
      if (!ffmpegOk) {
        console.log("[DEPS] Installing ffmpeg via winget…");
        try { execSync("winget install --id=Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements", { timeout: 120000, windowsHide: true, stdio: "inherit" }); } catch (e) { console.log("[DEPS] ffmpeg install error:", e); }
      }
      // Invalidate cache so new path is found
      mpvBinCache = null;
    } else {
      console.log("[DEPS] winget not available. Please install mpv and ffmpeg manually:");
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
