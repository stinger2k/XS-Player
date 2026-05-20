/**
 * XStream Player — Renderer v4
 * Vollbild-Player · Rechtsklick-UI · Profil-System
 */

// ── XMLTV Parser ──────────────────────────────────────────────────────────────
// Parser-Funktion für xmltv.php-Ausgabe (DOMParser im Renderer)
function parseXmltv(xmlText) {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, "application/xml");
    if (!doc || !doc.documentElement || doc.querySelector("parsererror")) {
      throw new Error("XMLTV parse error");
    }
    const programmes = Array.from(doc.querySelectorAll("programme")).map(pr => ({
      start: pr.getAttribute("start"),
      stop: pr.getAttribute("stop"),
      channel: pr.getAttribute("channel") || pr.getAttribute("channel_id") || "",
      title: pr.querySelector("title")?.textContent ?? "",
      description: pr.querySelector("desc, description")?.textContent ?? ""
    }));
    return { programmes };
  } catch (err) {
    epgLog("[XMLTV] parseXmltv failed", err);
    return { programmes: [] };
  }
}

const apiWorker = new Worker(new URL('./api-worker.js', import.meta.url), { type: 'module' });
const _apiWorkerPromises = new Map();
let _apiWorkerCounter = 1;
apiWorker.onmessage = (event) => {
  const { id, result, error } = event.data;
  const promise = _apiWorkerPromises.get(id);
  if (!promise) return;
  _apiWorkerPromises.delete(id);
  if (error) promise.reject(new Error(error));
  else promise.resolve(result);
};
function callApiWorker(cmd, args) {
  return new Promise((resolve, reject) => {
    const id = _apiWorkerCounter++;
    _apiWorkerPromises.set(id, { resolve, reject });
    apiWorker.postMessage({ id, cmd, args });
  });
}

// ── EPG Validation & Utilities ────────────────────────────────────────────

/**
 * Validiert einen EPG-Eintrag streng
 * @param {object} entry - EPG-Eintrag mit channel, start, stop, title, etc.
 * @returns {boolean} true wenn gültig
 */
function validateEPGEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  
  const channel = (entry.channel || "").toString().trim();
  const title = (entry.title || "").toString().trim();
  const start = +(entry.start || entry.start_timestamp || 0);
  const stop = +(entry.stop || entry.stop_timestamp || 0);
  
  // Validierungen
  if (!channel) return false;  // Channel erforderlich
  if (!title) return false;  // Title erforderlich
  if (!Number.isFinite(start) || start <= 0) return false;  // Valid start
  if (!Number.isFinite(stop) || stop <= 0) return false;  // Valid stop
  if (stop <= start) return false;  // Zeitlogik: stop > start
  
  return true;
}

/**
 * Normalisiert Channel-IDs für Vergleiche
 * @param {string} id - Channel-ID
 * @returns {string} normalisierte ID
 */
function normalizeChannelId(id) {
  if (!id || typeof id !== "string") return "";
  return id.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");  // Nur alphanumerisch
}

/**
 * Erzeugt eine eindeutige Signatur für EPG-Deduplication
 * @param {object} entry - EPG-Eintrag
 * @returns {string} Signatur
 */
function getEPGEntrySignature(entry) {
  if (!entry) return "";
  const channel = (entry.channel || "").toString().trim();
  const start = +(entry.start || entry.start_timestamp || 0);
  const stop = +(entry.stop || entry.stop_timestamp || 0);
  const title = (entry.title || "").toString().trim();
  return `${channel}|${start}|${stop}|${title}`;
}

// ── Base64 Detection & Decoding ───────────────────────────────────────────

// Strikte Base64-Erkennung
function isBase64String(s) {
  if (!s || typeof s !== "string") return false;
  const trimmed = s.trim();
  // Mindestens 4 Zeichen (gültiges Base64 Minimum), mod 4 Länge, kein Whitespace
  if (trimmed.length < 4 || (trimmed.length % 4) !== 0 || /\s/.test(s)) return false;
  // Nur Base64-Zeichen + max 2 = am Ende
  return /^[A-Za-z0-9+\/]*={0,2}$/.test(trimmed);
}

// ── Xtream API ─────────────────────────────────────────────────────────────────

// Hilfsfunktion zur Maskierung sensibler Daten in Logs
function maskSensitiveData(data) {
  if (!data) return data;
  if (typeof data === 'string') {
    let masked = data;
    
    // 1. Maskiere Basic-Auth URLs (user:pass@host) - MUSS ZUERST KOMMEN!
    // Pattern: http(s):// → benutzername : passwort @ host
    masked = masked.replace(/(https?:\/\/)([^:/@]+):([^@\/]+)@/g, '$1$2:*****@');
    
    // 2. Maskiere Passwörter in Query-Parametern (password=, pass=, pwd=)
    masked = masked.replace(/([?&])(password|pass|pwd)=([^&\s]*)/gi, '$1$2=*****');
    
    // 3. Maskiere Username/User in Query-Parametern
    masked = masked.replace(/([?&])(username|user)=([^&\s]*)/gi, '$1$2=*****');
    
    // 4. Maskiere Tokens/Keys/Secrets/Auth in Query-Parametern
    masked = masked.replace(/([?&])(token|auth|secret|apikey|key|m3u8_token)=([^&\s]*)/gi, '$1$2=*****');
    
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
    masked = masked.replace(/(https?:\/\/[^\/:]+(?::\d+)?\/[^\/]+\/)([^\/\s]+)(\/)(?=\d)/gi, '$1*****$3');
    
    return masked;
  }
  if (typeof data === 'object') {
    const masked = Array.isArray(data) ? [...data] : { ...data };
    for (const key in masked) {
      const lowerKey = key.toLowerCase();
      if (lowerKey.includes('password') || 
          lowerKey.includes('token') || 
          lowerKey.includes('auth') ||
          lowerKey.includes('secret') ||
          lowerKey.includes('pass') ||
          lowerKey.includes('key') ||
          lowerKey.includes('m3u8') ||
          lowerKey.includes('apikey') ||
          lowerKey.includes('username') ||
          lowerKey.includes('user')) {
        masked[key] = '*****';
      }
    }
    return masked;
  }
  return data;
}

class XtreamClient {
  constructor(cfg) {
    this.base = cfg.baseUrl.replace(/\/$/, "");
    this.user = cfg.username;
    this.pass = cfg.password;
    this.timeout = cfg.timeout || 15000;
  }
  async _get(path, params = {}) {
    const fullParams = { ...params, username: this.user, password: this.pass };
    const url = new URL(`${this.base}${path}`);
    Object.entries(fullParams).forEach(([k, v]) => {
      if (v === undefined || v === null) return;
      url.searchParams.set(k, String(v));
    });
    const safeUrl = url.toString().replace(/([?&]password=)[^&]*/i, '$1*****');
    epgLog("[API] load URL: " + safeUrl);
    const result = await callApiWorker("apiGet", {
      baseUrl: this.base,
      path,
      params: fullParams,
      timeout: this.timeout,
    });
    return result;
  }
  authenticate()          { return this._get("/player_api.php", { action: "authenticate" }); }
  getLiveCategories()     { return this._get("/player_api.php", { action: "get_live_categories" }); }
  getLiveStreams(catId)    { return this._get("/player_api.php", { action: "get_live_streams",    ...(catId?{category_id:catId}:{}) }); }
  getVODCategories()      { return this._get("/player_api.php", { action: "get_vod_categories" }); }
  getVODStreams(catId)     { return this._get("/player_api.php", { action: "get_vod_streams",     ...(catId?{category_id:catId}:{}) }); }
  getVODInfo(id)           { return this._get("/player_api.php", { action: "get_vod_info", vod_id: String(id) }); }
  getSeriesCategories()   { return this._get("/player_api.php", { action: "get_series_categories" }); }
  getSeries(catId)        { return this._get("/player_api.php", { action: "get_series",           ...(catId?{category_id:catId}:{}) }); }
  getSeriesInfo(id)       { return this._get("/player_api.php", { action: "get_series_info", series_id: String(id) }); }
  async getEPG(streamId, limit = 50) {
    const r = await this._get("/player_api.php", { action: "get_simple_data_table", stream_id: String(streamId), limit: String(limit) });
    return r.epg_listings || [];
  }
 async getFullXMLTV() {
    return await callApiWorker("getFullXMLTV", {
      baseUrl: this.base,
      username: this.user,
      password: this.pass,
      timeout: 60000,
    });
  }  
  _parseXMLTVtoEPG(xmlText) {
    const entries = [];
    try {
      epgLog("[XMLTV] raw size: " + (xmlText ? xmlText.length : 0) + " bytes");
      const xmltv = parseXmltv(xmlText);
      if (!xmltv.programmes || !Array.isArray(xmltv.programmes)) {
        epgLog("[XMLTV] parser returned no programmes");
        return entries;
      }
      epgLog("[XMLTV] Programme parsed: " + xmltv.programmes.length);
      for (const prog of xmltv.programmes) {
        if (!prog.start || !prog.stop) {
          // OPTIMIERUNG: Nur auf Fehler loggen für ERSTE/LETZTE ungültige Programme
          // Bei 10000 Programmen würde JSON.stringify 10000x aufgerufen!
          if (!_epgLoggedMissingStart) {
            epgLog("[XMLTV] programme missing start/stop (first): " + prog.channel);
            _epgLoggedMissingStart = true;
          }
          continue;
        }
        const startTs = this._xmltvTimeToUnix(prog.start);
        const stopTs = this._xmltvTimeToUnix(prog.stop);
        if (startTs <= 0 || stopTs <= 0 || stopTs <= startTs) {
          // OPTIMIERUNG: Nur auf Fehler loggen für ERSTE ungültige Programme
          if (!_epgLoggedInvalidTimes) {
            epgLog("[XMLTV] programme invalid times (first): " + prog.channel);
            _epgLoggedInvalidTimes = true;
          }
          continue;
        }

        entries.push({
          start_timestamp: startTs,
          stop_timestamp: stopTs,
          channel: prog.channel || "",
          title: prog.title || "",
          description: prog.description || ""
        });
      }
      console.log("[XMLTV] EPG entries converted:", entries.length);
    } catch (err) {
      console.warn("[XMLTV] Parse failed:", err.message || err);
    }
    return entries;
  }
  _xmltvTimeToUnix(timeValue) {
    // Handle both Date objects (from @iptv/xmltv) and strings (fallback)
    if (!timeValue) return 0;
    if (timeValue instanceof Date) {
      return Math.floor(timeValue.getTime() / 1000);
    }
    // Fallback for string format: 20260403144500 +0000 -> Unix seconds
    const dt = timeValue.slice(0, 14);
    const date = new Date(
      parseInt(dt.slice(0, 4)),
      parseInt(dt.slice(4, 6)) - 1,
      parseInt(dt.slice(6, 8)),
      parseInt(dt.slice(8, 10)),
      parseInt(dt.slice(10, 12)),
      parseInt(dt.slice(12, 14))
    );
    return Math.floor(date.getTime() / 1000);
  }
  getRadioCategories()    { return this._get("/player_api.php", { action: "get_live_categories" }); }
  getRadioStreams(catId)   { return this._get("/player_api.php", { action: "get_live_streams", ...(catId?{category_id:catId}:{}) }); }
  liveUrl(id)              { return `${this.base}/${this.user}/${this.pass}/${id}`; }
  vodUrl(id, ext="mp4")    { return `${this.base}/movie/${this.user}/${this.pass}/${id}.${ext}`; }
  seriesUrl(id, ext="mkv") { return `${this.base}/series/${this.user}/${this.pass}/${id}.${ext}`; }
  static decodeEPG(s) {
    if (!s || typeof s !== "string") return "";
    
    // Strikte Base64-Erkennung: 
    // 1. Mindestens 4 Zeichen (echte Daten)
    // 2. Korrektes Padding (0-2 '=' am Ende)
    // 3. Kein Whitespace
    // 4. Nur Base64-Zeichen
    // 5. Wenn Padding: dann richtige Länge mod 4
    const trimmed = s.trim();
    if (trimmed.length < 4 || /\s/.test(trimmed)) return s;
    
    // Pattern: nur alphanumerisch + + / und max 2 = am Ende
    if (!/^[A-Za-z0-9+\/]*={0,2}$/.test(trimmed)) return s;
    
    // Längen-Check: Base64 encoded Länge muss mod 4 = 0 sein
    if ((trimmed.length % 4) !== 0) return s;
    
    let raw;
    try {
      raw = atob(trimmed);
    } catch (e) {
      console.warn("[EPG] Base64 decode failed:", trimmed.slice(0, 20), e.message);
      return s; // Dekodierung fehlgeschlagen → Original
    }
    
    // Dekodiertes Resultat sollte mindestens 2 Bytes sein
    if (raw.length < 2) return s;
    
    try {
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) {
        bytes[i] = raw.charCodeAt(i);
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (e) {
      console.warn("[EPG] UTF-8 decode failed (strict):", trimmed.slice(0, 20), e.message);
      // Fallback: versuche mit lossy: true
      try {
        const decoded = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(raw.split('').map(c => c.charCodeAt(0))));
        // Prüfe ob zu viele Replacement-Zeichen (U+FFFD) im Resultat sind
        const replacementCount = (decoded.match(/\ufffd/g) || []).length;
        const contentLength = decoded.replace(/\ufffd/g, "").length;
        
        // Wenn > 30% Replacement-Zeichen: nicht gut genug, Original zurückgeben
        if (contentLength > 0 && replacementCount / (replacementCount + contentLength) > 0.3) {
          console.warn("[EPG] Too many replacement chars (" + replacementCount + "/" + (replacementCount + contentLength) + "), returning original");
          return s;
        }
        
        // Wenn Resultat sehr kurz und hat Replacement-Zeichen: verdächtig
        if (contentLength < 3 && replacementCount > 0) {
          console.warn("[EPG] Too short decoded content with replacements, returning original");
          return s;
        }
        
        return decoded;
      } catch {
        return s; // Gib Original zurück wenn alles fehlschlägt
      }
    }
  }
}

// ── Settings Menu ────────────────────────────────────────────────────────────

const SETTINGS_MENU = [
  { id: "caption_ui",     label: "UI Elements",           type: "caption"  },
  { id: "sidebar",     label: "Side Panel",           type: "checkbox", stateKey: "sidebar" },
  { id: "info",        label: "Info Panel",        type: "checkbox", stateKey: "info" },
  { id: "controls",    label: "Player Controls",         type: "checkbox", stateKey: "controls" },
  { id: "osd",         label: "Title Bar",        type: "checkbox", stateKey: "osd" },
  { id: "sep1",        label: "",                           type: "separator" },
  { id: "fontScale",   label: "Font Size",          type: "dropdown", options: [
    { label: "100%", value: 1.0 },
    { label: "110%", value: 1.1 },
    { label: "120%", value: 1.2 },
    { label: "150%", value: 1.5 }
  ]},
  { id: "sep2",        label: "",                           type: "separator" },
  { id: "iconScale",   label: "Icon Size",          type: "dropdown", options: [
    { label: "100%", value: 1.0 },
    { label: "120%", value: 1.2 },
    { label: "150%", value: 1.5 },
    { label: "200%", value: 2.0 }
  ]},
  { id: "sep3",        label: "",                           type: "separator" },
  { id: "caption_lf",     label: "Behavior",           type: "caption"  },
  { id: "resume",      label: "Resume after restart",    type: "checkbox", stateKey: "resumeEnabled" },
  { id: "window-dec",  label: "Window Decoration (Restart required)",        type: "checkbox", stateKey: "windowDecoration" },
  { id: "sep4",        label: "",                           type: "separator" },
  { id: "log-tabs",    label: "Show Debug Tabs",       type: "checkbox", stateKey: "showLogTabs" },
  { id: "sep5",        label: "",                           type: "separator" },
];

// ── State ─────────────────────────────────────────────────────────────────────

const state = {
  client: null, mode: "live",
  categories: [], channels: [], filtered: [],
  selCat: null, selCatPerMode: { live: null, vod: null, series: null, radio: null }, selCh: null, selChPerMode: { live: null, vod: null, series: null, radio: null }, playing: false, paused: false,
  profiles: [], activeProfile: null,
  editingProfileId: null, formMode: "connect",
  // UI visibility + enabled status (checkbox)
  ui: {
    sidebar: false, sidebarEnabled: true,         // visible, checkbox status
    sidebarCollapsed: false,                      // collapsed by X-button (independent of toggle state)
    info: true, infoEnabled: true,                // visible, checkbox status (START WITH VISIBLE!)
    infoCollapsed: false,                         // collapsed by tab-click (independent of info flag)
    controls: false, controlsEnabled: true,       // visible, checkbox status
    osd: true, osdEnabled: true,                  // visible, checkbox status
  },
  autoScroll: true,                               // Auto-Scroll aktiven Kanal mittig (toggle via Rechtsklick)
  showLogTabs: true,
  windowDecoration: true,
  windowBounds: null,
  // Scaling
  fontScale: 1.0,
  imageScale: 1.0,
  // Session restore
  resumeEnabled: true,
  lastSession: null,
  selSeriesId: null,
  selEpisodeId: null,
  volume: 80,
  // API-Daten-Cache: Kategorien + Streams pro Modus bis App-Neustart
  _apiCache: { live: null, vod: null, series: null, radio: null },
  // Letzte Play-Info für Replay-Button
  lastPlayInfo: null, // { url, title }
  currentSeriesInfo: null,
  // Aktives Panel merken (für toggle + restore)
  activePanel: "now-next",
  // Info-Panel war offen bevor UI ausgeblendet wurde
  _lastInfoOpen: false,
  // Rendering-Task guard (beim Laden großer Playlists)
  _renderTaskId: 0,
  // UI-Toggle State speichern (für Alt+F5)
  _uiAllHidden: false,                             // true wenn alle UI-Elemente ausgeblendet sind
  _uiSavedStates: null,                            // gespeicherte UI-States bevor alles ausgeblendet wird
};

let _streamInfoScrollTop = 0;
let _rendererReady = false;
let _lastMpvBounds = { x: null, y: null, width: null, height: null }; // Aktuelle mpv-Bereich Bounds für Overlay-Positionierung
let _pendingPlay = null;

// ── LOGIN-SCREEN / PLAYER-SCREEN DEBUG LOGGING ─────────────────────────────

// Audit-Logging für alle classList.add/remove auf login-screen und player-screen
// um doppelte Aufrufe zu erkennen
function auditScreenClassList(element, method, className) {
  const err = new Error().stack.split('\n')[2]?.trim() || 'unknown';
  const match = err.match(/\(([^:]+):(\d+):(\d+)\)/) || err.match(/at\s+([^:]+):(\d+)/);
  const info = match ? `${match[1]?.split('\\').pop()}:${match[2]}` : err;
  console.log(`[AUDIT] ${element.id}.classList.${method}("${className}") | ${info}`);
}

// Patch classList für Audit-Logging
const origLoginScreen = document.getElementById("login-screen");
const origPlayerScreen = document.getElementById("player-screen");

if (origLoginScreen) {
  const origLoginAdd = origLoginScreen.classList.add;
  const origLoginRemove = origLoginScreen.classList.remove;
  origLoginScreen.classList.add = function(...args) {
    for (const cls of args) {
      if (cls === "active") auditScreenClassList(origLoginScreen, "add", cls);
    }
    return origLoginAdd.apply(this, args);
  };
  origLoginScreen.classList.remove = function(...args) {
    for (const cls of args) {
      if (cls === "active") auditScreenClassList(origLoginScreen, "remove", cls);
    }
    return origLoginRemove.apply(this, args);
  };
}

if (origPlayerScreen) {
  const origPlayerAdd = origPlayerScreen.classList.add;
  const origPlayerRemove = origPlayerScreen.classList.remove;
  origPlayerScreen.classList.add = function(...args) {
    for (const cls of args) {
      if (cls === "active") auditScreenClassList(origPlayerScreen, "add", cls);
    }
    return origPlayerAdd.apply(this, args);
  };
  origPlayerScreen.classList.remove = function(...args) {
    for (const cls of args) {
      if (cls === "active") auditScreenClassList(origPlayerScreen, "remove", cls);
    }
    return origPlayerRemove.apply(this, args);
  };
}

function queuePlay(url, title) {
  if (!_rendererReady) {
    _pendingPlay = { url, title };
    epgLog("[PLAY] queued until renderer ready: " + title);
    return;
  }
  _pendingPlay = null;
  // Deduplizierung: gleiche URL spielt bereits (laut mpv-Rückmeldung) → Anforderung verwerfen
  if (state.playing && _activePlayUrl && _activePlayUrl === url) {
    epgLog("[PLAY] skip: same URL already playing – " + title);
    return;
  }
  // FIX: api.play() mit Retry-Logic bei Fehler (exponential backoff)
  (async () => {
    for (let attempt = 0; attempt <= 2; attempt++) {
      try {
        return await withTimeout(api.play(url, title), 10000, "[PLAY] timeout");
      } catch (err) {
        if (attempt === 2) {
          epgLog("[PLAY] FEHLER nach 3 Versuchen: " + err.message);
          console.error("[PLAY ERROR]", err);
          return;
        }
        const delay = Math.pow(2, attempt) * 1000;
        epgLog("[PLAY] Versuch " + (attempt + 1) + " fehlgeschlagen, retry nach " + delay + "ms");
        await new Promise(r => setTimeout(r, delay));
      }
    }
  })();
}

function flushPendingPlay() {
  if (_pendingPlay && _rendererReady) {
    const { url, title } = _pendingPlay;
    playChannel(url, title);  // Nutze retry-logic von playChannel()
  }
}

function maybePlaySelectedItem() {
  if (state.playing || !state.lastPlayInfo || !state.lastPlayInfo.url) return;
  // Skip wenn selectChannel() gerade spielen gestartet hat
  if (_selectChannelGuard) { epgLog("[PLAY] skipped (selectChannel already queued)"); return; }
  // Bei Virtual Scroller ist das aktive Item möglicherweise nicht im DOM (außerhalb Viewport).
  // state.selCh + lastPlayInfo sind ausreichende Guards – kein DOM-Check nötig.
  const hasSelection = state.selCh
    ? state.filtered?.some(c => c.stream_id === state.selCh)
    : $('ch-list')?.querySelector('.ch-item.active') !== null;
  if (!hasSelection) return;
  epgLog("[PLAY] resuming playback: " + state.lastPlayInfo.title);
  api.play(state.lastPlayInfo.url, state.lastPlayInfo.title).catch(err => console.error("[PLAY ERROR]", err));
}

// Wait for electronAPI (Preload must be completed)
const api = window.electronAPI;
if (!api) {
  document.body.innerHTML = '<div style="color:red;padding:2rem;font-family:monospace">ERROR: electronAPI not available.<br>Preload not loaded?<br>Please restart the app.</div>';
  throw new Error("electronAPI not available - preload failed");
}
window.api = api;
api.onDebug(msg => debugLog(msg));

window.addEventListener("error", (event) => {
  console.error("[GLOBAL ERROR]", event.message, event.error);
  const loginError = $("login-error");
  if (loginError) loginError.textContent = event.message || "An unexpected error occurred";
});
window.addEventListener("unhandledrejection", (event) => {
  console.error("[UNHANDLED REJECTION]", event.reason);
  const loginError = $("login-error");
  if (loginError) loginError.textContent = (event.reason && event.reason.message) ? event.reason.message : "Unhandled rejection";
});

// ── Image Cache ───────────────────────────────────────────────────────────────
// Bilder werden direkt per remote-URL angezeigt (sofort sichtbar).
// Nach erfolgreichem Laden wird ein Blob gecached für spätere Re-Renders.

const _imgCache = new Map();   // remoteUrl → blobUrl (nur nach fertigem load)

function cacheImageOnLoad(img) {
  // Wird als onload aufgerufen: Bild ist fertig geladen → als Blob cachen
  const url = img.dataset.src;
  if (!url || _imgCache.has(url)) return;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d").drawImage(img, 0, 0);
    canvas.toBlob(blob => {
      if (blob) {
        const blobUrl = URL.createObjectURL(blob);
        _imgCache.set(url, blobUrl);
      }
    });
  } catch { /* cross-origin, ignorieren */ }
}
// Global verfügbar für inline onload
window._cacheImg = cacheImageOnLoad;

function imgTag(remoteUrl, cssClass, hue, abbr, fallbackClass = "") {
  if (!remoteUrl) {
    return `<div class="ch-icon ${fallbackClass}" style="background:hsl(${hue},40%,20%);color:hsl(${hue},70%,65%)">${abbr}</div>`;
  }
  const src = _imgCache.get(remoteUrl) || remoteUrl;
  return `<img src="${src}" data-src="${remoteUrl}" class="${cssClass}" loading="lazy" onload="window._cacheImg(this)" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" />`
    + `<div class="ch-icon ${fallbackClass} ch-icon-fallback" style="display:none;background:hsl(${hue},40%,20%);color:hsl(${hue},70%,65%)">${abbr}</div>`;
}

function showRenderOverlay(txt = "Loading playlist…") {
  const overlay = $("render-overlay");
  const textEl = $("render-overlay-text");
  if (!overlay || !textEl) return;
  textEl.textContent = txt;
  overlay.classList.remove("hidden");
  // Positioniere den Spinner mittig im mpv-Bereich mit aktuellen Bounds
  updateRenderOverlayPosition(_lastMpvBounds.x, _lastMpvBounds.y, _lastMpvBounds.width, _lastMpvBounds.height);
}

function hideRenderOverlay() {
  const overlay = $("render-overlay");
  if (!overlay) return;
  overlay.classList.add("hidden");
}

// ── Session Persistence ───────────────────────────────────────────────────────
// Speichert letzte Kategorie + Stream in localStorage für Resume bei Neustart

function saveSession() {
  if (!state.activeProfile) return;
  const key = "xs_session_" + state.activeProfile.id;
  const data = {
    mode: state.mode,
    selCatPerMode: state.selCatPerMode,
    selChPerMode: state.selChPerMode,
    streamId: state.selCh || null,
    seriesId: state.selSeriesId || null,
    episodeId: state.selEpisodeId || null,
    lastPlayInfo: state.lastPlayInfo || null,
    // UI-Einstellungen speichern (Sichtbarkeit, Dekoration, etc.)
    ui: state.ui,
    resumeEnabled: state.resumeEnabled,
    volume: Number.isFinite(state.volume) ? state.volume : +$("vol-slider").value,
    showLogTabs: state.showLogTabs,
    windowDecoration: state.windowDecoration,
    windowBounds: state.windowBounds || null,
    fontScale: state.fontScale || 1.0,
    imageScale: state.imageScale || 1.0,
    // NEU: Speichere auch das aktiv angesehene Info-Panel für Session-Wiederherstellung
    activePanel: state.activePanel || "now-next",
  };
  try { localStorage.setItem(key, JSON.stringify(data)); } catch {}
}

// ── Debounced Session Save: verzögert Writes bis App-Ende ──────────────────
let _saveSessionTimer = null;
function debouncedSaveSession() {
  if (_saveSessionTimer) clearTimeout(_saveSessionTimer);
  _saveSessionTimer = setTimeout(() => {
    _saveSessionTimer = null;
    saveSession();
  }, 2000);
}

// Sofort speichern beim beforeunload
window.addEventListener("beforeunload", () => {
  if (_saveSessionTimer) {
    clearTimeout(_saveSessionTimer);
    _saveSessionTimer = null;
    saveSession();
  }
});

function loadSession() {
  if (!state.activeProfile) return null;
  const key = "xs_session_" + state.activeProfile.id;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const data = JSON.parse(raw);
      // UI-Einstellungen laden (mit Defaults für enabled Flags)
      state.ui = {
        sidebar: data.ui?.sidebar ?? false,
        sidebarEnabled: data.ui?.sidebarEnabled ?? true,
        info: data.ui?.info ?? true,  // Match state default (true, nicht false!)
        infoEnabled: data.ui?.infoEnabled ?? true,
        infoCollapsed: data.ui?.infoCollapsed ?? false,
        controls: data.ui?.controls ?? false,
        controlsEnabled: data.ui?.controlsEnabled ?? true,
        osd: data.ui?.osd ?? true,
        osdEnabled: data.ui?.osdEnabled ?? true,
      };
      
      // Konsistenz-Check: Wenn disabled, dann muss visible auch false sein
      if (!state.ui.infoEnabled) {
        state.ui.info = false;
      }
      if (!state.ui.sidebarEnabled) {
        state.ui.sidebar = false;
      }
      if (!state.ui.controlsEnabled) {
        state.ui.controls = false;
      }
      if (!state.ui.osdEnabled) {
        state.ui.osd = false;
      }
      
      state.resumeEnabled = data.resumeEnabled !== false;
      state.selCatPerMode = data.selCatPerMode || { live: null, vod: null, series: null, radio: null };
      state.selChPerMode = data.selChPerMode || { live: null, vod: null, series: null, radio: null };
      state.volume = Number.isFinite(data.volume) ? data.volume : state.volume;
      state.showLogTabs = data.showLogTabs !== false;
      state.windowDecoration = data.windowDecoration !== false;
      console.log(`[loadSession] Loaded windowDecoration: data.windowDecoration=${data.windowDecoration}, state.windowDecoration=${state.windowDecoration}`);
      state.windowBounds = data.windowBounds || null;
      state.fontScale = data.fontScale || 1.0;
      state.imageScale = data.imageScale || 1.0;
      // NEU: Lade auch das gespeicherte Info-Panel (mit Fallback zu "now-next")
      state.activePanel = data.activePanel || "now-next";
      // Settings-Tab nicht beim App-Start aktivieren (reset zu "live")
      if (data.mode === "settings") {
        data.mode = "live";
      }
      return data;
    } else {
      console.log(`[loadSession] No localStorage entry for ${key}, using defaults (windowDecoration=true)`);
    }
  } catch (e) {
    console.warn(`[loadSession] Parse error for ${key}:`, e);
  }
  return null;
}

// ── DOM ───────────────────────────────────────────────────────────────────────

const $ = id => document.getElementById(id);

// ── Renderer-Log: console.log Ausgaben im UI Panel erfassen ──────────────────
const _origLog = console.log.bind(console);
// Panel-spezifische Pause- und Filter-States
const _logPausedState = {
  "log": false,
  "renderer-log": false,
  "epg-log": false,
  "api-log": false,
  "ipc-log": false,
  "debug-log": false
};
const _logFilterState = {
  "log": "",
  "renderer-log": "",
  "epg-log": "",
  "api-log": "",
  "ipc-log": "",
  "debug-log": ""
};
const _mpvLogBuffer = [];
const _rendererLogBuffer = [];
const _epgLogBuffer = [];
const _apiLogBuffer = [];
const _ipcLogBuffer = [];
const _debugLogBuffer = [];
// OPTIMIERUNG: Flags um JSON.stringify() bei jeden Log zu sparen (bei XMLTV mit 10000+ Programmen)
let _epgLoggedMissingStart = false;
let _epgLoggedInvalidTimes = false;
let _lastDebugLogMessage = "";

function _ts() {
  const d = new Date();
  return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    + "." + String(d.getMilliseconds()).padStart(3, "0");
}

function rLog(...args) {
  _origLog(...args);
  const msg = args.map(a => typeof a === "object" ? JSON.stringify(a) : String(a)).join(" ");
  const line = `[${_ts()}] ${msg}`;
  _rendererLogBuffer.push(line);
  if (_rendererLogBuffer.length > 500) _rendererLogBuffer.shift();
  if (state.activePanel === "renderer-log" && !_logPausedState["renderer-log"]) _refreshRendererLog();
}
console.log = rLog;

// ── UI Visibility ─────────────────────────────────────────────────────────────

// Panel-Tab umschalten (global verfügbar für setUI und Tab-Leiste)
function switchPanel(panel) {
  if (state.activePanel === "stream-info") {
    const currentStreamInfo = $("panel-stream-info");
    if (currentStreamInfo) _streamInfoScrollTop = currentStreamInfo.scrollTop;
  }

  document.querySelectorAll(".ptab").forEach(b => {
    b.classList.toggle("active", b.dataset.panel === panel);
  });
  ["panel-now-next","panel-stream-info","panel-renderer-log","panel-epg-log","panel-api-log","panel-log","panel-ipc-log","panel-debug-log","panel-store-db"].forEach(id =>
    $(id).classList.toggle("hidden", id !== "panel-" + panel));

  const active = $("panel-" + panel);
  if (!active) return;

  // EPG: zur aktiven Sendung scrollen
  if (panel === "now-next") {
    const epgActive = active.querySelector(".epg-active");
    if (epgActive) epgActive.scrollIntoView({ block: "nearest" });
  }

  // Logs: zum letzten Eintrag, StreamInfo: letzte Scrollposition wiederherstellen
  if (panel === "renderer-log" || panel === "epg-log" || panel === "log" || panel === "ipc-log" || panel === "debug-log") {
    _refreshCurrentLogPanel();
    active.scrollTop = active.scrollHeight;
  } else if (panel === "api-log") {
    _refreshApiLog();
    active.scrollTop = active.scrollHeight;
  } else if (panel === "stream-info") {
    active.scrollTop = _streamInfoScrollTop;
  } else if (panel === "store-db") {
    renderStoreDB();
  }

  state.activePanel = panel;
}

// ── Store-DB Panel: localStorage als Tabelle anzeigen ────────────────────────
function renderStoreDB(filter = "") {
  const wrap = $("store-db-table-wrap");
  if (!wrap) return;

  const filterLow = (filter || $("store-db-search")?.value || "").toLowerCase();
  const rows = [];

  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;
    if (filterLow && !key.toLowerCase().includes(filterLow)) continue;

    const rawVal = localStorage.getItem(key);
    let parsed = null;
    let isJSON = false;
    try { parsed = JSON.parse(rawVal); isJSON = true; } catch {}

    rows.push({ key, raw: rawVal, parsed, isJSON });
  }

  // Sortieren: xs_session_* zuerst, dann alphabetisch
  rows.sort((a, b) => {
    const aS = a.key.startsWith("xs_") ? 0 : 1;
    const bS = b.key.startsWith("xs_") ? 0 : 1;
    if (aS !== bS) return aS - bS;
    return a.key.localeCompare(b.key);
  });

  if (!rows.length) {
    wrap.innerHTML = `<div class="store-db-empty">Keine Eintr\u00e4ge${filterLow ? ' f\u00fcr "' + filterLow + '"' : ""}</div>`;
    return;
  }

  // Für jeden Key eine eigene Tabelle erzeugen
  const html = rows.map(({ key, raw, parsed, isJSON }) => {
    const size = new Blob([raw]).size;
    const sizeStr = size > 1024 ? (size / 1024).toFixed(1) + " KB" : size + " B";

    let contentHtml;
    if (isJSON && parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      // Objekt → Key/Value Zeilen
      const innerRows = Object.entries(parsed).map(([k, v]) => {
        const valStr = typeof v === "object" && v !== null
          ? `<span class="store-db-json">${JSON.stringify(v)}</span>`
          : `<span class="store-db-val">${String(v)}</span>`;
        return `<tr><td class="store-db-field">${escHtml(k)}</td><td>${valStr}</td></tr>`;
      }).join("");
      contentHtml = `<table class="store-db-inner"><tbody>${innerRows}</tbody></table>`;
    } else if (isJSON && Array.isArray(parsed)) {
      contentHtml = `<div class="store-db-raw">[Array, ${parsed.length} Einträge]</div>`;
    } else {
      contentHtml = `<div class="store-db-raw">${escHtml(String(raw).substring(0, 400))}${raw.length > 400 ? "…" : ""}</div>`;
    }

    return `
      <div class="store-db-entry">
        <div class="store-db-key">
          <span class="store-db-key-name">${escHtml(key)}</span>
          <span class="store-db-key-size">${sizeStr}</span>
        </div>
        ${contentHtml}
      </div>`;
  }).join("");

  wrap.innerHTML = html;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function updateLogTabsVisibility() {
  // Beide .log-tab UND Buttons (btn-log-*) ausblenden/einblenden
  document.querySelectorAll(".log-tab").forEach(el => el.classList.toggle("hidden", !state.showLogTabs));
  const logBtns = [$("#btn-log-renderer"), $("#btn-log-epg"), $("#btn-log-epg-extended"), $("#btn-log-mpv"), $("#btn-log-debug")];
  logBtns.forEach(btn => {
    if (btn) btn.style.display = state.showLogTabs ? "inline-flex" : "none";
  });
  // Wenn Debug-Tabs ausgeblendet werden und ein Log-Tab aktiv ist, zurück zu now-next
  if (!state.showLogTabs && ["renderer-log", "epg-log", "log", "ipc-log", "debug-log"].includes(state.activePanel)) {
    state.activePanel = "now-next";
    switchPanel("now-next");
  }
}

// Fallback für alte Funktionsaufrufe
function updateLogTabVisibility() {
  updateLogTabsVisibility();
}

function updateWindowDecorationDragState() {
  const osd = $("osd-top");
  if (!osd) return;
  osd.classList.toggle("dragging", !state.windowDecoration);
  document.body.classList.toggle("window-decoration-off", !state.windowDecoration);
}

function initWindowDrag() {
  const osd = $("osd-top");
  const sidebarHeader = document.querySelector(".sidebar-header");
  if (!osd && !sidebarHeader) return;

  let dragStart = null;
  let windowBounds = null;
  let dragAnimFrame = null;
  let lastDragPos = null;
  let dragElement = null;

  const isDragHandle = (target) => {
    // Buttons, Inputs, etc. sind nicht draggbar
    // resize-handle: Größenänderungs-Handles nicht als Drag-Ziel behandeln
    return target.closest(".osd-btn") || 
           target.closest(".osd-checkbox") || 
           target.closest(".window-controls") || 
           target.closest(".nav-pill") ||     // Buttons in Sidebar
           target.closest(".btn-icon") ||      // Icon-Buttons in Sidebar
           target.closest("button") || 
           target.closest("input") || 
           target.closest("label") ||
           target.closest(".resize-handle");  // Resize-Handles ausschließen
  };

  const onMouseMove = (e) => {
    if (!dragStart || !windowBounds) return;
    
    // Store die aktuelle Mouse-Position für den nächsten AnimationFrame
    lastDragPos = { screenX: e.screenX, screenY: e.screenY };
    
    // Throttle: Nur api.setWindowPosition() via requestAnimationFrame (max ~16ms bei 60fps)
    // Dies verhindert zu viele IPC-Calls pro Sekunde (60+ mousemove Events/sec)
    if (dragAnimFrame) return;  // Bereits scheduled
    
    dragAnimFrame = requestAnimationFrame(() => {
      dragAnimFrame = null;
      if (!lastDragPos || !dragStart || !windowBounds) return;
      
      const dx = lastDragPos.screenX - dragStart.x;
      const dy = lastDragPos.screenY - dragStart.y;
      api.setWindowPosition(windowBounds.x + dx, windowBounds.y + dy).catch(() => {});
    });
  };

  const onMouseUp = async () => {
    // OPTIMIERUNG: Fenster-Drag beendet, Video-Info Update kann wieder laufen
    _windowDragging = false;
    
    // Cleanup: Cancel pending animation frame
    if (dragAnimFrame) {
      cancelAnimationFrame(dragAnimFrame);
      dragAnimFrame = null;
    }
    
    if (windowBounds) {
      state.windowBounds = {
        x: windowBounds.x,
        y: windowBounds.y,
        width: windowBounds.width,
        height: windowBounds.height,
      };
      // KRITISCH: Speichere Bounds auch über IPC für window-state.json
      // Dies ist notwendig für Konsistenz beim nächsten App-Start
      api.setWindowBounds(state.windowBounds).catch(() => {});
      saveSession();
    }
    dragStart = null;
    windowBounds = null;
    lastDragPos = null;
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    if (dragElement && !state.windowDecoration) dragElement.style.cursor = "grab";
  };

  const bindDragHandler = (element) => {
    if (!element) return;
    element.addEventListener("mousedown", async (e) => {
      if (e.button !== 0 || state.windowDecoration) return;
      const target = e.target instanceof Element ? e.target : null;
      
      // Nur draggbar wenn Target direkt im Element ist, nicht in Kind-Elementen wie Buttons
      if (!target || isDragHandle(target)) return;
      
      dragElement = element;
      let isDragging = false;
      
      const startX = e.screenX;
      const startY = e.screenY;
      
      const onMouseMoveDrag = async (moveE) => {
        const dx = Math.abs(moveE.screenX - startX);
        const dy = Math.abs(moveE.screenY - startY);
        
        // Nur bei >5px Bewegung ein echtes Drag starten
        if (dx > 5 || dy > 5) {
          isDragging = true;
          dragStart = { x: startX, y: startY };
          _windowDragging = true;
          
          // Lade Bounds
          if (!windowBounds) {
            windowBounds = _lastMpvBounds || { x: 0, y: 0 };
          }
          
          requestAnimationFrame(async () => {
            try {
              const bounds = await withTimeout(api.getWindowBounds(), 5000);
              if (bounds) windowBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
            } catch (err) {
              epgLog("[DRAG] getWindowBounds error: " + err.message);
            }
          });
          
          element.style.cursor = "grabbing";
          window.removeEventListener("mousemove", onMouseMoveDrag);
          window.addEventListener("mousemove", onMouseMove);
        }
      };
      
      const onMouseUpDrag = () => {
        window.removeEventListener("mousemove", onMouseMoveDrag);
        window.removeEventListener("mouseup", onMouseUpDrag);
        
        if (!isDragging) {
          // Kein echtes Drag passiert - Event durchlassen
          return;
        }
        
        // Drag war aktiv - jetzt aufräumen
        _windowDragging = false;
        if (dragAnimFrame) {
          cancelAnimationFrame(dragAnimFrame);
          dragAnimFrame = null;
        }
        
        if (windowBounds) {
          state.windowBounds = {
            x: windowBounds.x,
            y: windowBounds.y,
            width: windowBounds.width,
            height: windowBounds.height,
          };
          api.setWindowBounds(state.windowBounds).catch(() => {});
          saveSession();
        }
        dragStart = null;
        windowBounds = null;
        lastDragPos = null;
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUpDrag);
        if (!state.windowDecoration) element.style.cursor = "grab";
      };
      
      window.addEventListener("mousemove", onMouseMoveDrag);
      window.addEventListener("mouseup", onMouseUpDrag);
    });
  };

  // Binde Drag-Handler auf OSD (immer) und Sidebar (fallback wenn OSD versteckt)
  if (osd) bindDragHandler(osd);
  if (sidebarHeader) bindDragHandler(sidebarHeader);
  
  // Fallback Drag-Zonen bei ausgeblendetem OSD: Event Delegation via Document
  // (drag-zone-* haben pointer-events: none damit Items darunter klickbar sind)
  
  // MouseMove Listener: Grab-Cursor anzeigen wenn in drag-zone
  document.addEventListener("mousemove", (e) => {
    const style = getComputedStyle(document.documentElement);
    const sidebarWStr = style.getPropertyValue("--sidebar-w").trim();
    const osdHStr = style.getPropertyValue("--osd-h").trim();
    const sidebarW = parseFloat(sidebarWStr);
    const osdH = parseFloat(osdHStr);
    
    const target = e.target instanceof Element ? e.target : null;
    const isHandle = target && isDragHandle(target);
    
    // Grab-Cursor nur wenn:
    // 1. Maus ist rechts der Sidebar (clientX >= sidebarW)
    // 2. Maus ist in den obersten osdH Pixeln (clientY < osdH), aber NICHT im Resize-Bereich (< 6px)
    // 3. Nicht über Buttons/Links
    // 4. Nicht über der Sidebar selbst
    const resizeEdge = 6;
    const inDragZoneRight = e.clientX >= sidebarW && e.clientY >= resizeEdge && e.clientY < osdH;
    const notInSidebar = !target?.closest(".sidebar");
    
    if (inDragZoneRight && !isHandle && notInSidebar) {
      if (document.documentElement.style.cursor !== "grab") {
        document.documentElement.style.cursor = "grab";
      }
    } else if (document.documentElement.style.cursor === "grab") {
      document.documentElement.style.cursor = "default";
    }
  });
  
  // MouseDown Listener: Drag starten
  document.addEventListener("mousedown", async (e) => {
    if (e.button !== 0 || state.windowDecoration) return;
    
    const style = getComputedStyle(document.documentElement);
    const sidebarWStr = style.getPropertyValue("--sidebar-w").trim();
    const osdHStr = style.getPropertyValue("--osd-h").trim();
    const sidebarW = parseFloat(sidebarWStr);
    const osdH = parseFloat(osdHStr);
    
    const inDragZoneRight = e.clientX >= sidebarW && e.clientY < osdH;
    if (!inDragZoneRight) return;
    
    const target = e.target instanceof Element ? e.target : null;
    if (!target || isDragHandle(target)) return;
    
    // Resize-Zone (oberer Rand): kein Drag wenn Maus im Bereich des resize-n/ne/nw Handles (6px)
    const resizeEdge = 6;
    if (e.clientY < resizeEdge) return;
    
    e.preventDefault();
    
    let isDragging = false;
    let hasStartedRealDrag = false;
    const startX = e.screenX;
    const startY = e.screenY;
    
    const onMouseMoveDrag = (moveE) => {
      if (hasStartedRealDrag) return;  // Bereits zu echtem Drag übergegangen
      
      const dx = Math.abs(moveE.screenX - startX);
      const dy = Math.abs(moveE.screenY - startY);
      
      if (dx > 5 || dy > 5) {
        isDragging = true;
        hasStartedRealDrag = true;
        dragStart = { x: startX, y: startY };
        _windowDragging = true;
        
        if (!windowBounds) {
          windowBounds = _lastMpvBounds || { x: 0, y: 0 };
        }
        
        // Lade aktuelle Bounds
        api.getWindowBounds().then(bounds => {
          if (bounds) {
            windowBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
          }
        }).catch(() => {});
        
        document.documentElement.style.cursor = "grabbing";
        window.removeEventListener("mousemove", onMouseMoveDrag);
        window.addEventListener("mousemove", onMouseMove);
      }
    };
    
    const onMouseUpDrag = () => {
      window.removeEventListener("mousemove", onMouseMoveDrag);
      window.removeEventListener("mouseup", onMouseUpDrag);
      
      if (hasStartedRealDrag) {
        // Echter Drag war aktiv - entferne auch onMouseMove
        window.removeEventListener("mousemove", onMouseMove);
        
        // Berechne und speichere FINAL Position
        if (windowBounds && dragStart && lastDragPos) {
          const finalDx = lastDragPos.screenX - dragStart.x;
          const finalDy = lastDragPos.screenY - dragStart.y;
          
          state.windowBounds = {
            x: windowBounds.x + finalDx,
            y: windowBounds.y + finalDy,
            width: windowBounds.width,
            height: windowBounds.height,
          };
          
          api.setWindowBounds(state.windowBounds).catch(() => {});
          saveSession();
        }
        
        _windowDragging = false;
        dragStart = null;
        windowBounds = null;
        lastDragPos = null;
        
        if (dragAnimFrame) {
          cancelAnimationFrame(dragAnimFrame);
          dragAnimFrame = null;
        }
      }
      
      document.documentElement.style.cursor = "default";
    };
    
    window.addEventListener("mousemove", onMouseMoveDrag);
    window.addEventListener("mouseup", onMouseUpDrag);
  }, false);
}

function initWindowResize() {
  const handles = Array.from(document.querySelectorAll(".resize-handle"));
  if (!handles.length) return;

  let resizeState = null;
  let boundsUpdateFrame = null;
  let lastBoundsUpdate = 0;
  let boundsUpdateAnimFrame = null;
  let pendingBounds = null;

  const clamp = (value, min) => Math.max(min, value);

  const onMouseMove = (e) => {
    if (!resizeState) return;
    const { dir, startX, startY, bounds } = resizeState;
    const dx = e.screenX - startX;
    const dy = e.screenY - startY;
    let x = bounds.x;
    let y = bounds.y;
    let width = bounds.width;
    let height = bounds.height;

    if (dir.includes("e")) width = clamp(bounds.width + dx, 220);
    if (dir.includes("s")) height = clamp(bounds.height + dy, 180);
    if (dir.includes("w")) {
      width = clamp(bounds.width - dx, 220);
      x = bounds.x + (bounds.width - width);
    }
    if (dir.includes("n")) {
      height = clamp(bounds.height - dy, 180);
      y = bounds.y + (bounds.height - height);
    }

    // Store pending bounds für debounced setWindowBounds()
    pendingBounds = { x, y, width, height };
    state.windowBounds = pendingBounds;
    
    // Throttle: api.setWindowBounds() nur alle ~16ms (requestAnimationFrame)
    // Dies verhindert zu viele IPC-Calls während Resize
    if (boundsUpdateAnimFrame) return;  // Bereits scheduled
    
    boundsUpdateAnimFrame = requestAnimationFrame(() => {
      boundsUpdateAnimFrame = null;
      if (pendingBounds) {
        api.setWindowBounds(pendingBounds).catch(() => {});
      }
    });
    
    // Echtzeit-Update der mpv-Bounds mit requestAnimationFrame (40ms Throttle wie UI-Panels)
    const now = performance.now();
    if (now - lastBoundsUpdate >= 40) {
      lastBoundsUpdate = now;
      if (boundsUpdateFrame) cancelAnimationFrame(boundsUpdateFrame);
      boundsUpdateFrame = requestAnimationFrame(sendBounds);
    }
  };

  const onMouseUp = () => {
    // Cleanup: Cancel pending animation frames
    if (boundsUpdateAnimFrame) {
      cancelAnimationFrame(boundsUpdateAnimFrame);
      boundsUpdateAnimFrame = null;
    }
    if (boundsUpdateFrame) {
      cancelAnimationFrame(boundsUpdateFrame);
      boundsUpdateFrame = null;
    }
    
    // Final update nach Fenster-Resize beendet
    if (pendingBounds) {
      api.setWindowBounds(pendingBounds).catch(() => {});
    }
    sendBounds();
    
    if (resizeState && state.windowBounds) debouncedSaveSession();
    resizeState = null;
    pendingBounds = null;
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
  };

  handles.forEach(handle => {
    handle.addEventListener("mousedown", async (e) => {
      if (e.button !== 0 || state.windowDecoration) return;
      e.preventDefault();
      const bounds = await api.getWindowBounds();
      if (!bounds) return;
      resizeState = {
        dir: handle.dataset.dir,
        startX: e.screenX,
        startY: e.screenY,
        bounds,
      };
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    });
  });
}

function initInfoPanelResize() {
  const handle = $("info-panel-resize-handle");
  const panel = $("info-panel");
  if (!handle || !panel) return;

  let resizeState = null;
  let boundsUpdateFrame = null;
  let lastBoundsUpdate = 0;
  let infoPanelSaveTimer = null;

  const onMouseMove = (e) => {
    if (!resizeState) return;
    const { startY, startHeight } = resizeState;
    const dy = e.screenY - startY;
    // Nach unten ziehen = Panel verkleinern (Höhe reduzieren)
    const newHeight = Math.max(100, startHeight - dy);  // Min 100px
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--info-h", newHeight + "px");
    
    // OPTIMIERUNG: localStorage.setItem() NICHT bei jedem mousemove!
    // localStorage ist blockierend. Debounce 500ms nach Resize-Ende.
    if (infoPanelSaveTimer) clearTimeout(infoPanelSaveTimer);
    infoPanelSaveTimer = setTimeout(() => {
      infoPanelSaveTimer = null;
      // FIX: Error-Handling für localStorage (Quota-safe)
      try {
        localStorage.setItem("xs_info_panel_height", String(newHeight));
      } catch (err) {
        epgLog("[RESIZE] localStorage error: " + err.message);
      }
    }, 500);
    
    // Echtzeit-Update: sendBounds mit requestAnimationFrame (max ~16ms bei 60fps)
    // WICHTIG: Nicht jeden Frame aufrufen, um IPC-Overhead zu minimieren
    const now = performance.now();
    if (now - lastBoundsUpdate >= 40) {  // Nur alle 40ms max
      lastBoundsUpdate = now;
      if (boundsUpdateFrame) cancelAnimationFrame(boundsUpdateFrame);
      boundsUpdateFrame = requestAnimationFrame(sendBounds);
    }
  };

  const onMouseUp = () => {
    // Final update nach Resize beendet
    if (boundsUpdateFrame) {
      cancelAnimationFrame(boundsUpdateFrame);
      boundsUpdateFrame = null;
    }
    sendBounds();
    resizeState = null;
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    handle.style.background = "transparent";
  };

  handle.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rect = panel.getBoundingClientRect();
    resizeState = {
      startY: e.screenY,
      startHeight: rect.height
    };
    handle.style.background = "rgba(100, 200, 255, 0.5)";
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  });
}

function initSidebarResize() {
  const handle = $("sidebar-resize-handle");
  const sidebar = $("sidebar");
  if (!handle || !sidebar) return;

  let resizeState = null;
  let boundsUpdateFrame = null;
  let lastBoundsUpdate = 0;
  let sidebarSaveTimer = null;

  const onMouseMove = (e) => {
    if (!resizeState) return;
    const { startX, startWidth } = resizeState;
    const dx = e.screenX - startX;
    // Nach rechts ziehen = Sidebar vergrößern
    const newWidth = Math.max(150, Math.min(600, startWidth + dx));  // Min 150px, Max 600px
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--sidebar-w", newWidth + "px");
    
    // OPTIMIERUNG: localStorage.setItem() NICHT bei jedem mousemove!
    // localStorage ist blockierend. Debounce 500ms nach Resize-Ende.
    if (sidebarSaveTimer) clearTimeout(sidebarSaveTimer);
    sidebarSaveTimer = setTimeout(() => {
      sidebarSaveTimer = null;
      // FIX: Error-Handling für localStorage
      try {
        localStorage.setItem("xs_sidebar_width", String(newWidth));
      } catch (err) {
        epgLog("[RESIZE] localStorage error: " + err.message);
      }
    }, 500);
    
    // Echtzeit-Update: sendBounds mit requestAnimationFrame (max ~16ms bei 60fps)
    // WICHTIG: Nicht jeden Frame aufrufen, um IPC-Overhead zu minimieren
    const now = performance.now();
    if (now - lastBoundsUpdate >= 40) {  // Nur alle 40ms max
      lastBoundsUpdate = now;
      if (boundsUpdateFrame) cancelAnimationFrame(boundsUpdateFrame);
      boundsUpdateFrame = requestAnimationFrame(sendBounds);
    }
  };

  const onMouseUp = () => {
    // Final update nach Resize beendet
    if (boundsUpdateFrame) {
      cancelAnimationFrame(boundsUpdateFrame);
      boundsUpdateFrame = null;
    }
    sendBounds();
    resizeState = null;
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    handle.style.background = "transparent";
  };

  handle.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rect = sidebar.getBoundingClientRect();
    resizeState = {
      startX: e.screenX,
      startWidth: rect.width
    };
    handle.style.background = "rgba(100, 200, 255, 0.5)";
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  });
}

function initCatScrollResize() {
  const handle = $("cat-scroll-resize-handle");
  const catScroll = $("cat-list");
  const streamsContent = $("streams-content");
  if (!handle || !catScroll || !streamsContent) return;

  let resizeState = null;
  let boundsUpdateFrame = null;
  let lastBoundsUpdate = 0;
  let catScrollSaveTimer = null;

  const onMouseMove = (e) => {
    if (!resizeState) return;
    const { startY, containerHeight } = resizeState;
    const dy = e.screenY - startY;
    
    // Berechne neue Höhe: Kategorien können 25% bis 75% der Container-Höhe sein
    const minCatHeight = containerHeight * 0.25;  // 25% minimum
    const maxCatHeight = containerHeight * 0.75 - 4;  // 75% maximum (minus Handle-Höhe)
    
    const newHeight = Math.max(minCatHeight, Math.min(maxCatHeight, resizeState.startHeight + dy));
    catScroll.style.height = newHeight + "px";
    // Speichere als Prozentsatz (responsive für unterschiedliche Fenstergrößen)
    const percentage = (newHeight / containerHeight) * 100;
    const constrainedPct = Math.max(25, Math.min(75, percentage));
    
    // OPTIMIERUNG: localStorage.setItem() NICHT bei jedem mousemove!
    // localStorage ist blockierend. Debounce 500ms nach Resize-Ende.
    if (catScrollSaveTimer) clearTimeout(catScrollSaveTimer);
    catScrollSaveTimer = setTimeout(() => {
      catScrollSaveTimer = null;
      // FIX: Error-Handling für localStorage
      try {
        localStorage.setItem("xs_cat_scroll_height_pct", String(constrainedPct));
      } catch (err) {
        epgLog("[SCROLL] localStorage error: " + err.message);
      }
    }, 500);
    
    // Echtzeit-Update: sendBounds mit requestAnimationFrame (max ~16ms bei 60fps)
    // WICHTIG: Nicht jeden Frame aufrufen, um IPC-Overhead zu minimieren
    const now = performance.now();
    if (now - lastBoundsUpdate >= 40) {  // Nur alle 40ms max
      lastBoundsUpdate = now;
      if (boundsUpdateFrame) cancelAnimationFrame(boundsUpdateFrame);
      boundsUpdateFrame = requestAnimationFrame(sendBounds);
    }
  };

  const onMouseUp = () => {
    // Final update nach Resize beendet
    if (boundsUpdateFrame) {
      cancelAnimationFrame(boundsUpdateFrame);
      boundsUpdateFrame = null;
    }
    sendBounds();
    resizeState = null;
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    handle.style.background = "transparent";
  };

  handle.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const catRect = catScroll.getBoundingClientRect();
    const containerRect = streamsContent.getBoundingClientRect();
    resizeState = {
      startY: e.screenY,
      startHeight: catRect.height,
      containerHeight: containerRect.height
    };
    handle.style.background = "rgba(79, 142, 247, 0.6)";
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  });
}

function setSidebarOpen(open) {
  // Controls, Tab-Leiste und Info-Panel mit Sidebar mitverschieben
  ["controls-bar", "panel-tab-bar", "info-panel"].forEach(id =>
    $(id).classList.toggle("sidebar-open", open));
  // WICHTIG: Genug Zeit für DOM-Reflow nach CSS-Änderungen (3ms reicht nicht!)
  setTimeout(sendBounds, 50);
}

function setUI(key, visible, options = {}) {
  state.ui[key] = visible;
  if (key === "sidebar") {
    // When toggling sidebar, reset the collapsed state (X-button can now expand it again)
    state.ui.sidebarCollapsed = false;
    updateSidebarVisibility();
    // Konsistenz: Info-Panel Sichtbarkeit nach Sidebar-Toggle synchronisieren
    _syncInfoPanelVisibility();
  } else if (key === "controls") {
    // Controls-Bar Sichtbarkeit steuern
    const controlsBar = $("controls-bar");
    controlsBar.classList.toggle("hidden", !visible);
    
    // Info-Panel und Tab-Leiste anpassen: wenn Controls versteckt und Info offen, dann resizen
    const infoPanelOpen = state.ui.info && $("info-panel").classList.contains("open");
    const tabBar = $("panel-tab-bar");
    const infoPanel = $("info-panel");
    
    if (!visible && infoPanelOpen) {
      // Controls versteckt UND Info-Panel aktiv → Info-Panel nach unten resiezen
      tabBar.classList.add("controls-hidden");
      infoPanel.classList.add("controls-hidden");
    } else {
      // Controls sichtbar oder Info-Panel inaktiv → normale Position
      tabBar.classList.remove("controls-hidden");
      infoPanel.classList.remove("controls-hidden");
    }
    // WICHTIG: Genug Zeit für DOM-Reflow nach CSS-Änderungen
    setTimeout(sendBounds, 50);
  } else if (key === "osd") {
    $("osd-top").classList.toggle("hidden", !visible);
    // osd-drag-zone synchron mit OSD ein/ausblenden (verhindert aktive Drag-Zone bei ausgeblendetem OSD)
    const osdDragZone = $("osd-drag-zone");
    if (osdDragZone) osdDragZone.classList.toggle("hidden", !visible);
    // Sidebar-Position anpassen: wenn OSD sichtbar, dann nach unten rücken
    $("sidebar").classList.toggle("osd-visible", visible);
    // Fallback Drag-Zonen NUR wenn OSD sichtbar (bei ausgeblendetem OSD: Dragging via Sidebar)
    const dragZoneLeft = $("drag-zone-left");
    const dragZoneRight = $("drag-zone-right");
    if (visible) {
      // OSD sichtbar → Fallback Drag-Zonen aktiv
      dragZoneLeft.classList.remove("hidden");
      dragZoneRight.classList.remove("hidden");
    } else {
      // OSD ausgeblendet → nur linke Zone deaktivieren; rechte Zone (oben-rechts, nicht über Sidebar) bleibt zum Fenster-Ziehen aktiv
      dragZoneLeft.classList.add("hidden");
      dragZoneRight.classList.remove("hidden");
    }
    // X-Button rot färben wenn OSD ausgeblendet
    const btnClose = $("btn-close-sidebar");
    if (btnClose) btnClose.classList.toggle("danger", !visible);
    // WICHTIG: Genug Zeit für DOM-Reflow nach CSS-Änderungen
    // Konsistenz: Info-Panel Sichtbarkeit nach OSD-Toggle synchronisieren
    setTimeout(() => {
      sendBounds();
      _syncInfoPanelVisibility();
    }, 50);
  } else if (key === "info") {
    const panel = $("info-panel");
    const tabBar = $("panel-tab-bar");
    if (visible) {
      // IMPORTANT: Don't change infoCollapsed! It's managed by Tab-Click and Toggle
      // setUI only changes visibility (info flag), not the collapsed status
      panel.classList.remove("hidden", "open");
      tabBar.classList.remove("hidden");  // Make tab bar visible
      requestAnimationFrame(() => panel.classList.add("open"));
      // Letzte aktive Tab-Ansicht wiederherstellen
      if (typeof switchPanel === "function") switchPanel(state.activePanel);
      // Wenn Controls versteckt und Info geöffnet → resizing aktivieren
      if (!state.ui.controls) {
        panel.classList.add("controls-hidden");
        tabBar.classList.add("controls-hidden");
      }
      // OPTIMIERUNG: Bounds nur mit RAF statt 80ms setTimeout
      // CSS-Transitions laufen bei 60fps, eine Frame reicht um Layout zu settlen
      requestAnimationFrame(() => sendBounds());
    } else {
      // WICHTIG: Nicht infoCollapsed ändern! toggle darf diesen Status nicht modifizieren
      // Wenn visible=false durch Toggle: infoCollapsed bleibt wie es ist
      panel.classList.remove("open", "controls-hidden");
      tabBar.classList.remove("controls-hidden");
      
      // OPTIMIERUNG: Reduziert von 120ms auf RAF
      requestAnimationFrame(() => {
        panel.classList.add("hidden");
        // Tab-Leiste wird versteckt wenn infoEnabled=false ODER info=false
        if (!state.ui.infoEnabled || !state.ui.info) {
          tabBar.classList.add("hidden");
        }
        sendBounds();
      });
    }
    // Icon-Visuals nicht mehr hier setzen - wird von updateToggleIconVisuals() gemacht
    // Sync DOM und Icon-Status
    _syncInfoPanelVisibility();
  }
}

// Synchronisiere Info-Panel Sichtbarkeit mit state.ui.info nach anderen UI-Toggles
function _syncInfoPanelVisibility() {
  const panel = $("info-panel");
  const tabBar = $("panel-tab-bar");
  
  if (!panel || !tabBar) return;
  
  // Info-Panel .hidden Klasse muss mit state.ui.info UND infoCollapsed synchronisiert sein
  // Panel sichtbar nur wenn: info=true UND infoCollapsed=false
  const panelShouldBeVisible = state.ui.info && !state.ui.infoCollapsed;
  const tabShouldBeHidden = !state.ui.infoEnabled || !state.ui.info;
  
  // Batch all DOM-Updates in einem Durchgang um reflow zu minimieren
  panel.classList.toggle("hidden", !panelShouldBeVisible);
  tabBar.classList.toggle("hidden", tabShouldBeHidden);
  
  // controls-hidden nur wenn Panel sichtbar
  const shouldHideControlsIndent = panelShouldBeVisible && !state.ui.controls;
  panel.classList.toggle("controls-hidden", shouldHideControlsIndent);
  tabBar.classList.toggle("controls-hidden", shouldHideControlsIndent);
  
  // Icon-Visuals
  updateToggleIconVisuals();
}

/**
 * Aktualisiert Toggle-Icon Darstellung basierend auf infoCollapsed-Status
 * - Icon-Text: ▼ wenn aufgeklappt, ▲ wenn eingeklappt
 * - CSS-Klasse: .expanded wenn Panel aufgeklappt ist
 */
function updateToggleIconVisuals() {
  const icon = $("panel-toggle-icon");
  if (!icon) return;
  
  const isExpanded = !state.ui.infoCollapsed;  // aufgeklappt wenn infoCollapsed=false
  
  // Icon-Text und Klasse in einem Batch
  icon.textContent = isExpanded ? "▼" : "▲";
  icon.classList.toggle("expanded", isExpanded);
}

function toggleUI(key) { setUI(key, !state.ui[key]); }

// Wrapper für setUI() der player-overlay State schützt (wenn durch Stop versteckt)
function setUIProtectOverlay(key, visible) {
  // Speichere Overlay-State BEVOR setUI aufgerufen wird
  const overlayWasVisible = !$("player-overlay").classList.contains("hidden");
  
  // Führe setUI aus
  setUI(key, visible);
  
  // WICHTIG: setUI hat interne Timeouts (bis zu 120ms für Info-Panel)
  // Daher müssen wir DEUTLICH länger warten bevor wir Overlay-State restorieren
  // 200ms ist sicher größer als alle inneren setUI-Timeouts
  if (overlayWasVisible) {
    setTimeout(() => {
      // Stelle sicher dass Overlay sichtbar ist
      $("player-overlay").classList.remove("hidden");
      // Und aktualisiere Position
      updateOverlayPosition(_lastMpvBounds.x, _lastMpvBounds.y, _lastMpvBounds.width, _lastMpvBounds.height);
    }, 200);
  }
}

/**
 * Aktualisiert Sidebar-Sichtbarkeit basierend auf toggle-state UND collapsed-state
 * Sidebar sichtbar = sidebar toggle aktiv UND nicht eingeklappt durch X-button
 */
function updateSidebarVisibility() {
  const shouldBeVisible = state.ui.sidebar && !state.ui.sidebarCollapsed;
  $("sidebar").classList.toggle("hidden", !shouldBeVisible);
  setSidebarOpen(shouldBeVisible);
}

// ── Fullscreen Toggle ────────────────────────────────────────────────────────

function toggleFullscreen() {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen();
  else document.exitFullscreen();
}

const mpvClickCatcher = $("mpv-click-catcher");
if (mpvClickCatcher) {
  mpvClickCatcher.addEventListener("dblclick", toggleFullscreen);
  mpvClickCatcher.addEventListener("pointerdown", e => {
    if (e.button !== 2) return;
    e.preventDefault();
    e.stopPropagation();
    // Rechtsklick togglet UI-Elemente NUR wenn enabled (Checkbox gehakt)
    
    // Toggle Sidebar nur wenn enabled
    if (state.ui.sidebarEnabled) {
      const sidebarNextVisible = !state.ui.sidebar;
      setUIProtectOverlay("sidebar", sidebarNextVisible);
      debouncedSaveSession();
    }
    
    // Toggle Controls nur wenn enabled
    if (state.ui.controlsEnabled) {
      const controlsNextVisible = !state.ui.controls;
      setUIProtectOverlay("controls", controlsNextVisible);
    }
    
    // Toggle Info-Panel nur wenn enabled
    if (state.ui.infoEnabled) {
      // Rechtsklick-Toggle ändert nur info (sichtbarkeit)
      // infoCollapsed wird nur vom Tab-Icon-Toggle verwaltet!
      // Rechtsklick-Toggle = unsichtbar/sichtbar (info flag)
      // Tab-Icon-Toggle = eingeklappt/aufgeklappt (infoCollapsed flag)
      const infoNextVisible = !state.ui.info;
      setUIProtectOverlay("info", infoNextVisible);
      // WICHTIG: Nutze debouncedSaveSession() um JSON-Stringify nicht im Hot-Path zu blockieren
      debouncedSaveSession();
      // Wenn Info-Panel wieder sichtbar → zu allen aktiven Elementen scrollen (nach UI-Animation)
      if (infoNextVisible) {
        setTimeout(() => scrollAllActive(), 250);
      }
    }
    
    // Toggle OSD nur wenn enabled
    if (state.ui.osdEnabled) {
      const osdNextVisible = !state.ui.osd;
      setUIProtectOverlay("osd", osdNextVisible);
      debouncedSaveSession();
    }
  });
  mpvClickCatcher.addEventListener("contextmenu", e => {
    e.preventDefault();
    e.stopPropagation();
  });
} else {
  console.warn("[UI] mpv-click-catcher element nicht gefunden");
}

// OSD im Vollbild beibehalten — Bounds nach Fullscreen-Wechsel neu berechnen
document.addEventListener("fullscreenchange", () => {
  // OPTIMIERUNG: RAF statt 50ms setTimeout
  requestAnimationFrame(() => sendBounds());
});

// Alt+F5: Alle UI-Elemente ein/ausblenden
// Beim Ausblenden: Alle UI-Elemente (sidebar, info, controls, osd) ausblenden
// Beim Einblenden: Aus Settings-Menü (enabled Flags) lesen was aktiv sein soll
document.addEventListener("keydown", (e) => {
  if (e.altKey && e.key === "F5") {
    e.preventDefault();
    
    if (!state._uiAllHidden) {
      // ─── UI AUSBLENDEN ───────────────────────────────────────
      // Speichere aktuelle Zustände BEVOR alles ausgeblendet wird (inkl. sidebarCollapsed)
      state._uiSavedStates = {
        sidebar: state.ui.sidebar,
        sidebarCollapsed: state.ui.sidebarCollapsed,  // X-Button Status mitmerken
        info: state.ui.info,
        controls: state.ui.controls,
        osd: state.ui.osd,
      };
      
      // Überprüfe ob Overlay sichtbar ist (mpv wurde durch Stop versteckt)
      const overlayVisible = !$("player-overlay").classList.contains("hidden");
      
      // Alle UI-Elemente ausblenden (ABER NICHT enabled Flags ändern!)
      // Die enabled Flags bleiben unverändert damit Settings-Menü die letzten Einstellungen zeigt
      state.ui.sidebar = false;
      state.ui.info = false;
      state.ui.controls = false;
      state.ui.osd = false;
      state._uiAllHidden = true;
      
      // OPTIMIERUNG: Parallele statt sequenzielle Verarbeitung (50ms statt 800ms!)
      // Alle setUI Calls zusammen statt nacheinander → RF mergt alle DOM-Updates
      setUI("sidebar", false);
      setUI("info", false);
      setUI("controls", false);
      setUI("osd", false);
      
      // Overlay-Schutz nur einmal statt 4× pro Toggle
      const overlayWasVisible = !($("player-overlay")).classList.contains("hidden");
      if (overlayWasVisible) {
        requestAnimationFrame(() => {
          $("player-overlay").classList.remove("hidden");
          updateOverlayPosition(_lastMpvBounds.x, _lastMpvBounds.y, _lastMpvBounds.width, _lastMpvBounds.height);
        });
      }
      
      debouncedSaveSession();
      renderSettingsMenu();
      
      // Wenn Overlay sichtbar war, stelle sicher dass es sichtbar bleibt
      if (overlayVisible) {
        $("player-overlay").classList.remove("hidden");
      }
      
    } else {
      // ─── UI EINBLENDEN ───────────────────────────────────────
      // Alt+F5 blendet IMMER alle UI-Elemente ein (inkl. Sidebar re-enable)
      // → sidebarEnabled wird auf true gesetzt falls es false war
      if (!state.ui.sidebarEnabled) state.ui.sidebarEnabled = true;
      
      const toRestore = {
        sidebar: true,                           // Sidebar immer einblenden
        info: state.ui.infoEnabled,
        controls: state.ui.controlsEnabled,
        osd: state.ui.osdEnabled,
      };
      
      // Überprüfe ob Overlay sichtbar ist BEVOR restore
      const overlayVisible = !$("player-overlay").classList.contains("hidden");
      
      // Setze neue Zustände basierend auf enabled Flags
      state.ui.sidebar = toRestore.sidebar;
      state.ui.info = toRestore.info;
      state.ui.controls = toRestore.controls;
      state.ui.osd = toRestore.osd;
      state._uiAllHidden = false;
      
      // OPTIMIERUNG: Parallele statt sequenzielle Verarbeitung
      setUI("sidebar", toRestore.sidebar);
      setUI("info", toRestore.info);
      setUI("controls", toRestore.controls);
      setUI("osd", toRestore.osd);
      
      // Wenn Sidebar vor dem Ausblenden per X eingeklappt war: beim Restore wieder öffnen
      // (Alt+F5 soll Sidebar explizit wieder einblenden, unabhängig vom X-Button-Status)
      // sidebarCollapsed wurde durch setUI("sidebar") bereits auf false gesetzt → nichts zu tun
      
      // Overlay-Schutz nur einmal
      const overlayWasVisible = !($("player-overlay")).classList.contains("hidden");
      if (overlayWasVisible) {
        requestAnimationFrame(() => {
          $("player-overlay").classList.remove("hidden");
          updateOverlayPosition(_lastMpvBounds.x, _lastMpvBounds.y, _lastMpvBounds.width, _lastMpvBounds.height);
        });
      }
      
      debouncedSaveSession();
      renderSettingsMenu();
      
      // Wenn Overlay sichtbar war, stelle sicher dass es sichtbar bleibt
      if (overlayVisible) {
        $("player-overlay").classList.remove("hidden");
      }
    }
  }
});

// ── Bounds Sender ─────────────────────────────────────────────────────────────

// Cache für CSS-Variablen um expensive getComputedStyle() Aufrufe zu reduzieren
let _cssVarCache = { sidebarW: 0, infoH: 0, lastUpdate: 0 };

function getCSSVariable(varName, fallback) {
  // getComputedStyle() ist teuer und synchron → cache die Werte
  // Nur bei Bedarf neu lesen (lazy evaluation)
  try {
    const cssVar = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    const match = cssVar.match(/^([0-9.]+)(px)?$/);
    return match ? parseFloat(match[1]) : fallback;
  } catch {
    return fallback;
  }
}

function sendBounds() {
  // Stelle sicher dass player-screen sichtbar ist vor Bounds-Berechnung
  const playerScreen = $("player-screen");
  if (!playerScreen || !playerScreen.classList.contains("active")) {
    return;
  }
  
  // Lese tatsächliche Sidebar-Breite aus CSS-Variable (gecacht um reflow zu minimieren)
  let sidebarW = 0;
  if (state.ui.sidebar) {
    sidebarW = getCSSVariable("--sidebar-w", 312);
  }
  
  const osdH = state.ui.osd ? 40 : 0;
  
  // Lese tatsächliche Info-Panel-Höhe aus CSS-Variable (gecacht)
  let infoH = 0;
  if (state.ui.info && !state.ui.infoCollapsed) {
    infoH = getCSSVariable("--info-h", 238);
  }
  
  // Berechne Bottom-Heights basierend auf SICHTBAREM Status
  // Controls-Bar: nur wenn state.ui.controls === true
  // Tab-Leiste: nur wenn state.ui.infoEnabled === true UND state.ui.info === true
  // WICHTIG: Tab-Leiste ist versteckt wenn Panel geschlossen ist (info=false) oder deaktiviert (infoEnabled=false)!
  const ctrlH = state.ui.controls ? 52 : 0;
  const tabH = (state.ui.infoEnabled && state.ui.info) ? 34 : 0;
  
  const bottomH = ctrlH + tabH + infoH;
  const x = sidebarW;
  // Im Vollbild kein extra Pad nötig (keine Titelleiste), sonst 5%
  const isFS = !!document.fullscreenElement;
  const topPad = isFS ? 0 : Math.round(window.innerHeight * 0.00);
  const y = osdH + topPad;
  const w = Math.max(window.innerWidth - x, 10);
  const h = Math.max(window.innerHeight - y - bottomH, 10);
  
  // Speichere aktuelles Bounds für showRenderOverlay() Positionierung
  _lastMpvBounds = { x, y, width: w, height: h };
  
  api.setBounds({ x, y, width: w, height: h });
  
  // ─ Overlays mittig im mpv-Bereich positionieren ─
  updateOverlayPosition(x, y, w, h);
  updateRenderOverlayPosition(x, y, w, h);
}

function updateOverlayPosition(x = null, y = null, width = null, height = null) {
  const overlay = $("player-overlay");
  if (!overlay) return;
  
  // Positioniere das Overlay mittig im mpv-Bereich
  overlay.style.position = "fixed";
  overlay.style.inset = "auto";  // Überschreibe inset: 0, damit left/top wirken
  
  if (x === null || y === null || width === null || height === null) {
    overlay.style.left = "50%";
    overlay.style.top = "50%";
    overlay.style.transform = "translate(-50%, -50%)";
  } else {
    overlay.style.left = (x + width / 2) + "px";
    overlay.style.top = (y + height / 2) + "px";
    overlay.style.transform = "translate(-50%, -50%)";
  }
}

function updateRenderOverlayPosition(x = null, y = null, width = null, height = null) {
  const overlay = $("render-overlay");
  if (!overlay) return;
  
  overlay.style.position = "fixed";
  overlay.style.inset = "auto";
  
  if (x === null || y === null || width === null || height === null) {
    overlay.style.left = "50%";
    overlay.style.top = "50%";
    overlay.style.transform = "translate(-50%, -50%)";
  } else {
    overlay.style.left = (x + width / 2) + "px";
    overlay.style.top = (y + height / 2) + "px";
    overlay.style.transform = "translate(-50%, -50%)";
  }
}

// ── Boot ──────────────────────────────────────────────────────────────────────

debugLog("[BOOT] renderer startup");

(async () => {
  debugLog("[BOOT] before mpv path check");
  try {
    const mpvPath = await api.getMpvPath();
    debugLog("[MPV] Path: " + mpvPath);
  } catch (err) {
    debugLog("[MPV] getMpvPath failed: " + (err?.message || err));
  }

  let installed = false;
  try {
    installed = await api.isInstalled();
  } catch (err) {
    debugLog("[MPV] isInstalled failed: " + (err?.message || err));
  }

  debugLog("[MPV] isInstalled: " + installed);
  if (!installed) {
    $("mpv-warning").classList.remove("hidden");
    $("mpv-link").addEventListener("click", () => api.openExternal("https://mpv.io/installation/"));
  }

  // Initiale Bounds NICHT hier aufrufen - wird nach Login mit korrektem Layout gemacht
  // Die sendBounds() wird nach Login-Screen mit korrektem Layout aufgerufen
  // Zu diesem Zeitpunkt ist player-screen noch nicht sichtbar (display: none)

  api.onResize(() => sendBounds());
  window.addEventListener("resize", sendBounds);
  initWindowDrag();
  initWindowResize();
  // Fenster-Dekoration auch beim Start anwenden (Login-Screen)
  updateWindowDecorationDragState();
  
  // Lade gespeicherte Info-Panel Höhe
  try {
    const savedHeight = localStorage.getItem("xs_info_panel_height");
    if (savedHeight && Number.isFinite(+savedHeight)) {
      const h = Math.max(100, +savedHeight);
      document.documentElement.style.setProperty("--info-h", h + "px");
    }
  } catch {}
  
  try {
    const savedWidth = localStorage.getItem("xs_sidebar_width");
    if (savedWidth && Number.isFinite(+savedWidth)) {
      const w = Math.max(150, Math.min(600, +savedWidth));
      document.documentElement.style.setProperty("--sidebar-w", w + "px");
    }
  } catch {}
  
  // Wiederherstellungsfunktion mit Retry-Logik
  const restoreCatScrollHeightDelayed = () => {
    const catScroll = $("cat-list");
    const streamsContent = $("streams-content");
    if (!catScroll || !streamsContent) return;
    
    const containerHeight = streamsContent.getBoundingClientRect().height;
    if (containerHeight > 50) {  // Nur wenn Container echte Höhe hat
      const savedCatHeightPct = localStorage.getItem("xs_cat_scroll_height_pct");
      let targetPct = savedCatHeightPct ? +savedCatHeightPct : 25;
      targetPct = Math.max(25, Math.min(75, targetPct));
      const newHeight = (containerHeight * targetPct) / 100;
      catScroll.style.height = newHeight + "px";
      console.log("[UI] Categories height restored:", targetPct + "%");
    } else {
      // Retry in 50ms wenn Container noch nicht sichtbar ist
      setTimeout(restoreCatScrollHeightDelayed, 50);
    }
  };
  
  initInfoPanelResize();
  initSidebarResize();
  initCatScrollResize();

  // Store-DB Panel: Refresh / Clear / Such-Filter
  const btnStoreRefresh = $("btn-store-db-refresh");
  const btnStoreClear = $("btn-store-db-clear");
  const storeSearch = $("store-db-search");
  if (btnStoreRefresh) btnStoreRefresh.addEventListener("click", () => renderStoreDB());
  if (storeSearch) storeSearch.addEventListener("input", () => renderStoreDB());
  if (btnStoreClear) {
    btnStoreClear.addEventListener("click", () => {
      // Nur xs_session_* Keys löschen (nicht alle localStorage-Daten)
      const toDelete = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("xs_session_")) toDelete.push(k);
      }
      if (!toDelete.length) return;
      if (!confirm(`${toDelete.length} Session-Eintr\u00e4ge l\u00f6schen?`)) return;
      toDelete.forEach(k => localStorage.removeItem(k));
      renderStoreDB();
    });
  }
  
  // Starten Sie die Wiederherstellung nach einem kurzen Delay
  requestAnimationFrame(() => {
    setTimeout(restoreCatScrollHeightDelayed, 50);
  });

  api.onPlaying(({ title, url }) => {
    console.log("[UI] onPlaying:", title);
    const displayTitle = title || state.lastPlayInfo?.title || "Active";
    setStatus("live", "Play");
    $("player-overlay").classList.add("hidden");
    $("osd-channel").textContent = displayTitle;
    // Merke die URL die mpv tatsächlich spielt (für Deduplizierungs-Check in queuePlay)
    _activePlayUrl = url || state.lastPlayInfo?.url || null;
    state.playing = true;
    state.paused = false;
    $("btn-play-pause").textContent = "⏸";
    // Zeitleiste für VOD/Serien einblenden
    const isVodOrSeries = state.mode === "vod" || state.mode === "series";
    $("seek-timeline").classList.toggle("hidden", !isVodOrSeries);
    if (isVodOrSeries) startSeekUpdater();
    else stopSeekUpdater();
    // Stream-Info einmalig beim Play-Start laden
    refreshStreamInfo();
    // Fail-Debounce zurücksetzen bei neuem Stream
    if (_streamFailDebounceTimer) { clearTimeout(_streamFailDebounceTimer); _streamFailDebounceTimer = null; }
    // Bounds nochmal forcieren nach Streamstart
    setTimeout(sendBounds, 100);
  });
  api.onStopped(() => {
    console.log("[UI] onStopped");
    setStatus("idle", "Stop");
    state.playing = false;
    state.paused = false;
    $("btn-play-pause").textContent = "▶";
    $("player-overlay").classList.remove("hidden");
    // Positioniere player-overlay mittig im mpv-Bereich mit aktuellen Bounds
    updateOverlayPosition(_lastMpvBounds.x, _lastMpvBounds.y, _lastMpvBounds.width, _lastMpvBounds.height);
    $("seek-timeline").classList.add("hidden");
    stopSeekUpdater();
    // Fail-Debounce zurücksetzen bei Stream-Stop
    if (_streamFailDebounceTimer) { clearTimeout(_streamFailDebounceTimer); _streamFailDebounceTimer = null; }
  });
  api.onError(({ message }) => { setStatus("err", "Fehler"); console.log("[ERROR]", message); });
  // mpv stderr → direkt ins mpv-Log Panel
  api.onMpvLog(msg => { mpvLog(msg); });
  // end-file Event via mpv IPC (sauberer als Log-Parsing)
  api.onMpvEof(({ reason }) => {
    ipcLog("<", `{"event":"end-file","reason":"${reason}"}`);
    if (_streamFailDebounceTimer) { clearTimeout(_streamFailDebounceTimer); _streamFailDebounceTimer = null; }
    if (reason === "eof" && state.playing && state.mode === "live" && state.lastPlayInfo?.url) {
      console.log("[WATCHDOG] end-file eof → Stream-Neustart:", state.lastPlayInfo.title);
      _streamFailDebounceTimer = setTimeout(() => {
        _streamFailDebounceTimer = null;
        if (state.playing && state.lastPlayInfo?.url) {
          api.play(state.lastPlayInfo.url, state.lastPlayInfo.title)
            .catch(err => console.error("[WATCHDOG restart]", err));
        }
      }, 2000);
    } else if (reason === "error") {
      // Stream-Ladefehler: state.playing zurücksetzen damit UI korrekt reagiert
      state.playing = false;
      setStatus("err", "Stream-Fehler");
      epgLog("[WATCHDOG] end-file error: " + (state.lastPlayInfo?.title || "?"));
    }
    // reason === "stop" / "quit": kein Neustart, kein Fehler-Status
  });
  api.onDebug(msg => debugLog(msg));
  api.onMpvIpcRx(raw => ipcLog("<", raw));
  api.onMpvIpcTx(raw => ipcLog(">", raw));

  // ── Panel-spezifische Toggle Buttons ──
  document.querySelectorAll(".log-toggle").forEach(btn => {
    btn.addEventListener("click", (e) => {
      const panelKey = e.target.dataset.panel;
      _logPausedState[panelKey] = !_logPausedState[panelKey];
      e.target.textContent = _logPausedState[panelKey] ? "▶" : "⏸";
      if (!_logPausedState[panelKey]) _refreshCurrentLogPanel();
    });
  });

  // ── Panel-spezifische Filter ──
  document.querySelectorAll(".log-search").forEach(input => {
    input.addEventListener("input", (e) => {
      const panelKey = e.target.dataset.panel;
      _logFilterState[panelKey] = e.target.value;
      _refreshCurrentLogPanel();
    });
  });

  // ── Panel-spezifische Clear Buttons ──
  document.querySelectorAll(".log-clear").forEach(btn => {
    btn.addEventListener("click", (e) => {
      const panelKey = e.target.dataset.panel;
      clearLogsForPanel(panelKey);
    });
  });

  try {
    // OPTIMIERUNG: Parallele Bootstrap-Sequenz statt sequenziell
    // Lade Profile, Session und IPC-Daten alle gleichzeitig (nicht nacheinander)
    const [_, session, decorationStateFromMain, boundsFromMain] = await Promise.all([
      loadProfilesFromDisk(),  // 1. Laden von Profilen
      Promise.resolve(loadSession()).then(s => { updateLogTabVisibility(); return s; }),  // 2. Session + Log-Tabs
      api.getWindowDecorationState().catch(() => null),  // 3. IPC: Window-Decoration (optional)
      api.getWindowBounds().catch(() => null)  // 4. IPC: Window-Bounds (optional, parallel!)
    ]);

    debugLog(`[BOOT] loadSession returned: windowDecoration=${session?.windowDecoration || 'N/A'}`);
    
    // KRITISCH: Nutze IPC-Daten falls verfügbar, sonst localStorage
    try {
      if (decorationStateFromMain !== null) {
        debugLog(`[BOOT] getWindowDecorationState returned: ${decorationStateFromMain}`);
        state.windowDecoration = decorationStateFromMain;
        debugLog(`[BOOT] state.windowDecoration set to: ${state.windowDecoration}`);
      } else if (session) {
        state.windowDecoration = session.windowDecoration !== false;
        debugLog(`[BOOT] Fallback zu session: state.windowDecoration=${state.windowDecoration}`);
      }
    } catch (err) {
      debugLog(`[BOOT] Failed to get windowDecoration, using localStorage fallback`);
      if (session) {
        state.windowDecoration = session.windowDecoration !== false;
      }
    }
    
    debugLog(`[BOOT] Before updateWindowDecorationDragState: state.windowDecoration=${state.windowDecoration}`);
    updateWindowDecorationDragState();
    
    // OPTIMIERUNG: Window-Setup parallel
    if (session) {
      api.setWindowDecoration(state.windowDecoration).catch(() => {});
      setTimeout(() => sendBounds(), 50);
    }
    
    // Sync bounds falls IPC-Daten verfügbar
    if (session && state.windowBounds && boundsFromMain) {
      if (boundsFromMain.x !== state.windowBounds.x || boundsFromMain.y !== state.windowBounds.y || 
          boundsFromMain.width !== state.windowBounds.width || boundsFromMain.height !== state.windowBounds.height) {
        debugLog(`[BOOT] Syncing windowBounds: stored=(${state.windowBounds.x},${state.windowBounds.y},${state.windowBounds.width}x${state.windowBounds.height}) actual=(${boundsFromMain.x},${boundsFromMain.y},${boundsFromMain.width}x${boundsFromMain.height})`);
        state.windowBounds = { x: boundsFromMain.x, y: boundsFromMain.y, width: boundsFromMain.width, height: boundsFromMain.height };
        saveSession();
      }
    }
    
    // Render profiles parallel mit Login-Flow (nicht warten auf Completion)
    requestAnimationFrame(() => renderProfiles());
    
    // Auto-Login wenn Standard-Profil vorhanden - Login-Screen wird übersprungen
    if (state.activeProfile) {
      debugLog("[BOOT] Auto-login mit Standard-Profil: " + state.activeProfile.id + " Name: " + state.activeProfile.name);
      const success = await connectWithProfile(state.activeProfile, 15000, true);
      debugLog("[BOOT] connectWithProfile returned: " + success);
      debugLog("[BOOT] login-screen.inactive: " + !$("login-screen").classList.contains("active"));
      debugLog("[BOOT] player-screen.active: " + $("player-screen").classList.contains("active"));
      if (success) {
        debugLog("[BOOT] ✓ Auto-login erfolgreich - Player-Screen aktiv");
      } else {
        debugLog("[BOOT] ✗ Auto-login fehlgeschlagen - zeige Login-Screen");
        // Falls Auto-Login fehlschlägt: Login-Screen anzeigen
        $("login-screen").classList.add("active");
        $("player-screen").classList.remove("active");
        updateWindowDecorationDragState();
        // Bounds aktualisieren für korrekte Layout-Berechnung
        setTimeout(sendBounds, 50);
        debugLog("[BOOT] Nach Fehler - login-screen.active: " + $("login-screen").classList.contains("active"));
      }
    } else {
      debugLog("[BOOT] Kein Standard-Profil vorhanden, zeige Login-Screen");
      // Keine activeProfile: Login-Screen anzeigen (bereits .active von HTML)
      $("login-screen").classList.add("active");
      $("player-screen").classList.remove("active");
      updateWindowDecorationDragState();
      // Bounds aktualisieren für korrekte Layout-Berechnung
      setTimeout(sendBounds, 50);
      debugLog("[BOOT] login-screen.active: " + $("login-screen").classList.contains("active"));
    }
  } catch (err) {
    debugLog("[PROFILE] loadProfilesFromDisk failed: " + (err?.message || err));
    $("profile-list").innerHTML = '<div style="font-size:12px;color:var(--text2);font-family:var(--mono);padding:4px 0">Profiles could not be loaded</div>';
    $("login-screen").classList.add("active");
    $("player-screen").classList.remove("active");
    updateWindowDecorationDragState();
    // Bounds aktualisieren für korrekte Layout-Berechnung
    setTimeout(sendBounds, 50);
    // Render profiles auch bei Fehler (mit Fallback)
    requestAnimationFrame(() => renderProfiles());
  }

  // Close-Buttons
  $("btn-close-sidebar").addEventListener("click", () => {
    // Wenn OSD deaktiviert: X-Button schließt das Fenster (wie OSD-Close-Button)
    if (state.ui.osd === false) {
      api.closeWindow();
    } else {
      // Sonst: X-Button klappt Sidebar ein/aus
      state.ui.sidebarCollapsed = !state.ui.sidebarCollapsed;
      updateSidebarVisibility();
    }
  });
  $("btn-minimize").addEventListener("click", () => api.minimizeWindow());
  $("btn-maximize").addEventListener("click", () => api.maximizeWindow());
  $("btn-close-win").addEventListener("click", () => api.closeWindow());

  // Tab-Leiste: Klick öffnet/schließt Info-Panel
  $("panel-tab-bar").addEventListener("click", (e) => {
    if (e.target.closest("#btn-switch-profile") || e.target.closest(".osd-checkbox") || e.target.closest("#btn-epg-refresh")) {
      return;  // Ignoriere diese Buttons
    }
    const ptab = e.target.closest(".ptab");
    if (ptab) {
      const panel = ptab.dataset.panel;
      
      // Klick auf bereits angezeigten Panel Tab → Panel eingeklappt/aufgeklappt (toggle infoCollapsed)
      // WICHTIG: Checke state.activePanel, nicht die DOM-Klasse (die wird erst später gesetzt!)
      if (panel === state.activePanel && state.ui.info && !state.ui.infoCollapsed) {
        // Einklappen (nicht schließen!)
        state.ui.infoCollapsed = true;
        _syncInfoPanelVisibility();
        requestAnimationFrame(() => sendBounds());  // Bounds via RAF
        debouncedSaveSession();
        return;
      }
      // Panel aufgeklappt wenn eingeklappt - aber NUR wenn info=true
      if (panel === state.activePanel && state.ui.info && state.ui.infoCollapsed) {
        state.ui.infoCollapsed = false;  // Aufklappen
        _syncInfoPanelVisibility();
        requestAnimationFrame(() => sendBounds());  // Bounds via RAF
        debouncedSaveSession();
        return;
      }
      // Panel öffnen falls zu - aber NUR wenn infoEnabled=true (Strict Mode)
      if (!state.ui.info && state.ui.infoEnabled) {
        state.ui.info = true;         // Open panel (infoEnabled already true)
        state.ui.infoCollapsed = false;  // Und aufgeklappt
        setUIProtectOverlay("info", true);
        requestAnimationFrame(() => sendBounds());
        debouncedSaveSession();
        renderSettingsMenu();
      } else if (!state.ui.info && !state.ui.infoEnabled) {
        return;
      }
      
      // KRITISCH: Wenn Panel eingeklappt ist und auf einen ANDEREN Tab geklickt wird → aufklappen!
      // Dies ermöglicht einfaches Tab-Wechseln mit automatischem Aufklappen
      if (panel !== state.activePanel && state.ui.info && state.ui.infoCollapsed) {
        state.ui.infoCollapsed = false;  // Aufklappen beim Tab-Wechsel
      }
      
      // Tab wechseln + merken
      state.activePanel = panel;
      switchPanel(panel);
      
      // Sync DOM und Bounds nur wenn noch nicht geschehen
      if (state.ui.info && !state.ui.infoCollapsed) {
        _syncInfoPanelVisibility();
        requestAnimationFrame(() => sendBounds());
      }
      
      debouncedSaveSession();
      renderSettingsMenu();
      return;
    }
    // Klick auf Toggle-Icon oder leere Fläche → auf/zuklappen
    state.ui.infoCollapsed = !state.ui.infoCollapsed;
    _syncInfoPanelVisibility();
    requestAnimationFrame(() => sendBounds());  // Bounds via RAF
    debouncedSaveSession();
    renderSettingsMenu();
  });
  $("btn-switch-profile").addEventListener("click", (e) => {
    e.stopPropagation();
    switchToLogin();
  });

  _rendererReady = true;
  flushPendingPlay();
})();

// ── Profil wechseln ───────────────────────────────────────────────────────────

function normalizeUrl(url) {
  if (!url || typeof url !== "string") return "";
  let cleaned = url.trim();
  try {
    const u = new URL(cleaned);
    u.hash = "";
    u.search = "";
    cleaned = u.toString();
  } catch {
    // no-op if invalid URL string: fallback to trimming and removing trailing slash
    cleaned = cleaned.replace(/\/+$/, "");
  }
  return cleaned.replace(/\/+$/, "");
}

async function switchToLogin() {
  // FIX: api.stop() mit Timeout (verhindert Hängen wenn mpv-Prozess stuck ist)
  try {
    await withTimeout(api.stop(), 5000, "[STOP] timeout");
  } catch (err) {
    epgLog("[STOP] error beim Beenden: " + err.message);
  }
  // API-Cache leeren bei Profilwechsel
  state._apiCache = { live: null, vod: null, series: null, radio: null };
  $("player-overlay").classList.remove("hidden");
  $("player-screen").classList.remove("active");
  $("login-screen").classList.add("active");
  state.client = null;
  
  // WICHTIG: Fensterdekorationen-Logik auch nach Screen-Wechsel aktualisieren
  // Dies synchronisiert die CSS-Klassen für das neue Layout
  updateWindowDecorationDragState();
  
  // KRITISCH: Nach Screen-Wechsel neue Bounds berechnen
  // Layout hat sich drastisch geändert (player-screen hidden, login-screen visible)
  // _lastMpvBounds muss aktualisiert werden
  setTimeout(sendBounds, 50);
  
  await loadProfilesFromDisk();
}

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message || "Timeout")), ms);
    promise.then(value => {
      clearTimeout(timer);
      resolve(value);
    }).catch(err => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function connectWithProfile(profile, timeoutMs = 15000, auto = false) {
  const label = auto ? "Auto verbinde…" : "Verbinde…";
  // Nur DOM-Elemente aktualisieren wenn sie existieren (nicht bei Auto-Mode während Boot)
  const btnConnect = $("btn-connect");
  if (btnConnect) {
    btnConnect.disabled = true;
    btnConnect.textContent = label;
  }
  const loginError = $("login-error");
  if (loginError) {
    loginError.textContent = "";
  }

  try {
    debugLog("[PROFILE] connectWithProfile profileId=" + profile.id + " auto=" + auto);
    const normalizedUrl = normalizeUrl(profile.url);
    const client = new XtreamClient({ baseUrl: normalizedUrl, username: profile.username, password: profile.password, timeout: 15000 });
    const auth = await withTimeout(client.authenticate(), timeoutMs, "Verbindungstimeout");
    if (!auth?.user_info || auth.user_info.auth === 0) throw new Error("Ungültige Zugangsdaten");

    if (profile.id) {
      await api.profilesSetActive(profile.id);
      await loadProfilesFromDisk();
      state.activeProfile = state.profiles.find(p => p.id === profile.id) || profile;
    } else {
      state.activeProfile = profile;
    }
    state.client = client;
    $("inf-profile").textContent = "–";
    $("inf-fmt").textContent = "–";
    $("inf-status").textContent = auth.user_info.status;
    $("inf-mpv").textContent = "–";

    $("login-screen").classList.remove("active");
    $("player-screen").classList.add("active");

    // WICHTIG: Fensterdekorationen-Logik auch nach Screen-Wechsel aktualisieren
    // Dies synchronisiert die CSS-Klassen für das neue Layout
    updateWindowDecorationDragState();

    // ZUERST Session laden um state.ui korrekt zu füllen
    const session = loadSession();
    
    // UI-Einstellungen anwenden basierend auf geladenem Session-State
    // Beachte: Wenn enabled=false, dann Element verstecken (ignoriere visible Wert)
    // Wenn enabled=true, dann basierend auf visible anzeigen/verstecken
    console.log("[INIT-UI] Initial UI setup BEFORE setUI calls:", {
      sidebarEnabled: state.ui.sidebarEnabled, sidebar: state.ui.sidebar,
      infoEnabled: state.ui.infoEnabled, info: state.ui.info,
      controlsEnabled: state.ui.controlsEnabled, controls: state.ui.controls,
      osdEnabled: state.ui.osdEnabled, osd: state.ui.osd
    });
    setUIProtectOverlay("sidebar", state.ui.sidebarEnabled && state.ui.sidebar);
    setUIProtectOverlay("info", state.ui.infoEnabled && state.ui.info);
    console.log("[INIT-UI] After setUI info:", { infoEnabled: state.ui.infoEnabled, info: state.ui.info });
    setUIProtectOverlay("controls", state.ui.controlsEnabled && state.ui.controls);
    setUIProtectOverlay("osd", state.ui.osdEnabled && state.ui.osd);
    
    // KRITISCH: Nach Screen-Wechsel neue Bounds berechnen mit korrektem Timing
    // Verwende requestAnimationFrame x2 um sicherzustellen dass DOM vollständig reflow ist:
    // - Erste RAF: wartet auf nächsten Browser-Paint
    // - Zweite RAF: wartet auf Paint NACH dem Reflow
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        sendBounds();
        // Passe Sidebar-Breite an wenn Tabs nicht passen (mit Delay für DOM-Stabilität)
        setTimeout(adjustSidebarForTabs, 50);
      });
    });

    initEPGStore().catch(err => console.warn("[EPG-STORE] init failed", err));
    _loadMetaStores(); // VOD/Serien Persistent Store aus localStorage laden

    (async () => {
      try {
        await api.showMpv();
      } catch (err) {
        console.warn("[LOGIN] showMpv initial failed:", err.message || err);
        setTimeout(() => {
          api.showMpv().catch(e => console.warn("[LOGIN] showMpv retry failed:", e.message || e));
        }, 1000);
      }
    })();

    const storedVolume = Number.isFinite(state.volume) ? state.volume : 80;
    $("vol-slider").value = String(storedVolume);
    $("vol-val").textContent = storedVolume;
    api.setVolume(storedVolume).catch(() => {});
    
    // Apply scaling preferences
    document.documentElement.style.setProperty("--font-scale", state.fontScale);
    document.documentElement.style.setProperty("--image-scale", state.imageScale);
    
    updateLogTabVisibility();
    updateWindowDecorationDragState();
    
    // Window decoration from session
    api.setWindowDecoration(state.windowDecoration).catch(() => {});
    // WICHTIG: Nach Dekoration-Wechsel Bounds neu berechnen
    // Die Titelleistenhöhe hat sich möglicherweise geändert
    setTimeout(() => sendBounds(), 50);
    
    // ─────────────────────────────────────────────────────────
    // IMMER die Kanäle für den aktuellen Mode laden (unabhängig von resumeEnabled)
    // NUR bei resumeEnabled=true: vorherige Auswahl und Playback wiederherstellen
    // ─────────────────────────────────────────────────────────
    const mode = (session && state.resumeEnabled) ? (session.mode || "live") : "live";
    state.mode = mode;
    // WICHTIG: Wenn resumeEnabled=false, setze activePanel zurück auf Standard
    // Dies stellt sicher, dass keine veralteten Panel-States aus vorherigen Sessions angezeigt werden
    if (!state.resumeEnabled) {
      state.activePanel = "now-next";
    }
    document.querySelectorAll(".nav-pill").forEach(b => b.classList.toggle("active", b.dataset.view === mode));
    
    setTimeout(async () => {
      try {
        // Schritt 1: Kanäle IMMER laden (unabhängig von resumeEnabled)
        if (mode === "live") await loadLiveChannels();
        else if (mode === "vod") await loadVOD();
        else if (mode === "series") await loadSeries();
        else if (mode === "radio") await loadRadio();

        // Schritt 2: NUR bei resumeEnabled=true die gespeicherte Kategorie + Stream wiederherstellen
        if (session && state.resumeEnabled) {
          state.selCat = state.selCatPerMode[mode] || null;
          if (state.selCat) {
            state.filtered = state.channels.filter(c => c.category_id === state.selCat);
            $("cat-list").querySelectorAll(".cat-item").forEach(el => {
              const isActive = el.dataset.id === state.selCat;
              el.classList.toggle("active", isActive);
              if (isActive) el.scrollIntoView({ block: "nearest" });
            });
            if (mode === "vod") renderVODList(state.filtered);
            else if (mode === "series") renderSeriesList(state.filtered);
            else if (mode === "radio") renderRadioList(state.filtered);
            else renderChannels(state.filtered).catch(err => console.error("[renderChannels]", err));
          }

          let resumed = false;
          if (session.streamId) {
            const ch = state.channels.find(c => (c.stream_id === session.streamId) || (c.series_id === session.streamId));
            if (ch) {
              if (mode === "live") { await selectChannel(ch); resumed = true; }
              else if (mode === "radio") { await selectRadio(ch); resumed = true; }
              setTimeout(() => {
                const activeEl = $("ch-list").querySelector(".ch-item.active");
                if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
              }, 50);
            }
          }

          if (!resumed && mode === "series" && session.seriesId) {
            const series = state.channels.find(c => c.series_id === session.seriesId);
            if (series) {
              state.selSeriesId = String(session.seriesId);
              state.selEpisodeId = session.episodeId || null;
              saveSession();
              await openSeries(series, true);
              if (session.episodeId && session.lastPlayInfo?.url) {
                try {
                  await api.play(session.lastPlayInfo.url, session.lastPlayInfo.title || series.name);
                  resumed = true;
                } catch (err) {
                  console.error("[RESUME] series playback failed", err);
                }
              }
            }
          }

          if (!resumed && session.lastPlayInfo?.url) {
            try {
              if (state.mode === "series" && state.selSeriesId && state.selEpisodeId) {
                await maybeOpenActiveSeries();
              }
              await api.play(session.lastPlayInfo.url, session.lastPlayInfo.title || "Resume");
              resumed = true;
              if (state.mode === "series" && state.selSeriesId && state.selEpisodeId) {
                await maybeOpenActiveSeries();
              }
            } catch (err) {
              console.error("[RESUME] lastPlayInfo failed", err);
            }
          }

          if (resumed) {
            console.log("[ASYNC-INIT] After resume - NO setUI call (already done at start)");
            if (state.activePanel && state.resumeEnabled) switchPanel(state.activePanel);
          } else {
            // Wenn nicht resumed, UI-State wurde bereits beim Connect gesetzt - nicht nochmal ändern
            console.log("[ASYNC-INIT] No resume - UI state already initialized");
            // ABER: Wenn resumeEnabled=true, kann man trotzdem zum alten Info-Panel zurückspringen
            if (state.activePanel && state.resumeEnabled) {
              switchPanel(state.activePanel);
            }
          }
        } else {
          // resumeEnabled=false: Keine Kategorieauswahl, nur Kanalliste anzeigen
          console.log("[ASYNC-INIT] resumeEnabled=false - UI state already initialized");
        }
      } catch (err) {
        console.error("[LOGIN] channel load failed", err);
      }
      
      // Render Settings menu after login (while panel is still hidden)
      // This makes checkboxes ready for efficient updates on manual toggles
      renderSettingsMenu();
    }, 100);

    return true;
  } catch (err) {
    console.error("[LOGIN] failed", err);
    const loginError = $("login-error");
    if (loginError) {
      loginError.textContent = err.message || (auto ? "Automatische Verbindung fehlgeschlagen" : "Verbindung fehlgeschlagen");
    }
    return false;
  } finally {
    const btnConnect = $("btn-connect");
    if (btnConnect) {
      btnConnect.disabled = false;
      btnConnect.textContent = "Verbinden";
    }
  }
}

// ── Profile ───────────────────────────────────────────────────────────────────

async function loadProfilesFromDisk() {
  debugLog("[PROFILE] loadProfilesFromDisk");
  let store = { profiles: [], activeProfileId: null };
  try {
    const result = await api.profilesLoad();
    if (result && Array.isArray(result.profiles)) {
      store = {
        profiles: Array.isArray(result.profiles) ? result.profiles : [],
        activeProfileId: result.activeProfileId || null,
      };
    } else {
      debugLog("[PROFILE] profilesLoad returned invalid data");
    }
  } catch (err) {
    debugLog("[PROFILE] profilesLoad failed: " + (err?.message || err));
    // Legacy fallback: localStorage-based profiles (vorherige Version)
    try {
      const saved = localStorage.getItem("xtream-profiles");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && Array.isArray(parsed.profiles)) {
          debugLog("[PROFILE] localStorage fallback profiles loaded " + parsed.profiles.length);
          store = {
            profiles: parsed.profiles,
            activeProfileId: parsed.activeProfileId || null,
          };
        }
      }
    } catch (err2) {
      debugLog("[PROFILE] localStorage fallback failed: " + (err2?.message || err2));
    }
  }

  state.profiles = store.profiles;
  state.activeProfile = state.profiles.find(p => p.id === store.activeProfileId) || null;

  if (!state.activeProfile && state.profiles.length > 0) {
    state.activeProfile = state.profiles.sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))[0];
    await api.profilesSetActive(state.activeProfile.id);
  }

  debugLog("[PROFILE] loaded " + state.profiles.length + " profiles");
  debugLog("[PROFILE] activeProfile: " + (state.activeProfile ? state.activeProfile.id + " (" + state.activeProfile.name + ")" : "NONE"));
  renderProfiles();

  if (state.activeProfile) {
    fillForm(state.activeProfile);
    setFormMode("connect");
  } else if (!state.profiles.length) {
    setFormMode("new");
  } else {
    setFormMode("connect");
  }
}

function renderProfiles() {
  const profileList = $("profile-list");
  if (!state.profiles.length) {
    profileList.innerHTML = '<div style="font-size:12px;color:var(--text2);font-family:var(--mono);padding:4px 0">Noch keine Profile — neues anlegen</div>';
    return;
  }
  profileList.innerHTML = state.profiles
    .sort((a, b) => b.lastUsed - a.lastUsed)
    .map(p => `
      <div class="profile-item${p.id===state.activeProfile?.id?" active":""}" data-id="${p.id}">
        <div class="profile-dot"></div>
        <div class="profile-info">
          <div class="profile-name">${p.name||p.username}</div>
          <div class="profile-url">${p.url}</div>
        </div>
        <div class="profile-actions">
          <button class="profile-btn def" data-id="${p.id}" title="Als Standard setzen">${p.id===state.activeProfile?.id?"★":"☆"}</button>
          <button class="profile-btn edit" data-id="${p.id}" title="Bearbeiten">✎</button>
          <button class="profile-btn del"  data-id="${p.id}" title="Löschen">✕</button>
        </div>
      </div>`).join("");

  profileList.querySelectorAll(".profile-item").forEach(el => {
    el.addEventListener("click", async e => {
      if (e.target.closest(".profile-actions")) return;
      const p = state.profiles.find(x => x.id === el.dataset.id);
      if (p) {
        fillForm(p);
        setFormMode("connect");
        state.activeProfile = p;
        await api.profilesSetActive(p.id);
        renderProfiles();
      }
    });
  });
  profileList.querySelectorAll(".profile-btn.def").forEach(btn => {
    btn.addEventListener("click", async e => {
      e.stopPropagation();
      const profile = state.profiles.find(x => x.id === btn.dataset.id);
      if (!profile) return;
      await api.profilesSetActive(profile.id);
      await loadProfilesFromDisk();
    });
  });
  profileList.querySelectorAll(".profile-btn.edit").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const p = state.profiles.find(x => x.id === btn.dataset.id);
      if (p) { fillForm(p); state.editingProfileId = p.id; setFormMode("edit"); }
    });
  });
  profileList.querySelectorAll(".profile-btn.del").forEach(btn => {
    btn.addEventListener("click", async e => {
      e.stopPropagation();
      const store = await api.profilesDelete(btn.dataset.id);
      state.profiles = store.profiles || [];
      state.activeProfile = store.profiles?.find(p => p.id === store.activeProfileId) || null;
      renderProfiles();
      if (state.activeProfile) fillForm(state.activeProfile);
      else { clearForm(); setFormMode("new"); }
    });
  });
}

function fillForm(p) {
  $("l-name").value = p.name||""; $("l-url").value = p.url||"";
  $("l-user").value = p.username||""; $("l-pass").value = p.password||"";
  $("login-error").textContent = "";
}
function clearForm() {
  $("l-name").value = $("l-url").value = $("l-user").value = $("l-pass").value = "";
  $("login-error").textContent = "";
}
function setFormMode(mode) {
  state.formMode = mode;
  $("form-profile-name-wrap").style.display = mode!=="connect"?"block":"none";
  $("btn-connect").style.display    = mode==="connect"?"flex":"none";
  $("btn-save-profile").style.display = mode!=="connect"?"flex":"none";
  $("btn-cancel-form").style.display  = mode!=="connect"&&state.profiles.length?"block":"none";
}

$("btn-new-profile").addEventListener("click", () => {
  debugLog("[PROFILE] btn-new-profile clicked profiles=" + state.profiles.length + " active=" + (state.activeProfile?.id || "N/A"));
  clearForm(); state.editingProfileId = null; setFormMode("new");
});
$("btn-cancel-form").addEventListener("click", () => {
  debugLog("[PROFILE] btn-cancel-form clicked active=" + (state.activeProfile?.id || "N/A") + " formMode=" + state.formMode);
  if (state.activeProfile) { fillForm(state.activeProfile); setFormMode("connect"); } else setFormMode("new");
});
$("btn-save-profile").addEventListener("click", async () => {
  const name=$("l-name").value.trim(), url=$("l-url").value.trim(),
        user=$("l-user").value.trim(), pass=$("l-pass").value.trim();
  debugLog("[PROFILE] btn-save-profile clicked formMode=" + state.formMode);
  if (!url||!user||!pass) { $("login-error").textContent="URL, Benutzername und Passwort ausfüllen."; return; }
  if (state.formMode==="edit"&&state.editingProfileId)
    await api.profilesUpdate(state.editingProfileId, { name:name||user, url, username:user, password:pass });
  else
    await api.profilesAdd({ name:name||user, url, username:user, password:pass });
  await loadProfilesFromDisk(); setFormMode("connect");
});

// ── Login ─────────────────────────────────────────────────────────────────────

$("btn-connect").addEventListener("click", async () => {
  const url = $("l-url").value.trim();
  const user = $("l-user").value.trim();
  const pass = $("l-pass").value.trim();
  debugLog("[PROFILE] btn-connect clicked");

  if (!url || !user || !pass) {
    $("login-error").textContent = "Alle Felder ausfüllen.";
    return;
  }

  const normalizedUrl = normalizeUrl(url);
  const profile = { id: "", name: user, url: normalizedUrl, username: user, password: pass };
  const success = await connectWithProfile(profile, 15000, false);
  if (!success) return;

  const exists = state.profiles.find(p => normalizeUrl(p.url) === normalizedUrl && p.username === user);
  if (!exists) {
    const created = await api.profilesAdd({ name: user, url: normalizedUrl, username: user, password: pass });
    await api.profilesSetActive(created.id);
  } else {
    await api.profilesSetActive(exists.id);
  }
  await loadProfilesFromDisk();
});
document.querySelectorAll("#login-screen input").forEach(i =>
  i.addEventListener("keydown", e => { if(e.key==="Enter") $("btn-connect").click(); }));

// ── Navigation ────────────────────────────────────────────────────────────────

function updateSettingsButtonStates() {
  // Update font scale buttons
  document.querySelectorAll("button[data-font-scale]").forEach(btn => {
    const scale = parseFloat(btn.dataset.fontScale);
    btn.classList.toggle("active", Math.abs(state.fontScale - scale) < 0.01);
  });
  
  // Update image scale buttons
  document.querySelectorAll("button[data-image-scale]").forEach(btn => {
    const scale = parseFloat(btn.dataset.imageScale);
    btn.classList.toggle("active", Math.abs(state.imageScale - scale) < 0.01);
  });
}

function adjustSidebarForTabs() {
  const sidebar = $("sidebar");
  const navPills = $("sidebar") ? $("sidebar").querySelector(".nav-pills") : null;
  if (!sidebar || !navPills) return;
  
  // Prüfe ob Nav-Pills overflowed (Tabs wrappen auf neue Zeile)
  const headerHeight = navPills.offsetHeight;
  const navPillsHeight = navPills.scrollHeight;
  
  // Falls Nav-Pills wrappen (mehrere Zeilen), verbreitere die Sidebar
  if (navPillsHeight > headerHeight * 1.2) {
    const currentWidth = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-w").trim());
    const newWidth = Math.min(currentWidth + 50, 600); // Max 600px
    
    if (newWidth > currentWidth) {
      document.documentElement.style.setProperty("--sidebar-w", newWidth + "px");
      debouncedSaveSession();
      sendBounds();
    }
  }
}

function applyFontScale(scale) {
  state.fontScale = scale;
  document.documentElement.style.setProperty("--font-scale", scale);
  debouncedSaveSession();
  updateSettingsButtonStates();
}

function applyImageScale(scale) {
  state.imageScale = scale;
  document.documentElement.style.setProperty("--image-scale", scale);
  debouncedSaveSession();
  updateSettingsButtonStates();
}

// Font scale button handlers
document.querySelectorAll("button[data-font-scale]").forEach(btn => {
  btn.addEventListener("click", () => {
    const scale = parseFloat(btn.dataset.fontScale);
    applyFontScale(scale);
  });
});

// Image scale button handlers
document.querySelectorAll("button[data-image-scale]").forEach(btn => {
  btn.addEventListener("click", () => {
    const scale = parseFloat(btn.dataset.imageScale);
    applyImageScale(scale);
  });
});

function showStreamsContent() {
  const streamsContent = $("streams-content");
  const settingsPanel = $("settings-panel");
  if (streamsContent) streamsContent.classList.remove("hidden");
  if (settingsPanel) settingsPanel.classList.add("hidden");
}

function showSettingsPanel() {
  // Settings werden in settings-panel (ohne cat-list) angezeigt
  const settingsPanel = $("settings-panel");
  const streamsContent = $("streams-content");
  if (streamsContent) streamsContent.classList.add("hidden");
  if (settingsPanel) {
    settingsPanel.classList.remove("hidden");
    // Explizit leeren bevor renderSettingsMenu aufgerufen wird
    settingsPanel.innerHTML = "";
  }
  renderSettingsMenu();
}

// Aktualisiert nur die Checkbox-States (checked/unchecked) ohne HTML neu zu rendern
function updateSettingsCheckboxStates() {
  const settingsPanel = $("settings-panel");
  if (!settingsPanel) return;
  
  // Aktualisiere nur die checked states der bereits existierenden Checkboxes
  settingsPanel.querySelectorAll(".settings-checkbox input[type='checkbox']").forEach(input => {
    const label = input.closest(".settings-checkbox");
    const settingId = label.dataset.settingId;
    const settingItem = SETTINGS_MENU.find(s => s.id === settingId);
    
    if (!settingItem) return;
    
    let shouldBeChecked = false;
    if (settingItem.type === "checkbox") {
      if (settingItem.stateKey === "sidebar") shouldBeChecked = state.ui.sidebarEnabled;
      else if (settingItem.stateKey === "info") shouldBeChecked = state.ui.infoEnabled;  // Zeige enabled status, nicht visible
      else if (settingItem.stateKey === "controls") shouldBeChecked = state.ui.controlsEnabled;
      else if (settingItem.stateKey === "osd") shouldBeChecked = state.ui.osdEnabled;
      else if (settingItem.stateKey === "resumeEnabled") shouldBeChecked = state.resumeEnabled;
      else if (settingItem.stateKey === "windowDecoration") shouldBeChecked = state.windowDecoration;
      else if (settingItem.stateKey === "showLogTabs") shouldBeChecked = state.showLogTabs;
      else if (settingItem.stateKey === "fontScale") shouldBeChecked = state.ui.fontScale;
      else if (settingItem.stateKey === "iconScale") shouldBeChecked = state.ui.iconScale;
    } else if (settingItem.type === "font-checkbox") {
      shouldBeChecked = Math.abs(state.fontScale - settingItem.scale) < 0.01;
    } else if (settingItem.type === "icon-checkbox") {
      shouldBeChecked = Math.abs(state.imageScale - settingItem.scale) < 0.01;
    }
    
    input.checked = shouldBeChecked;
  });
}

function renderSettingsMenu() {
  const settingsPanel = $("settings-panel");
  if (!settingsPanel) return;
    
  // Wenn Checkboxes bereits existieren (Panel wurde schon mal gerendert), nur States updaten
  const existingCheckboxes = settingsPanel.querySelectorAll(".settings-checkbox input[type='checkbox']");
  if (existingCheckboxes.length > 0) {
    updateSettingsCheckboxStates();
    return;
  }
  
  // Ansonsten: Vollständig rendern (HTML + Listener)
  const menuHTML = SETTINGS_MENU.map(item => {
    if (item.type === "separator") {
      return '<div style="height:1px;background:var(--bg2);margin:6px 0"></div>';
    }
    
    // Caption als Sektions-Überschrift rendern
    if (item.type === "caption") {
      return `<div style="padding:10px 0 6px 0;font-size:14px;font-family:var(--mono);color:var(--text2);letter-spacing:0.06em;text-transform:uppercase;font-weight:500">${item.label}</div>`;
    }
    
    // Bestimmen Sie, ob der Menüpunkt aktiv ist
    let isActive = false;
    if (item.type === "checkbox") {
      if (item.stateKey === "sidebar") isActive = state.ui.sidebarEnabled;
      else if (item.stateKey === "info") isActive = state.ui.infoEnabled;  // Zeige enabled status, nicht visible
      else if (item.stateKey === "controls") isActive = state.ui.controlsEnabled;
      else if (item.stateKey === "osd") isActive = state.ui.osdEnabled;
      else if (item.stateKey === "resumeEnabled") isActive = state.resumeEnabled;
      else if (item.stateKey === "windowDecoration") isActive = state.windowDecoration;
      else if (item.stateKey === "showLogTabs") isActive = state.showLogTabs;
    }
    
    // Render Checkboxes
    if (item.type === "checkbox") {
      let label = item.label;
      // Fügen Sie Sidebar-Toggle-Hinweis hinzu, wenn inaktiv (rot und bold)
      if (item.id === "sidebar" && !isActive) {
        label += ` <span style="color: #e05252; font-weight: bold;">[Alt+F5]</span>`;
      }
      return `<label class="settings-checkbox" data-setting-id="${item.id}">
        <input type="checkbox" ${isActive ? "checked" : ""} />
        <span>${label}</span>
      </label>`;
    }
    
    // Render Dropdowns
    if (item.type === "dropdown") {
      const currentValue = item.id === "fontScale" ? state.fontScale : state.imageScale;
      const optionsHTML = item.options.map(opt => 
        `<option value="${opt.value}" ${Math.abs(currentValue - opt.value) < 0.01 ? "selected" : ""}>${opt.label}</option>`
      ).join("");
      return `<div class="settings-dropdown" data-setting-id="${item.id}">
        <label style="display:block;margin-bottom:4px;font-size:13px;color:var(--text1)">${item.label}</label>
        <select class="settings-dropdown-select" style="width:100%;padding:6px 8px;background:var(--bg3);color:var(--text0);border:1px solid var(--bg4);border-radius:4px;font-family:var(--mono);cursor:pointer">
          ${optionsHTML}
        </select>
      </div>`;
    }
  }).join("");
  
  // Alle Einstellungen in einem Container anzeigen
  settingsPanel.innerHTML = `
    <div class="settings-menu">
      ${menuHTML}
    </div>
  `;
  
  // Debug: Nach dem innerHTML-Set, zeige die rendered Checkboxes
  
  // Event-Handler für Checkboxes - direkter Input-Click Handler
  const checkboxElements = settingsPanel.querySelectorAll(".settings-checkbox input[type='checkbox']");
  checkboxElements.forEach(input => {
    input.addEventListener("change", () => {
      const label = input.closest(".settings-checkbox");
      const settingId = label.dataset.settingId;
      const settingItem = SETTINGS_MENU.find(s => s.id === settingId);
      
      if (!settingItem) return;
      
      if (settingItem.type === "checkbox") {
        // Die Checkbox wurde gerade geclickt - lese den NEUEN Zustand vom Element
        const isNowChecked = input.checked;
        
        if (settingItem.stateKey === "sidebar") {
          state.ui.sidebarEnabled = isNowChecked;
          
          // Wenn Sidebar aktiviert wird (checked): Auch andere UI-Elemente aktivieren
          if (isNowChecked) {
            state.ui.infoEnabled = true;
            state.ui.info = true;
            state.ui.controlsEnabled = true;
            state.ui.controls = true;
            state.ui.osdEnabled = true;
            state.ui.osd = true;
            
            setUIProtectOverlay("info", true);
            setUIProtectOverlay("controls", true);
            setUIProtectOverlay("osd", true);
          }
          // Sidebar-Sichtbarkeit ändert sich NICHT durch Checkbox
          // (setUI wird NICHT aufgerufen - Sidebar behält ihren aktuellen Zustand)
        } else if (settingItem.stateKey === "info") {
          // Settings-Checkbox kontrolliert infoEnabled (Aktivierung)
          // Wenn eingeschaltet: info=true (Panel öffnen) + infoCollapsed=false (aufgeklappt)
          // Wenn ausgeschaltet: info=false (Panel schließen) + infoCollapsed=false (für nächstes Öffnen)
          state.ui.infoEnabled = isNowChecked;
          state.ui.info = isNowChecked;
          // WICHTIG: Wenn User schaltet um, Panel sollte aufgeklappt sein (nicht eingeklappt)
          state.ui.infoCollapsed = false;
          setUIProtectOverlay("info", isNowChecked);
        } else if (settingItem.stateKey === "controls") {
          state.ui.controlsEnabled = isNowChecked;
          state.ui.controls = isNowChecked;  // Zeige an wenn gehakt, verstecke wenn nicht gehakt
          setUIProtectOverlay("controls", isNowChecked);
        } else if (settingItem.stateKey === "osd") {
          state.ui.osdEnabled = isNowChecked;
          state.ui.osd = isNowChecked;  // Zeige an wenn gehakt, verstecke wenn nicht gehakt
          setUIProtectOverlay("osd", isNowChecked);
        } else if (settingItem.stateKey === "resumeEnabled") {
          state.resumeEnabled = isNowChecked;
        } else if (settingItem.stateKey === "windowDecoration") {
          state.windowDecoration = isNowChecked;
          // Sende windowDecoration zum Main-Process um in window-state.json zu speichern
          api.setWindowDecoration(isNowChecked).catch(err => {
            console.warn(`[SETTINGS-WINDOW-DEC] IPC error:`, err);
          });
          updateWindowDecorationDragState();
          // OPTIMIERUNG: RAF statt 50ms setTimeout
          requestAnimationFrame(() => sendBounds());
        } else if (settingItem.stateKey === "showLogTabs") {
          state.showLogTabs = isNowChecked;
          updateLogTabsVisibility();
        }
        debouncedSaveSession();
        renderSettingsMenu();
      }
    });
  });
  
  // Event-Handler für Dropdowns
  const dropdownElements = settingsPanel.querySelectorAll(".settings-dropdown-select");
  dropdownElements.forEach(select => {
    select.addEventListener("change", () => {
      const container = select.closest(".settings-dropdown");
      const settingId = container.dataset.settingId;
      const newValue = parseFloat(select.value);
      
      if (settingId === "fontScale") {
        applyFontScale(newValue);
        setTimeout(adjustSidebarForTabs, 50);
      } else if (settingId === "iconScale") {
        applyImageScale(newValue);
      }
      renderSettingsMenu();
      debouncedSaveSession();
    });
  });
}

// Settings-Panel wird durch renderSettingsMenu() gefüllt (keine alten Checkboxes mehr)

document.querySelectorAll(".nav-pill").forEach(btn => {
  btn.addEventListener("click", async () => {
    document.querySelectorAll(".nav-pill").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    state.mode = btn.dataset.view;
    
    if (state.mode === "settings") {
      showSettingsPanel();
    } else {
      showStreamsContent();
      state.selCat = state.selCatPerMode[state.mode] || null;
      state.selCh = state.selChPerMode[state.mode] || null;
      saveSession();
      $("search").value = "";
      // Scroll-Position der Kanalliste zurücksetzen beim Moduswechsel
      $("ch-list").scrollTop = 0;
      if (state.mode==="live")   await loadLiveChannels();
      if (state.mode==="vod")    await loadVOD();
      if (state.mode==="series") await loadSeries();
      if (state.mode==="radio")  await loadRadio();
      // Gespeicherte Kategorie wiederherstellen + zum aktiven Kanal scrollen
      await restoreCategoryAndScroll();
    }
  });
});

// Gespeicherte Kategorie aktivieren + zum spielenden Kanal scrollen
async function restoreCategoryAndScroll() {
  // Kategorie wiederherstellen und Kanalliste filtern
  if (state.selCat) {
    $("cat-list").querySelectorAll(".cat-item").forEach(el => {
      const isActive = el.dataset.id === state.selCat;
      el.classList.toggle("active", isActive);
      if (isActive) el.scrollIntoView({ block: "nearest" });
    });
    state.filtered = state.channels.filter(c => c.category_id === state.selCat);
    // Gefilterte Liste neu rendern (aus Cache → instant)
    if (state.mode === "vod") renderVODList(state.filtered, true);
    else if (state.mode === "series") renderSeriesList(state.filtered, true);
    else if (state.mode === "radio") renderRadioList(state.filtered, true);
    else renderChannels(state.filtered, true).catch(err => console.error("[renderChannels]", err));
  }
  if (state.mode === "series") await maybeOpenActiveSeries();
  // Alle aktiven Elemente konsistent zentrieren (identisch zum Rechtsklick-Toggle-Ablauf)
  scrollAllActive();
  
  // Auto-Resume: Nur im Live/Radio-Modus selectChannel() aufrufen
  // (VOD/Serien haben eigene Play-Logik; selectChannel() baut Live-URLs)
  if ((state.mode === "live" || state.mode === "radio") && state.selCh && state.filtered) {
    const channel = state.filtered.find(c => c.stream_id === state.selCh);
    if (channel) {
      // rAF abwarten: VirtualScroller._update() muss rendered-Map befüllen,
      // bevor refresh() aufgerufen wird — sonst findet refresh() nichts
      await new Promise(resolve => requestAnimationFrame(resolve));
      await selectChannel(channel);
    }
  }
}

// ── Tab-Verwaltung: Automatische Tab-Umschaltung basierend auf Kategorie ───

function setActiveTabForMode(mode) {
  // Bestimme den Tab basierend auf der Kategorie
  let targetPanel;
  if (mode === "live" || mode === "radio") {
    targetPanel = "now-next";  // EPG-Tab
  } else if (mode === "vod" || mode === "series") {
    targetPanel = "stream-info";  // Stream-Info-Tab
  } else {
    return;  // Unbekannte Kategorie
  }
  
  // Wechsle den aktiven Tab (wenn noch nicht aktiv)
  // switchPanel() handhabt alle UI-Updates und setzt state.activePanel
  if (state.activePanel !== targetPanel) {
    switchPanel(targetPanel);
    // Wenn Panel aufgeklappt: Bounds neu berechnen (Panel-Inhalt könnte unterschiedliche Höhe haben)
    if (state.ui.info && !state.ui.infoCollapsed) {
      sendBounds();
    }
  }
}

// ── Live TV ───────────────────────────────────────────────────────────────────

async function loadLiveChannels() {
  epgLog("[LOAD] loadLiveChannels");
  // Verstecke alte VOD/Series Stream-Info
  renderVODInfoPanel(null);
  if (state._apiCache.live) {
    epgLog("[LOAD] live: aus Cache");
    const c = state._apiCache.live;
    state.categories = c.cats; state.channels = c.streams;
    state.filtered = state.selCat ? c.streams.filter(ch => ch.category_id === state.selCat) : c.streams;
    renderCats(c.cats); renderChannels(state.filtered, true).catch(err => console.error("[renderChannels]", err));
    setActiveTabForMode("live");
    return;
  }
  
  // FEHLERBEHANDLUNG: Null-Check für state.client
  if (!state.client) {
    epgLog("[LOAD] FEHLER: state.client ist null");
    $("ch-list").innerHTML='<div class="cat-item" style="color:var(--red);padding:12px">Keine Verbindung</div>';
    hideRenderOverlay();
    setActiveTabForMode("live");
    return;
  }
  
  showRenderOverlay("Lade Live-Kanäle…");
  try {
    // FIX: Timeout-Protection für API-Calls (15s Limit)
    const [cats, streams] = await Promise.all([
      withTimeout(state.client.getLiveCategories(), 15000, "[LOAD] Live-Categories timeout"),
      withTimeout(state.client.getLiveStreams(), 15000, "[LOAD] Live-Streams timeout")
    ]);
    epgLog("[LOAD] live: " + streams.length + " Kanäle geladen");
    state._apiCache.live = { cats, streams };
    state.categories = cats; state.channels = streams; state.filtered = streams;
    renderCats(cats);
    // FIX: Await renderChannels statt Fire-and-Forget (verhindert Race Conditions)
    await renderChannels(streams).catch(err => epgLog("[renderChannels] Error: " + err.message));
  } catch (err) {
    epgLog("[LOAD] FEHLER: " + (err.message || err));
    $("ch-list").innerHTML='<div class="cat-item" style="color:var(--red);padding:12px">Fehler beim Laden</div>';
  } finally {
    hideRenderOverlay();
    setActiveTabForMode("live");
  }
}

function renderCats(cats) {
  const allCatId = "";
  const activeCatId = state.selCat || allCatId;
  const catList = $("cat-list");
  catList.innerHTML =
    `<div class="cat-item${activeCatId === allCatId ? " active" : ""}" data-id="">Alle (${state.channels.length})</div>` +
    cats.map(c => `<div class="cat-item${activeCatId === c.category_id ? " active" : ""}" data-id="${c.category_id}">${c.category_name}</div>`).join("");

  // OPTIMIERUNG: Cache querySelectorAll Resultat um nicht bei jedem Click zu querien
  const catItems = catList.querySelectorAll(".cat-item");
  catItems.forEach(el => {
    // Hover-Prefetch: EPG für Top-50 Kanäle der Kategorie im Leerlauf vor-cachen
    el.addEventListener("mouseenter", () => {
      const id = el.dataset.id;
      const chs = id ? state.channels.filter(c => c.category_id === id).slice(0, 50) : state.channels.slice(0, 50);
      if (chs.length && _epgStoreReady) {
        const cb = () => _prefetchEPGForRange(chs, 0, chs.length);
        if ("requestIdleCallback" in window) requestIdleCallback(cb, { timeout: 2000 });
        else setTimeout(cb, 300);
      }
    }, { passive: true });
    el.addEventListener("click", () => {
      // Entferne active von allen cat-items
      catItems.forEach(x => x.classList.remove("active"));
      el.classList.add("active");
      const id = el.dataset.id;
      state.selCat  = id || null;
      state.selCatPerMode[state.mode] = state.selCat;
      saveSession();
      state.filtered = id ? state.channels.filter(c => c.category_id === id) : state.channels;
      if (state.mode === "series") renderSeriesList(state.filtered);
      else if (state.mode === "vod") renderVODList(state.filtered);
      else if (state.mode === "radio") renderRadioList(state.filtered);
      else renderChannels(state.filtered).catch(err => console.error("[renderChannels]", err));
      // Nach Render: alle aktiven Elemente konsistent zentrieren (identisch zum Rechtsklick-Toggle)
      scrollAllActive();
    });
  });
}

// Zum aktuell wiedergegebenen Kanal in der Senderliste scrollen
function scrollToActiveChannel() {
  setTimeout(() => {
    const idx = state.filtered ? state.filtered.findIndex(c => c.stream_id === state.selCh) : -1;
    // Virtual Scroller: scrollToIndex() auch wenn Item nicht im DOM ist
    if (idx >= 0 && _currentVirtualScroller) {
      _currentVirtualScroller.scrollToIndex(idx, state.autoScroll ? "smooth" : "instant");
      return;
    }
    // Fallback: DOM-Suche für kleine Listen (kein Virtual Scroller)
    const active = $("ch-list").querySelector(".ch-item.active");
    if (active) {
      const behavior = state.autoScroll ? { block: "center", behavior: "smooth" } : { block: "nearest" };
      active.scrollIntoView(behavior);
    }
  }, 50);
}

function scrollToActiveCategory() {
  setTimeout(() => {
    const activeCat = $("cat-list").querySelector(".cat-item.active");
    if (activeCat) {
      const behavior = state.autoScroll ? { block: "center", behavior: "smooth" } : { block: "nearest" };
      activeCat.scrollIntoView(behavior);
    }
  }, 50);
}

function scrollToActiveSeriesSeason() {
  setTimeout(() => {
    const container = $("ch-list");
    if (!container) return;
    const activeEpisode = container.querySelector(".ch-item.active[data-ep-id]");
    const activeSeries = container.querySelector(".ch-item.active[data-type='series']");
    const active = activeEpisode || activeSeries || container.querySelector(".ch-item.active");
    if (active) {
      const behavior = state.autoScroll ? { block: "center", behavior: "smooth" } : { block: "nearest" };
      active.scrollIntoView(behavior);
    }
  }, 50);
}

// Einheitlicher Scroll-Einstiegspunkt — spiegelt exakt den Rechtsklick-Toggle-Ablauf
// Ruft alle Scroll-Funktionen in konsistenter Reihenfolge auf
function scrollAllActive() {
  scrollToActiveChannel();       // ch-list: Live/VOD/Serien — zentriert gemäß autoScroll
  scrollToActiveCategory();      // cat-list: aktive Kategorie zentrieren
  scrollToActiveSeriesSeason();  // Episode/Serien-Item zentrieren (respektiert autoScroll)
  scrollToActiveEpgEntry();      // EPG-Panel: aktuellen Eintrag sichtbar machen
}

function scrollToActiveEpgEntry() {
  if (!state.ui.info) return;
  const container = $("epg-content");
  if (!container) return;
  const activeRow = container.querySelector(".epg-active");
  if (activeRow) activeRow.scrollIntoView({ block: "nearest" });
}

async function maybeOpenActiveSeries() {
  if (state.mode !== "series" || !state.selSeriesId || !state.selEpisodeId) return;
  const series = state.channels.find(c => String(c.series_id) === String(state.selSeriesId));
  if (!series) return;
  await openSeries(series, true);
}

// ── Chunked Rendering: große Listen in Blöcken rendern ohne UI zu blockieren ─

async function renderChunked(container, items, buildItem, chunkSize = 80, instant = false) {
  container.innerHTML = "";
  const taskId = ++state._renderTaskId;

  // Overlay nur bei großen Listen anzeigen (> 500 Items)
  const showOverlay = items.length > 500;
  if (showOverlay) showRenderOverlay("Lade Liste…");

  for (let i = 0; i < items.length; i += chunkSize) {
    // Abbrechen, wenn ein neuer Render-Task gestartet wurde
    if (taskId !== state._renderTaskId) {
      if (showOverlay) hideRenderOverlay();
      return;
    }

    const chunk = items.slice(i, i + chunkSize);
    const frag = document.createDocumentFragment();
    const div = document.createElement("div");
    div.innerHTML = chunk.map((item, idx) => buildItem(item, i + idx)).join("");
    while (div.firstChild) frag.appendChild(div.firstChild);
    container.appendChild(frag);

    // UI atmen lassen — mit setTimeout für bessere Responsivität
    if (!instant && i + chunkSize < items.length) {
      await new Promise(resolve => setTimeout(resolve, 1));
    }
  }

  if (showOverlay) hideRenderOverlay();
}

// ── Zeitfenster-EPG Logik: Vergleiche start/end mit aktueller Zeit ──

function parseEPGTimestamp(val) {
  if (!val) return null;
  // Unterstützt Unix-Timestamps und ISO-Strings
  const num = Number(val);
  if (!isNaN(num) && num > 0) {
    if (num < 1e10) return num * 1000; // Unix-Sekunden → Millisekunden
    return num; // Millisekunden
  }
  // ISO-String oder anderes Format
  try {
    return new Date(String(val)).getTime();
  } catch {
    return null;
  }
}

function getEPGEntryAtNow(entries) {
  if (!Array.isArray(entries) || !entries.length) return null;
  const now = Date.now();
  
  // Finde den Eintrag bei dem: start <= now < end
  for (const entry of entries) {
    if (!entry) continue;
    
    const startMs = (entry.start_timestamp || 0) * 1000;
    const endMs = (entry.stop_timestamp || 0) * 1000;
    
    if (startMs === 0 || endMs === 0) continue;
    
    // Zeitfenster-Check mit Puffer (±1 Sekunde für Rounding-Fehler)
    if (startMs - 1000 <= now && now < endMs + 1000) {
      return entry;
    }
  }
  
  return null;
}

/**
 * Sucht aktuellen laufenden EPG-Titel aus dem Store
 * Mit Fallback-Candidates: epg_channel_id → channel_id → name
 * @param {object} ch - Channel-Objekt
 * @returns {string|null} Aktueller Titel oder null
 */
function getCurrentEPGTitleFromStore(ch) {
  if (!_epgStoreReady || !ch) return null;
  
  const now = Date.now() / 1000;  // Unix-Sekunden
  const candidates = [
    ch.epg_channel_id,
    ch.channel_id,
    ch.name
  ].filter(c => c);  // Filtere undefined/null
  
  for (const candidate of candidates) {
    const entries = getEPGForChannel(candidate);
    if (!entries || entries.length === 0) continue;
    
    // Finde Eintrag der aktuell läuft (start <= now < stop)
    const current = entries.find(e => 
      typeof e.start_timestamp === "number" && 
      typeof e.stop_timestamp === "number" &&
      e.start_timestamp <= now && 
      now < e.stop_timestamp
    );
    
    if (current && current.title) {
      return current.title;  // Titel wird in decodeEPGTitle dekodiert
    }
  }
  
  return null;
}

// ── Einheitliche EPG-Titel-Dekodierung ────────────────────────────────────────
// Dies ist die SINGLE SOURCE OF TRUTH für Titel-Dekodierung
// Nutzt strikte Base64-Validierung + HTML-Entity-Dekodierung
function decodeEPGTitle(title) {
  if (!title || typeof title !== "string") return "";
  
  let decoded = title;
  const wasBase64 = isBase64String(title);
  
  // Schritt 1: Base64-Dekodierung (wenn Titel Base64 ist)
  if (wasBase64) {
    decoded = XtreamClient.decodeEPG(title);
  }
  
  // Schritt 2: HTML-Entity-Dekodierung (für &lt;, &gt;, &amp; etc.)
  if (decoded && typeof decoded === "string") {
    decoded = _decodeHtmlEntities(decoded);
  }
  
  return decoded;
}

/**
 * VEREINFACHT: Nur EPG-basiert
 * Wenn kein EPG-Eintrag vorhanden: leerer String
 * Keine Fallbacks auf channel.id, stream.id, "Live", etc.
 */
async function getChannelSubtitle(ch) {
  if (!ch || !ch.now || !ch.now.title) {
    // Kein EPG-Titel → Channel-Name als Fallback
    return ch?.name || "";
  }
  return decodeEPGTitle(ch.now.title);
}

// ── EVENT-BASIERTER Watchdog: Progressbar 100% → neuen SubTitle laden ──────
let _epgWatchdogInterval = null;
let _lastEpgRefreshPerChannel = new Map(); // stream_id → timestamp
let _lastProgressCache = new Map(); // stream_id → progress %
let _streamFailDebounceTimer = null; // Watchdog: Stream-Ausfall Debounce

function startSubtitleWatchdog() {
  if (_epgWatchdogInterval) return;
  
  console.log("[EPG-WATCHDOG] Started (event-based on 100% progress)");
  _epgWatchdogInterval = setInterval(() => {
    if (!state.channels || !state.channels.length) return;
    if (state.mode !== "live") return;
    
    // Sichtbare Elements snapshot — NodeList einmalig aufnehmen
    const visibleElements = document.querySelectorAll("#ch-list .ch-item[data-stream-id]");
    if (!visibleElements.length) return;
    
    // In requestAnimationFrame ausführen → kein Layout-Thrashing im JS-Tick
    requestAnimationFrame(() => {
      const now = Date.now();
      for (const el of visibleElements) {
        const streamId = +el.dataset.streamId;
        const ch = state.channels.find(c => c.stream_id === streamId);
        if (!ch || !ch.now) continue;
        
        // Aktualisiere Progressbar + % Text
        updateProgressBar(ch);
        
        // TRIGGER: Falls Progressbar 100% erreicht → EPG-Reload (max. 1×/min)
        const progress = _lastProgressCache.get(streamId) || 0;
        if (progress >= 100) {
          const lastRefresh = _lastEpgRefreshPerChannel.get(streamId) || 0;
          if (now - lastRefresh > 60000) {
            const chName = ch.name || "Unknown";
            const showName = ch.now?.title || "—";
            console.log(`[EPG-WATCHDOG] 100% für "${chName}" | "${showName}" → triggere EPG-Reload`);
            _lastEpgRefreshPerChannel.set(streamId, now);
            updateChannelEPGAsync(ch);
          }
        }
      }
    });
  }, 1000); // 1 Sekunde für responsive Progressbar-Updates
}

function stopSubtitleWatchdog() {
  if (_epgWatchdogInterval) {
    clearInterval(_epgWatchdogInterval);
    _epgWatchdogInterval = null;
    console.log("[EPG-WATCHDOG] Stopped");
  }
}

function startEPGAutoUpdater() {
  if (_epgGlobalUpdateInterval) return;
  
  console.log("[EPG-UPDATER] Started (60s interval)");
  _epgGlobalUpdateInterval = setInterval(async () => {
    if (!state.channels || !state.channels.length) return;
    
    // Alle sichtbaren Kanäle durchlaufen und asynchron updaten
    for (const ch of state.channels) {
      if (!ch.stream_id) continue;
      
      // Nur updateren falls nicht zu alt gecacht
      const now = Date.now();
      const age = ch._epgLastFetch ? (now - ch._epgLastFetch) : Infinity;
      if (age < 50000) continue; // Weniger als 50s alt: skippen
      
      updateChannelEPGAsync(ch);
    }
  }, 60000); // 60 Sekunden
}

function stopEPGAutoUpdater() {
  if (_epgGlobalUpdateInterval) {
    clearInterval(_epgGlobalUpdateInterval);
    _epgGlobalUpdateInterval = null;
    console.log("[EPG-UPDATER] Stopped");
  }
}

/**
 * Aktualisiert die Progressbar für einen Kanal (Start→Stop Fortschritt)
 * Zeigt auch % Wert neben der Progressbar an
 * @param {object} ch - Channel-Objekt
 */
function updateProgressBar(ch) {
  const wrap = ch?.stream_id != null
    ? document.querySelector(`.ch-item[data-stream-id="${ch.stream_id}"] .ch-progress-wrap`)
    : null;
  
  if (!ch || !ch.now) {
    if (wrap) wrap.style.display = "none";
    return;
  }
  
  const now = Date.now() / 1000;
  const start = ch.now.start_timestamp || 0;
  const stop = ch.now.stop_timestamp || 0;
  
  if (start <= 0 || stop <= 0 || stop <= start) {
    if (wrap) wrap.style.display = "none";
    return;
  }
  
  if (wrap) wrap.style.display = "flex";
  
  // Berechne Prozentanteil: (now - start) / (stop - start) * 100
  const progress = Math.max(0, Math.min(100, ((now - start) / (stop - start)) * 100));
  
  // Cache Progress für 100%-Detection im Watchdog
  _lastProgressCache.set(ch.stream_id, progress);
  
  // Update DOM .ch-progress-fill für diesen Channel
  const progressFill = document.querySelector(
    `.ch-item[data-stream-id="${ch.stream_id}"] .ch-progress-fill`
  );
  if (progressFill) {
    progressFill.style.width = progress + "%";
  }
  
  // Update Progressbar % Text (neben dem Balken)
  const progressPercent = document.querySelector(
    `.ch-item[data-stream-id="${ch.stream_id}"] .ch-progress-percent`
  );
  if (progressPercent) {
    progressPercent.textContent = Math.round(progress) + "%";
  }
}

/**
 * Berechnet und speichert ch.now (aktueller EPG-Eintrag mit ▶-Symbol)
 * @param {object} ch - Channel-Objekt
 * @param {array} entries - EPG-Einträge (optional, nutzt sonst EPG-Store)
 */
function updateChannelNow(ch, entries) {
  if (!ch) return;
  
  let current = null;
  
  // Falls entries übergeben: nutze diese (z.B. von API)
  if (Array.isArray(entries) && entries.length > 0) {
    current = getEPGEntryAtNow(entries);
  } 
  // Sonst: nutze EPG-Store
  else if (_epgStoreReady) {
    const candidates = [ch.epg_channel_id, ch.channel_id, ch.name].filter(c => c);
    for (const candidate of candidates) {
      const storeEntries = getEPGForChannel(candidate);
      if (storeEntries && storeEntries.length > 0) {
        current = getEPGEntryAtNow(storeEntries);
        if (current) break;
      }
    }
  }
  
  // Speichere ch.now (Objekt oder null)
  ch.now = current || null;
  
  // Setze ch.now_playing_title (für UI-Label und Fallbacks)
  if (current && current.title) {
    ch.now_playing_title = XtreamClient.decodeEPG(current.title);
  } else {
    ch.now_playing_title = ch.epg_channel_id || "Live";
  }
}

async function updateChannelEPGAsync(ch) {
  if (!state.client || !ch.stream_id) return;
  
  try {
    // Abrufen ohne zu blocken
    const entries = await state.client.getEPG(ch.stream_id, 50);
    if (!Array.isArray(entries) || !entries.length) return;
    
    // oldSubtitle VOR updateChannelNow() sichern – danach wäre er bereits überschrieben
    const oldSubtitle = ch.now_playing_title ?? null;
    
    // ch.now berechnen und speichern (der aktuelle EPG-Eintrag mit ▶-Symbol)
    updateChannelNow(ch, entries);
    updateProgressBar(ch);  // Update Progressbar nach EPG-Update
    
    const newSubtitle = ch.now_playing_title ?? "";
    
    // Cache immer aktualisieren
    ch._epgData = entries;
    ch._epgLastFetch = Date.now();
    
    // UI nur aktualisieren wenn sich der Subtitle tatsächlich geändert hat
    if (newSubtitle === oldSubtitle) return;
    
    // Zentrale Pipeline: Cache + DOM + Info-Panel synchron aktualisieren
    _commitEPGTitle(ch, newSubtitle);
  } catch (err) {
    console.warn("[EPG-UPDATER] Fehler für stream_id", ch.stream_id, err);
  }
}

// ── Virtual Scrolling für große Kanallisten ────────────────────────────────
// OPTIMIERUNG: Nur sichtbare Items rendern + Lazy-Load beim Scrollen
let _currentVirtualScroller = null;  // Global reference für Cleanup
let _activePlayUrl = null;           // URL die mpv gerade tatsächlich abspielt (gesetzt in onPlaying)

class VirtualChannelScroller {
  /**
   * Spacer-basierter Virtual Scroller.
   * Rendert nur sichtbare Items + Buffer — korrekte Scroll-Höhe dank Top/Bottom-Spacern.
   * Fragment-Batching: ein einziger Reflow pro Scroll-Event.
   */
  constructor(container, channels, renderFunc, itemHeight = 64) {
    this.container  = container;
    this.channels   = channels;
    this.renderFunc = renderFunc;
    this.itemHeight = itemHeight;
    this.bufferSize = 5;         // Extra-Items über/unter dem Viewport
    this.rendered   = new Map(); // idx → DOM-Element
    this.scrollHandler = null;
    this.scrollTimer   = null;
    this._measured     = false;

    this._topSpacer = document.createElement("div");
    this._botSpacer = document.createElement("div");
    this._topSpacer.style.cssText = "flex-shrink:0;pointer-events:none";
    this._botSpacer.style.cssText = "flex-shrink:0;pointer-events:none";
    container.appendChild(this._topSpacer);
    container.appendChild(this._botSpacer);

    // Ersten Render nach Layout-Berechnung des Browsers auslösen
    requestAnimationFrame(() => this._update());

    this.scrollHandler = () => {
      if (this.scrollTimer) clearTimeout(this.scrollTimer);
      this.scrollTimer = setTimeout(() => this._update(), 40);
    };
    container.addEventListener("scroll", this.scrollHandler, { passive: true });
  }

  _update() {
    const { container, channels, bufferSize } = this;
    const total = channels.length;
    if (!total) return;

    // Auto-Measure: echte DOM-Höhe nach erstem Render nutzen
    if (!this._measured && this.rendered.size > 0) {
      const h = this.rendered.values().next().value.getBoundingClientRect().height;
      if (h > 0) { this.itemHeight = h; this._measured = true; }
    }

    const ih      = this.itemHeight;
    const scrollTop = container.scrollTop;
    // Fallback wenn Container noch nicht gemessen (z.B. beim ersten _update() im Konstruktor)
    const viewH   = container.clientHeight || 600;
    const start   = Math.max(0, Math.floor(scrollTop / ih) - bufferSize);
    const end     = Math.min(total, Math.ceil((scrollTop + viewH) / ih) + bufferSize);

    // Spacer-Höhen → korrekter Scroll-Bereich ohne alle Items rendern zu müssen
    this._topSpacer.style.height = (start * ih) + "px";
    this._botSpacer.style.height = ((total - end) * ih) + "px";

    // Veraltete Items aus DOM und Map entfernen
    for (const [idx, el] of this.rendered) {
      if (idx < start || idx >= end) { el.remove(); this.rendered.delete(idx); }
    }

    // Fragment: alle sichtbaren Items in korrekter Reihenfolge zusammenstellen
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      if (this.rendered.has(i)) {
        frag.appendChild(this.rendered.get(i)); // Vorhandenes Element verschieben (kein Re-Render)
      } else {
        const el = this.renderFunc(channels[i], i);
        if (!el) continue;
        frag.appendChild(el);
        this.rendered.set(i, el);
      }
    }
    // Ein einziger Reflow: alle sichtbaren Items vor Bottom-Spacer einfügen
    container.insertBefore(frag, this._botSpacer);

    // EPG-Prefetch für gerade sichtbaren Bereich anstoßen
    scheduleEPGPrefetch(channels, start, end);
  }

  /** Scrollt zum Item mit Index idx (funktioniert auch wenn Item nicht im DOM ist) */
  scrollToIndex(idx, behavior = "smooth") {
    if (idx < 0 || idx >= this.channels.length) return;
    const targetTop = idx * this.itemHeight;
    const viewH = this.container.clientHeight;
    this.container.scrollTo({ top: Math.max(0, targetTop - viewH / 2), behavior });
  }

  /** Erzwingt Neu-Render eines einzelnen Items (z.B. nach Active-Wechsel) */
  refresh(idx) {
    const old = this.rendered.get(idx);
    if (!old) return;
    const el = this.renderFunc(this.channels[idx], idx);
    if (el) { old.replaceWith(el); this.rendered.set(idx, el); }
  }

  /** Ersetzt die Datenliste und erzwingt vollständigen Neu-Render (für Suche/Filterung) */
  setItems(newItems) {
    this.channels = newItems;
    this.rendered.clear();
    this._topSpacer.style.height = "0px";
    this._botSpacer.style.height = "0px";
    this.container.scrollTop = 0;
    this._update();
  }

  destroy() {
    if (this.scrollHandler) this.container.removeEventListener("scroll", this.scrollHandler);
    if (this.scrollTimer)   clearTimeout(this.scrollTimer);
    this._topSpacer.remove();
    this._botSpacer.remove();
    this.rendered.clear();
  }
}

async function renderChannels(channels, cached = false) {
  const cl = $("ch-list");
  if (!channels.length) {
    cl.innerHTML = '<div class="cat-item" style="color:var(--text2);padding:12px">Keine Kanäle</div>';
    return;
  }

  // CLEANUP: Alte VirtualChannelScroller-Instanz aufräumen
  if (_currentVirtualScroller) {
    _currentVirtualScroller.destroy();
    _currentVirtualScroller = null;
  }

  // Delegat-Listener entfernen (bleiben sonst am Container hängen, da innerHTML sie nicht entfernt)
  cl.removeEventListener("click", _vodClickDelegate);
  cl.removeEventListener("click", _seriesClickDelegate);

  // WICHTIG: Container KOMPLETT leeren (innerHTML entfernt automatisch alle Event-Listener)
  // Nicht ineffizient mit while-Schleife + cloneNode arbeiten!
  cl.innerHTML = '';
  cl.scrollTop = 0;  // Scroll position zurücksetzen

  // OPTIMIERUNG: Virtual Scrolling für 100+ Kanäle (sonst normales Rendering)
  if (channels.length > 100) {
    // Render factory function
    const renderItem = (ch, i) => {
      const abbr = ch.name.replace(/[^A-Z0-9]/gi, "").slice(0, 3).toUpperCase() || "CH";
      const hue = (ch.stream_id * 47) % 360;
      const isPlaying = state.selCh === ch.stream_id;
      
      const el = document.createElement("div");
      el.className = `ch-item has-num${isPlaying ? " active" : ""}`;
      el.dataset.idx = i;
      el.dataset.streamId = ch.stream_id;
      el.innerHTML = `
        <span class="ch-num">${isPlaying ? "▶" : ch.num}</span>
        ${imgTag(ch.stream_icon, "ch-icon-img", hue, abbr)}
        <div class="ch-info"><div class="ch-name">${ch.name}</div><div class="ch-now"></div><div class="ch-progress-wrap" style="display:none;gap:6px;align-items:center"><div class="ch-progress-bar"><div class="ch-progress-fill" style="width:0%"></div></div><span class="ch-progress-percent">0%</span></div></div>
        <div class="live-dot"></div>
      `;
      el.addEventListener("click", () => selectChannel(state.filtered[+el.dataset.idx], { scroll: false }));
      return el;
    };

    // Use Virtual Scroller (nur sichtbare Items + Buffer)
    _currentVirtualScroller = new VirtualChannelScroller(cl, channels, renderItem);
    
    // After virtual list init: async load subtitles + scroll to active item
    requestAnimationFrame(() => {
      if (_epgStoreReady) {
        refreshAllChannelSubtitlesChunked(channels);
      }
      // Zum aktiven Kanal scrollen (macht ▶ sichtbar) und dann Resume-Play auslösen

      scrollAllActive();
    });
  } else {
    // Für kleine Listen (< 100): Normales Chunked Rendering
    await renderChunked(cl, channels, (ch, i) => {
      const abbr = ch.name.replace(/[^A-Z0-9]/gi, "").slice(0, 3).toUpperCase() || "CH";
      const hue = (ch.stream_id * 47) % 360;
      const isPlaying = state.selCh === ch.stream_id;
      return `<div class="ch-item has-num${isPlaying ? " active" : ""}" data-idx="${i}" data-stream-id="${ch.stream_id}">
        <span class="ch-num">${isPlaying ? "▶" : ch.num}</span>
        ${imgTag(ch.stream_icon, "ch-icon-img", hue, abbr)}
        <div class="ch-info"><div class="ch-name">${ch.name}</div><div class="ch-now"></div><div class="ch-progress-wrap" style="display:none;gap:6px;align-items:center"><div class="ch-progress-bar"><div class="ch-progress-fill" style="width:0%"></div></div><span class="ch-progress-percent">0%</span></div></div>
        <div class="live-dot"></div>
      </div>`;
    }, 200, cached);

    cl.querySelectorAll(".ch-item").forEach(el => el.addEventListener("click", () => selectChannel(state.filtered[+el.dataset.idx], { scroll: false })));
    maybePlaySelectedItem();

    // Subtitel laden
    if (_epgStoreReady) {
      refreshAllChannelSubtitlesChunked(channels);
    }
    
    // Starte Watchdog für SubTitle + Progressbar Updates
    startSubtitleWatchdog();
  }
}

let _selectChannelGuard = false;  // Verhindert Doppel-play() ohne Race-Condition

async function selectChannel(ch, opts = {}) {
  renderVODInfoPanel(null);
  state.selSeriesId = null;
  state.selEpisodeId = null;
  const prevSelCh = state.selCh; // vorherige Auswahl für gezieltes Refresh merken
  state.selCh = ch.stream_id;
  state.selChPerMode[state.mode] = ch.stream_id;
  state.currentEpgChannelId = ch.epg_channel_id || ch.name || null;
  debouncedSaveSession();
  $("overlay-title").textContent = ch.name; $("overlay-sub").textContent = "Startet…";
  
  const chList = $("ch-list");
  let activeEl = null;

  if (_currentVirtualScroller) {
    // VirtualScroller: refresh() tauscht nur das betroffene DOM-Element aus
    // → renderItem() prüft state.selCh → setzt active-Klasse korrekt
    if (prevSelCh !== ch.stream_id) {
      const prevIdx = state.filtered.findIndex(c => c.stream_id === prevSelCh);
      if (prevIdx >= 0) _currentVirtualScroller.refresh(prevIdx);
    }
    const newIdx = state.filtered.findIndex(c => c.stream_id === ch.stream_id);
    if (newIdx >= 0) {
      _currentVirtualScroller.refresh(newIdx);
      activeEl = chList.querySelector(`.ch-item[data-stream-id="${ch.stream_id}"]`);
      // FALLBACK: refresh() hat nichts getan (rendered-Map leer/veraltet) → direkte DOM-Klasse
      if (activeEl && !activeEl.classList.contains("active")) {
        chList.querySelectorAll(".ch-item.active").forEach(el => el.classList.remove("active"));
        activeEl.classList.add("active");
      }
      // Auto-Scroll nur wenn aktiviert und nicht via direkten Klick ausgelöst
      if (state.autoScroll && opts.scroll !== false) {
        _currentVirtualScroller.scrollToIndex(newIdx, "smooth");
      }
    }
  } else {
    // Kleine Liste (< 100 Items): klassische DOM-Manipulation
    chList.querySelectorAll(".ch-item.active").forEach(el => el.classList.remove("active"));
    activeEl = chList.querySelector(`.ch-item[data-stream-id="${ch.stream_id}"]`);
    if (activeEl) {
      activeEl.classList.add("active");
      if (state.autoScroll && opts.scroll !== false) {
        activeEl.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }
  }

  if (activeEl) {
    
    // EPG-Titel sofort via Pipeline schreiben (nutzt Cache, kein doppelter EPG-Lookup)
    if (_epgStoreReady) {
      try {
        let title = getChannelSubtitleFromCache(ch.stream_id);
        if (!title) {
          title = await getChannelSubtitle(ch); // Cache-Miss: EPG-Store abfragen
        }
        _commitEPGTitle(ch, title || "");
      } catch (err) {
        epgLog("[SELECT] _commitEPGTitle failed: " + (err?.message || err));
      }
    }
  }
  $("inf-codec").textContent = "H.264 / NV12"; $("inf-audio").textContent = "AAC";
  $("inf-proto").textContent = "Auto"; $("inf-gpu").textContent = "DXVA2 / VAAPI";
  $("inf-profile").textContent = "–";
  $("inf-mpv").textContent = "–";
  $("inf-fmt").textContent = "–";
  loadEPG(ch.stream_id);
  const url=state.client.liveUrl(ch.stream_id);
  state.lastPlayInfo = { url, title: ch.name };
  epgLog("[SELECT] channel: " + ch.name);
  // Flag verhindert maybePlaySelectedItem() Doppel-play() OHNE Race-Condition
  _selectChannelGuard = true;
  queuePlay(url, ch.name);
  // Reset Guard nach einiger Zeit (Falls User zu schnell erneut klickt)
  setTimeout(() => { _selectChannelGuard = false; }, 200);
}

// ── Kontextmenü: Nur im Info-Panel erlauben (Text kopieren) ────────────────────

document.addEventListener("contextmenu", (e) => {
  const infoPanel = $("info-panel");
  
  // Toggle Auto-Scroll bei Rechtsklick im Info-Panel
  if (infoPanel && infoPanel.contains(e.target)) {
    state.autoScroll = !state.autoScroll;
    console.log("[AUTO-SCROLL] Toggled: " + (state.autoScroll ? "ON" : "OFF"));
    const feedback = state.autoScroll ? "✓ Auto-Scroll: EIN" : "✗ Auto-Scroll: AUS";
    if ($("overlay-sub")) $("overlay-sub").textContent = feedback;
    setTimeout(() => {
      if ($("overlay-sub")) $("overlay-sub").textContent = "";
    }, 2000);
    
    // Nach Toggle: Sofort zum aktiven Element scrollen (wenn Auto-Scroll aktiviert)
    if (state.autoScroll) {
      scrollAllActive();
    }
    
    // Erlauben: Standard Browser-Kontextmenü wird auch angezeigt
    return;
  }
  
  // Nicht im Info-Panel: Kontextmenü verhindern
  e.preventDefault();
});

// ── Info-Store: Cache geparste Xtream-API Infos, Title-Match = no-reload ──────

class XtreamInfoStore {
  constructor(maxSize = 500) {
    this.maxSize = maxSize;
    this.store = new Map();  // key: stream_id, value: { title, parsed_info, timestamp }
    this.titleIndex = new Map();  // key: title_hash, value: stream_id
  }
  
  _hashTitle(title) {
    // Einfacher Hash: für Title-Deduplication
    return title ? title.trim().toLowerCase().substring(0, 50) : "";
  }
  
  get(streamId) {
    if (!this.store.has(streamId)) return null;
    const entry = this.store.get(streamId);
    // TTL: 30 Minuten
    if (Date.now() - entry.timestamp > 30 * 60 * 1000) {
      this.store.delete(streamId);
      return null;
    }
    return entry.parsed_info;
  }
  
  set(streamId, title, parsedInfo) {
    if (!streamId) return;
    
    // Entferne alten Eintrag falls vorhanden
    if (this.store.has(streamId)) {
      const oldTitle = this._hashTitle(this.store.get(streamId).title);
      this.titleIndex.delete(oldTitle);
      this.store.delete(streamId);
    }
    
    // Wenn voll: ältesten Eintrag löschen
    if (this.store.size >= this.maxSize) {
      const firstKey = this.store.keys().next().value;
      const oldEntry = this.store.get(firstKey);
      const oldTitleHash = this._hashTitle(oldEntry.title);
      this.titleIndex.delete(oldTitleHash);
      this.store.delete(firstKey);
    }
    
    // Speichere neuen Eintrag
    const titleHash = this._hashTitle(title);
    this.store.set(streamId, {
      title,
      parsed_info: parsedInfo,
      timestamp: Date.now()
    });
    this.titleIndex.set(titleHash, streamId);
  }
  
  getByTitle(title) {
    // Title-Match: keine neue API-Anfrage wenn bereits gecacht
    const titleHash = this._hashTitle(title);
    const streamId = this.titleIndex.get(titleHash);
    if (streamId) {
      return this.get(streamId);
    }
    return null;
  }
  
  clear() {
    this.store.clear();
    this.titleIndex.clear();
  }
}

const _xtreamInfoStore = new XtreamInfoStore(500);

// ── VOD / Serien Persistent Meta-Store (localStorage, TTL 24h) ───────────────
const _VOD_STORE_TTL   = 24 * 60 * 60 * 1000;  // 24 Stunden
const _SERIES_STORE_TTL = 24 * 60 * 60 * 1000;
let _vodMetaStore    = new Map();  // stream_id  → { info, timestamp }
let _seriesMetaStore = new Map();  // series_id  → { info, timestamp }
let _persistDebounce = null;

function _vodStoreKey()    { return `xs_vod_meta_${state.profile?.id || "default"}`; }
function _seriesStoreKey() { return `xs_series_meta_${state.profile?.id || "default"}`; }

function _loadMetaStores() {
  try {
    const vRaw = localStorage.getItem(_vodStoreKey());
    if (vRaw) _vodMetaStore = new Map(JSON.parse(vRaw));
  } catch { _vodMetaStore = new Map(); }
  try {
    const sRaw = localStorage.getItem(_seriesStoreKey());
    if (sRaw) _seriesMetaStore = new Map(JSON.parse(sRaw));
  } catch { _seriesMetaStore = new Map(); }
}

function _persistMetaStores() {
  if (_persistDebounce) clearTimeout(_persistDebounce);
  _persistDebounce = setTimeout(() => {
    _persistDebounce = null;
    try {
      // Veraltete Einträge vor dem Schreiben bereinigen
      const now = Date.now();
      for (const [k, v] of _vodMetaStore)    if (now - v.timestamp > _VOD_STORE_TTL)    _vodMetaStore.delete(k);
      for (const [k, v] of _seriesMetaStore) if (now - v.timestamp > _SERIES_STORE_TTL) _seriesMetaStore.delete(k);
      localStorage.setItem(_vodStoreKey(),    JSON.stringify([..._vodMetaStore]));
      localStorage.setItem(_seriesStoreKey(), JSON.stringify([..._seriesMetaStore]));
    } catch (e) {
      // QuotaExceededError: älteste Hälfte löschen und erneut versuchen
      if (e.name === "QuotaExceededError") {
        const vodArr = [..._vodMetaStore].sort((a,b) => a[1].timestamp - b[1].timestamp);
        vodArr.slice(0, Math.floor(vodArr.length / 2)).forEach(([k]) => _vodMetaStore.delete(k));
        try { localStorage.setItem(_vodStoreKey(), JSON.stringify([..._vodMetaStore])); } catch {}
      }
    }
  }, 500);
}

async function _getVodInfoCached(streamId) {
  const cached = _vodMetaStore.get(streamId);
  if (cached && (Date.now() - cached.timestamp) < _VOD_STORE_TTL) return cached.info;
  // Cache-Miss: API abrufen
  const info = await state.client.getVODInfo(streamId);
  _vodMetaStore.set(streamId, { info, timestamp: Date.now() });
  _persistMetaStores();
  return info;
}

async function _getSeriesInfoCached(seriesId) {
  const cached = _seriesMetaStore.get(seriesId);
  if (cached && (Date.now() - cached.timestamp) < _SERIES_STORE_TTL) return cached.info;
  const info = await state.client.getSeriesInfo(seriesId);
  _seriesMetaStore.set(seriesId, { info, timestamp: Date.now() });
  _persistMetaStores();
  return info;
}

/**
 * Plant EPG-Subtitle-Prefetch für den sichtbaren Bereich + Buffer.
 * Wird vom VirtualChannelScroller nach jedem _update() aufgerufen.
 * Nutzt ausschließlich den lokalen epgStore (kein API-Call wenn Store vorhanden).
 *
 * @param {Array}  channels  – Aktuelle Kanalliste
 * @param {number} start     – Erster sichtbarer Index (optional, aus Scroller)
 * @param {number} end       – Letzter sichtbarer Index (optional, aus Scroller)
 */
function scheduleEPGPrefetch(channels, start = -1, end = -1) {
  if (_epgPrefetchScheduled || !_epgStoreReady || !channels?.length) return;
  _epgPrefetchScheduled = true;
  const cb = () => {
    _prefetchEPGForRange(channels, start, end);
    _epgPrefetchScheduled = false;
  };
  if ("requestIdleCallback" in window) requestIdleCallback(cb, { timeout: 1000 });
  else setTimeout(cb, 200);
}

/**
 * Befüllt den Subtitle-Cache für alle Kanäle im angegebenen Bereich aus epgStore.
 * Kein API-Call wenn epgStore bereits Einträge hat.
 * Schreibt via _commitEPGTitle (Cache + DOM + Info-Panel synchron).
 */
function _prefetchEPGForRange(channels, start, end) {
  const now = Date.now() / 1000;
  const ih  = (_currentVirtualScroller?.itemHeight) || 64;
  const cl  = $("ch-list");
  // Berechne Bereich aus Scroll-Position wenn kein Bereich übergeben
  if (start < 0 || end < 0) {
    const viewH = cl.clientHeight;
    start = Math.max(0, Math.floor(cl.scrollTop / ih) - 10);
    end   = Math.min(channels.length, Math.ceil((cl.scrollTop + viewH) / ih) + 10);
  }
  let processed = 0;
  for (let i = start; i < end; i++) {
    const ch = channels[i];
    if (!ch || !ch.epg_channel_id) continue;
    // Bereits im Cache → überspringen
    if (getChannelSubtitleFromCache(ch.stream_id) !== null) continue;
    // EPG aus lokalem Store ermitteln
    const entries = getEPGForChannel(ch.epg_channel_id);
    if (entries.length) {
      const active = entries.find(e => now >= e.start_timestamp && now < e.stop_timestamp);
      ch.now = active || null;
      updateProgressBar(ch);
      const title = active?.title ? decodeEPGTitle(active.title) : (ch.name || "");
      _commitEPGTitle(ch, title);
      processed++;
    }
    // Kein API-Call — epgStore wird einmalig in initEPGStore() befüllt
  }
  if (processed > 0) epgLog(`[EPG-PREFETCH] ${processed} Titles gecacht (Bereich ${start}-${end})`);
}

// ── EPG ───────────────────────────────────────────────────────────────────────

const epgStore = new Map();
let _epgStoreReady = false;
let _epgChannelId = null;
let _epgStreamId = null;
let _epgEntries = [];     // Gespeicherte EPG-Daten für Live-Update
let _epgTimer = null;     // Periodischer Timer für aktive-Zeile-Update

// ── Channel-Subtitle Cache (LRU mit Max 100 entries) ────────────────────────
class LRUSubtitleCache {
  constructor(maxSize = 500, ttlMs = 300_000) {
    this.maxSize = maxSize;
    this.ttlMs   = ttlMs;   // Standard: 5 Minuten
    this.cache   = new Map();
  }

  get(streamId) {
    if (!this.cache.has(streamId)) return null;
    const entry = this.cache.get(streamId);
    if (Date.now() - entry.timestamp < this.ttlMs) {
      this.cache.delete(streamId);
      this.cache.set(streamId, entry); // Move-to-end (LRU)
      return entry.title;
    }
    this.cache.delete(streamId);
    return null;
  }

  set(streamId, title) {
    if (this.cache.has(streamId)) this.cache.delete(streamId);
    if (this.cache.size >= this.maxSize) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(streamId, { title, timestamp: Date.now() });
  }

  invalidate(streamId) { this.cache.delete(streamId); }
  clear()              { this.cache.clear(); }
}

const _channelSubtitleStore = new LRUSubtitleCache(500, 300_000); // 500 Einträge, 5 Min TTL

/**
 * Zentrale EPG-Titel-Pipeline: schreibt Subtitle-Cache, Channel-Objekt,
 * DOM-Label (falls gerendert) und — wenn Kanal aktiv — live das Info-Panel.
 * Alle Schreib-Pfade laufen über diese eine Funktion.
 *
 * @param {object} ch    – Channel-Objekt aus state.channels
 * @param {string} title – Dekodierter EPG-Titel (leer = kein Programm)
 */
function _commitEPGTitle(ch, title) {
  if (!ch) return;
  // 1. Cache
  _channelSubtitleStore.set(ch.stream_id, title);
  // 2. Channel-Objekt
  ch.now_playing_title = title;
  // 3. DOM-Label (nur wenn Element im virtuellen Viewport gerendert)
  const el = document.querySelector(`#ch-list .ch-item[data-stream-id="${ch.stream_id}"]`);
  if (el) {
    const label = el.querySelector(".ch-now");
    if (label && label.textContent !== title) label.textContent = title;
  }
  // 4. Live-Update des aktiven Kanals: overlay-sub + ggf. EPG-Panel-Titel
  if (ch.stream_id === state.selCh) {
    const sub = $("overlay-sub");
    if (sub && sub.textContent !== title && title) sub.textContent = title;
  }
}

function parseXMLTVTime(s) {
  if (!s) return 0;
  const m = s.trim().match(/^([0-9]{4})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})(?:([+-])([0-9]{2})([0-9]{2})?|Z)?$/i);
  if (!m) return 0;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10) - 1;
  const day = parseInt(m[3], 10);
  const hour = parseInt(m[4], 10);
  const minute = parseInt(m[5], 10);
  const second = parseInt(m[6], 10);
  const sign = m[7];
  const tzHour = m[8] ? parseInt(m[8], 10) : 0;
  const tzMin = m[9] ? parseInt(m[9], 10) : 0;
  const utcMs = Date.UTC(year, month, day, hour, minute, second);
  if (!Number.isFinite(utcMs)) return 0;
  if (!sign) return Math.floor(utcMs / 1000);
  const offsetMinutes = tzHour * 60 + tzMin;
  const correctedMs = utcMs + (sign === "+" ? -offsetMinutes : offsetMinutes) * 60000;
  return Number.isFinite(correctedMs) ? Math.floor(correctedMs / 1000) : 0;
}

function parseXMLTV(xmlString) {
  const result = new Map();
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlString, "text/xml");
  
  // Fehler erkennen
  if (doc.querySelector("parsererror")) {
    epgLog("[XMLTV] Parser-Fehler erkannt");
    return result;
  }
  
  const progs = doc.querySelectorAll("programme");
  epgLog("[XMLTV] " + progs.length + " <programme> Elemente");
  
  let validCount = 0;
  let totalCount = 0;
  
  progs.forEach(p => {
    totalCount++;
    const ch = p.getAttribute("channel") || "";
    const start_timestamp = parseXMLTVTime(p.getAttribute("start") || "");
    const stop_timestamp = parseXMLTVTime(p.getAttribute("stop") || "");
    const title = p.querySelector("title")?.textContent || "";
    const desc = p.querySelector("desc")?.textContent || "";
    const imdbId = p.querySelector("imdb, imdb_id, imdbid")?.textContent || "";
    const imdbRating = p.querySelector("imdb_rating, rating")?.textContent || "";
    const imdbUrl = p.querySelector("imdb_url, imdburl, imdb_link")?.textContent || "";
    const genre = p.querySelector("genre")?.textContent || "";
    const year = p.querySelector("year, releasedate")?.textContent || "";
    
    // Erstelle Entry-Objekt
    const entry = {
      channel: ch,
      start_timestamp,
      stop_timestamp,
      title,
      description: desc,
      imdb_id: imdbId,
      imdb_rating: imdbRating,
      imdb_url: imdbUrl,
      genre,
      year,
      _source: "XMLTV"  // Debug-Marke
    };
    
    // Validiere mit validateEPGEntry
    if (!validateEPGEntry(entry)) {
      return;  // Ungültig - überspringen
    }
    
    validCount++;
    epgLog(`[EPG-SOURCE-XMLTV] "${title}" @ ${ch}`);
    if (!result.has(ch)) result.set(ch, []);
    result.get(ch).push(entry);
  });
  
  epgLog(`[XMLTV] ${validCount}/${totalCount} gültige Einträge`);
  
  result.forEach(entries => entries.sort((a, b) => a.start_timestamp - b.start_timestamp));
  return result;
}

function parseAPIEpg(listings) {
  const result = new Map();
  
  if (!Array.isArray(listings)) {
    epgLog("[API-EPG] Keine gültige Array - erhalten: " + typeof listings);
    return result;
  }
  
  let validCount = 0;
  let totalCount = 0;
  
  listings.forEach(e => {
    totalCount++;
    const ch = e.channel_id || "";
    const start_timestamp = +(e.start_timestamp || e.start || 0);
    const stop_timestamp = +(e.stop_timestamp || e.stop || 0);
    
    // Dekodiere nur wenn Base64-ähnlich (strikte Prüfung)
    let title = e.title || ""; 
    if (title && isBase64String(title)) {
      title = XtreamClient.decodeEPG(title);
    }
    let desc = e.description || "";
    if (desc && isBase64String(desc)) {
      desc = XtreamClient.decodeEPG(desc);
    }
    const imdbId = e.imdb_id || e.imdbid || e.imdb || e.imdbID || e.imdbId || "";
    const imdbRating = e.imdb_rating || e.imdbRating || e.imdb_score || e.rating || "";
    const imdbUrl = e.imdb_url || e.imdburl || e.imdb_link || "";
    const genre = e.genre || e.category || "";
    const year = e.release_year || e.releasedate || e.year || "";
    
    // Erstelle Entry-Objekt
    const entry = {
      channel: ch,
      start_timestamp,
      stop_timestamp,
      title,
      description: desc,
      imdb_id: imdbId,
      imdb_rating: imdbRating,
      imdb_url: imdbUrl,
      genre,
      year,
      _source: "API"  // Debug-Marke
    };
    
    // Validiere mit validateEPGEntry
    if (!validateEPGEntry(entry)) {
      return;  // Ungültig - überspringen
    }
    
    validCount++;
    epgLog(`[EPG-SOURCE-API] "${title}" @ ${ch}`);
    if (!result.has(ch)) result.set(ch, []);
    result.get(ch).push(entry);
  });
  
  epgLog(`[API-EPG] ${validCount}/${totalCount} gültige Einträge`);
  
  result.forEach(entries => entries.sort((a, b) => a.start_timestamp - b.start_timestamp));
  return result;
}

function renderEpgImdbMeta(entry) {
  const parts = [];
  const imdbRating = entry.imdb_rating || entry.rating || "";
  const imdbId = _decodeHtmlEntities(String(entry.imdb_id || entry.imdb || ""));
  const year = entry.year || entry.releasedate || "";
  if (imdbRating && !isNaN(Number(imdbRating))) {
    parts.push(`IMDb ${Number(imdbRating).toFixed(1)}`);
  }
  if (year) {
    const y = String(year).match(/\d{4}/);
    if (y) parts.push(y[0]);
  }
  if (imdbId) {
    const id = imdbId.trim();
    if (id) parts.push(`<a href="https://www.imdb.com/title/${encodeURIComponent(id)}" target="_blank" rel="noreferrer">${_escapeHtml(id)}</a>`);
  }
  if (!parts.length) return "";
  return `<div class="epg-meta">${parts.join(" · ")}</div>`;
}

/**
 * Merged API + XMLTV EPG mit Validierung und Signature-basierter Deduplication
 * @param {Map} apiMap - API-EPG (channel → entries[])
 * @param {Map} xmltvMap - XMLTV-EPG (channel → entries[])
 * @returns {Map} Merged, validiert und dedupliziert
 */
function mergeEPGMaps(apiMap, xmltvMap) {
  const merged = new Map();
  const allChannels = new Set([...apiMap.keys(), ...xmltvMap.keys()]);
  
  let apiValidCount = 0, apiTotalCount = 0;
  let xmltvValidCount = 0, xmltvTotalCount = 0;
  
  for (const ch of allChannels) {
    const apiEntries = (apiMap.get(ch) || []).map(e => ({...e, channel: ch}));
    const xmltvEntries = (xmltvMap.get(ch) || []).map(e => ({...e, channel: ch}));
    
    // Validiere API-Einträge
    const validApiEntries = [];
    for (const e of apiEntries) {
      apiTotalCount++;
      if (validateEPGEntry(e)) {
        validApiEntries.push(e);
        apiValidCount++;
      }
    }
    
    // Validiere XMLTV-Einträge
    const validXmltvEntries = [];
    for (const e of xmltvEntries) {
      xmltvTotalCount++;
      if (validateEPGEntry(e)) {
        validXmltvEntries.push(e);
        xmltvValidCount++;
      }
    }
    
    // Merge mit Signature-basierter Deduplication
    const signatures = new Set();
    const merged_entries = [];
    
    for (const e of [...validApiEntries, ...validXmltvEntries]) {
      const sig = getEPGEntrySignature(e);
      if (!signatures.has(sig)) {
        signatures.add(sig);
        merged_entries.push(e);
      }
    }
    
    // Sortiere nach start_timestamp
    merged_entries.sort((a, b) => a.start_timestamp - b.start_timestamp);
    
    // Nur nicht-leere Kanäle speichern
    if (merged_entries.length > 0) {
      merged.set(ch, merged_entries);
    }
  }
  
  // Logging
  epgLog(`[EPG-STORE] API: ${apiValidCount}/${apiTotalCount} gültig; XMLTV: ${xmltvValidCount}/${xmltvTotalCount} gültig`);
  epgLog(`[EPG-STORE] Merged: ${merged.size} Kanäle, ${Array.from(merged.values()).reduce((sum, arr) => sum + arr.length, 0)} Einträge`);
  
  return merged;
}

// OPTIMIERUNG: Cache-Größen-Management
function estimateCacheSize(merged) {
  // Grobe Größenschätzung: ~250 Bytes pro Eintrag (ch=50 + entries=200)
  const entryCount = Array.from(merged.values()).reduce((sum, arr) => sum + arr.length, 0);
  return entryCount * 250; // Bytes
}

function compressEPGCache(merged) {
  // OPTIMIERUNG: Speichere nur essenzielle Felder um 60-70% Größe zu sparen
  // Entferne: description (oft 500+ Bytes), duplizierte channel-Daten
  const compressed = Array.from(merged.entries()).map(([ch, entries]) => [
    ch, 
    entries.map(e => ({
      s: e.start_timestamp,      // start (verkürzt)
      e: e.stop_timestamp,       // end (verkürzt) 
      t: e.title || ""           // title (essentiell)
      // NICHT: description, category, actors, etc. - zu große Overhead!
    }))
  ]);
  return compressed;
}

function decompressEPGCache(compressed) {
  const merged = new Map();
  compressed.forEach(([ch, entries]) => {
    merged.set(ch, entries.map(e => ({
      start_timestamp: e.s,
      stop_timestamp: e.e,
      title: e.t,
      description: ""  // Default leer (wird von API nachgeladen)
    })));
  });
  return merged;
}

async function initEPGStore() {
  if (!state.client) return;
  epgLog("[EPG-STORE] Initialisierung…");
  _epgStoreReady = false;
  let apiMap = new Map();
  let xmltvMap = new Map();
  
  // 7-Tage Cache-Prüfung
  const CACHE_KEY = "xs_epg_cache_" + (state.activeProfile?.id || "");
  const CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 Tage in ms
  let cachedData = null;
  
  try {
    const cached = localStorage.getItem(CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      const age = Date.now() - (parsed.timestamp || 0);
      if (age < CACHE_TTL) {
        epgLog("[EPG-STORE] Cache gültig (Alter: " + Math.floor(age / 1000 / 60) + " min)");
        // OPTIMIERUNG: Dekomprimiere Cache (s=start, e=end, t=title)
        cachedData = Array.isArray(parsed.data) ? decompressEPGCache(parsed.data) : parsed.data;
      } else {
        epgLog("[EPG-STORE] Cache abgelaufen (Alter: " + Math.floor(age / 1000 / 60 / 60 / 24) + " Tage)");
        localStorage.removeItem(CACHE_KEY);
      }
    }
  } catch (err) {
    epgLog("[EPG-STORE] Cache-Lesefehler: " + err.message);
  }

  try {
    epgLog("[EPG-STORE] Lade XMLTV…");
    if (typeof state.client.fetchXMLTV === "function") {
      const xml = await state.client.fetchXMLTV();
      xmltvMap = parseXMLTV(xml);
    } else {
      const fullEntries = await state.client.getFullXMLTV();
      if (Array.isArray(fullEntries)) {
        fullEntries.forEach(e => {
          const ch = e.channel || "";
          if (!ch) return;
          const start_timestamp = +e.start_timestamp || 0;
          const stop_timestamp = +e.stop_timestamp || 0;
          // Validierung: ungültige Daten filtern
          if (!start_timestamp || !stop_timestamp || stop_timestamp <= start_timestamp) {
            if (!start_timestamp) return;
            epgLog("[EPG-STORE] XMLTV ungültig: ch=" + ch + ", start=" + start_timestamp + ", stop=" + stop_timestamp);
            return;
          }
          // Titel sind bereits im Worker dekodiert, nicht nochmal dekodieren!
          const title = e.title || "";
          const desc = e.description || "";
          if (!xmltvMap.has(ch)) xmltvMap.set(ch, []);
          xmltvMap.get(ch).push({ start_timestamp, stop_timestamp, title, description: desc });
        });
        xmltvMap.forEach(entries => entries.sort((a, b) => a.start_timestamp - b.start_timestamp));
      }
    }
    epgLog("[EPG-STORE] XMLTV Kanäle: " + xmltvMap.size);
  } catch (err) {
    epgLog("[EPG-STORE] XMLTV-Fehler: " + (err.message || err));
  }

  try {
    epgLog("[EPG-STORE] Lade EPG API…");
    const listings = await state.client.getEPG(1, 50);
    if (Array.isArray(listings) && listings.length) apiMap = parseAPIEpg(listings);
    epgLog("[EPG-STORE] API Kanal-Einträge: " + apiMap.size);
  } catch (err) {
    epgLog("[EPG-STORE] API-Fehler: " + (err.message || err));
  }

  // Merged-Daten speichern oder Cache verwenden
  let merged = mergeEPGMaps(apiMap, xmltvMap);
  
  if (merged.size > 0) {
    // Neue Daten vorhanden - speichern als Cache (OPTIMIERT)
    const compressed = compressEPGCache(merged);
    const cacheSize = estimateCacheSize(merged);
    
    try {
      const cacheJSON = JSON.stringify({ data: compressed, timestamp: Date.now() });
      localStorage.setItem(CACHE_KEY, cacheJSON);
      epgLog("[EPG-STORE] Cache aktualisiert (" + Math.round(cacheSize / 1024) + " KB)");
    } catch (err) {
      // FALLBACK: Quota überschritten - versuche alten Cache zu löschen und nochmal zu speichern
      if (err.name === "QuotaExceededError") {
        epgLog("[EPG-STORE] Cache-Schreibfehler: Quota überschritten (" + err.message + "), cleanup…");
        
        // Lösche alle EPG-Caches für andere Profile um Platz freizugeben
        const allKeys = Object.keys(localStorage);
        let deletedCount = 0;
        allKeys.forEach(key => {
          if (key.startsWith("xs_epg_cache_") && key !== CACHE_KEY) {
            localStorage.removeItem(key);
            deletedCount++;
          }
        });
        epgLog("[EPG-STORE] " + deletedCount + " alte EPG-Caches gelöscht");
        
        // Nochmal versuchen zu speichern (mit komprimiertem Cache)
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify({ data: compressed, timestamp: Date.now() }));
          epgLog("[EPG-STORE] Cache nach Cleanup erfolgreich gespeichert");
        } catch (retryErr) {
          epgLog("[EPG-STORE] Cache-Speichern IMMER NOCH FEHLGESCHLAGEN: " + retryErr.message);
          // FALLBACK: Verwende Memory-Cache aber zeige Warnung
        }
      } else {
        epgLog("[EPG-STORE] Cache-Schreibfehler: " + err.message);
      }
    }
  } else if (cachedData) {
    // Keine neuen Daten - Cache verwenden
    merged = cachedData;
    epgLog("[EPG-STORE] Verwende gecachte Daten");
  }

  epgStore.clear();
  merged.forEach((entries, ch) => epgStore.set(ch, entries));
  _epgStoreReady = true;
  epgLog("[EPG-STORE] Fertig: " + epgStore.size + " Kanaleinträge empfangen und zusammengeführt");

  // Initialisiere ch.now für alle Kanäle (aktueller EPG-Eintrag mit ▶-Symbol)
  if (state.channels && Array.isArray(state.channels)) {
    for (const ch of state.channels) {
      if (ch && ch.epg_channel_id) {
        updateChannelNow(ch);
      }
    }
    epgLog("[EPG-STORE] Initialisiert ch.now für " + state.channels.length + " Kanäle");
  }

  // Alle sichtbaren Kanal-Labels in der Senderliste mit aktivem EPG-Titel befüllen
  if (state.mode === "live") {
    refreshAllChannelSubtitlesChunked(state.filtered);
  }

  if (_epgStreamId && _epgChannelId) {
    epgLog("[EPG-STORE] Auto-Reload EPG für " + _epgChannelId);
    loadEPG(_epgStreamId);
  }
}

// Aktualisiert .ch-now aller sichtbaren Live-Kanal-Elemente aus dem epgStore

// SCHRITT 3: Chunked-Refresh für Senderlisten-Labels (requestIdleCallback)
// ────────────────────────────────────────────────────────────────────────────
// Channel-Subtitle Cache Helpers (delegiert zu LRU-Cache)
// ────────────────────────────────────────────────────────────────────────────
function getChannelSubtitleFromCache(streamId) {
  return _channelSubtitleStore.get(streamId);
}

function setChannelSubtitleToCache(streamId, title) {
  _channelSubtitleStore.set(streamId, title);
}

// Wenn channels übergeben: nur die (sichtbar in Kategorie)
// Sonst: alle Channels in #ch-list (alle Kategorien)
// Updates passieren SOFORT pro Chunk (Echtzeit-Rendering)
function refreshAllChannelSubtitlesChunked(channels = null) {
  if (!_epgStoreReady || state.mode !== "live") return;
  const now = Date.now() / 1000;
  const CHUNK_SIZE = 30; // Items pro Chunk

  // Liste der zu verarbeitenden Channels bestimmen
  let toProcess = [];
  epgLog("[EPG-REFRESH] Start");
  if (Array.isArray(channels) && channels.length) {
    // Nur die übergebenen Channels verarbeiten (schnell!)
    toProcess = channels;
  } else {
    // Fallback: alle DOM-Elemente durchlaufen
    toProcess = Array.from(document.querySelectorAll("#ch-list .ch-item[data-stream-id]"))
      .map(el => {
        const streamId = +el.dataset.streamId;
        return state.channels.find(c => c.stream_id === streamId);
      })
      .filter(ch => ch);
  }

  let offset = 0;
  let chunkCount = 0;
  let cacheMissCount = 0;

  function processChunk(deadline) {
    const chunkStartIdx = offset;
    let itemsInChunk = 0;

    // Verarbeite Items bis zum nächsten Chunk-Limit oder Idle-Zeit knapp
    while (offset < toProcess.length && itemsInChunk < CHUNK_SIZE) {
      if (deadline && deadline.timeRemaining() < 1) break;

      const ch = toProcess[offset++];
      if (!ch || !ch.epg_channel_id) continue;

      const el = document.querySelector(`#ch-list .ch-item[data-stream-id="${ch.stream_id}"]`);
      if (!el) continue;

      const label = el.querySelector(".ch-now");
      if (!label) continue;

      // 1. Erst aus Cache versuchen
      let displayTitle = getChannelSubtitleFromCache(ch.stream_id);
      
      if (displayTitle) {
        // Cache-Hit: nur DOM syncen (Cache + ch-Objekt bereits aktuell)
        if (label && label.textContent !== displayTitle) {
          label.textContent = displayTitle;
          itemsInChunk++;
        }
      } else {
        // 2. Cache-Miss → aus EPG-Store berechnen
        cacheMissCount++;
        const entries = getEPGForChannel(ch.epg_channel_id);
        const active = entries.find(e => now >= e.start_timestamp && now < e.stop_timestamp);
        ch.now = active || null;
        updateProgressBar(ch);
        const newTitle = active?.title ? decodeEPGTitle(active.title) : (ch.name || "");
        // Zentrale Pipeline: Cache + DOM + Info-Panel in einem Aufruf
        _commitEPGTitle(ch, newTitle);
        itemsInChunk++;
      }
    }

    chunkCount++;
    const totalProcessed = offset;
    const percentComplete = ((totalProcessed / toProcess.length) * 100).toFixed(0);

    // Nächsten Chunk schedulen wenn noch Items pending
    if (offset < toProcess.length) {
      if (typeof requestIdleCallback !== "undefined") {
        requestIdleCallback(processChunk, { timeout: 500 });
      } else {
        // Fallback: sofort weitermachen (kein Yield)
        processChunk(null);
      }
    } else {
      // Alle fertig
      epgLog(`[EPG-REFRESH] ${toProcess.length} Labels in ${chunkCount} Chunks (${cacheMissCount} Cache-Misses)`);
    }
  }

  if (typeof requestIdleCallback !== "undefined") {
    requestIdleCallback(processChunk, { timeout: 500 });
  } else {
    setTimeout(() => processChunk(null), 0);
  }
}

function refreshAllChannelSubtitles() {
  refreshAllChannelSubtitlesChunked();
}

/**
 * 3-Tier Fallback-Matching für Channel-EPG
 * Tier 1: Exakte Übereinstimmung
 * Tier 2: Normalisierter Vergleich (trim, lowercase, alphanumeric)
 * Tier 3: Substring-Matching mit Längensicherheit
 */
function getEPGForChannel(channelId) {
  if (!channelId || !_epgStoreReady) return [];
  
  const queryId = String(channelId).trim();
  const queryNorm = normalizeChannelId(queryId);
  const queryLen = queryNorm.length;
  
  // Tier 1: Exakte Übereinstimmung
  if (epgStore.has(queryId)) {
    return epgStore.get(queryId) || [];
  }
  
  // Tier 2: Normalisierter Vergleich
  for (const [key, val] of epgStore) {
    if (normalizeChannelId(key) === queryNorm) {
      return val || [];
    }
  }
  
  // Tier 3: Substring-Matching (nur wenn Query > 4 Zeichen)
  if (queryLen > 4) {
    const minLength = Math.max(1, Math.floor(queryLen * 0.5));  // Mindestens 50% der Länge
    for (const [key, val] of epgStore) {
      const keyNorm = normalizeChannelId(key);
      const keyLen = keyNorm.length;
      const lenDiff = Math.abs(keyLen - queryLen);
      
      // Längensicherheit: Längendifferenz <= minLength
      if (lenDiff <= minLength && keyNorm.includes(queryNorm)) {
        return val || [];
      }
    }
  }
  
  return [];
}

async function loadEPG(streamId) {
  _epgStreamId = streamId;
  _epgChannelId = state.currentEpgChannelId || null;
  const container = $("epg-content");
  container.innerHTML = '<div class="epg-placeholder">EPG loading…</div>';
  epgLog("[EPG] Loading EPG for stream " + streamId + " (channelId=" + _epgChannelId + ")");
  try {
    if (_epgStoreReady && _epgChannelId) {
      const storeEntries = getEPGForChannel(_epgChannelId);
      if (storeEntries.length) {
        epgLog("[EPG-STORE] Hit: " + storeEntries.length + " entries for " + _epgChannelId);
        _epgEntries = storeEntries;
        renderEPGEntries(container);
        startEPGTimer();
        return;
      }
    }
    const shortEpgUrl = new URL(`${state.client.base}/player_api.php`);
    shortEpgUrl.searchParams.set("action", "get_short_epg");
    shortEpgUrl.searchParams.set("stream_id", String(streamId));
    shortEpgUrl.searchParams.set("limit", "50");
    shortEpgUrl.searchParams.set("username", state.client.user);
    shortEpgUrl.searchParams.set("password", state.client.pass);
    epgLog("[EPG] short_epg URL: " + shortEpgUrl.toString());

    const entries = await state.client.getEPG(streamId, 50);
    epgLog("[EPG] " + entries.length + " entries received");
    // Normalize immediately: ensure all entries use start_timestamp and stop_timestamp
    const normalized = entries.map(e => ({
      ...e,
      start_timestamp: +e.start_timestamp || +e.start || 0,
      stop_timestamp: +e.stop_timestamp || +e.stop || 0
    }));
    _epgEntries = normalized;
    if (!entries.length) {
      container.innerHTML = '<div class="epg-placeholder">No EPG available</div>';
      epgLog("[EPG] No entries");
      return;
    }
    const activeFound = renderEPGEntries(container);


    function channelMatch(shortId, xmltvChannel) {
    if (!shortId || !xmltvChannel) return false;
      return (xmltvChannel === shortId || xmltvChannel.includes(shortId) || shortId.includes(xmltvChannel));
    } 
    
    // Load complete XMLTV IN BACKGROUND (supplementary), even if active entry was found.
    (async () => {
      try {
        const xmltvUrl = new URL(`${state.client.base}/xmltv.php`);
        xmltvUrl.searchParams.set("username", state.client.user);
        xmltvUrl.searchParams.set("password", state.client.pass);
        epgLog("[XMLTV] URL: " + xmltvUrl.toString());

        const fullEntries = await state.client.getFullXMLTV(streamId);
        if (_epgStreamId !== streamId) {
          epgLog("[XMLTV] Stream changed while XMLTV loaded, ignore result", { streamId, active: _epgStreamId });
        } else if (fullEntries.length === 0) {
          epgLog("[XMLTV] XMLTV provided no new entries");
        } else {
          // Merge short_epg + full_xmltv; full wins (more data / corrections)
          const map = new Map();
          // IMPORTANT: Normalize fields to start_timestamp/stop_timestamp
          const keyFor = e => `${e.start_timestamp || 0}|${e.stop_timestamp || 0}`;
          for (const entry of _epgEntries) {
            // Ensure all entries have start_timestamp/stop_timestamp
            const normalized = {
              ...entry,
              start_timestamp: +entry.start_timestamp || +entry.start || 0,
              stop_timestamp: +entry.stop_timestamp || +entry.stop || 0
            };
            if (normalized.start_timestamp && normalized.stop_timestamp && normalized.stop_timestamp > normalized.start_timestamp) {
              map.set(keyFor(normalized), normalized);
            }
          }
          const shortChannelFromEpg = (_epgEntries.find(e => e.channel_id || e.epg_channel_id) || {}).channel_id || (_epgEntries.find(e => e.channel_id || e.epg_channel_id) || {}).epg_channel_id || null;
          const channelId = shortChannelFromEpg ? String(shortChannelFromEpg).trim() : (state.currentEpgChannelId ? String(state.currentEpgChannelId).trim() : null);
          const maybeChannel = channelId ? channelId.toLowerCase() : null;
          const match =  channelMatch(maybeChannel, _epgChannelId);
            epgLog('[EPG] channelMatch=' + match + " (shortId=\"" + maybeChannel + "\", xmltvChannel=\"" + _epgChannelId + "\")" );

          let filteredFull = fullEntries;
          if (maybeChannel) {
            filteredFull = fullEntries.filter(e => {
              if (!e.channel) return false;
              const c = String(e.channel).trim().toLowerCase();
              if (c === maybeChannel) return true;
              if (c.includes(maybeChannel) || maybeChannel.includes(c)) return true;
              const normalise = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
              if (normalise(c).includes(normalise(maybeChannel)) || normalise(maybeChannel).includes(normalise(c)))
                { 
                  epgLog('[EPG] channelMatch (normalised)=' + true + " (shortId=\"" + normalise(maybeChannel) + "\", xmltvChannel=\"" + normalise(c) + "\")" );
                  return true; 
                }
              return false;
            });
            if (!filteredFull.length) {
              //epgLog('[EPG] No channel match, use all XMLTV entries as fallback');
              filteredFull = fullEntries;
            }
          }

          epgLog('[XMLTV] filtered, ' + filteredFull.length +' additional entries found for channel "' + maybeChannel + '"');
          for (const entry of filteredFull) {
            // Also normalize XMLTV entries: ensure start_timestamp/stop_timestamp are set
            const normalized = {
              ...entry,
              start_timestamp: +entry.start_timestamp || +entry.start || 0,
              stop_timestamp: +entry.stop_timestamp || +entry.stop || 0
            };
            if (normalized.start_timestamp && normalized.stop_timestamp && normalized.stop_timestamp > normalized.start_timestamp) {
              map.set(keyFor(normalized), normalized);
            }
          }
          // Sortiere nach normalisiertem start_timestamp-Feld
          const merged = Array.from(map.values())
            .map(e => ({
              ...e,
              start_timestamp: e.start_timestamp || e.start,
              stop_timestamp: e.stop_timestamp || e.stop
            }))
            .sort((a, b) => (a.start_timestamp || 0) - (b.start_timestamp || 0));
          _epgEntries = merged;
          renderEPGEntries(container);
          epgLog('[EPG-STORE] short_epg + XMLTV gemerged, Gesamt-Einträge: ' + merged.length);
        }
      } catch (err) {
        epgLog("[XMLTV] XMLTV: " + (err.message || err));
      }
    })();
    
    startEPGTimer();
    if (activeFound) {
      epgLog("[EPG] Rendering abgeschlossen");
    } else {
      epgLog("[EPG] Waiting for XMLTV fallback im Hintergrund…");
    }
  } catch (err) {
    epgLog("[EPG] Fehler: " + (err.message || err));
    container.innerHTML = '<div class="epg-placeholder">EPG nicht verfügbar</div>';
  }
}

/**
 * Zeigt Film-/Serienbeschreibung im EPG-Panel (panel-now-next) statt Live-EPG.
 * Wird bei VOD- und Series-Auswahl aufgerufen.
 * @param {string} title   - Titel des Films / der Serie / Episode
 * @param {string} desc    - Beschreibungstext (Plot)
 * @param {string} [meta]  - Optionales Metadaten-HTML (Jahr, Genre, Rating…)
 */
function renderEPGEntries(container) {
  const now = Date.now() / 1000;
  let activeFound = false;
  container.innerHTML = _epgEntries.map((e, idx) => {
    // Decode only Base64-like strings (API-EPG), XMLTV is already plain text
    // Strict Base64 validation
    let title = e.title || "";
    if (title && isBase64String(title)) {
      title = XtreamClient.decodeEPG(title);
    }
    title = _decodeHtmlEntities(title);

    let desc = e.description || "";
    if (desc && isBase64String(desc)) {
      desc = XtreamClient.decodeEPG(desc);
    }
    desc = _decodeHtmlEntities(desc);
    const startTs = +e.start_timestamp;
    const endTs = +e.stop_timestamp || (startTs + 3600);
    const time = new Date(startTs * 1000).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    const endTime = new Date(endTs * 1000).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    const isActive = now >= startTs && now < endTs;
    const imdbMeta = renderEpgImdbMeta(e);
    if (isActive) activeFound = true;
    
    // Escape HTML in der Beschreibung aber erhalte Zeilenumbrüche
    const descEscaped = desc ? desc.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") : "";
    
    return `<div class="epg-row${isActive ? " epg-active" : ""}" data-start="${startTs}" data-end="${endTs}">
      <div class="epg-time">${time}–${endTime}</div>
      <div class="epg-body">
        <div class="epg-title">${isActive ? "▶ " : ""}${title}</div>
        ${imdbMeta}
        ${descEscaped ? `<div class="epg-desc">${descEscaped}</div>` : ""}
      </div>
    </div>`;
  }).join("");
  const activeRow = container.querySelector(".epg-active");
  if (activeRow) activeRow.scrollIntoView({ block: "nearest" });
  return activeFound;
}

// Update active EPG line every 30s (without reloading)
// and synchronize channel list labels when active entry changes
function startEPGTimer() {
  stopEPGTimer();
  _epgTimer = setInterval(() => {
    // EPG panel: update active row
    const container = $("epg-content");
    if (container && _epgEntries.length) {
      const now = Date.now() / 1000;
      const rows = container.querySelectorAll(".epg-row");
      let activeTitleChanged = false;
      rows.forEach(row => {
        const start = +row.dataset.start;
        const end = +row.dataset.end;
        const wasActive = row.classList.contains("epg-active");
        const isActive = now >= start && now < end;
        if (wasActive !== isActive) {
          row.classList.toggle("epg-active", isActive);
          const titleEl = row.querySelector(".epg-title");
          if (titleEl) {
            if (isActive) titleEl.textContent = "▶ " + titleEl.textContent;
            else titleEl.textContent = titleEl.textContent.replace(/^▶ /, "");
          }
          if (isActive) activeTitleChanged = true;
        }
      });
      // STEP 4: If the active entry in the EPG panel changed,
      // also update the label of the currently playing channel in the list
      if (activeTitleChanged && _epgChannelId && state.selCh) {
        const el = document.querySelector(`#ch-list .ch-item[data-stream-id="${state.selCh}"]`);
        if (el) {
          const ch = state.channels.find(c => c.stream_id === state.selCh);
          if (ch && ch.epg_channel_id) {
            const entries = getEPGForChannel(ch.epg_channel_id);
            const now2 = Date.now() / 1000;
            // BUGFIX: Use standardized field names start_timestamp/stop_timestamp
            const active = entries.find(e => now2 >= e.start_timestamp && now2 < e.stop_timestamp);
            if (active && active.title) {
              const label = el.querySelector(".ch-now");
              if (label) {
                // Decode only if Base64-like (strict validation)
                let title = active.title || "";
                if (title && isBase64String(title)) {
                  title = XtreamClient.decodeEPG(title);
                }
                label.textContent = title;
              }
            }
          }
        }
        
        // STEP 5: Auto-scroll EPG panel to newly active entry
        // When the current EPG entry changes, scroll to it automatically
        scrollToActiveEpgEntry();
      }
    }
    // Channel list: bring all visible labels up to current status
    if (_epgStoreReady && state.mode === "live") {
      refreshAllChannelSubtitlesChunked(state.filtered);
    }
  }, 30000);
}

function stopEPGTimer() {
  if (_epgTimer) { clearInterval(_epgTimer); _epgTimer = null; }
}



// EPG Refresh Button
$("btn-epg-refresh").addEventListener("click", () => {
  console.log("[EPG] Refresh");
  epgLog("[EPG] Manueller Refresh");
  if (_epgStreamId) loadEPG(_epgStreamId);
});

// ── VOD ───────────────────────────────────────────────────────────────────────

async function loadVOD() {
  epgLog("[LOAD] loadVOD");
  stopSubtitleWatchdog();  // Stop Watchdog wenn nicht im Live-Modus
  if (state._apiCache.vod) {
    epgLog("[LOAD] vod: aus Cache");
    const c = state._apiCache.vod;
    state.categories = c.cats; state.channels = c.streams;
    state.filtered = state.selCat ? c.streams.filter(ch => ch.category_id === state.selCat) : c.streams;
    renderCats(c.cats); renderVODList(state.filtered, true);
    setActiveTabForMode("vod");
    return;
  }
  // Liste leeren und Loading-State anzeigen
  $("ch-list").innerHTML = loadingHTML("Lade VOD-Filme…");
  showRenderOverlay("Lade VOD…");
  
  // FIX: Null-Check für state.client
  if (!state.client) {
    epgLog("[LOAD] FEHLER: state.client ist null");
    $("ch-list").innerHTML='<div class="cat-item" style="color:var(--red);padding:12px">Keine Verbindung</div>';
    hideRenderOverlay();
    setActiveTabForMode("vod");
    return;
  }
  
  try {
    // FIX: Timeout-Protection für API-Calls
    const [cats, streams] = await Promise.all([
      withTimeout(state.client.getVODCategories(), 15000, "[LOAD] VOD-Categories timeout"),
      withTimeout(state.client.getVODStreams(), 15000, "[LOAD] VOD-Streams timeout")
    ]);
    epgLog("[LOAD] vod: " + streams.length + " Filme geladen");
    state._apiCache.vod = { cats, streams };
    state.categories=cats; state.channels=streams; state.filtered=streams;
    renderCats(cats); renderVODList(streams);
  } catch (err) {
    $("ch-list").innerHTML='<div class="cat-item" style="color:var(--red);padding:12px">Fehler beim Laden</div>';
    console.error(err);
  } finally {
    hideRenderOverlay();
    setActiveTabForMode("vod");
  }
}

function getVodRatingLabel(v) {
  const rating = Number(v.rating);
  const rating5 = Number(v.rating_5based);
  if (Number.isFinite(rating) && rating > 0) {
    return `IMDb ${rating.toFixed(1)} ★`;
  }
  if (Number.isFinite(rating5) && rating5 > 0) {
    return `${rating5} ★`;
  }
  return "–";
}

function resetStreamInfoFields() {
  $("inf-codec").textContent = "–";
  $("inf-audio").textContent = "–";
  $("inf-gpu").textContent = "–";
  $("inf-proto").textContent = "–";
  $("inf-profile").textContent = "–";
  $("inf-mpv").textContent = "–";
  $("inf-fmt").textContent = "–";
  $("inf-status").textContent = "–";
}

function normalizeVodInfoResponse(vodInfo) {
  if (!vodInfo || typeof vodInfo !== "object") return null;
  const candidate = vodInfo.info || vodInfo.movie_info || vodInfo.movie || vodInfo.data || vodInfo;
  if (Array.isArray(candidate) && candidate.length > 0) return candidate[0];
  if (typeof candidate === "object") return candidate;
  return null;
}

function getVodInfoValue(info, keys, fallbackSources = []) {
  if (!info || typeof info !== "object") return undefined;
  const sources = [info, ...fallbackSources].filter(src => src && typeof src === "object");
  
  // Schnelle Suche: Case-sensitive erst, dann case-insensitive
  for (const source of sources) {
    for (const key of keys) {
      const val = source[key];
      if (val !== undefined && val !== null && val !== "") return val;
    }
  }
  
  // Case-insensitive Fallback (NUR wenn schnelle Suche fehlgeschlagen)
  for (const source of sources) {
    const lowerKeys = Object.keys(source).reduce((map, k) => {
      map[k.toLowerCase()] = source[k];
      return map;
    }, {});
    for (const key of keys) {
      const lower = lowerKeys[key.toLowerCase()];
      if (lower !== undefined && lower !== null && lower !== "") return lower;
    }
  }
  return undefined;
}

function normalizeFrameRate(value) {
  if (typeof value === "number") return value;
  if (!value || typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const frac = trimmed.match(/^([0-9]+(?:\.[0-9]+)?)\s*[\/:]\s*([0-9]+(?:\.[0-9]+)?)$/);
  if (frac) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) {
      return num / den;
    }
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

function formatFrameRate(value) {
  const fps = normalizeFrameRate(value);
  if (fps === undefined || Number.isNaN(fps)) return "–";
  if (Math.abs(fps - Math.round(fps)) < 0.01) return String(Math.round(fps));
  return fps.toFixed(2).replace(/\.00$/, "");
}

function renderStreamInfoPanel(data) {
  const panel = $("panel-stream-info");
  if (!panel) return;
  
  // Null-Check: Stream-Info Panel-Felder existieren nicht auf Login-Seite
  if (!$("inf-codec")) return;
  
  let block = panel.querySelector(".vod-info-block");
  if (!block) {
    block = document.createElement("div");
    block.className = "vod-info-block";
    panel.insertBefore(block, panel.firstChild);
  }
  debugLog("[STREAM] processing stream info panel");
  if (!data) {
    resetStreamInfoFields();
    block.innerHTML = "";
    block.classList.add("hidden");
    return;
  }
  const info = normalizeVodInfoResponse(data);
  if (!info) {
    resetStreamInfoFields();
    block.innerHTML = "";
    block.classList.add("hidden");
    return;
  }
  const episodeInfo = data && data.episodes ? findEpisodeFromSeriesInfo(data, state.selEpisodeId) || findFirstEpisodeInSeries(data) : null;
  const movieData = data.movie_data || data.movieData || data.movie_data || null;
  debugLog("[STREAM] info keys: " + Object.keys(info).slice(0, 5).join(", ") + (Object.keys(info).length > 5 ? "..." : "") + (episodeInfo ? ", has episode" : "") + (movieData ? ", has movie_data" : ""));
  const title = getVodInfoValue(info, ["name", "name_o", "title", "movie_name"], [movieData]) || state.lastPlayInfo?.title || "";
  const rating = Number(getVodInfoValue(info, ["rating", "imdb_rating", "vote_average"], [movieData]));
  const year = String(getVodInfoValue(info, ["releasedate", "year"], [movieData]) || "").match(/\d{4}/)?.[0] || "";
  const genre = getVodInfoValue(info, ["genre", "category"], [movieData]) || "";
  const plot = getVodInfoValue(info, ["plot", "description"], [movieData]) || "";
  const director = getVodInfoValue(info, ["director"], [movieData]) || "";
  const actors = getVodInfoValue(info, ["actors", "cast"], [movieData]) || "";
  const imdbId = getVodInfoValue(info, ["imdb_id", "imdb"], [movieData]) || "";
  const imdbLink = imdbId ? `<a href="https://www.imdb.com/title/${encodeURIComponent(imdbId)}" target="_blank" rel="noreferrer">${_escapeHtml(imdbId)}</a>` : "";
  const parts = [];
  if (rating !== null) parts.push(`IMDb ${rating.toFixed(1)}`);
  if (year) parts.push(year);
  if (genre) parts.push(_escapeHtml(genre));
  if (imdbLink) parts.push(imdbLink);
  block.classList.remove("hidden");
  const codec = getVodInfoValue(info, ["codec_name", "codec", "video_codec", "codec_long_name"], [episodeInfo?.info, info.video, info.audio, movieData]);
  const audio = getVodInfoValue(info, ["codec_name", "audio_codec", "audio_codec_name", "codec"], [episodeInfo?.info, info.audio, info.video, movieData]);
  const proto = getVodInfoValue(data, ["container_extension", "container", "format_name"], [episodeInfo, info, movieData])
    || getVodInfoValue(movieData, ["container_extension", "container", "format_name"]);
  const width = getVodInfoValue(info, ["width"], [episodeInfo?.info, info.video, movieData]);
  const height = getVodInfoValue(info, ["height"], [episodeInfo?.info, info.video, movieData]);
  const resolution = width && height ? `${width}x${height}` : getVodInfoValue(info, ["resolution"], [episodeInfo?.info, info.video, movieData]) || "–";
  const framerate = getVodInfoValue(info, ["avg_frame_rate", "frame_rate", "fps"], [episodeInfo?.info, info.video, info.audio, movieData]);
  const sampleRate = getVodInfoValue(info, ["sample_rate", "audio_sample_rate"], [episodeInfo?.info, info.audio, movieData]);

  const codecValue = codec ? String(codec) : "–";
  const audioValue = audio ? String(audio) : "–";
  const protoValue = proto ? String(proto).toUpperCase() : "–";
  const profileValue = resolution ? String(resolution) : "–";
  const mpvValue = framerate ? formatFrameRate(framerate) : "–";
  const fmtValue = sampleRate ? String(sampleRate) : "–";

  $("inf-codec").textContent = codecValue;
  $("inf-audio").textContent = audioValue;
  $("inf-proto").textContent = protoValue;
  $("inf-profile").textContent = profileValue;
  $("inf-mpv").textContent = mpvValue;
  $("inf-fmt").textContent = fmtValue;

  debugLog(`VOD fields: codec=${codecValue}, audio=${audioValue}, proto=${protoValue}, resolution=${profileValue}, framerate=${mpvValue}, sample_rate=${fmtValue}`);

  block.innerHTML = `
    <div class="vod-info-title">${_escapeHtml(title)}</div>
    ${parts.length ? `<div class="vod-info-meta">${parts.join(" · ")}</div>` : ""}
    ${plot ? `<div class="vod-info-plot">${_escapeHtml(plot)}</div>` : ""}
    ${director ? `<div class="vod-info-field"><strong>Regie:</strong> ${_escapeHtml(director)}</div>` : ""}
    ${actors ? `<div class="vod-info-field"><strong>Schauspieler:</strong> ${_escapeHtml(actors)}</div>` : ""}
  `;

  if (!panel.classList.contains("hidden")) {
    requestAnimationFrame(() => {
      block.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
}

function renderVODInfoPanel(vodInfo) {
  renderStreamInfoPanel(vodInfo);
}

function renderSeriesInfoPanel(seriesInfo, episodeInfo = null) {
  if (!episodeInfo && state.selEpisodeId) {
    episodeInfo = findEpisodeFromSeriesInfo(seriesInfo, state.selEpisodeId);
  }
  if (episodeInfo && typeof episodeInfo === "object") {
    renderStreamInfoPanel(episodeInfo);
    return;
  }
  renderStreamInfoPanel(seriesInfo);
}

function findEpisodeFromSeriesInfo(seriesInfo, episodeId) {
  if (!seriesInfo || typeof seriesInfo !== "object" || !seriesInfo.episodes) return null;
  const episodes = seriesInfo.episodes;
  const seasons = Object.keys(episodes);
  for (const season of seasons) {
    const seasonEpisodes = episodes[season];
    if (!Array.isArray(seasonEpisodes)) continue;
    const episode = seasonEpisodes.find(ep => String(ep.id) === String(episodeId));
    if (episode) return episode;
  }
  return null;
}

function findFirstEpisodeInSeries(seriesInfo) {
  if (!seriesInfo || typeof seriesInfo !== "object" || !seriesInfo.episodes) return null;
  const seasons = Object.keys(seriesInfo.episodes).sort((a, b) => Number(a) - Number(b));
  for (const season of seasons) {
    const seasonEpisodes = seriesInfo.episodes[season];
    if (!Array.isArray(seasonEpisodes) || seasonEpisodes.length === 0) continue;
    return seasonEpisodes[0];
  }
  return null;
}

function renderVODList(items, cached = false) {
  const cl = $("ch-list");
  if (!items.length) { cl.innerHTML = '<div class="cat-item" style="color:var(--text2);padding:12px">Keine Filme</div>'; return; }
  if (_currentVirtualScroller) { _currentVirtualScroller.destroy(); _currentVirtualScroller = null; }
  cl.innerHTML = '';
  cl.scrollTop = 0;

  const renderItem = (v, i) => {
    const hue = (v.stream_id * 83) % 360;
    const activeClass = state.selCh === v.stream_id ? " active" : "";
    const ratingLabel = getVodRatingLabel(v);
    const el = document.createElement("div");
    el.className = `ch-item vod-item${activeClass}`;
    el.dataset.idx = i;
    el.dataset.streamId = v.stream_id;
    el.innerHTML = `
      <div class="vod-cover-wrapper">
        ${imgTag(v.stream_icon || v.cover || "", "ch-icon-img vod-icon-img", hue, v.name.slice(0,3).toUpperCase(), "vod-icon")}
        <div class="vod-play-button" title="Stream starten">
          <svg viewBox="0 0 24 24" width="48" height="48"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>
        </div>
      </div>
      <div class="ch-info"><div class="ch-name">${v.name}</div><div class="ch-now">${v.container_extension?.toUpperCase() || "VOD"} · ${ratingLabel}</div></div>`;
    return el;
  };

  if (items.length > 100) {
    _currentVirtualScroller = new VirtualChannelScroller(cl, items, renderItem, 80);
    // Event-Delegation: ein Handler für alle Klicks (auch nicht-gerenderte Items)
    cl.addEventListener("click", _vodClickDelegate, { capture: false });
    requestAnimationFrame(() => { scrollAllActive(); maybePlaySelectedItem(); });
  } else {
    renderChunked(cl, items, (v, i) => renderItem(v, i).outerHTML, 100, cached).then(() => {
      cl.querySelectorAll(".ch-item").forEach(el => el.addEventListener("click", _vodClickHandler));
      maybePlaySelectedItem();
    });
  }
}

function _vodClickHandler(e) {
  const el = e.currentTarget;
  _handleVodClick(el, e);
}
function _vodClickDelegate(e) {
  const el = e.target.closest(".ch-item");
  if (!el) return;
  _handleVodClick(el, e);
}
async function _handleVodClick(el, e) {
  const i = +el.dataset.idx;
  const v = state.filtered[i];
  if (!v) return;
  if (e.target.closest(".vod-play-button")) {
    // Play-Klick
    $("ch-list").querySelectorAll(".ch-item").forEach(x => x.classList.remove("active"));
    el.classList.add("active");
    state.selCh = v.stream_id;
    state.selChPerMode[state.mode] = v.stream_id;
    saveSession();
    const url = state.client.vodUrl(v.stream_id, v.container_extension || "mp4");
    state.lastPlayInfo = { url, title: v.name };
    $("overlay-title").textContent = v.name;
    epgLog("[PLAY] vod: " + v.name);
    queuePlay(url, v.name);
  } else {
    // Cover-Klick: nur Info anzeigen
    $("ch-list").querySelectorAll(".ch-item").forEach(x => x.classList.remove("active"));
    state.selCh = null;
    saveSession();
    $("overlay-title").textContent = v.name;
    epgLog("[SELECT] vod: " + v.name);
    showRenderOverlay("Laden…");
    renderVODInfoPanel(null);
    try {
      const vodInfo = await _getVodInfoCached(v.stream_id);
      renderVODInfoPanel(vodInfo);
    } catch (err) {
      console.warn("[VOD] get_vod_info failed", err);
      renderVODInfoPanel(null);
    }
    hideRenderOverlay();
  }
}

// ── Serien ────────────────────────────────────────────────────────────────────

async function loadSeries() {
  epgLog("[LOAD] loadSeries");
  stopSubtitleWatchdog();  // Stop Watchdog wenn nicht im Live-Modus
  if (state._apiCache.series) {
    epgLog("[LOAD] series: aus Cache");
    const c = state._apiCache.series;
    state.categories = c.cats; state.channels = c.streams;
    state.filtered = state.selCat ? c.streams.filter(ch => ch.category_id === state.selCat) : c.streams;
    renderCats(c.cats); renderSeriesList(state.filtered, true);
    setActiveTabForMode("series");
    return;
  }
  // Liste leeren und Loading-State anzeigen
  $("ch-list").innerHTML = loadingHTML("Lade Serien…");
  showRenderOverlay("Lade Serien…");
  try {
    const [cats,series]=await Promise.all([state.client.getSeriesCategories(),state.client.getSeries()]);
    epgLog("[LOAD] series: " + series.length + " Serien geladen");
    state._apiCache.series = { cats, streams: series };
    state.categories=cats; state.channels=series; state.filtered=series;
    renderCats(cats); renderSeriesList(series);
  } catch (err) {
    $("ch-list").innerHTML='<div class="cat-item" style="color:var(--red);padding:12px">Fehler beim Laden</div>';
    console.error(err);
  } finally {
    hideRenderOverlay();
    setActiveTabForMode("series");
  }
}

function renderSeriesList(items, cached = false) {
  const cl = $("ch-list");
  if (!items.length) { cl.innerHTML = '<div class="cat-item" style="color:var(--text2);padding:12px">Keine Serien</div>'; return; }
  if (_currentVirtualScroller) { _currentVirtualScroller.destroy(); _currentVirtualScroller = null; }
  cl.innerHTML = '';
  cl.scrollTop = 0;

  const renderItem = (s, i) => {
    const hue = (s.series_id * 61) % 360;
    const isPlaying = state.selEpisodeId && String(state.selSeriesId) === String(s.series_id);
    const el = document.createElement("div");
    el.className = `ch-item vod-item${isPlaying ? " active" : ""}`;
    el.dataset.idx = i;
    el.dataset.seriesId = s.series_id;
    el.dataset.type = "series";
    el.innerHTML = `
      <div class="vod-cover-wrapper">
        ${imgTag(s.cover || s.stream_icon || "", "ch-icon-img vod-icon-img", hue, s.name.slice(0,3).toUpperCase(), "vod-icon")}
        <div class="vod-play-button" title="Episoden laden">
          <svg viewBox="0 0 24 24" width="48" height="48"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>
        </div>
      </div>
      <div class="ch-info"><div class="ch-name">${s.name}</div><div class="ch-now">${s.genre || "Serie"} · ${s.rating || "–"} ★</div></div>
      <span style="color:var(--text2);font-size:11px;padding-right:4px">${isPlaying ? "▶" : ""}</span>`;
    return el;
  };

  if (items.length > 100) {
    _currentVirtualScroller = new VirtualChannelScroller(cl, items, renderItem, 80);
    cl.addEventListener("click", _seriesClickDelegate, { capture: false });
    requestAnimationFrame(() => { scrollAllActive(); maybeOpenActiveSeries(); });
  } else {
    renderChunked(cl, items, (s, i) => renderItem(s, i).outerHTML, 100, cached).then(() => {
      cl.querySelectorAll(".ch-item[data-type='series']").forEach(el => el.addEventListener("click", _seriesClickHandler));
      scrollAllActive();
    });
  }
}

function _seriesClickHandler(e) { _handleSeriesClick(e.currentTarget, e); }
function _seriesClickDelegate(e) {
  const el = e.target.closest(".ch-item[data-type='series']");
  if (!el) return;
  _handleSeriesClick(el, e);
}
async function _handleSeriesClick(el, e) {
  const s = state.filtered[+el.dataset.idx];
  if (!s) return;
  if (e.target.closest(".vod-play-button")) {
    $("ch-list").querySelectorAll(".ch-item").forEach(x => x.classList.remove("active"));
    el.classList.add("active");
    epgLog("[PLAY] series: " + s.name);
    openSeries(s);
  } else {
    $("ch-list").querySelectorAll(".ch-item").forEach(x => x.classList.remove("active"));
    state.selSeriesId = String(s.series_id);
    state.selEpisodeId = null;
    saveSession();
    $("overlay-title").textContent = s.name;
    epgLog("[SELECT] series: " + s.name);
    showRenderOverlay("Laden…");
    await loadSeriesInfo(s);
    hideRenderOverlay();
  }
}

async function loadSeriesInfo(series) {
  try {
    const info = await _getSeriesInfoCached(series.series_id);
    state.currentSeriesInfo = info;
    if (!info) { epgLog("[SERIES] Ungültige Serien-Daten"); return; }
    renderStreamInfoPanel(info);
  } catch(err) {
    console.error("[SERIES ERROR]", err);
    epgLog("[SERIES] Fehler beim Laden: " + err.message);
  }
}

async function openSeries(series, preserveEpisodeId = false) {
  // Setze den ausgewählten Serie-State und persistiere
  const prevSeriesId = state.selSeriesId;
  state.selSeriesId = String(series.series_id);
  if (!preserveEpisodeId) {
    state.selEpisodeId = null;
  }
  saveSession();

  // Setze den Overlay-Titel auf den Seriennamen
  $("overlay-title").textContent=series.name;
  const cl=$("ch-list");
  // Zeige Lade-Status an
  cl.innerHTML='<div class="cat-item" style="color:var(--text2);padding:12px">Lade Staffeln…</div>';
  try {
    const infoUrl = `${state.client.base}/player_api.php?action=get_series_info&series_id=${encodeURIComponent(series.series_id)}&username=${encodeURIComponent(state.client.user)}&password=${encodeURIComponent(state.client.pass)}`;
    console.log("[SERIES] Lade Serieninfos URL:", infoUrl);
    // Lade Serieninformationen von der API
    const info = await state.client.getSeriesInfo(series.series_id);
    state.currentSeriesInfo = info;
    // Sicherstellen, dass info und episodes existieren, um UI-Crash zu vermeiden
    if (!info || !info.episodes) {
      cl.innerHTML='<div class="cat-item" style="color:var(--red);padding:12px">Fehler: Ungültige Serien-Daten</div>';
      return;
    }
    const episodes=info.episodes;
    const seasons=Object.keys(episodes).sort((a,b)=>+a-+b);
    if(!seasons.length){
      cl.innerHTML='<div class="cat-item" style="color:var(--text2);padding:12px">Keine Episoden</div>';
      renderSeriesInfoPanel(info);
      return;
    }
    
    // Rendere mit Chunks für große Episode-Listen
    let backBtnHtml=`<div class="ch-item" id="btn-back-series" style="color:var(--acc);border-left:2px solid var(--acc)">
      <div class="ch-info"><div class="ch-name">← Zurück</div></div></div>`;
    cl.innerHTML = backBtnHtml;
    
    // Sammle alle Episode-Items
    const allEpisodes = [];
    seasons.forEach(season=>{
      allEpisodes.push({ type: 'season-header', season });
      const seasonEpisodes = episodes[season];
      if (Array.isArray(seasonEpisodes)) {
        seasonEpisodes.forEach(ep=>{
          if (ep && ep.id && ep.episode_num) {
            allEpisodes.push({ type: 'episode', season, episode: ep, series });
          }
        });
      }
    });
    
    // Rendere mit Chunks (30 Items pro Chunk = schneller als monolithisches HTML)
    await renderChunked(cl, allEpisodes, (item, i) => {
      if (item.type === 'season-header') {
        return `<div class="cat-item" style="color:var(--text1);font-size:11px;padding:8px 14px 4px;pointer-events:none">Staffel ${item.season}</div>`;
      }
      const ep = item.episode;
      const ext = ep.container_extension || "mkv";
      const title = `${item.series.name} S${String(item.season).padStart(2,"0")}E${String(ep.episode_num).padStart(2,"0")}`;
      const activeClass = String(state.selEpisodeId) === String(ep.id) ? " active" : "";
      const coverUrl = item.series.cover || item.series.stream_icon || "";
      const hue = (item.series.series_id * 61) % 360;
      return `<div class="ch-item${activeClass}" data-ep-id="${ep.id}" data-ext="${ext}" data-title="${title}">
        ${imgTag(coverUrl, "ch-icon-img", hue, item.series.name.slice(0,3).toUpperCase(), "ch-icon")}
        <div class="ch-info"><div class="ch-name">${ep.title||`Episode ${ep.episode_num}`}</div>
        <div class="ch-now">${ext.toUpperCase()} · ${ep.info?.duration||"–"}</div></div>
        <span class="ch-num">${String(ep.episode_num).padStart(2,"0")}</span>
      </div>`;
    }, 30);
    
    renderSeriesInfoPanel(info, state.selEpisodeId ? findEpisodeFromSeriesInfo(info, state.selEpisodeId) : null);
    
    // Event-Listener für Zurück-Button hinzufügen
    $("btn-back-series")?.addEventListener("click",()=>renderSeriesList(state.filtered));
    
    // Event-Delegation statt einzelne Event-Listener (viel schneller!)
    cl.addEventListener("click", async(e)=>{
      const epEl = e.target.closest(".ch-item[data-ep-id]");
      if (!epEl) return;
      try {
        cl.querySelectorAll(".ch-item[data-ep-id]").forEach(x=>x.classList.remove("active"));
        epEl.classList.add("active");
        const url=state.client.seriesUrl(epEl.dataset.epId,epEl.dataset.ext);
        state.lastPlayInfo = { url, title: epEl.dataset.title };
        state.selEpisodeId = epEl.dataset.epId;
        saveSession();
        $("overlay-title").textContent=epEl.dataset.title;
        epgLog("[PLAY] series: " + epEl.dataset.title);
        queuePlay(url, epEl.dataset.title);
      } catch(playErr) {
        console.error("[PLAY ERROR]", playErr);
        cl.innerHTML=`<div class="cat-item" style="color:var(--red);padding:12px">Fehler beim Abspielen: ${playErr.message}</div>`;
      }
    });
    
    scrollAllActive();
  } catch(err) {
    console.error("[SERIES ERROR]", err);
    cl.innerHTML=`<div class="cat-item" style="color:var(--red);padding:12px">Fehler: ${err.message}</div>`;
  }
}

// ── Radio ────────────────────────────────────────────────────────────────────

async function loadRadio() {
  epgLog("[LOAD] loadRadio");
  stopSubtitleWatchdog();  // Stop Watchdog wenn nicht im Live-Modus
  // Verstecke alte VOD/Series Stream-Info
  renderVODInfoPanel(null);
  showRenderOverlay("Lade Radio…");
  if (state._apiCache.radio) {
    epgLog("[LOAD] radio: aus Cache");
    const c = state._apiCache.radio;
    state.categories = c.cats; state.channels = c.streams;
    state.filtered = state.selCat ? c.streams.filter(ch => ch.category_id === state.selCat) : c.streams;
    renderCats(c.cats); renderRadioList(state.filtered, true);
    hideRenderOverlay();
    setActiveTabForMode("radio");
    return;
  }
  $("cat-list").innerHTML='<div class="cat-item" style="color:var(--text2)">Lädt…</div>';
  $("ch-list").innerHTML=loadingHTML("Lade Radio-Sender…");

  try {
    const [cats, streams] = await Promise.all([
      state.client.getLiveCategories(),
      state.client.getLiveStreams(),
    ]);

  const radioCats = cats.filter(c =>
    /radio|musik|music|audio/i.test(c.category_name));
  const radioCatIds = new Set(radioCats.map(c => c.category_id));

  const radioStreams = radioCatIds.size > 0
    ? streams.filter(s => radioCatIds.has(s.category_id))
    : streams;

  const displayCats = radioCatIds.size > 0 ? radioCats : cats;

  state._apiCache.radio = { cats: displayCats, streams: radioStreams };
  state.categories = displayCats;
  state.channels   = radioStreams;
  state.filtered   = radioStreams;

  renderCats(displayCats);
  renderRadioList(radioStreams);
} catch (err) {
  $("ch-list").innerHTML='<div class="cat-item" style="color:var(--red);padding:12px">Fehler beim Laden</div>';
  console.error(err);
} finally {
  hideRenderOverlay();
  setActiveTabForMode("radio");
}
}

function renderRadioList(items, cached = false) {
  const cl = $("ch-list");
  if (!items.length) {
    cl.innerHTML = '<div class="cat-item" style="color:var(--text2);padding:12px">Keine Radio-Sender</div>';
    return;
  }
  
  // CLEANUP: Alte VirtualChannelScroller aufräumen (falls aktiv)
  if (_currentVirtualScroller) {
    _currentVirtualScroller.destroy();
    _currentVirtualScroller = null;
  }
  
  // Clear container + scroll position
  cl.innerHTML = '';
  cl.scrollTop = 0;
  
  renderChunked(cl, items, (ch, i) => {
    const abbr = ch.name.replace(/[^A-Z0-9]/gi,"").slice(0,3).toUpperCase() || "RD";
    const hue  = (ch.stream_id * 53) % 360;
    const isPlaying = state.selCh === ch.stream_id;
    return `<div class="ch-item has-num${isPlaying?" active":""}" data-idx="${i}">
      <span class="ch-num">${isPlaying ? "▶" : ch.num}</span>
      ${imgTag(ch.stream_icon, "ch-icon-img", hue, abbr)}
      <div class="ch-info">
        <div class="ch-name">${ch.name}</div>
        <div class="ch-now" style="color:var(--green);font-size:11px">♪ Radio</div>
      </div>
      <div class="live-dot"></div>
    </div>`;
  }, 200, cached).then(() => {
    cl.querySelectorAll(".ch-item").forEach(el =>
      el.addEventListener("click", () => selectRadio(state.filtered[+el.dataset.idx])));
    maybePlaySelectedItem();
  });
}

async function selectRadio(ch) {
  renderVODInfoPanel(null);
  state.selSeriesId = null;
  state.selEpisodeId = null;
  state.selCh = ch.stream_id;
  state.selChPerMode[state.mode] = ch.stream_id;
  saveSession();
  $("overlay-title").textContent = ch.name;
  $("overlay-sub").textContent   = "♪ Radio · AAC · GPU-Audio";
  $("osd-channel").textContent   = "♪  " + ch.name;

  // OPTIMIERUNG: Nur EINE querySelectorAll statt 2x
  const chList = $("ch-list");
  const chItems = chList.querySelectorAll(".ch-item");
  chItems.forEach(el => el.classList.remove("active"));
  const idx = state.filtered.findIndex(c => c.stream_id === ch.stream_id);
  chItems[idx]?.classList.add("active");

  // Stream-Info wird durch onPlaying → refreshStreamInfo() gesetzt

  const url = state.client.liveUrl(ch.stream_id);
  state.lastPlayInfo = { url, title: ch.name };
  epgLog("[SELECT] radio: " + ch.name);
  queuePlay(url, ch.name);
}

// ── Search ────────────────────────────────────────────────────────────────────

$("search").addEventListener("input", () => {
  const q=$("search").value.toLowerCase();
  const base=state.selCat?state.channels.filter(c=>c.category_id===state.selCat):state.channels;
  state.filtered=q?base.filter(c=>c.name.toLowerCase().includes(q)):base;
  if(state.mode==="vod")    renderVODList(state.filtered);
  else if(state.mode==="series") renderSeriesList(state.filtered);
  else if(state.mode==="radio")  renderRadioList(state.filtered);
  else renderChannels(state.filtered).catch(err => console.error("[renderChannels]", err));
});

// ── Controls ──────────────────────────────────────────────────────────────────

$("btn-play-pause").addEventListener("click", async () => {
  if (state.playing) {
    // Toggle pause via mpv
    await api.pause();
    // Tatsächlichen Pause-Status von mpv abfragen
    const paused = await api.isPaused();
    state.paused = paused;
    $("btn-play-pause").textContent = paused ? "▶" : "⏸";
    setStatus(paused ? "pause" : "live", paused ? "Pause" : "Play");
    console.log("[UI] pause toggle → paused:", paused);
  } else {
    // Gestoppt: letzten Stream erneut abspielen
    console.log("[UI] replay");
    api.replay();
  }
});
$("btn-stop").addEventListener("click", async () => {
  // FIX: api.stop() mit Timeout
  try {
    await withTimeout(api.stop(), 5000, "[STOP] timeout");
  } catch (err) {
    epgLog("[STOP] error: " + err.message);
  }
  $("player-overlay").classList.remove("hidden");
  // Positioniere player-overlay mittig im mpv-Bereich mit aktuellen Bounds
  updateOverlayPosition(_lastMpvBounds.x, _lastMpvBounds.y, _lastMpvBounds.width, _lastMpvBounds.height);
  $("overlay-title").textContent="Kanal wählen";
  $("overlay-sub").textContent="Rechtsklick → Kanalliste öffnen";
  setStatus("idle","Stop");
});
$("btn-prev").addEventListener("click", () => navigateChannel(-1));
$("btn-next").addEventListener("click", () => navigateChannel(+1));
function navigateChannel(dir) {
  if(!state.selCh||state.mode!=="live") return;
  const idx=state.filtered.findIndex(c=>c.stream_id===state.selCh);
  selectChannel(state.filtered[(idx+dir+state.filtered.length)%state.filtered.length]);
}
$("vol-slider").addEventListener("input", () => {
  const v = +$("vol-slider").value;
  state.volume = v;
  $("vol-val").textContent = v;
  api.setVolume(v);
  saveSession();
});
$("btn-mute").addEventListener("click", () => {
  api.mute(); $("btn-mute").textContent=$("btn-mute").textContent==="🔊"?"🔇":"🔊";
});

// ── Panel Tabs (handled in boot section via panel-tab-bar click) ─────────────

// ── Helpers ───────────────────────────────────────────────────────────────────

function _escapeHtml(text) {
  const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" };
  return text.replace(/[&<>"']/g, c => map[c]);
}

function _decodeHtmlEntities(text) {
  if (!text || typeof text !== "string") return text;
  const map = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#039;": "'",
    "&#x27;": "'",
    "&apos;": "'"
  };
  return text.replace(/&(?:amp|lt|gt|quot|#039|#x27|apos);/g, m => map[m]);
}

function setStatus(type, msg) {
  $("status-text").textContent=msg;
  $("status-dot").className="status-dot"+(type==="live"?" live":"");
}
function parseCodecInfo(info) {
  if (!info || typeof info !== "string") return;
  const lower = info.toLowerCase();
  const video = info.match(/video:[^,\n]+/i)?.[0];
  const audio = info.match(/audio:[^,\n]+/i)?.[0];
  const hwdec = info.match(/hwdec[:\s]+(\S+)/i)?.[1];

  if (video) $("inf-codec").textContent = video.replace(/video:/i, "").trim();
  if (audio) $("inf-audio").textContent = audio.replace(/audio:/i, "").trim();
  if (hwdec) $("inf-gpu").textContent = hwdec;

  if (lower.includes("container")) {
    const fmt = info.match(/container[:\s]+(\S+)/i)?.[1];
    if (fmt) $("inf-fmt").textContent = fmt;
  }

  if (lower.includes("protocol")) {
    const proto = info.match(/protocol[:\s]+([A-Za-z0-9]+)/i)?.[1];
    if (proto) $("inf-proto").textContent = proto.toUpperCase();
  }
}

// ── mpv-Log: mpv stderr/stdout direkt ins Panel (wie epgLog/rLog) ────────────

function _refreshMpvLog() {
  const container = $("panel-log-content");
  if (!container) return;
  let entries = _mpvLogBuffer;
  const panelKey = "log";
  if (_logFilterState[panelKey]?.trim()) {
    const q = _logFilterState[panelKey].trim().toLowerCase();
    entries = entries.filter(l => l.toLowerCase().includes(q));
  }
  container.innerHTML = entries.map(line => `<div>${_escapeHtml(line)}</div>`).join("");
  if (!_logPausedState[panelKey]) container.scrollTop = container.scrollHeight;
}

function _refreshRendererLog() {
  const container = $("panel-renderer-log-content");
  if (!container) return;
  let entries = _rendererLogBuffer;
  const panelKey = "renderer-log";
  if (_logFilterState[panelKey]?.trim()) {
    const q = _logFilterState[panelKey].trim().toLowerCase();
    entries = entries.filter(l => l.toLowerCase().includes(q));
  }
  container.innerHTML = entries.map(line => `<div>${_escapeHtml(line)}</div>`).join("");
  if (!_logPausedState[panelKey]) container.scrollTop = container.scrollHeight;
}

function _refreshEpgLog() {
  const container = $("panel-epg-log-content");
  if (!container) return;
  let entries = _epgLogBuffer;
  const panelKey = "epg-log";
  if (_logFilterState[panelKey]?.trim()) {
    const q = _logFilterState[panelKey].trim().toLowerCase();
    entries = entries.filter(l => l.toLowerCase().includes(q));
  }
  container.innerHTML = entries.map(line => `<div>${_escapeHtml(line)}</div>`).join("");
  if (!_logPausedState[panelKey]) container.scrollTop = container.scrollHeight;
}

function _refreshApiLog() {
  const container = $("panel-api-log-content");
  if (!container) return;
  let entries = _apiLogBuffer;
  const panelKey = "api-log";
  if (_logFilterState[panelKey]?.trim()) {
    const q = _logFilterState[panelKey].trim().toLowerCase();
    entries = entries.filter(l => l.toLowerCase().includes(q));
  }
  container.innerHTML = entries.map(line => `<div>${_escapeHtml(line)}</div>`).join("");
  if (!_logPausedState[panelKey]) container.scrollTop = container.scrollHeight;
}

function _refreshDebugLog() {
  const container = $("panel-debug-log-content");
  if (!container) return;
  let entries = _debugLogBuffer;
  const panelKey = "debug-log";
  if (_logFilterState[panelKey]?.trim()) {
    const q = _logFilterState[panelKey].trim().toLowerCase();
    entries = entries.filter(l => l.toLowerCase().includes(q));
  }
  container.innerHTML = entries.map(line => `<div>${_escapeHtml(line)}</div>`).join("");
  if (!_logPausedState[panelKey]) container.scrollTop = container.scrollHeight;
}

function _refreshIpcLog() {
  const container = $("panel-ipc-log-content");
  if (!container) return;
  let entries = _ipcLogBuffer;
  const panelKey = "ipc-log";
  if (_logFilterState[panelKey]?.trim()) {
    const q = _logFilterState[panelKey].trim().toLowerCase();
    entries = entries.filter(l => l.toLowerCase().includes(q));
  }
  container.innerHTML = entries.map(line => `<div>${_escapeHtml(line)}</div>`).join("");
  if (!_logPausedState[panelKey]) container.scrollTop = container.scrollHeight;
}

function _refreshCurrentLogPanel() {
  if (state.activePanel === "log") _refreshMpvLog();
  else if (state.activePanel === "renderer-log") _refreshRendererLog();
  else if (state.activePanel === "epg-log") _refreshEpgLog();
  else if (state.activePanel === "api-log") _refreshApiLog();
  else if (state.activePanel === "ipc-log") _refreshIpcLog();
  else if (state.activePanel === "debug-log") _refreshDebugLog();
}

function clearLogsForPanel(panelKey) {
  switch (panelKey) {
    case "log":
      _mpvLogBuffer.length = 0;
      _refreshMpvLog();
      break;
    case "renderer-log":
      _rendererLogBuffer.length = 0;
      _refreshRendererLog();
      break;
    case "epg-log":
      _epgLogBuffer.length = 0;
      _refreshEpgLog();
      break;
    case "api-log":
      _apiLogBuffer.length = 0;
      _refreshApiLog();
      break;
    case "debug-log":
      _debugLogBuffer.length = 0;
      _refreshDebugLog();
      break;
    case "ipc-log":
      _ipcLogBuffer.length = 0;
      _refreshIpcLog();
      break;
  }
}

function mpvLog(msg) {
  if (!msg?.trim()) return;
  const line = `[${_ts()}] ${msg}`;
  _mpvLogBuffer.push(line);
  if (_mpvLogBuffer.length > 1000) _mpvLogBuffer.shift();

  if (!_logPausedState["log"]) _refreshMpvLog();
}

function debugLog(msg) {
  if (!msg || typeof msg !== "string") return;
  const trimmed = msg.trim();
  if (!trimmed || trimmed === _lastDebugLogMessage) return;
  _lastDebugLogMessage = trimmed;
  const line = `[${_ts()}] ${trimmed}`;
  _debugLogBuffer.push(line);
  if (_debugLogBuffer.length > 1000) _debugLogBuffer.shift();
  if (state.activePanel === "debug-log" && !_logPausedState["debug-log"]) _refreshDebugLog();
}

function ipcLog(direction, raw) {
  // direction: "<" = empfangen (mpv → App), ">" = gesendet (App → mpv)
  const line = `[${_ts()}] ${direction} ${raw.trimEnd()}`;
  _ipcLogBuffer.push(line);
  if (_ipcLogBuffer.length > 2000) _ipcLogBuffer.shift();
  if (state.activePanel === "ipc-log" && !_logPausedState["ipc-log"]) _refreshIpcLog();
}


// ── Lade-Fortschrittsbalken für Kanalliste ───────────────────────────────────

function epgLog(msg) {
  const line = `[${_ts()}] ${msg}`;
  
  // Nur speichern in EPG-Log wenn es nicht API, LOAD oder PLAY ist
  if (!msg.startsWith("[LOAD-") && !msg.startsWith("[LOAD] ") && 
      !msg.startsWith("[API] ") && !msg.startsWith("[PLAY] ")) {
    _epgLogBuffer.push(line);
    if (_epgLogBuffer.length > 300) _epgLogBuffer.shift();
  }
  
  // Speichere im API-Log wenn es ein API-, LOAD-, PLAY-, PROFILE-, oder SELECT-Eintrag ist
  if (msg.startsWith("[LOAD-") || msg.startsWith("[LOAD] ") || msg.startsWith("[API] ") || 
      msg.startsWith("[PLAY] ") || msg.startsWith("[PROFILE]") || msg.startsWith("[SELECT]")) {
    _apiLogBuffer.push(line);
    if (_apiLogBuffer.length > 500) _apiLogBuffer.shift();
    if (state.activePanel === "api-log" && !_logPausedState["api-log"]) _refreshApiLog();
  }
  
  if (state.activePanel === "epg-log" && !_logPausedState["epg-log"]) _refreshEpgLog();
}

function loadingHTML(text) {
  return `<div style="padding:14px;text-align:center">
    <div style="color:var(--text2);font-family:var(--mono);font-size:12px;margin-bottom:8px">${text}</div>
    <div class="load-progress-track"><div class="load-progress-bar"></div></div>
  </div>`;
}

// ── Zeitleiste für VOD/Serien ────────────────────────────────────────────────

let _seekInterval = null;
let _seekDragging = false;
let _windowDragging = false;  // OPTIMIERUNG: Flag um Window-Drag-Blockierungen zu vermeiden

function fmtTime(s) {
  if (!s || s < 0) return "0:00";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  if (h > 0) return h + ":" + String(m).padStart(2, "0") + ":" + String(sec).padStart(2, "0");
  return m + ":" + String(sec).padStart(2, "0");
}

function startSeekUpdater() {
  stopSeekUpdater();
  console.log("[UI] startSeekUpdater");
  _seekInterval = setInterval(async () => {
    if (!state.playing || state.paused || _seekDragging) return;
    if (state.mode !== "vod" && state.mode !== "series") return;
    try {
      const [pos, dur] = await Promise.all([
        api.getProperty("time-pos"),
        api.getProperty("duration"),
      ]);
      if (pos != null && dur != null && dur > 0) {
        $("seek-bar").max = dur;
        $("seek-bar").value = pos;
        $("seek-pos").textContent = fmtTime(pos);
        $("seek-dur").textContent = fmtTime(dur);
      }
    } catch {}
  }, 1000);
}

function stopSeekUpdater() {
  if (_seekInterval) { clearInterval(_seekInterval); _seekInterval = null; }
}

function extractSampleRate(value) {
  if (value == null) return undefined;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string") {
    const num = Number(value.replace(/[^0-9.]/g, ""));
    return Number.isFinite(num) && num > 0 ? num : undefined;
  }
  if (typeof value === "object") {
    const candidates = [
      value.samplerate,
      value.sample_rate,
      value.sampleRate,
      value.reported_sample_rate,
      value.requested_sample_rate,
      value.reported,
      value.requested,
    ];
    for (const cand of candidates) {
      const result = extractSampleRate(cand);
      if (result !== undefined) return result;
    }
  }
  return undefined;
}

async function refreshStreamInfo() {
  // Liest alle Stream-Infos in einem einzigen Aufruf über mpv-API
  try {
    const [videoCodec, audioCodec, hwdec, fileFormat, width, height, fps, sampleRate, trackList] = await Promise.all([
      api.getProperty("video-codec").catch(() => null),
      api.getProperty("audio-codec").catch(() => null),
      api.getProperty("hwdec").catch(() => null),
      api.getProperty("file-format").catch(() => null),
      api.getProperty("width").catch(() => null),
      api.getProperty("height").catch(() => null),
      api.getProperty("estimated-vf-fps").catch(() => null),
      api.getProperty("audio-samplerate").catch(() => null),
      api.getProperty("track-list").catch(() => null),
    ]);
    if (videoCodec) $("inf-codec").textContent = String(videoCodec).toUpperCase();
    if (audioCodec) $("inf-audio").textContent = String(audioCodec).toUpperCase();
    if (hwdec && hwdec !== "no") $("inf-gpu").textContent = hwdec;
    // Containerformat: "matroska,webm" → "MKV", "mp4" → "MP4" etc.
    if (fileFormat) {
      const fmt = String(fileFormat).split(",")[0].trim().toLowerCase();
      const fmtMap = { matroska: "MKV", mp4: "MP4", avi: "AVI", mov: "MOV", webm: "WebM", ogg: "OGG", hls: "HLS", mpegts: "TS", mpeg: "MPEG", flv: "FLV", wav: "WAV", aac: "AAC" };
      $("inf-proto").textContent = fmtMap[fmt] || fmt.toUpperCase();
    }
    if (Number.isFinite(width) && Number.isFinite(height)) {
      $("inf-profile").textContent = `${width}x${height}`;
    }
    const fpsValue = normalizeFrameRate(fps);
    if (fpsValue !== undefined && !Number.isNaN(fpsValue) && fpsValue > 0) {
      $("inf-mpv").textContent = formatFrameRate(fpsValue);
    }
    if (sampleRate) $("inf-fmt").textContent = `${sampleRate} Hz`;
    // Audio-Tracks aus track-list → Tracks-Feld
    if (Array.isArray(trackList)) {
      const audioTracks = trackList.filter(t => t.type === "audio");
      if (audioTracks.length > 0) {
        const names = audioTracks.map((t, i) => t.lang || t.language || t.title || `Track ${i + 1}`).join(" / ");
        $("inf-status").textContent = names;
      }
    }
  } catch {
    // ignore property errors - Infos sind optional
  }
}

// Seek-Bar Interaktion: Dragging verhindert Überschreiben durch Updater
$("seek-bar").addEventListener("mousedown", () => { _seekDragging = true; });
$("seek-bar").addEventListener("mouseup",   () => { _seekDragging = false; });
$("seek-bar").addEventListener("input", () => {
  const val = +$("seek-bar").value;
  $("seek-pos").textContent = fmtTime(val);
  api.seekAbs(val);
});
