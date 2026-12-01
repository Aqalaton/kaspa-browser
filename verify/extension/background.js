// Kaspa Browser Page Verify: every response the Kaspa Browser's page gets from its own site is checked against the release signed by a pinned key
// (core.js) BEFORE the page gets it. A file that does not match never reaches the page, and the tab is taken to a page saying so.
//
// Chromium (MV3 has no blocking webRequest and cannot read bodies): the tab is attached with chrome.debugger and the DevTools protocol's Fetch domain
// pauses every response from a guarded place after its headers; the extension reads the body, hashes it, and either FULFILS the request with the
// verified bytes and headers of its own choosing (the server's headers never reach the page) or FAILS it. Until a tab is attached, a session
// declarativeNetRequest rule sends its page loads of a guarded place to open.html (which attaches, then goes on) and blocks everything else from
// there, so nothing from a guarded place reaches a tab the extension cannot check. Cache and service workers are bypassed for attached tabs.
// Firefox (MV3 keeps blocking webRequest): webRequest.filterResponseData holds each response until it is checked (WEBCAT's approach). NOT TESTED:
// the tests run Chromium only.
import { openRelease, guardOf, placeOf, expectedFor, typeOf, sha256Hex, unb64, b64, RELEASE_FILE, keyId } from './core.js';

const api = globalThis.browser || globalThis.chrome;
const FIREFOX = !!(globalThis.browser && browser.webRequest && browser.webRequest.filterResponseData);
const HERE = api.runtime.getURL('');
let configP = null;
const config = () => configP || (configP = fetch(api.runtime.getURL('config.json')).then(r => r.json()));
const scopes = async () => guardOf(await config());           // { prefixes, origins } (core.js guardOf)
const pin = async () => { const c = await config(); return { keys: c.keys, threshold: c.threshold, minSeq: c.minSeq, revoked: c.revoked }; };

// ---- per tab: which release its page is checked against, and what happened
const tabs = new Map();                   // tabId -> { status, prefix, url, version, commit, seq, keys, files, unlisted, problem, older }
globalThis.kbStates = tabs;               // for the tests (and a look from the service worker's console)
// the service worker can be stopped and started again: what it knew about each tab is read back
api.storage.session.get(null).then(all => { for (const [k, v] of Object.entries(all || {})) if (k.startsWith('tab:') && !tabs.has(+k.slice(4))) tabs.set(+k.slice(4), v); }).catch(() => {});
const stateOf = id => { let s = tabs.get(id); if (!s) tabs.set(id, s = { status: 'none', files: 0, unlisted: 0 }); return s; };
const BADGE = { checking: ['…', '#777777'], verified: ['OK', '#1a7f37'], older: ['OLD', '#b08800'], blocked: ['NO', '#d1242f'], off: ['OFF', '#d1242f'], none: ['', '#777777'] };
function show(tabId) {
  const s = stateOf(tabId), b = BADGE[s.status === 'verified' && s.older ? 'older' : s.status] || BADGE.none;
  api.action.setBadgeText({ tabId, text: b[0] }).catch(() => {});
  api.action.setBadgeBackgroundColor({ tabId, color: b[1] }).catch(() => {});
  const title = s.status === 'verified' ? 'VERIFIED: Kasweave Browser ' + s.version + ' (' + s.commit + '), ' + s.files + ' files match the signed release' + (s.older ? '. An OLDER release than one you opened before.' : '')
    : s.status === 'blocked' ? 'NOT VERIFIED, blocked: ' + s.problem : s.status === 'off' ? 'NOT VERIFIED: checking was switched off for this tab' : 'Kasweave Browser Page Verify';
  api.action.setTitle({ tabId, title }).catch(() => {});
  api.storage.session.set({ ['tab:' + tabId]: s }).catch(() => {});
}

/** The release served at `prefix`, read fresh (a page load reads it again, so a new deploy is picked up), opened with the pinned keys. */
async function readRelease(prefix) {
  let text;
  try {
    const r = await fetch(prefix + RELEASE_FILE, { cache: 'no-store', credentials: 'omit', redirect: 'error' });
    if (!r.ok) return { ok: false, problem: 'no signed release at ' + prefix + ' (' + r.status + ')' };
    text = await r.text();
  } catch (e) { return { ok: false, problem: 'the release at ' + prefix + ' could not be read (' + e.message + ')' }; }
  const out = await openRelease(text, await pin());
  if (out.ok) {                                                       // the newest release seen: an older one is shown as OLD (rollback), not refused
    const { newest = 0 } = await api.storage.local.get('newest');
    out.older = out.release.seq < newest;
    if (out.release.seq > newest) await api.storage.local.set({ newest: out.release.seq });
  }
  return out;
}
const releaseCache = new Map();           // tabId -> Map(prefix -> promise of an opened release)
function releaseFor(tabId, prefix, fresh) {
  let m = releaseCache.get(tabId); if (!m) releaseCache.set(tabId, m = new Map());
  if (fresh || !m.has(prefix)) m.set(prefix, readRelease(prefix));
  return m.get(prefix);
}
async function noteRelease(tabId, rel) {
  const s = stateOf(tabId), p = rel.release;
  Object.assign(s, { version: p.version, commit: p.commit, seq: p.seq, older: !!rel.older, keys: await Promise.all(rel.signers.map(keyId)) });
}

/** One response from a guarded place: { deliver: true, file } or { deliver: false, problem, tampered } (unlisted paths are refused quietly). */
async function judge(tabId, url, isDoc, bytes) {
  const place = placeOf(url, await scopes());
  const s = stateOf(tabId);
  if (place.outside) {                                                // at the release's own origin, but not part of it: a page there is blocked
    if (isDoc) tabs.set(tabId, Object.assign(stateOf(tabId), { status: 'checking', prefix: place.origin + '/', url, files: 0, unlisted: 0, problem: null }));
    else { s.unlisted++; show(tabId); }
    return { deliver: false, problem: 'a page at the Kasweave Browser\'s own origin that is not part of its release: ' + url, tampered: isDoc };
  }
  if (isDoc) { tabs.set(tabId, Object.assign(stateOf(tabId), { status: 'checking', prefix: place.prefix, url, files: 0, unlisted: 0, problem: null })); show(tabId); }
  else if (s.status === 'blocked' || s.status === 'off') return { deliver: false, problem: s.problem || 'this tab is not verified', tampered: false };
  const rel = await releaseFor(tabId, place.prefix, isDoc);
  if (!rel.ok) return { deliver: false, problem: rel.problem, tampered: true };
  const want = expectedFor(rel.release, place.path, isDoc);
  if (!want) { s.unlisted++; show(tabId); return { deliver: false, problem: 'not a file of this release: ' + place.path, tampered: false }; }
  const got = await sha256Hex(bytes);
  if (got !== want.sha) return { deliver: false, problem: want.file + ' does not match the signed release (SHA-256 ' + got.slice(0, 16) + '... where the release says ' + want.sha.slice(0, 16) + '...)', tampered: true };
  if (isDoc) { await noteRelease(tabId, rel); s.status = 'verified'; }
  s.files++; show(tabId);
  return { deliver: true, file: want.file };
}
function blockTab(tabId, problem, url) {
  const s = stateOf(tabId); s.status = 'blocked'; s.problem = problem; show(tabId);
  api.tabs.update(tabId, { url: api.runtime.getURL('blocked.html') + '#' + encodeURIComponent(JSON.stringify({ problem, url })) }).catch(() => {});
}

// ---- Chromium: the debugger
const attached = new Set();
const send = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The gate is DYNAMIC rules (they outlive browser restarts, so a guarded place is gated before this worker has even started), and a SESSION rule
// lets through the tabs that are attached (tabIds is a session-rule condition only).
// Each guarded place as a regular expression: a dedicated origin whole, a release on a shared host by its prefix (with or without the last slash).
const placeRegexes = g => [...g.origins.map(o => '^' + esc(o) + '/.*'), ...g.prefixes.filter(p => !g.origins.includes(new URL(p).origin)).map(p => '^' + esc(p.slice(0, -1)) + '(/.*)?$')];
const placePatterns = g => [...g.origins.map(o => o + '/*'), ...g.prefixes.filter(p => !g.origins.includes(new URL(p).origin)).map(p => p.slice(0, -1) + '*')];
async function gateRules() {
  const addRules = [];
  placeRegexes(await scopes()).forEach((regexFilter, i) => {
    const base = { regexFilter, excludedInitiatorDomains: [chrome.runtime.id] };
    addRules.push({ id: 2 * i + 1, priority: 2, action: { type: 'redirect', redirect: { regexSubstitution: chrome.runtime.getURL('open.html') + '#\\0' } }, condition: { ...base, resourceTypes: ['main_frame'] } });
    addRules.push({ id: 2 * i + 2, priority: 1, action: { type: 'block' }, condition: { ...base, resourceTypes: ['sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'webtransport', 'webbundle', 'other'] } });
  });
  const old = (await chrome.declarativeNetRequest.getDynamicRules()).map(r => r.id);
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: old, addRules });
}
async function syncRules() {
  const tabIds = [...attached];
  const old = (await chrome.declarativeNetRequest.getSessionRules()).map(r => r.id);
  const addRules = tabIds.length ? [{ id: 1, priority: 10, action: { type: 'allow' }, condition: { tabIds, regexFilter: '^https?://' } }] : [];
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: old, addRules });
  await chrome.storage.session.set({ attached: tabIds });
}
async function attach(tabId) {
  if (attached.has(tabId)) return;
  await chrome.debugger.attach({ tabId }, '1.3');
  await send(tabId, 'Network.setCacheDisabled', { cacheDisabled: true }).catch(() => {});
  await send(tabId, 'Network.setBypassServiceWorker', { bypass: true }).catch(() => {});
  await send(tabId, 'Fetch.enable', { patterns: placePatterns(await scopes()).map(urlPattern => ({ urlPattern, requestStage: 'Response' })) });
  attached.add(tabId);
  await syncRules();
}
async function paused(tabId, p) {
  const { requestId, request, resourceType, responseStatusCode: code } = p;
  const go = (m, x = {}) => send(tabId, m, { requestId, ...x }).catch(() => {});
  try {
    const all = await scopes();
    if (!placeOf(request.url, all)) return go('Fetch.continueRequest');
    const isDoc = resourceType === 'Document';
    if (p.responseErrorReason) return go('Fetch.failRequest', { errorReason: p.responseErrorReason });   // nothing arrived: nothing to deliver
    if (code >= 300 && code < 400) {                                  // a redirect carries nothing to run; it may only lead to another guarded place
      const loc = (p.responseHeaders || []).find(h => h.name.toLowerCase() === 'location');
      let to = null; try { to = loc && new URL(loc.value, request.url).href; } catch { /* none */ }
      if (to && placeOf(to, all)) return go('Fetch.continueRequest');
      go('Fetch.failRequest', { errorReason: 'BlockedByClient' });
      return blockTab(tabId, 'a redirect out of the release, to ' + (to || 'nowhere'), request.url);
    }
    let body = null, raw = null;
    try { const b = await send(tabId, 'Fetch.getResponseBody', { requestId }); raw = b; body = b.base64Encoded ? unb64(b.body) : new TextEncoder().encode(b.body); } catch (e) { stateOf(tabId).bodyError = request.url + ': ' + e.message; body = new Uint8Array(0); }
    const v = await judge(tabId, request.url, isDoc, body);
    if (!v.deliver) { go('Fetch.failRequest', { errorReason: 'BlockedByClient' }); if (v.tampered || isDoc) blockTab(tabId, v.problem, request.url); return; }
    go('Fetch.fulfillRequest', { responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: typeOf(v.file) }, { name: 'Cache-Control', value: 'no-store' }, { name: 'X-Content-Type-Options', value: 'nosniff' }], body: raw.base64Encoded ? raw.body : b64(body) });
  } catch (e) { go('Fetch.failRequest', { errorReason: 'BlockedByClient' }); blockTab(tabId, 'the check failed: ' + e.message, request.url); }
}

if (!FIREFOX && globalThis.chrome && chrome.debugger) {
  chrome.debugger.onEvent.addListener((src, method, params) => { if (method === 'Fetch.requestPaused' && src.tabId != null) paused(src.tabId, params); });
  const detached = src => {                                           // the user's "Cancel" on the debugging bar, DevTools taking over, a crash
    if (src.tabId == null || !attached.delete(src.tabId)) return;
    const s = stateOf(src.tabId); if (s.status !== 'none') { s.status = 'off'; show(src.tabId); }
    return syncRules();                                               // its loads of a guarded place are gated again
  };
  chrome.debugger.onDetach.addListener(detached);
  globalThis.kbDetached = detached;                                   // for the tests: detach() by the extension itself fires no onDetach
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (m && m.type === 'open' && sender.tab && sender.url && sender.url.startsWith(HERE + 'open.html')) {
      (async () => {
        const tabId = sender.tab.id, all = await scopes();
        if (!placeOf(m.url, all)) return reply({ ok: false, problem: 'not a guarded address' });
        try { await attach(tabId); } catch (e) { return reply({ ok: false, problem: 'could not start checking this tab: ' + e.message }); }
        await chrome.tabs.update(tabId, { url: m.url });
        reply({ ok: true });
      })();
      return true;
    }
    if (m && m.type === 'state') { reply(tabs.get(m.tabId) || null); return false; }
    return false;
  });
  chrome.tabs.onRemoved.addListener(id => { tabs.delete(id); releaseCache.delete(id); chrome.storage.session.remove('tab:' + id); if (attached.delete(id)) syncRules(); });
  // the service worker can be stopped and started again: the tabs still attached are read back (their debugger sessions live on)
  globalThis.kbReady = (async () => {
    await gateRules();
    const { attached: was = [] } = await chrome.storage.session.get('attached');
    const live = new Set((await chrome.debugger.getTargets()).filter(t => t.attached && t.tabId != null).map(t => t.tabId));
    for (const id of was) if (live.has(id)) attached.add(id);
    await syncRules();
  })();
}

// ---- Firefox: blocking webRequest with response filters (untested; see the top)
if (FIREFOX) {
  (async () => {
    const all = await scopes();
    const urls = [...new Set(placePatterns(all).map(s => { const u = new URL(s.replace(/\*$/, '')); return u.protocol + '//' + u.hostname + u.pathname + '*'; }))];
    if (!urls.length) return;
    browser.webRequest.onBeforeRequest.addListener(d => {
      if (d.tabId < 0 || !placeOf(d.url, all)) return {};
      const isDoc = d.type === 'main_frame' || d.type === 'sub_frame', f = browser.webRequest.filterResponseData(d.requestId), chunks = [];
      f.ondata = e => chunks.push(new Uint8Array(e.data));
      f.onstop = async () => {
        const body = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let i = 0; for (const c of chunks) { body.set(c, i); i += c.length; }
        let v; try { v = await judge(d.tabId, d.url, isDoc, body); } catch (e) { v = { deliver: false, problem: 'the check failed: ' + e.message, tampered: true }; }
        if (v.deliver) f.write(body);
        f.close();
        if (!v.deliver && (v.tampered || isDoc)) blockTab(d.tabId, v.problem, d.url);
      };
      return {};
    }, { urls }, ['blocking']);
    browser.webRequest.onHeadersReceived.addListener(d => {               // the server's headers never reach the page: only a type of our choosing
      const place = placeOf(d.url, all);
      if (!place || place.outside || (d.statusCode >= 300 && d.statusCode < 400)) return {};
      return { responseHeaders: [{ name: 'Content-Type', value: typeOf(place.path === '' || !/\.[a-z0-9]+$/i.test(place.path) ? 'index.html' : place.path) }, { name: 'Cache-Control', value: 'no-store' }] };
    }, { urls }, ['blocking', 'responseHeaders']);
    browser.runtime.onMessage.addListener((m, sender) => (m && m.type === 'state' ? Promise.resolve(tabs.get(m.tabId) || null) : undefined));
  })();
}

// a page that leaves the guarded places is no longer vouched for
// (a navigation clears a tab's badge, so it is set again when the new page commits)
api.webNavigation.onCommitted.addListener(async d => {
  if (d.frameId !== 0) return;
  if (!d.url.startsWith(HERE) && !placeOf(d.url, await scopes())) tabs.delete(d.tabId);
  show(d.tabId);
});
