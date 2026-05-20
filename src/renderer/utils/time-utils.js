/**
 * Zeit-Utility-Funktionen für XMLTV-Zeitformat
 * Konvertiert XMLTV-Zeitformat (20260403144500+0000) zu Unix-Timestamp
 */

/**
 * Konvertiert XMLTV-Zeitformat zu Unix-Timestamp (Sekunden)
 * @param {*} timeValue - Zeitwert (String, Date-Objekt oder Unix-Timestamp)
 * @returns {number} - Unix-Timestamp in Sekunden
 */
function xmltvTimeToUnix(timeValue) {
  if (!timeValue) return 0;
  
  // Date-Objekt direkt konvertieren
  if (timeValue instanceof Date) {
    return Math.floor(timeValue.getTime() / 1000);
  }
  
  // String-Format: 20260403144500+0000
  const s = String(timeValue).trim();
  const m = s.match(/^([0-9]{4})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})\s*(?:([+-])([0-9]{2}):?([0-9]{2})?|Z)?$/i);
  
  if (!m) return 0;
  
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10) - 1; // Monate sind 1-indexed
  const day = parseInt(m[3], 10);
  const hour = parseInt(m[4], 10);
  const minute = parseInt(m[5], 10);
  const second = parseInt(m[6], 10);
  const sign = m[7];
  const tzHour = m[8] ? parseInt(m[8], 10) : 0;
  const tzMin = m[9] ? parseInt(m[9], 10) : 0;
  
  // UTC-Zeit berechnen
  const utcMs = Date.UTC(year, month, day, hour, minute, second);
  if (!Number.isFinite(utcMs)) return 0;
  
  if (!sign) {
    return Math.floor(utcMs / 1000);
  }
  
  // Zeitzone-Korrektur
  const offsetMinutes = tzHour * 60 + tzMin;
  const correctedMs = utcMs + (sign === "+" ? -offsetMinutes : offsetMinutes) * 60000;
  
  return Number.isFinite(correctedMs) ? Math.floor(correctedMs / 1000) : 0;
}

/**
 * Konvertiert ISO-8601 Timestamp zu Unix-Timestamp
 * @param {string} isoString - ISO-8601 String (2026-04-03T14:45:00Z)
 * @returns {number} - Unix-Timestamp in Sekunden
 */
function iso8601ToUnix(isoString) {
  if (!isoString) return 0;
  const date = new Date(isoString);
  return Math.floor(date.getTime() / 1000);
}

/**
 * Formatiert Unix-Timestamp zu ISO-8601 String
 * @param {number} unixTimestamp - Unix-Timestamp in Sekunden
 * @returns {string} - ISO-8601 String
 */
function unixToIso8601(unixTimestamp) {
  const date = new Date(unixTimestamp * 1000);
  return date.toISOString();
}

export {
  xmltvTimeToUnix,
  iso8601ToUnix,
  unixToIso8601
};
