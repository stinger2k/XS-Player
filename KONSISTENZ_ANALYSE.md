# 🔍 Flag-Konsistenz-Analyse

## Zusammenfassung
Die Flag-Setzung hat mehrere Inkonsistenzen, die zu Problemen führen können.

---

## 1️⃣ Flagging-Konzept

Es gibt 3 Kategorien von Flags für jedes UI-Element (Beispiel: Info-Panel):

### `enabled` Flag (Checkbox in Settings)
- Zeigt, ob Feature **aktiviert** ist (vom User eingestellt)
- Wenn `enabled=false`, dann **MUSS** `visible=false` sein
- Wenn `enabled=true`, dann **KANN** `visible=true/false` sein (User-Wahl)

### `visible` Flag (aktueller DOM-Zustand)
- Zeigt, ob Element gerade **angezeigt** wird
- Abhängig von `enabled` Flag

### `collapsed` Flag (für Panel-Elements)
- Zeigt, ob Element **eingeklappt** ist (nur für Panels mit Tabs)
- Unabhängig von `enabled` und `visible`

---

## ✅ Konsistente Implementierung

### State Default (Zeile 310-330)
```javascript
info: true,              // ✅ RICHTIG: Panel beim Start sichtbar
infoEnabled: true,       // ✅ RICHTIG: Aktiviert
infoCollapsed: false,    // ✅ RICHTIG: Aufgeklappt
```

### loadSession() (Zeile 555-598)
```javascript
info: data.ui?.info ?? false,        // ❌ PROBLEM: Default=false (nicht true!)
infoEnabled: data.ui?.infoEnabled ?? true,
infoCollapsed: data.ui?.infoCollapsed ?? false,

// Konsistenz-Check: ✅ RICHTIG
if (!state.ui.infoEnabled) {
  state.ui.info = false;
}
```

---

## ⚠️ INKONSISTENZEN GEFUNDEN

### 1. loadSession() Default (Zeile 564)
| Flag | Current | Should Be | Problem |
|------|---------|-----------|---------|
| `info` | `false` | `true` | Widerspruch mit state Default! |

**Effekt:** Wenn keine Session-Daten vorhanden, wird Panel mit `false` statt `true` geladen.

---

### 2. ALT+F5 Hotkey (Zeile 1220-1223)
```javascript
state.ui.sidebar = false;
state.ui.info = false;
state.ui.infoEnabled = false;  // ❌ PROBLEM: Vermischt info mit infoEnabled!
state.ui.controls = false;
```

**Problem:** `infoEnabled` wird auf `false` gesetzt (wie in der Tab-Leiste Toggle-Bug!)

**Effekt:** 
1. User drückt ALT+F5 → alle Elemente versteckt
2. Sidebar wird danach aktiviert
3. Aber `infoEnabled=false`
4. User kann Panel nie wieder aktivieren! (genau wie alter Bug)

---

### 3. Tab-Leiste Icon Toggle (Zeile 1617)
```javascript
state.ui.info = !state.ui.info;
// infoEnabled wird NICHT geändert ✅ RICHTIG
```

**Status:** ✅ RICHTIG (Zeile 1619 wurde entfernt)

---

### 4. connectWithProfile() Reihenfolge (Zeile 1720-1732)
```javascript
setUI("info", state.ui.infoEnabled && state.ui.info);
// Das ist CONDITIONAL!
// Wenn infoEnabled=true & info=true → setUI("info", true)
// Aber info ist jetzt default=true, infoEnabled=true
// → Result: setUI("info", true && true) = setUI("info", true) ✅
```

**Status:** ✅ OK (aber fragil wegen der Defaults)

---

## 🔧 FIXES ERFORDERLICH

### Fix 1: loadSession() Default (Zeile 564)
```javascript
// BEFORE:
info: data.ui?.info ?? false,

// AFTER:
info: data.ui?.info ?? true,  // Match state default!
```

### Fix 2: ALT+F5 Hotkey (Zeile 1222)
```javascript
// BEFORE:
state.ui.infoEnabled = false;  // FALSCH!

// AFTER:
// NICHT SETZEN! infoEnabled sollte unverändert bleiben
```

---

## 🎯 Konsistenz-Rules (nach Fixes)

### Rule 1: Defaults
- State default und loadSession() default müssen **identisch** sein
- `info: true` (both places)

### Rule 2: Flag-Separation
- **Visibility** (`info`): wird geändert von Toggle, Tab-Click
- **Enabled** (`infoEnabled`): wird **NUR** von Settings geändert
- **Collapsed** (`infoCollapsed`): wird **NUR** von Tab-Click geändert

### Rule 3: ALT+F5
- Versteckt UI-Elemente (ändert `visible` Flags)
- Ändert **NICHT** `enabled` Flags!

---

## Übersicht der Flag-Setzungs-Orte

| Stelle | Setzt Flags | Status |
|--------|-------------|--------|
| State Default | visible + enabled + collapsed | ✅ OK (nach Fix1) |
| loadSession() | visible + enabled + collapsed | ⚠️ FALSCH (Fix1+Fix2) |
| connectWithProfile() | visible + enabled + collapsed | ✅ OK |
| Tab-Click | visible, collapsed | ✅ OK |
| Tab-Icon Toggle | visible | ✅ OK |
| Right-Click Toggle | visible | ✅ OK |
| ALT+F5 Hotkey | visible | ❌ FALSCH (setzt auch enabled!) |
| Settings Menu | enabled + visible | ✅ OK |

---

## 📋 Checkliste für Fixes

- [ ] Fix 1: loadSession() default `info` von `false` → `true`
- [ ] Fix 2: ALT+F5 Hotkey entfernt `state.ui.infoEnabled = false`
- [ ] Fix 3: Build testen
- [ ] Fix 4: Konsistenz-Test durchführen
