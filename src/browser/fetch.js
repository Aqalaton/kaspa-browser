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
// DNS (tenth review, 1 Dec 2026; tools/dns-leaks.mjs, which watches the browser's own network log). A <link rel=dns-prefetch> or rel=preconnect,
// in the markup or made by script, makes the browser look a name up although the policy refuses the connection, so an app can send a few hundred
// bytes a lookup, in a hostname, to a DNS server its author runs. The box puts `x-dns-prefetch-control: off` first (it cannot be turned back on):
// Firefox 161 then made no lookup; Chromium (Edge 134) still looked up all four probes. Since the box lets no <link> exist (RESOURCE HINTS below),
// Edge 134 makes none of those lookups either (1 Dec 2026). Other ways to make a browser look a name up without a <link> are not known to us.
// It is written with nothing the app could replace. The app's code is in the same script, and a top-level function declaration in it (say
// `function Object(){}`) replaces that global before ANY code of the script runs, this removal included: an earlier version that called
// Object.defineProperty was switched off that way (found by review, 29 Nov 2026; test/leaks.html probe hoistObject). So it is only `delete` (an
// operator) on `window` (which a script cannot redeclare). A `var` of the same name keeps the original, which is then deleted; a function declaration
// of the same name replaces the original before anything runs, so nothing is left to reach either way.
const RTC_NAMES = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate', 'RTCRtpSender', 'RTCRtpReceiver',
  'RTCRtpTransceiver', 'RTCDtlsTransport', 'RTCIceTransport', 'RTCSctpTransport', 'RTCCertificate', 'RTCDTMFSender', 'RTCEncodedAudioFrame', 'RTCEncodedVideoFrame',
  'RTCRtpScriptTransform', 'RTCPeerConnectionIceEvent', 'RTCDataChannelEvent', 'RTCTrackEvent', 'RTCError', 'RTCErrorEvent', 'RTCStatsReport'];
// WEBTRANSPORT AND THE NEWER SOCKETS. The policy's connect-src ('none', from default-src) governs WebTransport and WebSocketStream, and in every
// engine we tried it stopped them. CI (1 Dec 2026, run 46659547594) reported "LEAKED webTransport" in Firefox 159 on Linux; reproduced there, the
// datagrams were the no-policy run's: Firefox keeps resending a QUIC handshake for seconds after its frame is gone, and the leak page counted every
// run's datagrams at one port (test/leaks.html now gives each run its own ports; with them the box and the old box both send nothing). They are
// taken away anyway, like WebRTC, so the box does not rest on one engine's policy check for a socket that speaks UDP. (An app has no network in
// the box, so no app loses anything it could use.)
const NET_NAMES = ['WebTransport', 'WebSocketStream'];
// RESOURCE HINTS (CI, 1 Dec 2026). WebKit (Playwright's WebKit 27.2 on Linux) opens the TCP connection a <link rel=preconnect> names although the
// policy refuses every connection: WebKit does not apply a content security policy to preconnect, and `x-dns-prefetch-control: off` does not stop
// it. A frame cannot tell WebKit not to, so the box lets no <link> element exist at all (an app has no use for one: it may load no stylesheet,
// icon or anything else from the network):
//   - in the markup: sealApp refuses an app with a <link tag (below);
//   - made by script: document.createElement / createElementNS and DOMImplementation.createDocument refuse the name `link`, HTMLLinkElement (the
//     only other way to construct one, as a customised built-in) and XSLTProcessor (whose output elements are made by no JS call) are deleted;
//   - written as markup from a string (innerHTML, insertAdjacentHTML, DOMParser, srcdoc, document.write...): the policy requires Trusted Types and
//     allows only the box's "default" policy (appCsp), whose createHTML refuses a string holding a link tag (also a namespaced one, `<x:link`, and an
//     XML entity declaration, which could spell one out); execCommand("insertHTML") and the Sanitizer's setHTML / parseHTML, which are not Trusted
//     Types sinks, are wrapped with the same test.
// The guard is written so the app cannot take it apart: it names no global but `document` (which a script cannot redeclare), it holds the
// originals only in its own closure, and it calls them through bound copies of Function.prototype.call made before any of the app's code runs, so
// replacing a prototype's method later (String.prototype.toLowerCase, Function.prototype.call, RegExp.prototype.exec) changes nothing it does.
// Where the engine has no Trusted Types (Firefox before 148, Safari before 26) the string sinks are not covered: there an app's innerHTML can
// still write a <link>, and in such a Safari it would preconnect.
// LINKS THE POINTER PRESSES (twenty-second review, 1 Dec 2026; tools/dns-leaks.mjs probe anchorPress). Chromium (Chrome 157, Edge 134) looks up the
// host of an <a href> link the moment the pointer is pressed on it (pointerdown, before any click, and whether or not a click follows), from inside
// the box, whatever the policy says; a listener that removes the href on pointerdown comes too late (the lookup is made before the event reaches
// script). Resting the pointer on a link (hover) made no lookup from a frame. So an app could send a few hundred bytes, in a hostname, each time
// the person pressed on it. The box therefore lets no <a> or <area> element exist either (an app in the box has no use for a link: it cannot
// navigate, and a button does the rest), by the same means as <link>: the seal refuses the tags in the markup, createElement / createElementNS /
// createDocument refuse the names, HTMLAnchorElement and HTMLAreaElement are deleted, the string sinks refuse markup holding the tags, and
// execCommand("createLink") (which makes an <a href> in editable content) is refused. Left: where there are no Trusted Types (above); and a link
// the PERSON puts in an editable part of an app by pasting or dropping it (the browser makes that element, no script of the app does).
const NO_HINTS = '(function(d){var C=d.createElement.call,u=function(f){return C.bind.call(C,f)},own=u({}.hasOwnProperty),low=u("".toLowerCase),'
  + 'lix=u("".lastIndexOf),sl=u("".slice),ex=u(/x/.exec),TE=(function(){try{null.f}catch(e){return e.constructor}})(),'
  + 're=/<(?:[^\\s\\/>]*:)?(?:link|a|area)(?![^\\s\\/>])|<!entity/,'
  + 'at=function(o,k){while(o&&!own(o,k))o=o.__proto__;return o},'
  + 'isLink=function(s){var q=low(s),i=lix(q,":"),n=i<0?q:sl(q,i+1);return n==="link"||n==="a"||n==="area"},'
  + 'bad=function(s){return ex(re,low(s))!==null},'
  + 'no=function(){throw new TE("the box allows no <link>, <a> or <area> element (a resource hint, or a link pressed, reaches the network in some browsers)")},'
  + 'P=at(d,"createElement"),ce=u(P.createElement),cen=u(P.createElementNS),I=at(d.implementation,"createDocument"),cd=u(I.createDocument);'
  + 'P.createElement=function(n,o){var s=""+n;if(isLink(s))no();return ce(this,s,o)};'
  + 'P.createElementNS=function(ns,n,o){var s=""+n;if(isLink(s))no();return cen(this,ns,s,o)};'
  + 'I.createDocument=function(ns,n,t){var s=n===null?"":""+n;if(isLink(s))no();return cd(this,ns,s,t)};'
  + 'var X=at(d,"execCommand");if(X){var xc=u(X.execCommand);X.execCommand=function(c,ui,v){c=""+c;var l=low(c);if(l==="createlink")no();if(l==="inserthtml"){v=v===void 0?"":""+v;if(bad(v))no()}return xc(this,c,ui,v)}}'
  + 'var html=function(o,k){if(!o||typeof o[k]!=="function")return;var f=u(o[k]);o[k]=function(h,opt){h=""+h;if(bad(h))no();return f(this,h,opt)}};'
  + 'html(at(d.documentElement,"setHTML"),"setHTML");html(P.constructor,"parseHTML");'
  + 'if(d.documentElement.attachShadow)html(at(d.createElement("div").attachShadow({mode:"open"}),"setHTML"),"setHTML");'
  + 'try{var T=d.defaultView.trustedTypes;if(T&&!T.defaultPolicy)T.createPolicy("default",{createHTML:function(s){return bad(""+s)?null:s}})}catch(e){}'
  + '})(document);';
// Then, where the browser has Trusted Types: the box's policy requires them and allows only a policy named "default" (appCsp), and the box makes
// that policy here, before the app's code, so an app writes HTML from a string only through the test above. An app that replaces `trustedTypes`
// with a function of its own (a top-level function declaration) only stops its own HTML writes: with no default policy every string sink throws.
export const NO_WEBRTC = [...RTC_NAMES, ...NET_NAMES, 'HTMLLinkElement', 'HTMLAnchorElement', 'HTMLAreaElement', 'XSLTProcessor'].map(n => 'delete window.' + n + ';').join('') + NO_HINTS + '\n';

/** The policy for an app whose one script has this SHA-256 (base64): nothing from the network, no script but that one, and HTML from strings only
 * through the box's own Trusted Types policy (NO_HINTS). */
export const appCsp = scriptHashB64 => "default-src 'none'; script-src 'sha256-" + scriptHashB64 + "'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'; require-trusted-types-for 'script'; trusted-types default";
/** A link tag in the app's markup: refused by the seal (RESOURCE HINTS above). `<link` followed by anything that ends a tag name. */
const LINK_TAG = /<link(?![^\s/>])/i;
/** An <a> or <area> tag in the app's markup, also a namespaced one (<svg:a>): refused by the seal (LINKS THE POINTER PRESSES above). */
const ANCHOR_TAG = /<(?:[^\s/>]*:)?(?:a|area)(?![^\s/>])/i;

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
  if (LINK_TAG.test(text.slice(0, scripts[0].index) + text.slice(scripts[0].index + scripts[0][0].length))) throw new Error('the app has a <link> tag: the box allows none (a resource hint reaches the network in some browsers)');
  if (ANCHOR_TAG.test(text.slice(0, scripts[0].index) + text.slice(scripts[0].index + scripts[0][0].length))) throw new Error('the app has an <a> or <area> tag: the box allows none (pressing a link makes some browsers look its host up)');
  const combined = NO_WEBRTC + scripts[0][2];
  const hash = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(combined)))));
  const body = text.slice(0, scripts[0].index) + '<script>' + combined + '</script>' + text.slice(scripts[0].index + scripts[0][0].length);
  return { html: '<meta http-equiv="x-dns-prefetch-control" content="off"><meta http-equiv="Content-Security-Policy" content="' + appCsp(hash) + '">' + body, hash };
}

export const FETCH_TIMEOUT_MS = 10000;          // a source that does not answer in this long is passed over

/**
 * Fetch an app's bytes and accept them only if their SHA-256 is the record's. Sources: the record's Arweave gateways (`/raw/<id>`) and its `mirrors`
 * (copies at any address; relative ones are read against `base`, the browser's own page). The hash check is what makes a copy as good as Arweave: a
 * source is never trusted, only the bytes it hands over, and a wrong byte is refused. Resolves to { text, source }.
 * ALL AT ONCE (2 Dec 2026): the sources were asked in turn, each given FETCH_TIMEOUT_MS, so one slow gateway cost ten seconds before the copy served
 * with the page (a millisecond away) was asked. Now every source is asked at once and the first whose bytes match the record's hash wins (the rest
 * are aborted); a source that fails or serves other code is passed over as before. Which source wins changes nothing: only matching bytes are used.
 */
export async function fetchApp(rec, { fetchFn = (...a) => fetch(...a), onTry = () => {}, base = typeof document !== 'undefined' ? document.baseURI : undefined, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  // SHIPPED WITH THE PAGE (2 Dec 2026, the owner's choice while Arweave uploads wait for credits): a record may name no Arweave item when it lists
  // `mirrors`, copies served with the browser's own page. Its code is then only as trustworthy as the page that serves it (A1), and the status says
  // so (sourceNote); the SHA-256 check is unchanged. A record with neither is refused.
  const onArweave = /^[A-Za-z0-9_-]{43}$/.test(String(rec.arweave)), hasMirrors = Array.isArray(rec.mirrors) && rec.mirrors.length > 0;
  if (!onArweave && !hasMirrors) throw new Error('the record names no Arweave item and no copy');
  if (rec.arweave !== undefined && rec.arweave !== null && !onArweave) throw new Error('the record names no valid Arweave item');
  if (!/^[0-9a-f]{64}$/.test(String(rec.sha256))) throw new Error('the record has no SHA-256 to check the code against');
  const gateways = !onArweave ? [] : Array.isArray(rec.gateways) && rec.gateways.length ? rec.gateways : DEFAULT_GATEWAYS;
  const sources = [...gateways.map(g => ({ url: g + '/raw/' + rec.arweave, label: new URL(g).host })),
    ...(Array.isArray(rec.mirrors) ? rec.mirrors : []).map(m => { const u = new URL(m, base); return { url: u.href, label: u.host + ' (a copy)' }; })];
  const why = new Array(sources.length).fill(null);
  const stops = sources.map(() => (typeof AbortController !== 'undefined' ? new AbortController() : null));
  onTry(sources.map(s => s.label).join(', '));
  const one = async ({ url, label }, i) => {
    const stop = stops[i], timer = stop && setTimeout(() => stop.abort(), timeoutMs);
    try {
      const r = await fetchFn(url, { cache: 'no-store', ...(stop ? { signal: stop.signal } : {}) });
      if (!r.ok) throw new Error(String(r.status));
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.length > APP_MAX_BYTES) throw new Error('too big');
      const h = await sha256Hex(bytes);
      if (h !== rec.sha256) throw new Error('the code does not match its record (sha256 ' + h.slice(0, 10) + '...)');
      return { text: new TextDecoder().decode(bytes), source: label };
    } catch (e) { why[i] = label + ': ' + (e && e.name === 'AbortError' ? 'no answer in ' + timeoutMs / 1000 + ' s' : String((e && e.message) || e).slice(0, 60)); throw e; }
    finally { if (timer) clearTimeout(timer); }
  };
  let got;
  try { got = await Promise.any(sources.map(one)); } catch { throw new Error('could not get the app: ' + why.filter(Boolean).join('; ')); }
  for (const s of stops) try { if (s) s.abort(); } catch { /* done */ }   // the others are no longer needed
  return got;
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
