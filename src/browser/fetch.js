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

/** Fetch an app's bytes from its gateways in turn, and accept them only if their SHA-256 is the record's. Resolves to { text, gateway }. */
export async function fetchApp(rec, { fetchFn = (...a) => fetch(...a), onTry = () => {} } = {}) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(rec.arweave))) throw new Error('the record names no Arweave item');
  if (!/^[0-9a-f]{64}$/.test(String(rec.sha256))) throw new Error('the record has no SHA-256 to check the code against');
  const gateways = Array.isArray(rec.gateways) && rec.gateways.length ? rec.gateways : DEFAULT_GATEWAYS;
  const why = [];
  for (const g of gateways) {
    try {
      onTry(g);
      const r = await fetchFn(g + '/raw/' + rec.arweave, { cache: 'no-store' });
      if (!r.ok) { why.push(new URL(g).host + ': ' + r.status); continue; }
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.length > APP_MAX_BYTES) { why.push(new URL(g).host + ': too big'); continue; }
      const h = await sha256Hex(bytes);
      if (h !== rec.sha256) { why.push(new URL(g).host + ': the code does not match its record (sha256 ' + h.slice(0, 10) + '...)'); continue; }
      return { text: new TextDecoder().decode(bytes), gateway: g };
    } catch (e) { why.push(new URL(g).host + ': ' + String((e && e.message) || e).slice(0, 60)); }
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
