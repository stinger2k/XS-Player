# 🔍 Bounds-Konsistenz-Analyse

## Problem gefunden und behoben!

### ❌ PROBLEM: Tab-Leisten-Höhe (Zeile 1272 - GEFIXT)

**Alt (FALSCH):**
```javascript
const tabH = state.ui.infoEnabled && !state.ui.infoCollapsed ? 34 : 0;
```

**Problem:** 
- Wenn `infoCollapsed=true` → `tabH=0`
- Aber Tab-Leiste ist im DOM **sichtbar**! (in `_syncInfoPanelVisibility()`)
- **Widerspruch:** Bounds berücksichtigen Tab-Leiste nicht, obwohl sie sichtbar ist

**Effekt:**
- Panel eingeklappt → Tab-Leiste sichtbar 34px
- Bounds sagt: tabH=0
- MPV Fenster berechnet zu gross!
- Overlays falsch positioniert

**Neu (RICHTIG):** ✅
```javascript
const tabH = state.ui.infoEnabled ? 34 : 0;
```

**Logik:**
- Tab-Leiste Höhe hängt **NUR** von `infoEnabled` ab
- Wenn `infoEnabled=true`: Tab-Leiste IMMER sichtbar (34px), egal ob Panel eingeklappt
- Wenn `infoEnabled=false`: Tab-Leiste versteckt (0px)

---

## ✅ Alle anderen Bounds-Checks (korrekt)

| Element | Check | Status |
|---------|-------|--------|
| Sidebar | `if (state.ui.sidebar)` | ✅ OK |
| OSD | `state.ui.osd ? 40 : 0` | ✅ OK |
| Info Panel | `if (state.ui.info && !state.ui.infoCollapsed)` | ✅ OK |
| Controls | `state.ui.controls ? 52 : 0` | ✅ OK |
| Tab-Leiste | `state.ui.infoEnabled ? 34 : 0` | ✅ **GEFIXT** |

---

## Konsistenz mit _syncInfoPanelVisibility()

**DOM-Logik (Zeile 1085-1115):**
```javascript
if (panelShouldBeVisible) {  // info=true && !infoCollapsed
  panel.classList.remove("hidden");
  tabBar.classList.remove("hidden");
} else {
  panel.classList.add("hidden");
  if (!state.ui.infoEnabled) {
    tabBar.classList.add("hidden");  // Tab-Leiste nur versteckt wenn infoEnabled=false!
  }
}
```

**Bounds-Logik (nach Fix):**
- Panel-Höhe: `if (state.ui.info && !state.ui.infoCollapsed)` → 238px oder 0px
- Tab-Leiste: `if (state.ui.infoEnabled)` → 34px oder 0px

**Konsistenz:**
- ✅ Tab-Leiste sichtbar im DOM wenn `infoEnabled=true`
- ✅ Tab-Leiste zählt 34px in Bounds wenn `infoEnabled=true`
- ✅ PERFEKT synchron!

---

## Alle sendBounds() Aufrufe

| Stelle | Auslöser | Status |
|--------|----------|--------|
| Zeile 841 | Panel-Resize Start | ✅ |
| Zeile 852 | Panel-Resize Ende | ✅ |
| Zeile 894 | Sidebar-Resize Start | ✅ |
| Zeile 905 | Sidebar-Resize Ende | ✅ |
| Zeile 954 | Tab-Wechsel Start | ✅ |
| Zeile 965 | Tab-Wechsel Ende | ✅ |
| Zeile 993 | Sidebar-Toggle | ✅ |
| Zeile 1024 | OSD-Toggle | ✅ |
| Zeile 1032 | OSD-Toggle Ende | ✅ |
| Zeile 1055 | setUI('info') öffnen | ✅ |
| Zeile 1073 | setUI('controls') | ✅ |
| Zeile 1206 | Fullscreen-Wechsel | ✅ |
| Zeile 1373 | Window-Resize | ✅ |

---

## Flag-Separation in Bounds

| Flag | Zweck | Bounds-Impact |
|------|-------|----------------|
| `info` (visible) | Panel sichtbar? | Bestimmt infoH (0 oder 238px) |
| `infoCollapsed` (collapsed) | Panel eingeklappt? | Bestimmt ob infoH=0 (trotz info=true) |
| `infoEnabled` (enabled) | Panel aktiviert? | Bestimmt tabH (0 oder 34px) |
| `sidebar` (visible) | Sidebar sichtbar? | Bestimmt sidebarW (0 oder 312px) |
| `controls` (visible) | Controls sichtbar? | Bestimmt ctrlH (0 oder 52px) |
| `osd` (visible) | OSD sichtbar? | Bestimmt osdH (0 oder 40px) |

**Regel:** Jedes Flag wird **exakt** in der entsprechenden Bounds-Berechnung verwendet.

---

## Testszenarios für Konsistenz

### Szenario 1: Panel eingeklappt
```
State: info=true, infoCollapsed=true, infoEnabled=true
DOM:
  - Panel: hidden ✓
  - Tab-Leiste: sichtbar ✓
Bounds:
  - infoH = 0 (Panel versteckt) ✓
  - tabH = 34 (Tab-Leiste sichtbar) ✓
MPV-Höhe = window.innerHeight - osdH - bottomH
         = innerHeight - 40 - (52+34+0) = innerHeight - 126
```

### Szenario 2: Panel offen
```
State: info=true, infoCollapsed=false, infoEnabled=true
DOM:
  - Panel: sichtbar ✓
  - Tab-Leiste: sichtbar ✓
Bounds:
  - infoH = 238 (Panel sichtbar) ✓
  - tabH = 34 (Tab-Leiste sichtbar) ✓
MPV-Höhe = window.innerHeight - osdH - (ctrlH + tabH + infoH)
         = innerHeight - 40 - (52+34+238) = innerHeight - 364
```

### Szenario 3: Panel deaktiviert
```
State: info=false, infoCollapsed=false, infoEnabled=false
DOM:
  - Panel: hidden ✓
  - Tab-Leiste: hidden ✓
Bounds:
  - infoH = 0 (Panel deaktiviert) ✓
  - tabH = 0 (Tab-Leiste deaktiviert) ✓
MPV-Höhe = window.innerHeight - osdH - (ctrlH + 0 + 0)
         = innerHeight - 40 - 52 = innerHeight - 92
```

---

## ✅ Zusammenfassung

**GEFIXT:**
- Tab-Leisten-Höhe Berechnung ist jetzt konsistent mit DOM-Sichtbarkeit

**KONSISTENT:**
- Alle anderen Bounds-Berechnungen sind korrekt
- Flag-Separation eingehalten
- Overlays werden korrekt positioniert

**RESULTAT:**
✅ Bounds und DOM sind nun vollständig synchron!
