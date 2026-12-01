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
  const r = engineOf(env);
  // TRUSTED TYPES (twentieth review): whether this engine has them decides whether the box's markup sinks are covered (boxLeaksDns, below)
  r.trustedTypes = !!(env && typeof env.trustedTypes === 'object' && env.trustedTypes && typeof env.trustedTypes.createPolicy === 'function');
  return r;
}
function engineOf(env) {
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
/**
 * The warning shown before login or unlock and in every signing dialog, or null where the box has a process of its own. Plain words, testnet only.
 * From the eighteenth review it also says what follows from sharing the process: every order is shown (no "don't ask again": unseenAllowed), and
 * an app whose code loops freezes the tab, which the browser cannot stop there (watchdogCanFire).
 */
export function processWarning(r = processRisk()) {
  if (!r || !r.shared) return null;
  const where = NAMES[r.engine] || NAMES.unknown;
  const maybe = r.engine === 'chromium-android' ? ' may run' : ' runs';
  return 'On ' + where + ', an app\'s code' + maybe + ' in the same process as your key. A hostile app could try hardware timing attacks to read it, '
    + 'so here every order is shown before it is signed ("don\'t ask again" is off). An app that loops freezes this tab, and the browser cannot stop it here: close the tab. '
    + 'For anything valuable, use a desktop Chromium browser (Chrome, Edge, Brave), which keeps apps in a process of their own. Testnet only.';
}

/**
 * NO UNSEEN SIGNING WHERE THE BOX SHARES THE KEY'S PROCESS (eighteenth review, 1 Dec 2026). A "don't ask again" grant (grant.js) lets an app have
 * orders signed without showing them: 512 bytes of order text a grant, 200 orders a tab. Where the app's box runs in the same process as the key
 * (Firefox, WebKit, Chrome on Android, an unknown engine), an app that read the key through a side channel could send it out through those orders
 * unseen: a 32-byte key fits in one. Where that is possible, no order is signed unseen: the checkbox is not offered and an earlier grant is not
 * honoured, so every signature needs the person's approval of the order it carries. `where`: 'page' (the key in this page: the box shares its
 * process when processRisk says so) or 'window' (the key in the signer window, docs/signer.md: shared where signerWindowWarning is not null).
 * An approved order can still carry a few bytes in fields that look harmless; what this removes is the unseen channel.
 */
export function unseenAllowed(r = processRisk(), where = 'page', ua = undefined) {
  if (!r) return false;
  if (where === 'window') return signerWindowWarning(r, ua === undefined ? String((globalThis.navigator && globalThis.navigator.userAgent) || '') : ua) === null;
  return !r.shared;
}

/**
 * THE WATCHDOG WHERE THE BOX SHARES THE PAGE'S THREAD (eighteenth review). The watchdog (host.js createWatchdog) is a timer in the page. Where the box
 * runs in the page's process (Firefox, WebKit) it runs on the page's main thread too, so an app's rules that loop for ever block that thread, and
 * the timer that would stop them never fires; a batch that crawls and then finishes is still caught (its 'applied' reports the time it took).
 * Firefox itself offers to stop a script that runs too long; WebKit's handling was not measured. Two ways to give the box a thread of its own were
 * weighed and not built:
 *   - a Worker: the app is a document (it draws, it has buttons), which a Worker cannot hold; only its RULES could run in one, as a second unit of
 *     code the app ships, admitted by the box's policy (which today lets no worker start: the leak tests' worker probe) and fed the orders while
 *     the box shows the state the Worker sends back. A Worker has its own thread in every engine, so the watchdog could then stop it everywhere.
 *   - a frame of another SITE: Firefox (Fission, desktop) gives a frame of another site its own process, and with it its own thread; the box would
 *     be made by a loader page on a second domain, which this project would have to host and verify. It would not help WebKit, whose site
 *     isolation is off, nor Firefox for Android (no Fission).
 * Both are changes to how apps are built and served, not small. Until then, in those engines the risk is said at login (processWarning).
 * True where the watchdog can stop a looping app: where the box has a process of its own.
 */
export const watchdogCanFire = (r = processRisk()) => !!r && !r.shared;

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
 * DNS FROM THE BOX (thirteenth review, 1 Dec 2026; measured again in the twentieth). A dns-prefetch or preconnect hint makes a web browser look a
 * name up even where the app's policy refuses the connection, so an app could write what it holds into names under a domain whose DNS server its
 * author runs. Before 8db0022 every probe looked a name up from the box in Edge 134 and Chrome for Testing 159 (tools/dns-leaks.mjs), none in
 * Firefox 161 (which honours the box's x-dns-prefetch-control off). Since 8db0022 the box lets no <link> element exist (fetch.js NO_HINTS: the
 * seal refuses one in the markup, script cannot make one, and every string written as markup passes the box's Trusted Types policy), and
 * dns-leaks.mjs found no lookup from the box in Edge 134 or Chrome for Testing 159; the leak tests found WebKit 27.2's preconnect connection
 * closed (its DNS was not measured). The string sinks are covered only where the engine has Trusted Types: Chromium (from 83), Firefox from
 * 148, Safari from 26. Where it has none (an older Firefox or Safari), an app's innerHTML can still write a <link>, so DNS is taken to leak.
 * Does DNS leak from an app's box in this browser? False where the engine is known and has Trusted Types; true otherwise (no Trusted Types, or an
 * engine not recognised).
 */
export function boxLeaksDns(r = processRisk()) {
  if (!r || r.engine === 'unknown') return true;
  return r.trustedTypes !== true;
}
/**
 * KASIA OFF BY DEFAULT, IN EVERY ENGINE (fourteenth review, 1 Dec 2026). The `kasia` ability hands an app the whole inbox. DNS was one way out of the
 * box (Chromium until 8db0022; engines without Trusted Types still), but not the only one, and closing it changes nothing here (twentieth review): every transaction the app asks for is public, and can carry what it read a few
 * bits at a time in fields that look harmless when shown (a cell's colour and place), and a "don't ask again" grant would let up to 512 bytes of
 * transaction text go unseen (an app holding an ability is never offered that grant, but the bits in shown transactions remain). So the ability is
 * off in every engine, Firefox included, until the person turns it on for one app (that version of its code, on this device) after this warning.
 * Before, it was on by default in Firefox, where DNS from the box was measured closed. Never null.
 */
export function kasiaWarning(r = processRisk()) {
  const dns = boxLeaksDns(r);
  const where = r && r.engine === 'webkit' ? 'this version of Safari (WebKit)' : r && r.engine === 'gecko' ? 'this version of Firefox' : r && r.engine === 'unknown' ? 'this browser' : 'Chromium browsers (Chrome, Edge, Brave)';
  return 'With Kasia an app reads your whole inbox. Whatever it reads it can send out: '
    + (dns ? 'in ' + where + ', which lacks Trusted Types or was not recognised, at once and unseen, through DNS lookups its sealed box may not stop; and ' : 'in ' + where + ' the sealed box closes DNS lookups (no <link> can exist in it), but ')
    + 'a few bits at a time in the transactions it asks you to sign, in fields that look harmless (a colour, a place). '
    + 'So Kasia is off for every app until you turn it on for one. Turn it on only if you trust the code of this app with every message you have.';
}
/** Kept for callers of the thirteenth review's name: the same warning, now given in every engine. */
export const kasiaDnsWarning = kasiaWarning;
