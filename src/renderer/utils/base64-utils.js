/**
 * Base64-Utility-Funktionen
 * Hilfsfunktionen für Base64-Detection und Dekodierung
 */

/**
 * Prüft ob String gültiges Base64 ist
 * @param {string} s - String zu prüfen
 * @returns {boolean} - true wenn gültiges Base64
 */
function isBase64String(s) {
  if (!s || typeof s !== "string") return false;
  
  const trimmed = s.trim();
  
  // Mindestens 4 Zeichen (gültiges Base64 Minimum), mod 4 Länge, kein Whitespace
  if (trimmed.length < 4 || (trimmed.length % 4) !== 0 || /\s/.test(s)) return false;
  
  // Nur Base64-Zeichen + max 2 = am Ende
  return /^[A-Za-z0-9+\/]*={0,2}$/.test(trimmed);
}

/**
 * Dekodiert Base64 String zu UTF-8 Text
 * @param {string} s - Base64 String
 * @returns {string} - Dekodierter Text
 */
function decodeBase64String(s) {
  if (!s || typeof s !== "string") return "";
  
  const trimmed = s.trim();
  
  // Grundlegende Validierung
  if (trimmed.length < 4 || /\s/.test(trimmed)) {
    return s;
  }
  
  // Base64-Zeichen-Prüfung
  if (!/^[A-Za-z0-9+\/]*={0,2}$/.test(trimmed)) {
    return s;
  }
  
  // Längen-Check: Base64 encoded Länge muss mod 4 = 0 sein
  if ((trimmed.length % 4) !== 0) {
    return s;
  }
  
  let raw;
  try {
    raw = atob(trimmed);
  } catch (e) {
    return s;
  }
  
  // Dekodiertes Resultat sollte mindestens 2 Bytes sein
  if (raw.length < 2) {
    return s;
  }
  
  try {
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      bytes[i] = raw.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (e) {
    // Fallback: lossy Dekodierung
    try {
      const decoded = new TextDecoder("utf-8", { fatal: false })
        .decode(new Uint8Array(raw.split('').map(c => c.charCodeAt(0))));
      
      // Prüfe ob zu viele Replacement-Zeichen (U+FFFD) im Resultat sind
      const replacementCount = (decoded.match(/\ufffd/g) || []).length;
      const contentLength = decoded.replace(/\ufffd/g, "").length;
      
      // Wenn > 30% Replacement-Zeichen: nicht gut genug, Original zurückgeben
      if (contentLength > 0 && replacementCount / (replacementCount + contentLength) > 0.3) {
        return s;
      }
      
      // Wenn Resultat sehr kurz und hat Replacement-Zeichen: verdächtig
      if (contentLength < 3 && replacementCount > 0) {
        return s;
      }
      
      return decoded;
    } catch {
      return s;
    }
  }
}

/**
 * Maskiert sensiblen Daten in Strings
 * @param {string} str - String mit sensiblen Daten
 * @returns {string} - Maskierter String
 */
function maskSensitiveString(str) {
  if (!str) return str;
  
  let masked = str;
  
  // 1. Maskiere Basic-Auth URLs (MUSS ZUERST KOMMEN!)
  masked = masked.replace(/(https?:\/\/)([^:/@]+):([^@\/]+)@/g, '$1$2:*****@');
  
  // 2-7. Konsolidierte Maskierung für Query-Parameter
  const sensitiveKeys = ['password', 'pass', 'pwd', 'token', 'auth', 'secret', 
                        'apikey', 'key', 'm3u8_token', 'username', 'user'];
  
  // Query-Parameter Maskierung
  masked = masked.replace(/([?&])(password|pass|pwd|token|auth|secret|apikey|key|m3u8_token)=([^&\s]*)/gi, 
                     (match, key) => `$1*****`);
  
  // Username Maskierung
  masked = masked.replace(/([?&])(username|user)=([^&\s]*)/gi, '$1*****');
  
  // 8. Authorization-Header
  masked = masked.replace(/(Authorization|Authorization:)\s+(Basic|Bearer)\s+\S+/gi, '$1 *****');
  
  // 9. M3U8 Stream URLs
  masked = masked.replace(/(https?:\/\/[^\/:]+(?::\d+)?\/[^\/]+\/)([^\/\s]+)(\/)(?=\d)/gi, '$1*****$3');
  
  return masked;
}

/**
 * Maskiert sensiblen Daten in Objekten
 * @param {object} obj - Objekt mit sensiblen Daten
 * @returns {object} - Maskiertes Objekt
 */
function maskSensitiveObject(obj) {
  if (!obj || typeof obj !== "object") return obj;
  
  const masked = Array.isArray(obj) ? [...obj] : { ...obj };
  const sensitiveKeys = ['password', 'pass', 'pwd', 'token', 'auth', 'secret', 
                        'apikey', 'key', 'm3u8_token', 'username', 'user'];
  
  for (const key in masked) {
    const lowerKey = key.toLowerCase();
    if (sensitiveKeys.some(sk => lowerKey.includes(sk))) {
      masked[key] = '*****';
    }
  }
  
  return masked;
}

export {
  isBase64String,
  decodeBase64String,
  maskSensitiveString,
  maskSensitiveObject
};
