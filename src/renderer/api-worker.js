function buildUrl(base, path, params = {}) {
  const url = new URL(`${base}${path}`);
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null) continue;
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}

async function apiGet(baseUrl, path, params, timeout) {
  const url = buildUrl(baseUrl, path, params);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout || 15000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function parseXmltv(xmlText) {
  const Parser = globalThis.DOMParser || self.DOMParser;
  if (Parser) {
    const parser = new Parser();
    const doc = parser.parseFromString(xmlText, "application/xml");
    if (doc && doc.documentElement && !doc.querySelector("parsererror")) {
      return Array.from(doc.querySelectorAll("programme")).map(pr => ({
        start: pr.getAttribute("start"),
        stop: pr.getAttribute("stop"),
        channel: pr.getAttribute("channel") || pr.getAttribute("channel_id") || "",
        title: pr.querySelector("title")?.textContent || "",
        description: pr.querySelector("desc, description")?.textContent || ""
      }));
    }
  }

  const programmes = [];
  const attrValue = (text, name) => {
    const re = new RegExp(name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\')', 'i');
    const m = re.exec(text);
    return m ? (m[2] || m[3] || "") : "";
  };
  const elementText = (text, tag) => {
    const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
    const m = re.exec(text);
    return m ? decodeEntities(m[1].replace(/\s+/g, ' ').trim()) : "";
  };
  const decodeEntities = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  const programmeRegex = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi;
  let match;
  while ((match = programmeRegex.exec(xmlText))) {
    const attrs = match[1];
    const content = match[2];
    programmes.push({
      start: attrValue(attrs, 'start'),
      stop: attrValue(attrs, 'stop'),
      channel: attrValue(attrs, 'channel') || attrValue(attrs, 'channel_id') || "",
      title: elementText(content, 'title'),
      description: elementText(content, 'desc') || elementText(content, 'description') || "",
      imdb_id: elementText(content, 'imdb') || elementText(content, 'imdb_id') || elementText(content, 'imdbid') || "",
      imdb_rating: elementText(content, 'imdb_rating') || elementText(content, 'rating') || "",
      imdb_url: elementText(content, 'imdb_url') || elementText(content, 'imdburl') || elementText(content, 'imdb_link') || "",
      genre: elementText(content, 'genre') || "",
      year: elementText(content, 'year') || elementText(content, 'releasedate') || ""
    });
  }
  if (!programmes.length) throw new Error("XMLTV parse error");
  return programmes;
}

function xmltvTimeToUnix(timeValue) {
  if (!timeValue) return 0;
  if (timeValue instanceof Date) return Math.floor(timeValue.getTime() / 1000);
  const s = String(timeValue).trim();
  const m = s.match(/^([0-9]{4})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})\s*(?:([+-])([0-9]{2}):?([0-9]{2})?|Z)?$/i);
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

function parseFullXmltv(xmlText) {
  const programmes = parseXmltv(xmlText);
  return programmes.reduce((entries, prog) => {
    if (!prog.start || !prog.stop) return entries;
    const startTs = xmltvTimeToUnix(prog.start);
    const stopTs = xmltvTimeToUnix(prog.stop);
    if (startTs <= 0 || stopTs <= 0 || stopTs <= startTs) return entries;
    // XMLTV-Titel sind bereits Klartext (NICHT Base64)
    entries.push({
      start_timestamp: startTs,
      stop_timestamp: stopTs,
      channel: prog.channel || "",
      title: prog.title || "",
      description: prog.description || ""
    });
    return entries;
  }, []);
}

async function getFullXMLTV(baseUrl, username, password, timeout) {
  const url = buildUrl(baseUrl, "/xmltv.php", { username, password });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout || 60000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    return parseFullXmltv(xml);
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("message", async (event) => {
  const { id, cmd, args } = event.data;
  try {
    let result;
    switch (cmd) {
      case "apiGet":
        result = await apiGet(args.baseUrl, args.path, args.params, args.timeout);
        break;
      case "getFullXMLTV":
        result = await getFullXMLTV(args.baseUrl, args.username, args.password, args.timeout);
        break;
      default:
        throw new Error(`Unknown worker command: ${cmd}`);
    }
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: (error && error.message) ? error.message : String(error) });
  }
});
