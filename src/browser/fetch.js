// The Kaspa browser: fetching an app from Arweave and sealing it (README.md). No DOM here, so it is tested in Node.
export const DEFAULT_GATEWAYS = ['https://ar-io.dev', 'https://arweave.net'];
export const APP_MAX_BYTES = 5 * 1024 * 1024;

/** The SHA-256 of bytes, as hex (Web Crypto: in pages and in Node). */
export async function sha256Hex(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...d].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** What the box allows: inline scripts and styles, pictures from data/blob; nothing else (no fetch, no sockets, no frames, no forms). */
export const APP_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";

/**
 * The app's HTML with this page's policy IN FRONT of it: the meta tag is the very first thing parsed, so it is in force before any of the app's
 * own markup or scripts, and nothing the app writes later can loosen it (a second policy can only add limits).
 */
export const sandboxedHtml = html => '<meta http-equiv="Content-Security-Policy" content="' + APP_CSP + '">' + html;

export const FETCH_TIMEOUT_MS = 10000;          // a source that does not answer in this long is passed over

/**
 * Fetch an app's bytes and accept them only if their SHA-256 is the record's. Sources, in turn: the record's Arweave gateways (`/raw/<id>`), then its
 * `mirrors`: copies at any address (relative ones are read against `base`, the browser's own page). The hash check is what makes a copy as good as
 * Arweave: a source is never trusted, only the bytes it hands over, and a wrong byte is refused. Resolves to { text, source }.
 */
export async function fetchApp(rec, { fetchFn = (...a) => fetch(...a), onTry = () => {}, base = typeof document !== 'undefined' ? document.baseURI : undefined, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(rec.arweave))) throw new Error('the record names no Arweave item');
  if (!/^[0-9a-f]{64}$/.test(String(rec.sha256))) throw new Error('the record has no SHA-256 to check the code against');
  const gateways = Array.isArray(rec.gateways) && rec.gateways.length ? rec.gateways : DEFAULT_GATEWAYS;
  const sources = [...gateways.map(g => ({ url: g + '/raw/' + rec.arweave, label: new URL(g).host })),
    ...(Array.isArray(rec.mirrors) ? rec.mirrors : []).map(m => { const u = new URL(m, base); return { url: u.href, label: u.host + ' (a copy)' }; })];
  const why = [];
  for (const { url, label } of sources) {
    const stop = typeof AbortController !== 'undefined' ? new AbortController() : null, timer = stop && setTimeout(() => stop.abort(), timeoutMs);
    try {
      onTry(label);
      const r = await fetchFn(url, { cache: 'no-store', ...(stop ? { signal: stop.signal } : {}) });
      if (!r.ok) { why.push(label + ': ' + r.status); continue; }
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.length > APP_MAX_BYTES) { why.push(label + ': too big'); continue; }
      const h = await sha256Hex(bytes);
      if (h !== rec.sha256) { why.push(label + ': the code does not match its record (sha256 ' + h.slice(0, 10) + '...)'); continue; }
      return { text: new TextDecoder().decode(bytes), source: label };
    } catch (e) { why.push(label + ': ' + (e && e.name === 'AbortError' ? 'no answer in ' + timeoutMs / 1000 + ' s' : String((e && e.message) || e).slice(0, 60))); }
    finally { if (timer) clearTimeout(timer); }
  }
  throw new Error('could not get the app: ' + why.join('; '));
}

/** This browser's names end in NAME_END (decided 29 Nov 2026). KNS owns `.kas` and dotk.name `.k`: those are other registries, never guessed at. */
export const NAME_END = '.kaspa';
/** "canvas" or "canvas.kaspa" -> "canvas"; anything else (a web address, a KNS `.kas` name) -> null. */
export function parseAddress(s) {
  const m = String(s || '').trim().toLowerCase().replace(/\/+$/, '').match(/^([a-z0-9][a-z0-9-]{0,31})(\.kaspa)?$/);
  return m ? m[1] : null;
}
/** Is this a name from another Kaspa registry (KNS `.kas`, dotk `.k`)? The browser says so instead of looking it up. */
export const otherRegistry = s => /^[a-z0-9-]+\.(kas|k)$/i.test(String(s || '').trim()) ? (/\.kas$/i.test(String(s).trim()) ? 'KNS' : 'dotk.name') : null;
