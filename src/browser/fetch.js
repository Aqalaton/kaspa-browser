// The Kaspa browser: fetching an app from Arweave and sealing it (README.md). No DOM here, so it is tested in Node.
export const DEFAULT_GATEWAYS = ['https://ar-io.dev', 'https://arweave.net'];
export const APP_MAX_BYTES = 5 * 1024 * 1024;

/** The SHA-256 of bytes, as hex (Web Crypto: in pages and in Node). */
export async function sha256Hex(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...d].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---- the box (tested in a real browser: test/leaks.html)
// A Content-Security-Policy blocks fetch, sockets, pictures and frames from the network, but not WebRTC: Chrome ignores `webrtc 'block'`, and a
// test app reached a STUN server from inside the box (29 Nov 2026). So the box also takes WebRTC away, and makes sure no other code can run:
//   - the app is ONE HTML file with ONE plain inline script;
//   - NO_WEBRTC is put in front of that script, in the same script, so it runs before any of the app's code;
//   - the policy allows exactly that combined script, by its SHA-256: no other inline script, no new script element, no event-handler
//     attribute, no eval, no javascript: link runs. A frame the app makes inside the box inherits the policy, so it too can run only the
//     combined script, which takes WebRTC away there first (an empty frame is another origin: the app cannot reach into it).
// The page that holds the box forbids its frames to navigate anywhere (index.html: frame-src), so an app cannot leave carrying data in a URL.
// DNS IS NOT CLOSED (tenth review, 1 Dec 2026; tools/dns-leaks.mjs, which watches the browser's own network log). A <link rel=dns-prefetch> or
// rel=preconnect, in the markup or made by script, makes the browser look a name up although the policy refuses the connection, so an app can send
// a few hundred bytes a lookup, in a hostname, to a DNS server its author runs. The box puts `x-dns-prefetch-control: off` first (it cannot be
// turned back on): Firefox 161 then made no lookup; Chromium (Edge 134) still looked up all four probes. In Chromium the box leaks through DNS.
// It is written with nothing the app could replace. The app's code is in the same script, and a top-level function declaration in it (say
// `function Object(){}`) replaces that global before ANY code of the script runs, this removal included: an earlier version that called
// Object.defineProperty was switched off that way (found by review, 29 Nov 2026; test/leaks.html probe hoistObject). So it is only `delete` (an
// operator) on `window` (which a script cannot redeclare). A `var` of the same name keeps the original, which is then deleted; a function declaration
// of the same name replaces the original before anything runs, so nothing is left to reach either way.
const RTC_NAMES = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate', 'RTCRtpSender', 'RTCRtpReceiver',
  'RTCRtpTransceiver', 'RTCDtlsTransport', 'RTCIceTransport', 'RTCSctpTransport', 'RTCCertificate', 'RTCDTMFSender', 'RTCEncodedAudioFrame', 'RTCEncodedVideoFrame',
  'RTCRtpScriptTransform', 'RTCPeerConnectionIceEvent', 'RTCDataChannelEvent', 'RTCTrackEvent', 'RTCError', 'RTCErrorEvent', 'RTCStatsReport'];
// Then, where the browser has Trusted Types: the browser's page requires them (index.html), and the app's frame inherits that, so an app could
// write no HTML from a string. A pass-through default policy, made inside the box, gives the app back innerHTML and the like. It loosens nothing
// that guards the box (the app's own policy still allows no script but its one, and no network). An app that replaces `trustedTypes` with a
// function of its own only stops its own HTML writes; the removal above has already run, and this line cannot throw.
const TT_PASS = 'try{if(window.trustedTypes&&!window.trustedTypes.defaultPolicy)window.trustedTypes.createPolicy("default",{createHTML:function(s){return s}})}catch(e){}';
export const NO_WEBRTC = RTC_NAMES.map(n => 'delete window.' + n + ';').join('') + TT_PASS + '\n';

/** The policy for an app whose one script has this SHA-256 (base64): nothing from the network, and no script but that one. */
export const appCsp = scriptHashB64 => "default-src 'none'; script-src 'sha256-" + scriptHashB64 + "'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";

/**
 * Seal an app's HTML for the box: refuse it unless it has exactly one plain inline script; put NO_WEBRTC in front of that script; and put the
 * policy allowing only the combined script IN FRONT of everything (the first thing parsed, so it holds before any of the app's markup).
 * Resolves to { html, hash } or throws.
 */
export async function sealApp(html) {
  const text = String(html).replace(/\r\n?/g, '\n');                   // as the HTML parser will see it (the hash must match)
  const scripts = [...text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  if (scripts.length !== 1) throw new Error('an app is one HTML file with exactly one inline script (it has ' + scripts.length + ')');
  if (scripts[0][1].trim()) throw new Error('the app\'s script must be a plain inline <script> (no src, type or other attributes)');
  if (/<script\b/i.test(text.slice(0, scripts[0].index) + text.slice(scripts[0].index + scripts[0][0].length))) throw new Error('the app has another script tag');
  const combined = NO_WEBRTC + scripts[0][2];
  const hash = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(combined)))));
  const body = text.slice(0, scripts[0].index) + '<script>' + combined + '</script>' + text.slice(scripts[0].index + scripts[0][0].length);
  return { html: '<meta http-equiv="x-dns-prefetch-control" content="off"><meta http-equiv="Content-Security-Policy" content="' + appCsp(hash) + '">' + body, hash };
}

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
