# XStream Player: MPV-Einbettungs-Fehlerszenarien
## Detaillierte Analyse kritischer Fehlerfälle

**Status:** ✅ Analyse abgeschlossen  
**Datum:** 14. Mai 2026  
**Fokus:** Szenarien, in denen mpv nicht eingebettet wird oder die Einbettung verliert

---

## 1. FEHLER-KATEGORIEN

### A) **Fenstersuche schlägt fehl**
Das Fenster existiert nie oder wird nicht gefunden → `[EMBED] CRITICAL: mpv window not found after 5 seconds`

### B) **Falsche Fenster-Instanz eingebettet**
Mehrere mpv-Prozesse → falsche HWND wird eingebettet

### C) **Fenster existiert, aber ist nicht steuerbar**
Fenster ist leer, nicht sichtbar oder beschädigt

### D) **Einbettung verliert sich später**
Parent-Fenster wird zerstört, Z-Order verstellt sich, IPC-Verbindung reißt ab

---

## 2. DETAILLIERTE SZENARIEN

### 🔴 **SZENARIO 1: mpv startet, aber kein sichtbares Fenster**

**Auslöser:**
- Grafiktreiber-Fehler (GPU nicht zugreifbar)
- mpv-Konfiguration fehlerhaft (`~/.config/mpv/mpv.conf`)
- Antivirus blockiert Fenster-Erstellung
- mpv-Plugins laden fehlerhaft
- `--geometry=32000+32000` position hat unerwartete Nebeneffekte

**Beobachteter Ablauf:**
```
1. spawn(mpv) erfolgreich → process.pid vorhanden
2. findMpvHwnd(pid) startet PowerShell-EnumWindows
3. 60 Versuche × 80ms = 5 Sekunden warten
4. Kein Fenster gefunden → callback findet nie sichtbares Fenster
5. embedFailureCount++ → max. 3 Versuche
6. Nach 3. Fehlversuch: taskkill /IM mpv.exe /F
```

**Symptom für Benutzer:**
- Player wartet 5 Sekunden dann "Fehler: mpv nicht gefunden"
- Audio-Stream könnte trotzdem im Hintergrund laufen
- mpv-Prozess läuft unkontrolliert weiter, bis `taskkill` ihn findet

**Kritischer Code (main.ts ~570):**
```typescript
for (let i = 0; i < 60; i++) {
  mpvHwnd = this.findMpvHwnd(pid);
  if (mpvHwnd) { console.log("[EMBED] HWND nach " + (150 + i * 80) + "ms"); break; }
  await this.sleep(80);
}
if (!mpvHwnd) {
  // [Fehlerbehandlung mit max 3 Versuchen]
  this.embedFailureCount++;
}
```

**Mögliche Ursachen (Wurzeln):**
1. **Grafiktreiber-Bug:** GPU kann keinen neuen Context erstellen
   - Symptom: mpv.exe im Task-Manager sichtbar, aber Fenster ist invisibel
   - Lösung: GPU-Neustart nötig
   
2. **mpv.conf ist kaputt:** Ungültige Parameter
   - Symptom: mpv startet, gibt Fehler auf stderr, beendet sich dann
   - Lösung: Validierung von mpv.conf beim Startup
   
3. **Antivirus-Blockade:** Fenster-Erstellung ist blockiert
   - Symptom: Process läuft, aber `EnumWindows` findet kein Fenster
   - Lösung: Whitelisting in Antivirus

---

### 🔴 **SZENARIO 2: Mehrere mpv-Instanzen → Falsche HWND eingebettet**

**Auslöser:**
- Benutzer öffnet manuell `mpv.exe` während XStream läuft
- WinGet-Shim startet Sekundär-Instanz
- Vorherige mpv-Prozesse nicht vollständig beendet
- Schnelle Neustart-Versuche erzeugen mehrere Prozesse

**Beobachteter Ablauf:**
```
XStream startet mpv.exe mit PID 1234
Benutzer öffnet auch mpv.exe mit PID 5678
  
findMpvHwnd(1234) baut Liste:
  $mpvPids = @(1234) + @(Get-Process -Name mpv)
           = @(1234, 5678)  // BEIDE!

EnumWindows sucht Windows mit PID in @(1234, 5678)
Findet zuerst PID 5678 Fenster (das externe!)
Gibt HWND von PID 5678 zurück → FALSCH!

XStream bettet FALSCHES Fenster ein
```

**Symptom für Benutzer:**
- XStream zeigt schwarzen Player
- Das externe mpv-Fenster wird mit `SetParent()` eingebettet (falsch!)
- XStream kann nicht steuern (falsche HWND)
- Original-mpv (PID 1234) läuft unkontrolliert im Hintergrund

**Kritischer Code (main.ts ~360):**
```typescript
private findMpvHwnd(pid: number): string | null {
  const out = runPs([
    // ...
    `$mpvPids = @(${pid}) + @(Get-Process -Name mpv -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)`,
    // Sammelt ALLE PIDs!
    "$cb = [WF+EP]{ param($h,$l)",
    "  if ($script:mpvPids -contains [int]$p) {",  // Akzeptiert JEDEN aus der Liste
    "    // prüfe Klassenname, aber nicht PID exakt!
    "  }",
    "}",
    // ...
  ]);
}
```

**Fehler im Design:**
- Sollte: Fenster mit **EXAKT PID `pid`** finden
- Tatsächlich: Akzeptiert **JEDEN** Prozess aus der mpv-Liste

**Mögliche Ursachen (Wurzeln):**
1. **Benutzer öffnet manuell mpv** – keine Kontrolle über Benutzer
2. **WinGet-Shim:** Andere Instanz startet vor unserer
3. **Crash ohne vollständigen Cleanup:** Alter Process läuft noch

**Verbesserung notwendig:**
```typescript
// Sollte sein: Nur Fenster mit EXAKT pid=<unser PID>
const out = runPs([
  // ...
  `$targetPid = ${pid}`,
  "$cb = [WF+EP]{ param($h,$l)",
  "  $p=[uint32]0; [WF]::GetWindowThreadProcessId($h,[ref]$p)|Out-Null",
  "  if ([int]$p -eq $targetPid) {",  // NUR unser PID!
  "    // prüfe Fenster",
  "  }",
  "}",
]);
```

---

### 🟠 **SZENARIO 3: PowerShell-Timeout bei Fenstersuche**

**Auslöser:**
- System unter hoher Last
- Antivirus scannt beim ersten PowerShell-Aufruf
- viele Prozesse → `EnumWindows()` dauert länger

**Beobachteter Ablauf:**
```
150ms:  await this.sleep(150)
230ms:  1. Aufruf findMpvHwnd() 
        → PowerShell-Start 100ms + EnumWindows 50ms = 150ms
        → Rückgabe: null (mpv startet gerade erst)

310ms:  await this.sleep(80)
390ms:  2. Aufruf findMpvHwnd()
        → PowerShell-Start 150ms (Antivirus!) + EnumWindows 100ms = 250ms
        → Rückgabe: null

660ms:  3. Aufruf findMpvHwnd()
        → PowerShell endlich schneller: 80ms + EnumWindows 50ms = 130ms
        → Rückgabe: mpv-HWND GEFUNDEN! ✓

// Problem: Falls mpv länger als erwartet braucht, passen
// die 80ms-Intervalle nicht mehr!
```

**Symptom:**
- Auf schnellen Systemen: Läuft perfekt (< 500ms)
- Auf langsamen Systemen oder unter Last: Timeout nach 5 Sekunden (fälschlich!)
- Benutzer sieht "mpv nicht gefunden" obwohl mpv läuft

**Kritischer Code (main.ts ~595):**
```typescript
for (let i = 0; i < 60; i++) {
  if (this.initAbort?.signal.aborted) return;
  mpvHwnd = this.findMpvHwnd(pid);  // Jeder Call = neue PowerShell!
  if (mpvHwnd) { break; }
  await this.sleep(80);  // Aber nur 80ms warten!
}
```

**Das Problem:**
- Jedes `findMpvHwnd()` startet **NEUE PowerShell**-Prozess
- PowerShell-Startup kostet 50-150ms je nach System
- Nach der Suche: insgesamt 5000ms Zeitbudget
- Wenn jede PowerShell 150ms kostet → nur 33 Aufrufe möglich (nicht 60!)

**Verbesserung notwendig:**
```typescript
// Option A: PowerShell-Instanz reuse (kompliziert, aber schnell)
// Option B: Fallback zu Native C++ DLL statt PowerShell
// Option C: Längere Timeout: 10+ Sekunden
// Option D: Parallele PowerShell-Aufrufe (Race-Condition-Gefahr)
```

---

### 🔴 **SZENARIO 4: Fenster wird erstellt, aber nie sichtbar**

**Auslöser:**
- GPU-Fehler: mpv kann kein Rendering-Context erstellen
- Treiber-Inkompatibilität (z.B. `--vo=gpu` auf Intel iGPU fehlerhaft)
- Display-Manager gibt Fenster, aber rendert Schwarz
- mpv-Shader laden fehlerhaft

**Beobachteter Ablauf:**
```
1. findMpvHwnd() findet Fenster → success!
2. this.hideWindow(mpvHwnd) → Fenster ausgeblendet
3. this.doSetParent() → SetParent erfolgreich
4. this.doMoveWindow() → MoveWindow erfolgreich
5. ShowWindow(..., 8) → "Zeige Fenster"
6. Z-Order fix 3× durchgeführt
7. this.embedded = true

Log: "[EMBED] ✓ Window successfully embedded (HWND=...) - Z-Order corrected"
    ✓ Status looks good!

ABER: Fenster ist LEER/SCHWARZ → kein Video-Output
      Benutzer sieht schwarzen Bereich statt UI
```

**Symptom:**
- Log zeigt Erfolg
- HWND ist valid
- Fenster ist eingebettet
- ABER: Kein Video-Output (GPU kann nicht rendern)

**Kritischer Code (main.ts ~675-705):**
```typescript
// Nach dem Embed:
runPs([
  "[SW]::ShowWindow([IntPtr]${mpvHwnd}, 8) | Out-Null",  // SW_SHOWNA
], "xs_show.ps1", 2000);

await this.sleep(100);

// Z-Order fix
for (let i = 0; i < 3; i++) {
  runPs([
    "[ZO]::SetWindowPos([IntPtr]${mpvHwnd}, [ZO]::HWND_BOTTOM, ...)",
  ], `xs_zorder_${i}.ps1`);
  await this.sleep(150);
}

this.embedded = true;  // ← Blind gesetzt! Keine Validierung!
```

**Fehler im Design:**
- Kein Check ob Fenster wirklich Grafik rendert
- `embedded = true` wird blind gesetzt
- Später kann Client nicht unterscheiden: "Fenster leer" vs. "Einbettung erfolgreich"

**Verbesserung notwendig:**
```typescript
// Nach ShowWindow: Prüfe ob Fenster wirklich sichtbar ist
const isRendering = checkIfWindowCanRender(mpvHwnd);
if (!isRendering) {
  console.error("[EMBED] Fenster sichtbar aber kann nicht rendern!");
  // Recovery-Versuch:
  // 1. Versuche andere GPU (--vo=d3d11 statt gpu)
  // 2. Versuche Software-Rendering
  // 3. Breche mit Fehler ab
}
```

---

### 🔴 **SZENARIO 5: Z-Order wird sofort nach SetWindowPos wieder geändert**

**Auslöser:**
- Windows re-ordering bei fokussierten Fenstern
- Chrome-Renderer in Electron setzt eigene Z-Order
- Andere Programme greifen ein

**Beobachteter Ablauf:**
```
1. ShowWindow(mpvHwnd, 8)  → SW_SHOWNA (show aber no activate)
   Windows setzt Z-Order auf "normale Ebene"

2. SetWindowPos(..., HWND_BOTTOM, ..., SWP_NOACTIVATE)  → Versuche zu senken
   Wird durchgeführt, aber...

3. Chrome-Renderer (in Electron) macht intern SetWindowPos
   → Electron-Fenster wird wieder "normal" (mpv + alles unter ihm)

4. Versuche 2 und 3 (mit 150ms delay) helfen nicht:
   Z-Order wird von Windows/Electron wieder überschrieben

Result: mpv-Fenster sitzt ÜBER dem UI!
        Benutzer sieht schwarzes Fenster statt Schaltflächen
```

**Symptom:**
- Video startet
- Player sieht schwarz aus (mpv-Fenster überlagert Electron-UI)
- Rechtsklick funktioniert nicht (auf mpv statt auf Electron)

**Kritischer Code (main.ts ~690-702):**
```typescript
for (let i = 0; i < 3; i++) {
  runPs([
    "[ZO]::SetWindowPos([IntPtr]${mpvHwnd}, [ZO]::HWND_BOTTOM, 0, 0, 0, 0, [ZO]::SWP_NOSIZE -bor [ZO]::SWP_NOMOVE -bor [ZO]::SWP_NOACTIVATE) | Out-Null",
  ], `xs_zorder_${i}.ps1`, 300 + (i * 100));
  await this.sleep(150);
}
```

**Fehler im Design:**
- Nur 3 Versuche mit je 150ms = total 450ms
- Z-Order-Änderungen können länger dauern
- Kein Fallback falls SetWindowPos fehlschlägt

**Root Cause:**
- `SetWindowPos()` mit `HWND_BOTTOM` ist nicht persistent
- Electron ändert Z-Order beim nächsten UI-Update
- Keine Hooks um Z-Order dauernd zu sichern

---

### 🟠 **SZENARIO 6: Parent-Check erkennt Verlust zu spät**

**Auslöser:**
- Fenster-Manager (AltTab, Win+D) verstellt Parent
- Malware ändert Fenster-Beziehungen
- Windows-Update setzt Fenster zurück

**Beobachteter Ablauf:**
```
00:00 - embedMpv() erfolgreich → startParentCheck()
00:00 - this.parentCheckInterval = setInterval(..., 6000)

00:02 - [externe Kraft] ändert parent Fenster
        GetParent() würde jetzt anders zurückgeben

00:06 - [Erste periodische Prüfung]
        Parent ist jetzt anders! Re-embed wird versucht.
        Aber: Video wurde in der Zwischenzeit unterbrochen.

00:12 - [Zweite Prüfung] – falls Problem persistiert
```

**Symptom:**
- Video lädt
- Nach kurzer Zeit: Bild stoppt, Audio läuft weiter oder stoppt auch
- Keine sofortige Fehlermeldung

**Kritischer Code (main.ts ~480-500):**
```typescript
private startParentCheck(): void {
  if (this.parentCheckInterval) return;
  this.parentCheckInterval = setInterval(() => {
    // Prüfe alle 6 Sekunden
    const parentHwnd = runPs([...]).trim()...;
    if (parentHwnd && parentHwnd !== "0" && parentHwnd !== electronHwnd) {
      console.log("[EMBED] Parent lost! Re-embed…");
      this.doSetParent(this.mpvHwnd, electronHwnd);
    }
  }, 6000);  // ← 6 Sekunden ist LANGE!
}
```

**Problem:**
- 6-Sekunden-Intervall ist zu lange für schnelle Fehler
- Während Prüfungsintervall könnte viel kaputt gehen
- Kein sofortiges Parent-Lost-Signal

**Verbesserung notwendig:**
```typescript
// Option A: Schneller prüfen (z.B. 1000ms statt 6000ms)
//           → Mehr CPU-Last
// Option B: Bei play() sofort prüfen (nicht nur periodisch)
// Option C: Windows-Hooks für sofortige Benachrichtigung
```

---

### 🟠 **SZENARIO 7: `play()` Re-Embed schlägt fehl, wird aber ignoriert**

**Auslöser:**
- Benutzer klickt neuen Kanal während embedMpv() noch läuft
- Fenster wurde vom OS zerstört
- SetParent() schlägt in PowerShell fehl

**Beobachteter Ablauf:**
```
// Szenario: Fenster wurde zerstört aber stored mpvHwnd ist noch vorhanden
play("http://stream.url") aufgerufen
  ↓
if (this.mpvHwnd && !this.embedded) {
  const electronHwnd = this.getElectronHwnd();
  if (electronHwnd) {
    this.doSetParent(this.mpvHwnd, electronHwnd);  // ← PowerShell Error!
    this.doMoveWindow(this.mpvHwnd);                // ← Auch Error
    this.embedded = true;  // ← BLIND GESETZT! Fehler wurde ignoriert!
  }
}
  ↓
this.sendIpc({ command: ["loadfile", url, "replace"] });  // ← Aber fenster ist nicht eingebettet!
  ↓
Video lädt, aber wird nicht angezeigt (fenster ist nicht sichtbar)
```

**Symptom:**
- Benutzer klickt Kanal
- Audio startet, aber Bild ist schwarz
- Kein Fehler angezeigt (alles "erfolgreich")

**Kritischer Code (main.ts ~980-1000):**
```typescript
// Make mpv visible again after stopStream
if (this._mpvHidden && this.embedded) {
  // ...
}

// Unpause falls pausiert
this.sendIpc({ command: ["set_property", "pause", false] });

this._playing = true;
this.sendIpc({ command: ["loadfile", url, "replace"] });
this.emit("mpv:playing", { url: maskSensitiveData(url), title });
```

**Fehler im Design:**
- `doSetParent()` und `doMoveWindow()` haben keine Error-Handling
- `this.embedded = true` wird gesetzt ohne Bestätigung
- IPC-Befehle werden gesendet obwohl Fenster nicht eingebettet ist

**Verbesserung notwendig:**
```typescript
if (this.mpvHwnd && !this.embedded) {
  const electronHwnd = this.getElectronHwnd();
  if (electronHwnd) {
    try {
      const setParentOk = this.doSetParent(this.mpvHwnd, electronHwnd);
      const moveOk = this.doMoveWindow(this.mpvHwnd);
      
      if (setParentOk && moveOk) {
        this.embedded = true;
      } else {
        console.error("[MPV] Re-embed failed in play()");
        this._playing = false;
        this.emit("mpv:error", { message: "Re-embed fehlgeschlagen" });
        return;  // ← Stoppe hier, nicht weitermachen!
      }
    } catch (e) {
      console.error("[MPV] Re-embed exception:", e);
      this.emit("mpv:error", { message: "Einbettungsfehler" });
      return;
    }
  }
}
```

---

### 🟠 **SZENARIO 8: Electron-Fenster wird zerstört während embedMpv() läuft**

**Auslöser:**
- Benutzer schließt XStream während Fenster gesucht wird
- `quit()` aufgerufen während `init()` läuft
- Electron-Fenster crash (selten aber möglich)

**Beobachteter Ablauf:**
```
00:00 - init() aufgerufen → spawn(mpv)
00:01 - embedMpv(pid) startet → getElectronHwnd() = "0x12345678"
00:02 - Benutzer klickt [X] → quit()
00:02 - Electron-Fenster wird zerstört, aber...
00:02 - ... embedMpv() läuft noch! (Sleeps)
00:04 - findMpvHwnd() findet Fenster ✓
00:05 - this.doSetParent(mpvHwnd, "0x12345678")  ← UNGÜLTIG!
        PowerShell versucht SetParent mit zerstörter HWND → Error
```

**Symptom:**
- Benutzer schließt App
- mpv läuft weiter unkontrolliert im Hintergrund
- SetParent-Fehler sind silent (nicht gehänselt)

**Kritischer Code (main.ts ~540-560):**
```typescript
private async embedMpv(pid: number): Promise<void> {
  const electronHwnd = this.getElectronHwnd();  // Wird am Start gelesen
  if (!electronHwnd) { return; }

  let mpvHwnd: string | null = null;
  await this.sleep(150);
  for (let i = 0; i < 60; i++) {
    if (this.initAbort?.signal.aborted) return;  // ← Prüft Abort-Signal
    mpvHwnd = this.findMpvHwnd(pid);
    if (mpvHwnd) break;
    await this.sleep(80);
  }

  // Nach 5+ Sekunden hier ankommen – aber Electron ist weg!
  if (mpvHwnd) {
    this.doSetParent(mpvHwnd, electronHwnd);  // ← electronHwnd ist jetzt invalid!
  }
}
```

**Fehler im Design:**
- `electronHwnd` wird einmal am Anfang gelesen, aber nicht re-validiert
- Falls Fenster zerstört wird, wird elektronische HWND trotzdem benutzt
- Kein Check ob `this.win` noch existiert

**Verbesserung notwendig:**
```typescript
// Vor jedem SetParent: Prüfe ob Electron-Fenster noch valid ist
if (this.win?.isDestroyed()) {
  console.log("[EMBED] Electron window destroyed, aborting embed");
  return;
}

// Oder: Re-lese electronHwnd kurz vor SetParent
const currentElectronHwnd = this.getElectronHwnd();
if (!currentElectronHwnd || currentElectronHwnd !== electronHwnd) {
  console.log("[EMBED] Electron HWND changed, aborting embed");
  return;
}
```

---

### 🟠 **SZENARIO 9: IPC-Pipe wird nicht erstellt oder ist blockiert**

**Auslöser:**
- Antivirus blockiert Named Pipes
- Netzwerk-Drive hat Locking-Probleme
- Dateisystem voll
- Berechtigungs-Fehler

**Beobachteter Ablauf:**
```
1. spawn(mpv, ["--input-ipc-server=\\.\pipe\mpvpipe", ...])
   ✓ mpv startet erfolgreich
   ✗ Kann Named Pipe nicht erstellen (Antivirus blockiert)
   
2. mpv läuft im Idle-Modus, antwortet aber NICHT auf IPC
   (mpv funktioniert auch ohne IPC, aber nicht steuerbar)

3. embedMpv() succeeds
   ✓ Fenster gefunden und eingebettet

4. play(url) aufgerufen
   ✗ this.sendIpc({ command: ["loadfile", url] })
   → Fehler: Pipe nicht verbunden → IPC-Fehler

5. Log zeigt Fehler, aber Fenster ist bereits eingebettet
   (Benutzer sieht schwarzes Video-Fenster, nicht antwortend)
```

**Symptom:**
- mpv-Fenster ist eingebettet ✓
- aber nicht steuerbar ✗
- Benutzer klickt Kanäle, nichts passiert
- Kein Video (oder false-started Video das nicht kontroliert wird)

**Kritischer Code (main.ts ~935):**
```typescript
const args = [
  "--idle=yes",
  "--input-ipc-server=" + this.ipcPath,  // Z.B.: \\.\pipe\mpvpipe
  // ... andere args ...
];

const proc = spawn(bin, args, { ... });
// Kein Check ob IPC erfolgreich erstellt wurde!

await this.embedMpv(proc.pid);
// embedMpv() prüft auch nicht ob IPC funktioniert!

// Später in play():
this.sendIpc({ command: ["loadfile", url, "replace"] });
// ← Fehler wenn pipe nicht existiert
```

**Fehler im Design:**
- Kein Validierungs-Check nach spawn() ob IPC verfügbar ist
- embedMpv() gibt success zurück auch wenn IPC offline ist
- Erst bei play() wird der Fehler erkannt (zu spät)

**Verbesserung notwendig:**
```typescript
// Nach spawn(): Warte kurz, prüfe dann ob IPC erreichbar ist
const ipcReady = await this.isIpcAvailable(500);
if (!ipcReady) {
  console.error("[MPV] IPC pipe not reachable after spawn!");
  // Versuche mit Antivirus-Whitelist oder fallback
  // Oder: Breche ab mit Fehler
  throw new Error("IPC pipe not available");
}
```

---

### 🔴 **SZENARIO 10: Race Condition zwischen Parent-Check und play()**

**Auslöser:**
- Mehrere asynchrone Operationen gleichzeitig
- `setWindowPos()` von verschiedenen Threads durcheinander
- Electron-Renderer und Main-Process-Operationen kollidieren

**Beobachteter Ablauf:**
```
T+0ms:   User klickt Kanal
         play(url) aufgerufen
         
T+10ms:  if (this.mpvHwnd && !this.embedded) {
           this.doSetParent(mpvHwnd, electronHwnd);  ← PowerShell Call #1
         }

T+20ms:  parentCheckInterval.tick() [6 Sekunde vorher gestartet]
         GetParent() prüft
         Result: Parent stimmt nicht
         this.doSetParent(mpvHwnd, electronHwnd);  ← PowerShell Call #2
         
T+30ms:  [PowerShell Call #1 findet Aufruf 1]
         SetParent(...) erfolgt
         Z-Order wird angepasst
         
T+40ms:  [PowerShell Call #2 findet Aufruf 2]
         SetParent(...) erfolgt (redundant aber OK)
         Z-Order wird wieder angepasst
         
T+50ms:  Electron-UI macht eigenes setBounds()
         Das triggert Windows WM_SIZE
         Electron re-renders alles
         → mpv-Z-Order wird eventuell wieder überschrieben!

Result: Fenster ist beschädigt, Z-Order unklar,
        Video wird möglicherweise an falscher Position angezeigt
```

**Symptom:**
- Fenster-Flakern oder Artefakte
- Video ist sichtbar aber an falscher Position
- Gelegentlich ist mpv über dem UI (falsch)

**Kritischer Code:**
```typescript
// play() zeile ~980:
if (this.mpvHwnd && !this.embedded) {
  this.doSetParent(this.mpvHwnd, electronHwnd);  // Async!
  this.doMoveWindow(this.mpvHwnd);                // Async!
  this.embedded = true;  // Blind gesetzt
}

// parentCheckInterval zeile ~490:
setInterval(() => {
  if (parentHwnd !== electronHwnd) {
    this.doSetParent(this.mpvHwnd, electronHwnd);  // Kann gleichzeitig mit play() sein!
  }
}, 6000);
```

**Fehler im Design:**
- Kein Locking zwischen gleichzeitigen SetParent()-Aufrufen
- `this.embedded` flag wird nicht atomisch verwaltet
- Multiple async PowerShell-Aufrufe können durcheinander geraten

**Verbesserung notwendig:**
```typescript
private _setParentInProgress = false;

private async doSetParentSafe(...): Promise<boolean> {
  while (this._setParentInProgress) {
    await this.sleep(10);  // Warte bis andere Operation fertig
  }
  
  this._setParentInProgress = true;
  try {
    return this.doSetParent(...);
  } finally {
    this._setParentInProgress = false;
  }
}

// Ersetze alle doSetParent() mit doSetParentSafe()
```

---

## 3. ZUSAMMENFASSUNG: ROOT CAUSES

| Szenario | Root Cause | Lösungsansatz |
|----------|-----------|--------------|
| 1 - Fenster nicht gefunden | GPU/Treiber/Config-Fehler | Fallback zu SW-Rendering, besseres Error-Handling |
| 2 - Falsche Instanz | PID-Filter zu permissiv | Exakte PID-Matching statt PID-Liste |
| 3 - Timeout bei Suche | PowerShell-Startup-Zeit | C++/DLL statt PowerShell, oder längeres Timeout |
| 4 - Fenster leer | Grafiktreiber | GPU-Fallback, bessere Validierung |
| 5 - Z-Order falsch | Windows re-ordering | Persistente Hooks, mehrere Versuche |
| 6 - Parent spät erkannt | 6-Sekunden-Prüf-Intervall | Schnellere Checks (1-2 Sekunden) oder Windows-Hooks |
| 7 - Re-Embed ignoriert Fehler | Keine Error-Handling | Validierung vor IPC-Befehlen |
| 8 - Electron HWND invalid | Keine Re-Validierung | Prüfe Electron-Fenster vor SetParent() |
| 9 - IPC blockiert | Keine IPC-Validierung nach Spawn | Test auf IPC-Verfügbarkeit nach spawn() |
| 10 - Race-Condition | Keine Synchronisation | Mutex/Lock für doSetParent()-Aufrufe |

---

## 4. KRITIKALSTE FÄLLE

**🔴 MUST-FIX (Sofort):**
1. **Szenario 2:** Mehrere mpv-Instanzen → falsche HWND eingebettet
   - Impact: Komplettes Kontroll-Versagen
   - Fix: Exakte PID-Matching in findMpvHwnd()

2. **Szenario 7:** Re-Embed-Fehler werden ignoriert
   - Impact: Silent failures, kein Video
   - Fix: Error-Handling vor IPC-Befehlen

3. **Szenario 1:** Fenster nicht gefunden → 5-Sekunden-Timeout
   - Impact: Schlechte UX, unkontrollierter mpv-Prozess
   - Fix: Bessere Fehlerbehandlung + GPU-Fallback

**🟠 SHOULD-FIX (Soon):**
4. **Szenario 10:** Race-Condition SetParent/Z-Order
5. **Szenario 6:** Parent-Check zu selten (6 Sekunden)
6. **Szenario 3:** PowerShell-Timeout bei Fenstersuche

---

## 5. TESTFÄLLE FÜR REGRESSION-TESTING

```
Test 1: Normalbetrieb (Basis-Case)
  - XStream öffnet → mpv startet → Video spielt
  - Erwartet: ✓ Fenster eingebettet, Video sichtbar

Test 2: Externe mpv-Instanz
  - XStream öffnet → extern mpv.exe öffnen → XStream Video spielen
  - Erwartet: ✓ Richtige Instanz eingebettet (nicht externe)

Test 3: Schnelle Kanal-Wechsel
  - Mehrere Kanäle schnell nacheinander klicken
  - Erwartet: ✓ Alle spielen korrekt, keine Z-Order-Fehler

Test 4: XStream während Embed schließen
  - Fenster öffnen → sofort quit() aufrufen
  - Erwartet: ✓ mpv wird sauber beendet (keine orphaned prozesse)

Test 5: Fenster verschieben während Video spielen
  - XStream-Fenster dragging
  - Erwartet: ✓ Video folgt, bleibt sichtbar, keine Artefakte

Test 6: Systemfenster überlagern
  - Windows-Notifications/andere Fenster überlagern XStream
  - Erwartet: ✓ Z-Order wird nach kurzer Zeit korrigiert

Test 7: Antivirus-Szenario (simuliert)
  - Pipe-Blockade simulieren
  - Erwartet: ✓ Fehler erkannt, benutzerfreundlich ausgegeben
```

---

## Dokumentation abgeschlossen

Alle 10 kritischen Szenarien wurden analysiert. Implementieren Sie zuerst Szenario 2 Fix (exakte PID-Matching), dann Szenario 7 Fix (Error-Handling).

