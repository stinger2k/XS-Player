# EPG-Logiken: Zuverlässige Architektur

## Übersicht

Die EPG-Systemlogik wurde grundlegend überarbeitet für **Zuverlässigkeit**, **Konsistenz** und **Fehlertoleranz**. Das System merged XMLTV + API-EPG-Quellen mit vollständiger Validierung und mehrschichtigen Fallback-Mechanismen.

---

## 1. Validierungsfunktion: `validateEPGEntry(entry)`

### Zweck
Sichern der Datenintegrität durch strenge Eingabe-Validierung **vor** dem Speichern im epgStore.

### Validierungen
| Kriterium | Bedingung | Fehlgeschlagen wenn... |
|-----------|-----------|----------------------|
| **Channel** | String, nicht leer | `!channel \|\| channel.trim() === ""` |
| **Title** | String, nicht leer | `!title \|\| title.trim() === ""` |
| **start** | Finite Zahl > 0 | `!Number.isFinite(start) \|\| start <= 0` |
| **stop** | Finite Zahl > 0 | `!Number.isFinite(stop) \|\| stop <= 0` |
| **Zeitlogik** | stop > start | `stop <= start` |

### Eigenschafts-Flexibilität
```javascript
// Akzeptiert beide Varianten:
const startNum = +(entry.start || entry.start_timestamp || 0);
const stopNum = +(entry.stop || entry.stop_timestamp || 0);
```

### Beispiele
```javascript
// ✓ GÜLTIG
validateEPGEntry({ channel: "12", start: 1704067200, stop: 1704070800, title: "News" })

// ✗ UNGÜLTIG (stop <= start)
validateEPGEntry({ channel: "12", start: 1704070800, stop: 1704067200, title: "News" })

// ✗ UNGÜLTIG (title fehlt)
validateEPGEntry({ channel: "12", start: 1704067200, stop: 1704070800, title: "" })
```

---

## 2. Merge-Logik: `mergeEPGMaps(apiMap, xmltvMap)`

### Algorithmus

```
1. Sammle alle Kanäle aus API + XMLTV
2. Für jeden Kanal:
   a) Filter: Nur validierte Einträge
   b) Dedupliziere nach (channel, start, stop, title) Signatur
   c) Sortiere nach start-Timestamp
3. Nur nicht-leere Kanäle in merged Map speichern
```

### Signatur-basierte Deduplizierung
```javascript
getEPGEntrySignature(e) = `${e.channel}|${start}|${stop}|${e.title}`

// Beispiel: "de_12|1704067200|1704070800|Breaking News"
// Identische Signaturen = Duplizierter Eintrag → wird gefiltert
```

### Vorher vs. Nachher

| Aspekt | Alt | Neu |
|--------|-----|-----|
| Deduplizierung | Nach `start` nur | Nach `(channel, start, stop, title)` |
| Verlustrisiko | Hoch (false overlap) | Niedrig (exakte Signatur) |
| Validierung | Keine | Alle Einträge validiert |
| Logging | Minimal | Detailliert (API/XMLTV jeweils) |

---

## 3. Channel-Matching: `getEPGForChannel(channelId)`

### 3-Tier Fallback-Logik

```
Tier 1: Exakte Übereinstimmung
├─ epgStore.has(channelId) ?
└─ return epgStore.get(channelId)

Tier 2: Normalisierter Vergleich
├─ normalizeChannelId(query) === normalizeChannelId(key) ?
└─ return Einträge

Tier 3: Substring-Matching (nur wenn Query > 4 Zeichen)
├─ Längen-Sicherheit: abs(keyLen - queryLen) <= minLength
└─ return Einträge
```

### Normalisierung: `normalizeChannelId(id)`
```javascript
id.trim()              // Leerzeichen entfernen
  .toLowerCase()       // Zu Kleinbuchstaben
  .replace(/[^a-z0-9]/g, "")  // Nur alphanumerisch
```

### Beispiele

```javascript
// Tier 1: Exakter Treffer
getEPGForChannel("de_12")        → findet "de_12" direct

// Tier 2: Normalisiert
getEPGForChannel("DE-12")        → matches "de_12" (nach Normalisierung)
getEPGForChannel("de 12")        → matches "de_12"

// Tier 3: Substring
getEPGForChannel("deutsche_12")  → matches "de_12" (substring + Längen OK)
getEPGForChannel("d12")          → NO-MATCH (length too short)
```

---

## 4. Parsing-Funktionen

### parseXMLTV(xmlString)
```javascript
// Input: XML-String mit <programme> Elementen
// Output: Map<channel, Entry[]>

Validierungen:
✓ XML-Parser-Fehler erkannt (querySelector("parsererror"))
✓ Jeder Eintrag durch validateEPGEntry
✓ Logging: gültige/ungültige Ratio

Properties extrakt:
- channel (from start_pfm/@channel)
- start, stop (XMLTV-Format → Unix Timestamp via parseXMLTVTime)
- title, description, genre, year, imdb_*
```

### parseAPIEpg(listings)
```javascript
// Input: Array von EPG-Objekten (von getEPG API)
// Output: Map<channel, Entry[]>

Flexibilität:
✓ Akzeptiert start oder start_timestamp
✓ Akzeptiert stop oder stop_timestamp
✓ Fallback auf decoy Property-Namen

Validierungen:
✓ Array-Check (nicht null/undefined)
✓ Jeder Eintrag durch validateEPGEntry
✓ Logging: gültige/ungültige Ratio
```

---

## 5. Titel-Abrufung: `getCurrentEPGTitleFromStore(ch)`

### Ablauf

```
const now = Date.now() / 1000;  // Unix Timestamp (Sekunden)

candidates = [ch.epg_channel_id, ch.channel_id, ch.name]

FOR EACH candidate:
  entries = getEPGForChannel(candidate)
  IF entries.length > 0:
    find(e => e.start <= now < e.stop)  // Aktuell laufend
    IF found && e.title:
      return e.title

// Fallthrough
return null
```

### Guard-Clauses
```javascript
if (!_epgStoreReady) return null;           // Store nicht initialisiert
if (!e || !e.title) return null;           // Eintrag/Titel fehlt
if (typeof e.start !== "number") return false;  // Ungültiger Typ
```

---

## 6. EPG-Store Initialisierung: `initEPGStore()`

### Sequenz

```
┌─ Start: _epgStoreReady = false
│
├─ Load XMLTV
│  └─ parseXMLTV(xmlString) → xmltvMap
│     └─ Log: "XMLTV erfolgreich: X Kanäle"
│
├─ Load API EPG
│  └─ parseAPIEpg(listings) → apiMap
│     └─ Log: "API erfolgreich: X Kanäle"
│
├─ Merge beide
│  └─ mergeEPGMaps(apiMap, xmltvMap) → merged
│     ├─ Deduplizierung
│     └─ Validierung
│
├─ Populate Store
│  └─ epgStore.set(ch, entries[])
│     └─ Nur nicht-leere Kanäle
│
├─ Set Ready
│  └─ _epgStoreReady = true
│
├─ Visual Update
│  └─ refreshRenderedChannelSubtitles()
│     └─ Alle sichtbaren .ch-now DOM Nodes aktualisieren
│
└─ Auto-Reload (optional)
   └─ loadEPG(_epgStreamId) wenn bestehender Stream aktiv
```

### Fehlerbehandlung
```javascript
// Isolierte Fehler pro Quelle
try {
  // XMLTV laden
} catch (err) {
  epgLog("[EPG-STORE] XMLTV-Fehler: " + err.message);
  // Andere Quellen weiter versuchen
}

try {
  // API laden
} catch (err) {
  epgLog("[EPG-STORE] API-Fehler: " + err.message);
}
```

**Resultat**: Wenn XMLTV fehlschlägt, wird API trotzdem verarbeitet (und vice versa).

---

## 7. Subtitle-Rendering: `getChannelSubtitle(ch)`

### Prioritäts-Kaskade

| Prio | Quelle | Fallback |
|------|--------|----------|
| 1 | `getCurrentEPGTitleFromStore(ch)` | Aktives EPG aus Store |
| 2 | `ch.now_playing_title` | API-gepollter Titel |
| 3 | `ch.now_playing === 1` | Channel Title-Feld |
| 4 | `ch.epg_channel_id` | Channel ID oder "Live" |

### Beispiel-Ablauf
```javascript
// Szenario: Channel hat epg_channel_id = "de_12"

getChannelSubtitle(ch):
  ├─ Store-Lookup
  │  └─ getCurrentEPGTitleFromStore({epg_channel_id: "de_12"})
  │     └─ getEPGForChannel("de_12")
  │        └─ Findet "de_12|1704067200|1704070800|Breaking News"
  │           └─ now = 1704069000
  │                 start(1704067200) ≤ now < stop(1704070800) ✓
  │                 return "Breaking News"
  │
  └─ Render: <div class="ch-now">Breaking News</div>
```

---

## 8. Error Handling & Robustheit

### Filter-Pipeline
```
Rohdaten
  ↓
validateEPGEntry()      ← Ungültig = filtert aus
  ↓
mergeEPGMaps()          ← Deduplizierung
  ↓
epgStore.set()          ← Final Storage
```

**Resultat**: epgStore enthält NUR validierte, deduplizierte Einträge.

### Logging-Strategie
```javascript
epgLog("[EPG-STORE] parseAPIEpg: 342 gültige Einträge aus 400");
epgLog("[EPG-STORE] Fertig: 24 Kanäle, 3467 Einträge (XMLTV: 12, API: 22)");
```

Zeigt:
- Akzeptanzrate pro Parser
- Gesamtkanal/Eintrag-Counts
- Beitrag beider Quellen

---

## 9. Key Improvements Summary

| Bereich | Verbesserung | Vorteil |
|---------|-------------|---------|
| **Validierung** | Strict entry checks vor Storage | Keine corrupted entries |
| **Merge** | Signature-basiert statt start nur | Keine false deduplication |
| **Matching** | 3-Tier fallback mit normalized IDs | Weniger Fehlschläge |
| **Parsing** | Flexible property names + error isolation | Robust gegen Format-Varianten |
| **Logging** | Detaillierte Counts pro Quelle | Observability für Debugging |
| **Error Handling** | Per-source try/catch | Fehler isolation |

---

## 10. Testing Checklist

- [ ] Merge dedupliziert korrekt (identische (channel, start, stop, title) entfernen)
- [ ] Channel-Matching: Normalisierung funktioniert (z.B. "DE-12" → "de12" match)
- [ ] Substring-Fallback: Psychologie "dMax" + Query "dmax" → Match
- [ ] Validierung: Zeitlogik wird enforced (stop <= start → filtered)
- [ ] Parser: Beide XMLTV + API Fehler werden isoliert
- [ ] Store-Population: Nur nicht-leere Kanäle speichert
- [ ] Titre-Abruf: now >= start < stop matching funktioniert
- [ ] Rendering: All visible subtitles aktualisiert nach init

---

## References

- **EPG-Store**: `epgStore` (Map<channelId, Entry[]>)
- **Ready Flag**: `_epgStoreReady` (boolean)
- **Init Trigger**: `initEPGStore()` on app startup
- **Display Update**: `refreshRenderedChannelSubtitles()` post-init
