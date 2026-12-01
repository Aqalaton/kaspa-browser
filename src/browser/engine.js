// Does an app's box run in the same operating-system process as this page, which holds the key? (README.md, "The box and the key")
// The sandbox gives an app an opaque origin, so the web browser's own checks keep it out of the page's memory. A side channel of the Spectre kind, or a
// renderer bug, works beneath those checks, and then what matters is the process. As read from each engine's documentation and source on 30 Nov 2026:
//   - desktop Chromium, from version 127, puts a frame with the sandbox attribute and without allow-same-origin in a process apart from its parent;
//   - Chromium on Android does so only for sites it judges to hold user data (partial site isolation): not verified for this page;
//   - Firefox chooses an opaque-origin frame's process by the origin that made it: the same process as the page;
//   - WebKit (Safari, and every browser on iOS, which must use WebKit) leaves site isolation off: the same process.
// So on everything but desktop Chromium the wallet is kept, with a warning (login.js, the signing dialogs in index.html / loader.js).
//
// How the engine is told, by feature tests first; the user-agent string, which any browser can set to anything, is never what clears a browser:
//   - Chromium: `navigator.userAgentData` (User-Agent Client Hints) is implemented only by Chromium-based browsers. Its `platform` ("Android") and
//     `mobile` tell Android; its `brands` give the Chromium version ("Chromium", else "Google Chrome" / "Microsoft Edge").
//   - Gecko: `window.mozInnerScreenX` exists only in Firefox and browsers built on it.
//   - Anything else is taken to share the process: WebKit if the user-agent string says AppleWebKit, else unknown. A Chromium whose client hints are
//     switched off (an extension, a privacy setting) is warned too: the warning errs toward being shown.
// There is no web API that tells which process a frame is in, so this is the engine's documented behaviour, not a measurement.
export const ISOLATED_FROM = 127;                  // the first desktop Chromium that isolates sandboxed frames without allow-same-origin

/** { engine: 'chromium' | 'chromium-android' | 'gecko' | 'webkit' | 'unknown', version, shared: boolean, how } for this browser (`env`: window). */
export function processRisk(env = globalThis) {
  const nav = (env && env.navigator) || {};
  const ua = String(nav.userAgent || '');
  const uad = nav.userAgentData;
  if (uad && typeof uad === 'object' && Array.isArray(uad.brands)) {
    const brand = ['Chromium', 'Google Chrome', 'Microsoft Edge'].map(n => uad.brands.find(b => b && b.brand === n)).find(Boolean);
    const version = brand ? parseInt(brand.version, 10) : NaN;
    const android = uad.platform === 'Android' || uad.mobile === true;
    if (android) return { engine: 'chromium-android', version, shared: true, how: 'navigator.userAgentData (Android)' };
    if (!(version >= ISOLATED_FROM)) return { engine: 'chromium', version: Number.isFinite(version) ? version : null, shared: true, how: 'navigator.userAgentData (version ' + (Number.isFinite(version) ? version : 'unknown') + ')' };
    return { engine: 'chromium', version, shared: false, how: 'navigator.userAgentData' };
  }
  if (env && 'mozInnerScreenX' in env) return { engine: 'gecko', version: null, shared: true, how: 'window.mozInnerScreenX' };
  if (/AppleWebKit\//.test(ua)) return { engine: 'webkit', version: null, shared: true, how: 'no Chromium client hints, no Gecko feature; user agent AppleWebKit' };
  return { engine: 'unknown', version: null, shared: true, how: 'no Chromium client hints, no Gecko feature' };
}

const NAMES = { 'chromium-android': 'Chrome on Android', chromium: 'this version of Chromium', gecko: 'Firefox', webkit: 'Safari and every browser on iPhone and iPad (WebKit)', unknown: 'this browser' };
/** The warning shown before login or unlock and in every signing dialog, or null where the box has a process of its own. Plain words, testnet only. */
export function processWarning(r = processRisk()) {
  if (!r || !r.shared) return null;
  const where = NAMES[r.engine] || NAMES.unknown;
  const maybe = r.engine === 'chromium-android' ? ' may run' : ' runs';
  return 'On ' + where + ', an app\'s code' + maybe + ' in the same process as your key. A hostile app could try hardware timing attacks to read it. '
    + 'For anything valuable, use a desktop Chromium browser (Chrome, Edge, Brave), which keeps apps in a process of their own. Testnet only.';
}

/**
 * The signer window (docs/signer.md) is a pop-up of another site, opened with an opener so the two pages can talk. Where it gets a process of its own:
 * desktop Chromium (site isolation) and desktop Firefox (Fission). WebKit puts a pop-up opened with an opener in the opener's process (WebKit's
 * WebPageProxy::createNewPage; its site isolation is off by default as of 1 Dec 2026), measured by tools/signer-e2e.mjs; Chrome on Android isolates
 * only some sites; Firefox for Android has no Fission. Returns the warning for the signer window's choice, or null where it is kept apart.
 */
export function signerWindowWarning(r = processRisk(), ua = String((globalThis.navigator && globalThis.navigator.userAgent) || '')) {
  if (r.engine === 'chromium' && r.version >= ISOLATED_FROM) return null;
  if (r.engine === 'gecko' && !/Android/i.test(ua)) return null;
  const where = r.engine === 'gecko' ? 'Firefox for Android' : NAMES[r.engine] || NAMES.unknown;
  return 'On ' + where + ' the signer window may share a process with this page and its apps: it keeps the key out of their reach by the browser\'s rules, not from timing attacks.';
}

/**
 * DNS FROM THE BOX (thirteenth review, 1 Dec 2026). A dns-prefetch or preconnect hint makes a web browser look a name up even where the app's policy
 * refuses the connection, so in Chromium an app can write what it holds into names under a domain whose DNS server its author runs (tools/
 * dns-leaks.mjs: every probe looked up from the box in Edge 134 and Chrome for Testing 159; none in Firefox 161, which honours the box's
 * x-dns-prefetch-control off; WebKit not measured). Does DNS leak from an app's box in this browser? True unless it is Firefox (Gecko), where it
 * was measured closed: Chromium leaks, and an engine not measured is taken to leak.
 */
export function boxLeaksDns(r = processRisk()) {
  return !(r && r.engine === 'gecko');
}
/**
 * KASIA OFF BY DEFAULT, IN EVERY ENGINE (fourteenth review, 1 Dec 2026). The `kasia` ability hands an app the whole inbox. DNS is one way out of the
 * box (Chromium, and engines not measured), but not the only one: every transaction the app asks for is public, and can carry what it read a few
 * bits at a time in fields that look harmless when shown (a cell's colour and place), and a "don't ask again" grant would let up to 512 bytes of
 * transaction text go unseen (an app holding an ability is never offered that grant, but the bits in shown transactions remain). So the ability is
 * off in every engine, Firefox included, until the person turns it on for one app (that version of its code, on this device) after this warning.
 * Before, it was on by default in Firefox, where DNS from the box was measured closed. Never null.
 */
export function kasiaWarning(r = processRisk()) {
  const dns = boxLeaksDns(r);
  const where = r && r.engine === 'webkit' ? 'Safari and other WebKit browsers' : r && r.engine === 'gecko' ? 'Firefox' : r && r.engine === 'unknown' ? 'this browser' : 'Chromium browsers (Chrome, Edge, Brave)';
  return 'With Kasia an app reads your whole inbox. Whatever it reads it can send out: '
    + (dns ? 'in ' + where + (r && (r.engine === 'webkit' || r.engine === 'unknown') ? ' (not measured)' : '') + ' at once and unseen, through DNS lookups its sealed box does not stop; and ' : 'in ' + where + ' DNS from the box was measured closed, but ')
    + 'a few bits at a time in the transactions it asks you to sign, in fields that look harmless (a colour, a place). '
    + 'So Kasia is off for every app until you turn it on for one. Turn it on only if you trust the code of this app with every message you have.';
}
/** Kept for callers of the thirteenth review's name: the same warning, now given in every engine. */
export const kasiaDnsWarning = kasiaWarning;
