import { contextBridge, ipcRenderer } from "electron";

// Log when preload starts
console.log("[PRELOAD-START] preload.ts starting to execute");

contextBridge.exposeInMainWorld("electronAPI", {
  // MPV
  play:         (url: string, title: string) => ipcRenderer.invoke("mpv:play", url, title),
  replay:       ()                           => ipcRenderer.invoke("mpv:replay"),
  stop:         ()                           => ipcRenderer.invoke("mpv:stop"),
  pause:        ()                           => ipcRenderer.invoke("mpv:pause"),
  isPaused:     ()                           => ipcRenderer.invoke("mpv:isPaused"),
  mute:         ()                           => ipcRenderer.invoke("mpv:mute"),
  setVolume:    (v: number)                  => ipcRenderer.invoke("mpv:volume", v),
  seek:         (s: number)                  => ipcRenderer.invoke("mpv:seek", s),
  seekAbs:      (s: number)                  => ipcRenderer.invoke("mpv:seekAbs", s),
  getProperty:  (p: string)                  => ipcRenderer.invoke("mpv:getProperty", p),
  setBounds:    (b: any)                     => ipcRenderer.invoke("mpv:setBounds", b),
  hideMpv:      ()                           => ipcRenderer.invoke("mpv:hide"),
  showMpv:      ()                           => ipcRenderer.invoke("mpv:show"),
  isMpvHidden:  ()                           => ipcRenderer.invoke("mpv:isMpvHidden"),
  getMpvPath:   ()                           => ipcRenderer.invoke("mpv:getMpvPath"),
  isInstalled:  ()                           => ipcRenderer.invoke("mpv:isInstalled"),
  openExternal: (url: string)                => ipcRenderer.invoke("shell:openExternal", url),

  // Window Controls
  minimizeWindow: ()                         => ipcRenderer.invoke("window:minimize"),
  maximizeWindow: ()                         => ipcRenderer.invoke("window:maximize"),
  closeWindow:    ()                         => ipcRenderer.invoke("window:close"),
  toggleWindowDecoration: ()                    => ipcRenderer.invoke("window:toggleDecoration"),
  setWindowDecoration: (enabled: boolean)       => ipcRenderer.invoke("window:setDecoration", enabled),
  getWindowBounds: ()                          => ipcRenderer.invoke("window:getBounds"),
  setWindowBounds: (b: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke("window:setBounds", b),
  setWindowPosition: (x: number, y: number)    => ipcRenderer.invoke("window:setPosition", x, y),
  getWindowDecorationState: ()                 => ipcRenderer.invoke("window:getDecoration"),

  // MPV Events
  onPlaying:   (cb: (d: any) => void) => ipcRenderer.on("mpv:playing",    (_, d) => cb(d)),
  onStopped:   (cb: (d: any) => void) => ipcRenderer.on("mpv:stopped",    (_, d) => cb(d)),
  onError:     (cb: (d: any) => void) => ipcRenderer.on("mpv:error",      (_, d) => cb(d)),
  onCodecInfo: (cb: (d: any) => void) => ipcRenderer.on("mpv:codec-info", (_, d) => cb(d)),
  onMpvLog:    (cb: (d: any) => void) => ipcRenderer.on("mpv:stderr",     (_, d) => cb(d)),
  onDebug:     (cb: (d: any) => void) => ipcRenderer.on("main:debug",    (_, d) => cb(d)),
  onResize:    (cb: () => void)       => ipcRenderer.on("mpv:resize",      () => cb()),

  // Profile
  profilesLoad:      ()                        => ipcRenderer.invoke("profiles:load"),
  profilesAdd:       (p: any)                  => ipcRenderer.invoke("profiles:add", p),
  profilesUpdate:    (id: string, u: any)      => ipcRenderer.invoke("profiles:update", id, u),
  profilesDelete:    (id: string)              => ipcRenderer.invoke("profiles:delete", id),
  profilesSetActive: (id: string)              => ipcRenderer.invoke("profiles:setActive", id),

  // App Control
  initMpv:           ()                        => ipcRenderer.invoke("app:initMpv"),
  
  // Logging
  debugLog:          (msg: string)             => ipcRenderer.send("renderer:log", msg),

  removeAllListeners: (ch: string) => ipcRenderer.removeAllListeners(ch),
});

console.log("[PRELOAD] electronAPI exposed to window.electronAPI");

// EXTREME DEBUG: Send message immediately when preload loads
try {
  ipcRenderer.send("renderer:log", "[PRELOAD-LOADED] preload.ts finished, electronAPI exposed");
} catch (e) {
  console.error("[PRELOAD] Failed to send startup log:", e);
}
