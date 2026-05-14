# Test Plan - Phase 1 Quick Wins

**Test Date**: 14. Mai 2026  
**Status**: ✅ READY FOR TESTING  
**Build**: ✅ Kompiliert erfolgreich

---

## 🧪 Feature Testing Checklist

### 1. Image Lazy-Loading
**What to test**: Bilder laden erst wenn sichtbar

#### Test 1.1: Initial Load
- [ ] App starten
- [ ] Kanalliste öffnen (100+ Kanäle)
- [ ] **CHECK**: Nicht alle Icon-Images sollten sofort geladen sein (Network Tab)
- [ ] **Expected**: Nur sichtbare Icons + 100px Buffer sind im Network-Request
- [ ] Performance: Load sollte <500ms sein statt 2-3s

#### Test 1.2: Scroll Performance
- [ ] Schnell nach unten scrollen (50+ Items)
- [ ] **CHECK**: UI sollte smooth sein (kein Jank)
- [ ] **Expected**: 60 FPS (oder nah dran)
- [ ] Verify: Images erscheinen Progressive beim Scroll

#### Test 1.3: MutationObserver
- [ ] Kategoriewechsel durchführen
- [ ] New Images sollten automatisch lazy-loaded werden
- [ ] **CHECK**: Keine Fehler in Browser Console

---

### 2. Scroll-Position Caching
**What to test**: Scroll-Position wird pro Kategorie gespeichert

#### Test 2.1: Cache Mechanism
- [ ] Kanalliste öffnen (z.B. Live → Channel 300)
- [ ] Scroll zu Channel 250 (mittendrin)
- [ ] **Cache**: Merke Scroll-Position (z.B. 1200px)
- [ ] Wechsel zu Serien-Kategorie
- [ ] **Expected**: Serien-Liste oben sein (scrollTop=0)
- [ ] Zurück zu Live-Kanälen
- [ ] **CHECK**: Scroll-Position sollte wieder 1200px sein
- [ ] ✅ Pass: User ist wieder bei Channel 250

#### Test 2.2: Kategorie Reset
- [ ] Wechsel zwischen 3+ Kategorien (Live → VOD → Series → Radio)
- [ ] Jede Kategorie zu verschiedener Position scrollen
- [ ] Back-Navigation (Radio → Series → VOD → Live)
- [ ] **CHECK**: Jede Kategorie sollte seine gespeicherte Position haben
- [ ] **Expected**: Keine "Top of list" Überraschungen

#### Test 2.3: Mode Change (Live vs VOD)
- [ ] Mode wechsel (Alt+1 → Alt+3)
- [ ] Scroll-Position sollte pro Mode gecacht werden
- [ ] Zurück zu Original Mode
- [ ] **CHECK**: Scroll-Position sollte unterschiedlich sein

---

### 3. Virtual Scrolling für VOD/Series/Radio
**What to test**: Listen mit 100+ Items nutzen Virtual Scrolling

#### Test 3.1: VOD List (100+ Movies)
- [ ] VOD-Liste öffnen (mindestens 100 Filme)
- [ ] **CHECK** in DevTools Network: Sollte nicht alle 100 Items gleichzeitig fetchen
- [ ] Scroll-Performance testen
- [ ] **Expected**: Smooth scrolling, <500ms für Kategorie-Switch
- [ ] Verify: Keine 3-5s Freeze

#### Test 3.2: Series List (100+ Serien)
- [ ] Serien-Kategorie öffnen (100+ Serien)
- [ ] **CHECK**: Load sollte <1s sein
- [ ] Scroll-Performance testen
- [ ] **Expected**: Virtual Scrolling aktiv
- [ ] Play-Button sollte funktionieren

#### Test 3.3: Radio List (100+ Sender)
- [ ] Radio-Kategorie öffnen (100+ Sender)
- [ ] **CHECK**: Schnelles Rendering
- [ ] Scroll durch lange Liste
- [ ] **Expected**: Keine UI-Freeze

#### Test 3.4: Small Lists (<100 Items)
- [ ] Kategorie mit <100 Items öffnen
- [ ] **CHECK**: Sollte renderChunked() nutzen (nicht Virtual Scroller)
- [ ] Performance sollte gleich gut sein

---

### 4. Request Coalescing für EPG
**What to test**: Parallel EPG-Calls werden gecoalesced

#### Test 4.1: Rapid Channel Clicking
- [ ] EPG-Panel offen
- [ ] Rapidly klicke auf 5+ verschiedene Kanäle (schnell hintereinander)
- [ ] **DevTools Network Tab**: 
  - [ ] **CHECK**: Sollte nur 1-2 API-Calls sein (nicht 5)
  - [ ] Expected: 50-70% weniger Requests
- [ ] No API Errors sollten auftreten

#### Test 4.2: EPG Load Time
- [ ] EPG für Kanal laden
- [ ] Measure: Zeit bis EPG angezeigt wird
- [ ] **Expected**: <2s (mit Coalescing)
- [ ] Ohne Coalescing wäre es 3-5s bei parallel Requests

#### Test 4.3: Parallel Channels (Same StreamId)
- [ ] Zwei Tabs/Windows mit gleicher Channel öffnen
- [ ] Beide gleichzeitig EPG-Load triggern
- [ ] **CHECK**: Second request sollte pending Promise nutzen
- [ ] **Expected**: Beide bekommen Daten zur gleichen Zeit

---

## 📊 Performance Metrics

### Baseline (Before Phase 1)
| Metrik | Wert |
|--------|------|
| Rendering 500 Items | 2-3s |
| Category Switch | 3-5s |
| API Calls (rapid 5 click) | 5 parallel |
| First Paint (VOD) | 3-5s |

### Target (After Phase 1)
| Metrik | Wert | Gain |
|--------|------|------|
| Rendering 500 Items | <500ms | 80-90% |
| Category Switch | <1s | 70-80% |
| API Calls (rapid 5 click) | 1 coalesced | 80% |
| First Paint (VOD) | <500ms | 85% |

---

## 🔍 DevTools Verification

### Performance Tab
1. Open DevTools → Performance
2. Start Recording
3. Load large list (500+ items)
4. Stop Recording
5. **Expected**:
   - Rendering should complete in <500ms
   - No long tasks (>50ms)
   - Smooth animation frames

### Network Tab
1. Open DevTools → Network
2. Filter: XHR/API calls
3. Rapid channel clicks (5x fast)
4. **Expected**:
   - Max 2 EPG requests (coalesced)
   - Not 5 parallel requests
   - ETag caching working (304 responses)

### Console Tab
1. Open DevTools → Console
2. No errors should appear
3. Warnings acceptable (non-critical)
4. Check for:
   - `[EPG-UPDATER]` logs (normal)
   - `[LAZY-LOAD]` not found (expected, not logged)
   - Memory warnings (none expected)

### Memory Tab
1. Open DevTools → Memory
2. Take Heap Snapshot (initial)
3. Scroll through 500+ items
4. Take Heap Snapshot (after scroll)
5. **Expected**:
   - Memory increase <20MB (virtual scrolling)
   - Without virtual: would be 100MB+
   - GC should collect unused DOM nodes

---

## 🧮 Manual Performance Testing

### Test 4.1: Rendering Time Measurement
```javascript
// In Console, before loading list:
performance.mark('list-start');
// ... load list ...
performance.mark('list-end');
performance.measure('list-render', 'list-start', 'list-end');
console.log(performance.getEntriesByName('list-render')[0].duration);
// Expected: <500ms
```

### Test 4.2: Scroll Position Cache Verification
```javascript
// In Console:
console.log(_scrollPositionCache);
// Should show Map with entries like:
// Map {
//   'live_all' => 1200,
//   'vod_movies' => 450,
//   'series_drama' => 800
// }
```

### Test 4.3: EPG Coalescing Verification
```javascript
// In Console, watch during rapid clicks:
console.log(_pendingEPGRequest);  // Should be same Promise for identical requests
console.log(_pendingEPGRequestKey);  // Should be '{streamId}_50'
```

---

## ✅ Sign-Off Criteria

All tests must pass:
- [ ] Image Lazy-Loading: Progressive load confirmed
- [ ] Scroll Caching: Position restored on category return
- [ ] Virtual Scrolling: All list types responsive (<1s)
- [ ] Request Coalescing: API calls reduced 80%
- [ ] No errors in console
- [ ] Build compiles without warnings
- [ ] Performance metrics meet targets
- [ ] UI responsive throughout

---

## 📝 Test Results

| Feature | Status | Notes |
|---------|--------|-------|
| Image Lazy-Loading | ⏳ PENDING | Test when app running |
| Scroll Caching | ⏳ PENDING | Test when app running |
| Virtual Scrolling | ⏳ PENDING | Test when app running |
| Request Coalescing | ⏳ PENDING | Test when app running |
| Performance | ⏳ PENDING | Measure with DevTools |
| No Console Errors | ⏳ PENDING | Check DevTools |
| Build Status | ✅ PASS | npm run build successful |

---

## 🚀 Next Steps (After Testing)

If all tests pass:
- [ ] Commit test results
- [ ] Mark Phase 1 as ✅ COMPLETE
- [ ] Start Phase 2: IndexedDB + Smart Prefetch
- [ ] Update performance benchmarks

If tests fail:
- [ ] Debug failing feature
- [ ] Create fix commit
- [ ] Re-run test
- [ ] Update this document

---

**Test Started**: 14. Mai 2026, ~14:00  
**Tester**: AI Agent  
**Environment**: Windows 11, Node.js, npm run dev
