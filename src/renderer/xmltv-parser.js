/**
 * XMLTV Parser - Gemeinsames Modul für EPG-Parsing
 * Wird von renderer.js und api-worker.js verwendet
 */

/**
 * Parsed XMLTV-Eintrag
 * @typedef {Object} EPGEntry
 * @property {string} start - Startzeit (ISO-8601)
 * @property {string} stop - Endzeit (ISO-8601)
 * @property {string} channel - Sender-ID
 * @property {string} title - Titel
 * @property {string} description - Beschreibung
 */

/**
 * Parsed XMLTV-Daten
 * @typedef {Object} ParsedXMLTV
 * @property {EPGEntry[]} programmes - Liste der Programme
 */

/**
 * Parsed XMLTV-Eintrag
 * @param {string} xmlText - XMLTV-String
 * @returns {ParsedXMLTV} - Parsed EPG-Daten
 */
function parseXmltv(xmlText) {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, "application/xml");
    
    // Validierung: parsererror prüfen
    if (!doc || !doc.documentElement || doc.querySelector("parsererror")) {
      throw new Error("XMLTV parse error");
    }
    
    const programmes = Array.from(doc.querySelectorAll("programme")).map(pr => ({
      start: pr.getAttribute("start"),
      stop: pr.getAttribute("stop"),
      channel: pr.getAttribute("channel") || pr.getAttribute("channel_id") || "",
      title: pr.querySelector("title")?.textContent ?? "",
      description: pr.querySelector("desc, description") ?? ""
    }));
    
    return { programmes };
  } catch (err) {
    // Fallback: leere Programme-Liste zurückgeben
    return { programmes: [] };
  }
}

/**
 * Validiert einen EPG-Eintrag
 * @param {EPGEntry} entry - EPG-Eintrag
 * @returns {boolean} - true wenn gültig
 */
function validateEPGEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  
  const channel = (entry.channel || "").toString().trim();
  const title = (entry.title || "").toString().trim();
  const start = +(entry.start || entry.start_timestamp || 0);
  const stop = +(entry.stop || entry.stop_timestamp || 0);
  
  // Validierungen
  if (!channel) return false;
  if (!title) return false;
  if (!Number.isFinite(start) || start <= 0) return false;
  if (!Number.isFinite(stop) || stop <= 0) return false;
  if (stop <= start) return false;
  
  return true;
}

/**
 * Normalisiert Channel-IDs für Vergleiche
 * @param {string} id - Channel-ID
 * @returns {string} - normalisierte ID
 */
function normalizeChannelId(id) {
  if (!id || typeof id !== "string") return "";
  return id.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Erzeugt eine Signatur für EPG-Deduplication
 * @param {EPGEntry} entry - EPG-Eintrag
 * @returns {string} - Signatur
 */
function getEPGEntrySignature(entry) {
  if (!entry) return "";
  const channel = (entry.channel || "").toString().trim();
  const start = +(entry.start || entry.start_timestamp || 0);
  const stop = +(entry.stop || entry.stop_timestamp || 0);
  const title = (entry.title || "").toString().trim();
  return `${channel}|${start}|${stop}|${title}`;
}

export {
  parseXmltv,
  validateEPGEntry,
  normalizeChannelId,
  getEPGEntrySignature
};
