// The Kaspa browser's runtime, loader side (README.md): for one app, read its lane (a lane feed checked by lane proofs, or the node),
// replay it with src/lane/replay.js (every order of the lane, with the tick it landed on), and stream those verified orders to the app's sandbox.
import { createLaneSource, createLaneCheck, createMinedCheck, createPruneJudge, laneKeyOf, feedConflict, FRESH_MS, FRESH_DAA, PRUNING_DEPTH_DAA, PRUNE_MARGIN_DAA } from '../chain/lanefeed.js';
import { EASY_FACTOR } from '../chain/headers.js';
import { tipsReference } from '../chain/reference.js';
import { createLaneReplay } from '../lane/replay.js';
import { readerRulesOf } from '../lane/readerrules.js';
import { createArchiveReader, createGithubArchiveReader, archivesOf, kaspaVerifier } from '../chain/lanearchive.js';
import { diffEvents, stateView, KB } from './protocol.js';

/**
 * A synced testnet node through Kaspa's public resolver. About one lookup in four through the resolver waits some 20 s before it answers, even for a
 * node that answers the next lookup in half a second (measured on testnet, 30 Nov 2026). So attempts RACE: three start at once, and one more starts every
 * second and whenever one fails, up to `attempts`. The first that is connected and synced (and not at `avoidUrl`) wins; every other is closed, including
 * any that connect later. A slow lookup then costs nothing while another answers.
 */
// `urls`: node addresses pinned by the app's record or the person (pinnedNodes): tried instead of the resolver, in the same race.
// REMEMBERED NODES, DEAD RESOLVERS, ONE RACE FOR BOTH NODES (2 Dec 2026). Measured from kaspabrowser.github.io: 7 of the SDK's 16 resolver hosts
// (*.kaspa.stream/red/green/blue) answered their lookup (/v2/kaspa/<network>/tls/wrpc/borsh) with a Cloudflare 520/521 or not at all; such an error
// carries no CORS header, so the browser reports "blocked by CORS policy", and every attempt that drew one of them was lost. The node addresses the
// healthy ones named all answered. So, with `storage`, the page looks a node up itself at the SDK's resolvers (PUBLIC_RESOLVERS)
// (lookupNode): a resolver host whose lookup failed is skipped for DEAD_MS (kb.deadhosts), and the nodes that worked last (rememberedNodes,
// kb.lastnodes.<network>) join the race at once. This changes only WHICH node is asked: each must connect and be synced as before, and is then
// judged by every check a resolver's node is (the second node, the light client, the lane check). A remembered node is no pin: it was named by
// the resolver, the bar says so (nodeSourceNote), and it never counts for value (valuePins, valueRefusal read only the person's admitted pins).
// `spare(r)`: the race goes on after the first node until a second, other node is synced (or `attempts` run out: spare(null)), so the witness is
// found in the same race rather than after it (the loader uses it as connectWitness's answer; it is the same kind of node: from the pins when
// `urls` lists two or more, else from the resolver).
export const LAST_NODES_KEY = network => 'kb.lastnodes.' + network;
export const DEAD_HOSTS_KEY = 'kb.deadhosts';
// The SDK's own list of public resolvers (its built-in Resolvers.toml: four hosts under each of four domains); its Resolver does not hand the default
// list out (urls is undefined), so it is copied here. Only WHERE a node is looked up: the answer is an address like any other the resolver gives.
export const PUBLIC_RESOLVERS = [['stream', 'eric maxim sean troy'], ['red', 'john mike paul alex'], ['green', 'jake mark adam liam'], ['blue', 'noah ryan jack luke']]
  .flatMap(([d, n]) => n.split(' ').map(x => 'https://' + x + '.kaspa.' + d));
export const DEAD_MS = 3600000, LAST_NODES_MS = 24 * 3600000, LAST_NODES_MAX = 4, LOOKUP_MS = 5000;
const deadHosts = (storage, now) => { const v = storage ? readJson(storage, DEAD_HOSTS_KEY, {}) : {}; return new Set(Object.keys(v).filter(h => Number(v[h]) > now)); };
export function noteDeadHost(storage, host, now = Date.now()) {
  if (!storage) return;
  const v = readJson(storage, DEAD_HOSTS_KEY, {}), keep = {};
  for (const [h, t] of Object.entries(v)) if (Number(t) > now) keep[h] = Number(t);
  keep[host] = now + DEAD_MS;
  try { storage.setItem(DEAD_HOSTS_KEY, JSON.stringify(keep)); } catch { /* storage off */ }
}
/** The nodes that worked last for `network`, newest first: wss addresses only, at most LAST_NODES_MAX, none older than LAST_NODES_MS. */
export function rememberedNodes(storage, network, now = Date.now()) {
  if (!storage) return [];
  const v = readJson(storage, LAST_NODES_KEY(network), {});
  return Object.entries(v).filter(([u, t]) => NODE_URL.test(u) && now - Number(t) < LAST_NODES_MS).sort((a, b) => b[1] - a[1]).slice(0, LAST_NODES_MAX).map(e => e[0]);
}
export function rememberNode(storage, network, url, now = Date.now()) {
  if (!storage || !NODE_URL.test(String(url || ''))) return;
  const v = readJson(storage, LAST_NODES_KEY(network), {});
  v[url] = now;
  const keep = Object.entries(v).filter(([u, t]) => NODE_URL.test(u) && now - Number(t) < LAST_NODES_MS).sort((a, b) => b[1] - a[1]).slice(0, LAST_NODES_MAX);
  try { storage.setItem(LAST_NODES_KEY(network), JSON.stringify(Object.fromEntries(keep))); } catch { /* storage off */ }
}
export function forgetNode(storage, network, url) {
  if (!storage || !url) return;
  const v = readJson(storage, LAST_NODES_KEY(network), {});
  for (const u of Object.keys(v)) if (sameNode(u, url)) delete v[u];
  try { storage.setItem(LAST_NODES_KEY(network), JSON.stringify(v)); } catch { /* storage off */ }
}
/** One lookup at a public resolver (`base`, as the SDK lists it): a wss node address, or throws; a failed lookup marks its host dead (DEAD_MS). */
export async function lookupNode(base, networkId, { storage = null, fetchFn = (...a) => fetch(...a), ms = LOOKUP_MS } = {}) {
  const host = hostOf(base), stop = typeof AbortController !== 'undefined' ? new AbortController() : null, timer = setTimeout(() => stop && stop.abort(), ms);
  try {
    const r = await fetchFn(String(base).replace(/\/+$/, '') + '/v2/kaspa/' + networkId + '/tls/wrpc/borsh', { cache: 'no-store', ...(stop ? { signal: stop.signal } : {}) });
    if (!r.ok) throw new Error('resolver ' + host + ': ' + r.status);
    const url = (await r.json()).url;
    if (typeof url !== 'string' || !/^wss:\/\//i.test(url) || !NODE_URL.test(url)) throw new Error('resolver ' + host + ' named no wss node');
    return url;
  } catch (e) { noteDeadHost(storage, host); throw e; }        // (a CORS refusal, a 52x, no answer: skipped for an hour)
  finally { clearTimeout(timer); }
}
export async function connectNode(kaspa, networkId, { avoidUrl = null, attempts = 8, every = 1000, urls = null, storage = null, fetchFn = undefined, spare = null } = {}) {
  const pinned = Array.isArray(urls) ? urls.filter(u => u !== avoidUrl) : null;
  if (pinned && !pinned.length) throw new Error('no pinned ' + networkId + ' node left to try');
  if (pinned) attempts = Math.min(attempts, pinned.length);
  const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);
  const close = r => { try { r.disconnect().catch(() => {}); } catch { /* gone */ } };
  // the resolver's hosts, for looking a node up here (null: the SDK looks up, as before: an SDK that does not list them, or no storage)
  let resolvers = null;
  if (!pinned && storage) {
    try { const R = new kaspa.Resolver(), l = R.urls; if (R.free) R.free(); if (Array.isArray(l) && l.length) resolvers = l.map(String); } catch { /* the built-in list */ }
    resolvers = resolvers || PUBLIC_RESOLVERS;
  }
  const now = Date.now(), dead = deadHosts(storage, now);
  const live = resolvers ? resolvers.filter(u => !dead.has(hostOf(u))) : [];
  const pool = (live.length ? live : resolvers || []).sort(() => Math.random() - 0.5);
  const remembered = pinned ? [] : rememberedNodes(storage, networkId, now).filter(u => !(avoidUrl && sameNode(u, avoidUrl)));
  const tried = new Set();                                             // node addresses this race asked already
  let looked = 0, over = false;                                        // over: the race wants no more nodes (no more lookups either)
  const lookup = async () => {                                         // a node no attempt of this race asked yet, from a resolver
    for (;;) {
      if (over || looked >= Math.max(pool.length, attempts) * 2) throw new Error('the resolvers named no new node');
      const url = await lookupNode(pool[looked++ % pool.length], networkId, { storage, ...(fetchFn ? { fetchFn } : {}) }).catch(() => null);
      if (url && !tried.has(url) && !(avoidUrl && sameNode(url, avoidUrl))) { tried.add(url); return url; }
    }
  };
  return new Promise((resolve, reject) => {
    let won = null, started = 0, failed = 0, timer = null, spared = false, inFlight = 0;
    const done = () => { clearInterval(timer); timer = null; over = true; };
    const one = async () => {
      const k = started - 1;
      const url = pinned ? pinned[k % pinned.length] : k < remembered.length ? remembered[k] : resolvers ? await lookup() : null;
      if (url) tried.add(url);
      if (over) throw new Error('the race is over');
      const r = url ? new kaspa.RpcClient({ url, encoding: kaspa.Encoding.Borsh, networkId })
        : new kaspa.RpcClient({ resolver: new kaspa.Resolver(), encoding: kaspa.Encoding.Borsh, networkId });
      try {
        await within(r.connect(), 30000);
        const info = await within(r.getServerInfo(), 6000);
        if (!info.isSynced) throw new Error('not synced');
        if (avoidUrl && r.url === avoidUrl) throw new Error('the node to avoid');
      } catch (e) { close(r); if (url && k < remembered.length && !pinned) forgetNode(storage, networkId, url); throw e; }
      return r;
    };
    const wanted = () => !won || (spare && !spared);
    const noSpare = () => { if (won && spare && !spared && started >= attempts && !inFlight) { spared = true; done(); spare(null); } };   // none left to try
    const launch = () => {
      if (!wanted() || started >= attempts) return;
      started++; inFlight++;
      one().then(r => {
        inFlight--;
        if (!pinned) rememberNode(storage, networkId, r.url);
        if (!won) { won = r; if (!spare) done(); resolve(r); }
        else if (spare && !spared && !sameNode(r.url, won.url)) { spared = true; done(); spare(r); }
        else { close(r); launch(); }
        noSpare();
      }, () => {
        inFlight--; failed++;
        if (failed >= attempts && !won) { done(); reject(new Error('no ' + networkId + ' node answered')); }
        else launch();
        noSpare();
      });
    };
    for (let i = 0; i < Math.max(3, Math.min(remembered.length + 2, attempts)); i++) launch();
    timer = setInterval(() => { launch(); noSpare(); }, every);
  });
}

/** A second synced node, not at `avoidUrl`: the lane check's witness (src/chain/lanefeed.js). Null if none is found. With two or more pinned
 *  nodes (`urls`), the second comes from them; with one, from the resolver, so the two do not share one source. */
export async function connectWitness(kaspa, networkId, avoidUrl, urls = null, { storage = null } = {}) {
  const own = Array.isArray(urls) && urls.length >= 2 ? urls : null;
  try { return await connectNode(kaspa, networkId, { avoidUrl, attempts: 16, urls: own, storage }); } catch { return null; }
}

/**
 * Node addresses to use instead of Kaspa's public resolver: the app's record (`nodes`) first, then the person's own (browser storage
 * `kb.nodes.<network>`, a JSON list). Only `wss://` addresses count (a page served over https cannot open an unencrypted socket anyway, except to
 * the person's own machine, `ws://localhost` or `ws://127.0.0.1`). At most eight. An empty list: use the resolver.
 * The resolver hands out both nodes, so whoever runs it (or a stolen certificate for its domains) could hand out two nodes of one attacker; pinning
 * nodes the person runs or trusts takes it out (A2 in the paper).
 */
export const NODES_KEY = network => 'kb.nodes.' + network;
const NODE_URL = /^(wss:\/\/[a-z0-9.-]+(:\d{1,5})?|ws:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?)(\/[^\s]*)?$/i;
// `shipped`: the record came in the page's own name list (public/names.json), so its nodes are part of the page (A1) and count at once. A record
// from anywhere else (the registry, once built) is not: its nodes wait like the person's own pins (RECORD NODES, below). The default is the safe one.
// FOR READING, NOT FOR VALUE (twenty-fourth review, 1 Dec 2026): the record's nodes serve READING at once; they never count for value
// (valuePins). Once the person has two admitted pins of their own, those replace the record's nodes here too, so that the two nodes a tab
// connects to can be the person's own and value can sign (valueRefusal needs both nodes in use to be the person's admitted pins).
export function pinnedNodes(rec, storage = null, nowMs = Date.now(), { shipped = false } = {}) {
  const own = storage ? ownPins(storage, rec.network, nowMs).ready : [];
  if (own.length >= VALUE_PINS) return own.slice(0, 8);
  const fromRec = shipped ? nodeList(rec && rec.nodes) : storage ? recordPins(storage, rec, nowMs).ready : [];
  const all = [...fromRec, ...own].filter(u => typeof u === 'string' && NODE_URL.test(u));
  return [...new Set(all)].slice(0, 8);
}
/**
 * VALUE PINS (twenty-fourth review, 1 Dec 2026). The nodes that may vouch for a value-bearing transaction: the person's OWN admitted pins only (a
 * day old, agreed with the verified chain: ownPins). Until then the nodes a record names, shipped in the page or admitted from elsewhere,
 * counted as pinned for value too: a shipped record naming two nodes of one operator enabled value signing with no action by the person, no
 * day's wait, no agreement check and no check that they were two addresses, and the bar read "both nodes pinned". A record's nodes now serve
 * reading only (pinnedNodes); the value gate (valueRefusal) is given these.
 */
export const valuePins = (storage, rec, nowMs = Date.now()) => (storage && rec ? ownPins(storage, rec.network, nowMs).ready : []);
const nodeList = l => [...new Set((Array.isArray(l) ? l : []).filter(u => typeof u === 'string' && NODE_URL.test(u)))].slice(0, 8);

/**
 * A PIN IS WHAT AN ATTACKER WOULD SCRIPT (fifteenth review, 1 Dec 2026). Pinned nodes replace the public resolver, so "paste this to pin these nodes" is
 * the cheapest way to hand a person two nodes of one attacker (A2): no resolver, no certificate, only persuasion. Like a reset of chain checks
 * (reference.js A RESET IS WHAT AN ATTACKER WANTS), a pin the person adds (browser storage kb.nodes.<network>) therefore takes effect only when
 *   - PIN_DELAY_MS (a day) has passed since this page first saw it (kb.nodes.seen.<network>: { url: { at, agreed } }), so a script that urges
 *     "pin now" gets nothing now, and the bar names the pinned nodes' operators (their hosts) all day with a warning; and
 *   - the node AGREED with the chain this page verified while it waited: it had, on its chain, the chain tip a lane check of this page proved
 *     (notePinCheck; the loader asks once a page load). A node that disagreed is never used, until the person removes it and pins it again.
 * Nodes a record in the page's own name list names are part of the page (A1) and count at once; a record from anywhere else goes through the same
 * admission (RECORD NODES, below). Returns { ready: [urls], waiting: [{ url, host, since, until, agreed, from: 'you' }] } and records first
 * sightings; pins no longer listed are forgotten.
 */
export const PIN_DELAY_MS = 24 * 3600 * 1000;
export const PINS_SEEN_KEY = network => 'kb.nodes.seen.' + network;
const readJson = (storage, key, empty) => { try { const v = JSON.parse(storage.getItem(key) || 'null'); return v && typeof v === 'object' ? v : empty; } catch { return empty; } };
export function ownPins(storage, network, nowMs = Date.now()) {
  const list = readJson(storage, NODES_KEY(network), []);
  const own = [...new Set((Array.isArray(list) ? list : []).filter(u => typeof u === 'string' && NODE_URL.test(u)))].slice(0, 8);
  const was = readJson(storage, PINS_SEEN_KEY(network), {}), seen = {};
  for (const u of own) seen[u] = sighting(was[u], nowMs);
  try { storage.setItem(PINS_SEEN_KEY(network), JSON.stringify(seen)); } catch { /* storage off: nothing pinned counts either */ }
  return admitted(own, seen, nowMs, 'you');
}
// a sighting as kept: when first seen, whether it agreed, and (twentieth review) when it was last checked and why it failed
const sighting = (e, nowMs) => (e && Number.isFinite(Number(e.at))
  ? { at: Number(e.at), agreed: e.agreed === true ? true : e.agreed === false ? false : null, ...(Number.isFinite(Number(e.checked)) ? { checked: Number(e.checked) } : {}), ...(typeof e.why === 'string' ? { why: e.why.slice(0, 200) } : {}) }
  : { at: nowMs, agreed: null });
const hostOf = u => { try { return new URL(u.replace(/^ws/, 'http')).host; } catch { return u; } };
function admitted(urls, seen, nowMs, from) {
  const ready = [], waiting = [];
  for (const u of urls) { const e = seen[u]; if (e.agreed === true && nowMs - e.at >= PIN_DELAY_MS) ready.push(u); else waiting.push({ url: u, host: hostOf(u), since: e.at, until: e.at + PIN_DELAY_MS, agreed: e.agreed, from, ...(e.why ? { why: e.why } : {}) }); }
  return { ready, waiting };
}
/**
 * RECORD NODES (nineteenth review, 1 Dec 2026). A record's nodes replace the public resolver as the person's pins do. That they count at once is
 * safe only while records ship in the page (public/names.json, covered by A1): whoever could change that list could change the page. A record
 * from anywhere else, such as the registry of section 11 once built, is as easy to script as "pin these nodes", so its nodes go through the same
 * admission: a day after this page first saw them, and only if each had on its chain a tip the work check verified (notePinCheck). Sightings are
 * kept per network under RECORD_PINS_SEEN_KEY, the newest 64, and never forgotten while listed, so moving between apps does not restart the day.
 */
export const RECORD_PINS_SEEN_KEY = network => 'kb.nodes.rec.seen.' + network;
export function recordPins(storage, rec, nowMs = Date.now()) {
  const list = nodeList(rec && rec.nodes), network = rec && rec.network;
  if (!list.length) return { ready: [], waiting: [] };
  const seen = readJson(storage, RECORD_PINS_SEEN_KEY(network), {});
  for (const u of list) seen[u] = sighting(seen[u], nowMs);
  const keep = Object.entries(seen).sort((x, y) => y[1].at - x[1].at).slice(0, 64);
  try { storage.setItem(RECORD_PINS_SEEN_KEY(network), JSON.stringify(Object.fromEntries(keep))); } catch { /* storage off: nothing counts either */ }
  return admitted(list, seen, nowMs, 'record');
}
/** Every pin still waiting for this app: the person's, and the record's unless it shipped in the page (for the bar and the loader's check). */
export const waitingPins = (storage, rec, nowMs = Date.now(), { shipped = false } = {}) =>
  [...ownPins(storage, rec.network, nowMs).waiting, ...(shipped ? [] : recordPins(storage, rec, nowMs).waiting)];
/** Records whether a pin had, on its chain, the chain tip the light client verified (`agreed`); once false, it stays false. `at`: when it was
 *  asked; `why`: for a "no", what it failed (shown in the pin panel). */
export function notePinCheck(storage, network, url, agreed, { at = Date.now(), why = null } = {}) {
  for (const key of [PINS_SEEN_KEY(network), RECORD_PINS_SEEN_KEY(network)]) {   // the person's pins, and a record's (RECORD NODES)
    const seen = readJson(storage, key, {});
    if (!seen[url] || seen[url].agreed === false) continue;
    seen[url].agreed = !!agreed; seen[url].checked = at;
    if (!agreed) seen[url].why = String(why || 'it did not have on its chain the chain tip this page verified').slice(0, 200);
    try { storage.setItem(key, JSON.stringify(seen)); } catch { /* storage off */ }
  }
}

/**
 * A PIN IS CHECKED AT EVERY LANE CHECK (twentieth review, 1 Dec 2026). A pin was asked once a page load, and a "yes" stood for good: a node that
 * agreed with the chain for a day and then served a branch of its own (an operator who turned, a server taken over) stayed in use. Now the loader
 * asks every pin still in the running, waiting or admitted, the person's and a record's, at every lane check (about every 10 s): does it have, as
 * a chain block, the light client's verified tip of the round before (at least one check old, so a node a few blocks behind is not caught out)?
 * `ask(url)` answers true (it has it), false (it does not: not found, or not a chain block) or null (no answer: says nothing). A pin that says
 * "no" PIN_STRIKES times in a row fails for good, with the reason kept for the pin panel; the loader then stops signing if it was one of the two
 * nodes in use (until a reload). `strikes`: url -> "no"s in a row, kept by the caller between rounds. Returns { agreed, failed } (urls).
 */
export const PIN_STRIKES = 3;
const utc = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
export async function recheckPins({ storage, rec, shipped = false, tip, ask, strikes = new Map(), now = Date.now() }) {
  const out = { agreed: [], failed: [] };
  if (!storage || !rec || !tip || typeof ask !== 'function') return out;
  const own = ownPins(storage, rec.network, now), recs = shipped ? { ready: [], waiting: [] } : recordPins(storage, rec, now);
  const live = [...own.ready, ...recs.ready, ...[...own.waiting, ...recs.waiting].filter(w => w.agreed !== false).map(w => w.url)];
  for (const url of [...new Set(live)]) {
    let v = null; try { v = await ask(url); } catch { v = null; }
    if (v === true) { strikes.delete(url); notePinCheck(storage, rec.network, url, true, { at: now }); out.agreed.push(url); }
    else if (v === false) {
      const n = (strikes.get(url) || 0) + 1; strikes.set(url, n);
      if (n >= PIN_STRIKES) {
        strikes.delete(url);
        notePinCheck(storage, rec.network, url, false, { at: now, why: 'at ' + utc(now) + ' it did not have, ' + PIN_STRIKES + ' checks in a row, the chain tip this page verified (' + String(tip).slice(0, 16) + '...) on its chain' });
        out.failed.push(url);
      }
    }
  }
  return out;
}
/**
 * For recheckPins' `ask` (through pinAnswer, below): true if `node` has block `tipHash` as a chain block, false if it answers that it has not, null
 * if it does not answer. PROOF, NOT A HEADER (twenty-first review, 1 Dec 2026): a header alone counted as "yes", so a node could agree by
 * returning any header it was asked about, without saying where the block stands; now only a block whose verboseData says isChainBlock === true
 * is a "yes" (an honest node always sends verboseData with getBlock). A header without that proof is a "no": the node answered, and did not
 * show the block on its chain.
 */
export async function pinVerdict(node, tipHash, ms = 6000) {
  let timer = null;
  const late = new Promise(r => { timer = setTimeout(() => r('late'), ms); });
  try {
    const got = await Promise.race([node.getBlock({ hash: tipHash, includeTransactions: false }).then(x => x, e => ({ err: e })), late]);
    if (got === 'late') return null;
    if (got && got.err) return /not found|cannot find|unknown|no such|does not exist|missing/i.test(String((got.err && got.err.message) || got.err)) ? false : null;
    return chainProof(got && got.block);
  } finally { clearTimeout(timer); }
}
const chainProof = b => !!(b && b.header && b.verboseData && b.verboseData.isChainBlock === true);
/** Do node addresses `a` and `b` name one node? (scheme, host and port, path without a trailing slash; case-insensitive host) */
export function sameNode(a, b) {
  const key = u => { try { const x = new URL(String(u).replace(/^ws/i, 'http')); return x.protocol + '//' + x.host.toLowerCase() + x.pathname.replace(/\/+$/, ''); } catch { return String(u); } };
  return !!a && !!b && key(a) === key(b);
}
/**
 * A PIN'S AGREEMENT IS NOT ITS OWN WORD (twenty-first review, 1 Dec 2026). A pin was asked whether it had the light client's verified tip; but
 * once two pins are the nodes in use, that tip came from them (rpcSource of the first node, or of the second), so a pin vouched for a tip it had
 * served itself: circular. Now a "yes" from pin `url` counts only if the tip was verified through a node OTHER than `url`: `tipFrom` (the node
 * the light client verified the tip through, lightclient.js status().tip.from) is not `url`, or another node in use (`others`: the first node
 * and the second, whether pinned or named by the resolver) also has the tip as a chain block. Otherwise the answer says nothing (null): the pin
 * keeps waiting, or, if admitted, is not struck either. A "no" counts as before (the tip is work-checked, so a pin without it is behind or on a
 * branch of its own). `verdict(url)`: pinVerdict for that node (the caller asks each node once a round). What this cannot do: tell two nodes of
 * one operator apart. Against a malicious operator who runs both pins, the day's wait (PIN_DELAY_MS) is the main guard; this check catches an
 * honest node that drifted onto another chain, and a single pin that serves a branch the other node in use does not have.
 */
export async function pinAnswer({ url, tipFrom = null, verdict, others = [] }) {
  let v = null; try { v = await verdict(url); } catch { v = null; }
  if (v !== true) return v;
  if (tipFrom && !sameNode(tipFrom, url)) return true;
  for (const o of others) {
    if (!o || sameNode(o, url)) continue;
    let w = null; try { w = await verdict(o); } catch { w = null; }
    if (w === true) return true;
  }
  return null;
}

/**
 * THE PIN PANEL (twentieth review). Pins were added by editing browser storage in the developer tools, and the page's own message said so: the
 * very script a phisher would hand out ("paste this into the console"). Now the page has a panel (the Nodes button on the bar) that adds and
 * removes pins by address and shows each one's state, and it warns never to paste anything into the console. A pin added there waits a day and
 * must agree with the verified chain like any other (ownPins): the panel is a place to type, not a way past the wait.
 * pinRows: one row per pin of the record's network, the person's and (unless shipped) the record's: { url, host, from, state: 'admitted' |
 * 'waiting' | 'failed', until, checked, agreed, why }.
 */
export function pinRows(storage, rec, nowMs = Date.now(), { shipped = false } = {}) {
  if (!storage || !rec) return [];
  const rows = [];
  const groups = [[PINS_SEEN_KEY(rec.network), ownPins(storage, rec.network, nowMs), 'you']];
  if (!shipped) groups.push([RECORD_PINS_SEEN_KEY(rec.network), recordPins(storage, rec, nowMs), 'record']);
  for (const [key, list, from] of groups) {
    const seen = readJson(storage, key, {}), at = u => (seen[u] ? seen[u] : {});
    for (const u of list.ready) rows.push({ url: u, host: hostOf(u), from, state: 'admitted', until: at(u).at + PIN_DELAY_MS, checked: at(u).checked || null, agreed: true, why: null });
    for (const w of list.waiting) rows.push({ url: w.url, host: w.host, from, state: w.agreed === false ? 'failed' : 'waiting', until: w.until, checked: at(w.url).checked || null, agreed: w.agreed,
      why: w.agreed === false ? (w.why || 'it did not have on its chain the chain tip this page verified') : null });
  }
  return rows;
}
/** What a pin's row says, with the day's countdown while it waits. */
export function pinStateText(row, nowMs = Date.now()) {
  if (row.state === 'failed') return 'failed: ' + row.why + '. Never used again; remove it and pin it again to start over';
  if (row.state === 'admitted') return 'admitted' + (row.checked ? ': agreed with the chain this page verified, last checked ' + utc(row.checked) : '') + '; asked again at every lane check';
  const left = Math.max(0, row.until - nowMs), h = Math.floor(left / 3600000), m = Math.floor((left % 3600000) / 60000), s = Math.floor((left % 60000) / 1000);
  return 'waiting: ' + (left > 0 ? 'usable from ' + utc(row.until) + ' (in ' + h + ' h ' + String(m).padStart(2, '0') + ' min ' + String(s).padStart(2, '0') + ' s)' : 'its day has passed')
    + (row.agreed === true ? ', and it agreed with the chain this page verified' : ', if it agrees with the chain this page verifies (asked at every lane check of an open app)');
}
/** Adds a pin for `network`: { ok: true } or { ok: false, why }. At most eight; only wss:// (or ws:// to this machine). Its day starts now. */
export function addPin(storage, network, url, nowMs = Date.now()) {
  const u = String(url || '').trim();
  if (!NODE_URL.test(u)) return { ok: false, why: 'a node address is wss://host[:port][/path] (or ws://localhost or ws://127.0.0.1 for a node on this machine)' };
  const list = readJson(storage, NODES_KEY(network), []), cur = Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
  if (cur.includes(u)) return { ok: false, why: 'already pinned' };
  if (cur.length >= 8) return { ok: false, why: 'at most eight pins' };
  try { storage.setItem(NODES_KEY(network), JSON.stringify([...cur, u])); } catch { return { ok: false, why: 'this browser keeps no storage for this page' }; }
  ownPins(storage, network, nowMs);
  return { ok: true };
}
/** Removes a pin, and so forgets its sighting: pinned again, it waits a day again. */
export function removePin(storage, network, url, nowMs = Date.now()) {
  const list = readJson(storage, NODES_KEY(network), []);
  try { storage.setItem(NODES_KEY(network), JSON.stringify((Array.isArray(list) ? list : []).filter(x => x !== url))); } catch { /* off */ }
  ownPins(storage, network, nowMs);
}
/**
 * EXPORT AND IMPORT (twentieth review). Pins live in this page's browser storage, which is per origin, and every version of the browser on Arweave
 * is an origin of its own (its sandbox subdomain): a new version starts with no pins, and with no saved difficulty basis or chain anchor (it starts
 * again from its build's header). The panel exports the person's pins as one short line to copy, `kaspa-pins <network> <address> ...`, and
 * imports such a line. An import carries addresses only, never sightings or "agreed": an export is text anyone can write, so imported pins wait a
 * day and must agree with the chain like pins typed in. Failed pins are not exported.
 */
export function exportPins(storage, network, nowMs = Date.now()) {
  const own = ownPins(storage, network, nowMs);
  return ['kaspa-pins', network, ...own.ready, ...own.waiting.filter(w => w.agreed !== false).map(w => w.url)].join(' ');
}
export function parsePins(text) {
  const parts = String(text || '').trim().split(/\s+/);
  if (parts[0] !== 'kaspa-pins' || !/^[a-z0-9-]{1,40}$/.test(parts[1] || '')) return { why: 'not an export of pins (it starts "kaspa-pins <network>")' };
  const urls = parts.slice(2);
  if (!urls.length) return { why: 'the export names no node' };
  const bad = urls.find(u => !NODE_URL.test(u));
  if (bad) return { why: 'not a node address: ' + bad.slice(0, 60) };
  return { network: parts[1], urls: [...new Set(urls)].slice(0, 8) };
}
export function importPins(storage, text, nowMs = Date.now()) {
  const p = parsePins(text);
  if (p.why) return { added: [], why: p.why };
  const added = [];
  for (const u of p.urls) if (addPin(storage, p.network, u, nowMs).ok) added.push(u);
  return { added, network: p.network };
}
/** Does `node` have block `tipHash` on its chain? (for notePinCheck; false when it does not answer) */
export async function pinAgrees(node, tipHash) {
  try { return chainProof((await node.getBlock({ hash: tipHash, includeTransactions: false })).block); } catch { return false; }
}
/** The bar's warning while pins wait (ownPins `waiting`), or ''. */
export function pinWarning(waiting, when = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC') {
  if (!waiting || !waiting.length) return '';
  const one = w => w.host + (w.agreed === false ? ' (it disagreed with the chain this page verified: never used)' : ' (from ' + when(w.until) + (w.agreed === true ? ', agreed with the chain' : ', if it agrees with the chain this page verifies') + ')');
  const mine = waiting.filter(w => w.from !== 'record'), recs = waiting.filter(w => w.from === 'record');
  return [mine.length && 'nodes you pinned, run by whoever runs ' + mine.map(one).join(', ') + ', are not used yet. Pinned nodes replace the public resolver: anyone telling you to pin nodes may be the attacker. Remove them (the Nodes button) if you did not choose them yourself',
    recs.length && 'nodes this app\'s record names, run by whoever runs ' + recs.map(one).join(', ') + ', are not used yet: the record did not come with this page, so its nodes wait as pins do'].filter(Boolean).join('. ');
}

/**
 * NOT INDEPENDENT (tenth review, 1 Dec 2026): where the two nodes came from, for the browser's bar. With fewer than two pinned (pinnedNodes), at least
 * the second node, and with none both, are named by Kaspa's one public resolver, so A2 (one of the two is honest) is not met in practice: whoever runs
 * the resolver can name both. The bar says so on every lane, rather than leave "checked against a second node" to read as independence.
 */
// RECORD'S NODES OR YOURS (twenty-fourth review): `own` is the person's admitted pins (valuePins). Two nodes the record names are not "both
// nodes pinned": they serve reading, and value waits for two of the person's own.
export function nodeSourceNote(pins, own = []) {
  const n = Array.isArray(pins) ? pins.length : 0;
  const mine = n ? pins.filter(u => Array.isArray(own) && own.some(o => sameNode(o, u))).length : 0;
  if (n >= 2 && mine >= 2) return 'both nodes are ones you pinned';
  if (n >= 2) return "nodes named by the app's record" + (mine ? ' and one you pinned' : '') + ', not chosen by you: used for reading; value needs two nodes you pinned';
  if (n === 1) return 'second node named by the public resolver: not independent of it';
  return 'both nodes named by one public resolver: not independent (pin your own nodes)';
}

/**
 * VALUE NEEDS NODES YOU CHOSE (nineteenth review, 1 Dec 2026). With no node pinned, both nodes come from Kaspa's one public resolver and A2 is not
 * met: whoever runs it can show a visitor it picks a false state for a few W of mining an hour (the paper's section 6.4). A transaction an app
 * marks as value-bearing (its record's `lane.value`, a list of kinds, or send(o, { value: true })) is the one a false state turns into a loss,
 * so it is refused there, saying to pin nodes; plain transactions still sign, with the bar's warning. Since the twentieth review it takes two
 * admitted pins (TWO PINS, below). A value-bearing transaction also waits for a fresh state.
 * VALUE BY DEFAULT (twenty-third review, 1 Dec 2026): until then a transaction nobody marked counted as plain, so an app that moves value but
 * forgot (or chose not) to say so signed on the resolver's nodes: the default failed open. Now every lane transaction counts as value-bearing
 * unless the record opts out: `lane.plain: true` (nothing this app's orders do carries value) or, until the twenty-fifth review, `lane.value`
 * as a list of the kinds that do (an empty list: none; see below). send(o, { value: true }) still marks one transaction of any app. The canvas record opts out (it grants nothing of
 * value); a record with no lane signs no lane transaction at all.
 * A LIST OF VALUE KINDS NO LONGER OPTS OUT THE REST (twenty-fifth review, 1 Dec 2026): with `lane.value: ["pay"]` every kind the list did not
 * name counted as plain, so a kind the app added later (a "transfer"), or one its author forgot, signed on the resolver's nodes: the list failed
 * open for every kind not on it. Now a kind is plain only when the record names it as plain: `lane.plain: true` (the whole app) or
 * `lane.plainKinds`, a list of the kinds that carry no value. Every other kind is value-bearing, listed in `lane.value` or not (a kind in both
 * lists is value-bearing); `lane.value` only says so explicitly, and an empty `lane.value` opts nothing out.
 */
export const isValueOrder = (rec, order, asked = false) => {
  if (asked === true) return true;
  const lane = rec && rec.lane;
  if (lane && lane.plain === true && !(Array.isArray(lane.value) && order && lane.value.includes(order.t))) return false;
  const kind = order && typeof order.t === 'string' ? order.t : null;
  if (lane && kind !== null && Array.isArray(lane.plainKinds) && lane.plainKinds.includes(kind) && !(Array.isArray(lane.value) && lane.value.includes(kind))) return false;
  return true;                                                         // not named plain: value-bearing (fails closed)
};
// TWO PINS (twentieth review, 1 Dec 2026): with one admitted pin the second node still came from the resolver (connectWitness), so the person's one
// node was checked against a node the resolver's operator may run: A2 rested on that one pin alone, and a pin is what an attacker scripts. Now a
// value-bearing transaction needs two admitted pins (both nodes chosen, none from the resolver). The message points to the pin panel, never to
// the developer tools (THE PIN PANEL, above).
// THE NODES IN USE, NOT THE PINS ADMITTED (twenty-first review, 1 Dec 2026): the count of admitted pins was read when the person signed, but the
// two nodes are connected once a tab (the first node, then the second: connectWitness, which takes the resolver's with fewer than two pins). A
// tab opened with one admitted pin had the resolver's node as its second; when another pin's day passed while it was open, two pins were
// admitted and value signed, still checked against the resolver's node. Now `nodes` ([first node's url, second node's url], the ones in use)
// must BOTH be admitted pins, and two different nodes. Pins admitted after the tab connected are not used until a reload, and the refusal says
// so. FAIL CLOSED (twenty-second review): without `nodes` as a list (a caller that does not say which nodes it uses) value is refused, never
// judged by the count alone.
export const VALUE_PINS = 2;
// what the refusal calls the transaction: since the twenty-third review an unmarked one counts too (isValueOrder VALUE BY DEFAULT)
const VALUE_WHY = 'this transaction counts as carrying value (the app marks it so, or its record does not say that its transactions carry none)';
// `pins`: the person's own admitted pins (valuePins), never a record's nodes (VALUE PINS). `record`: nodes a record names, only to say what a
// node in use is. DISTINCT: the two nodes in use must be on different hosts (one machine at two ports, or two paths of one server, is one).
const hostName = u => { try { return new URL(String(u).replace(/^ws/i, 'http')).hostname.toLowerCase(); } catch { return String(u); } };
export function valueRefusal({ value, pins, nodes, record = [] }) {
  const n = Array.isArray(pins) ? pins.length : 0;
  if (!value) return null;
  if (n >= VALUE_PINS && !Array.isArray(nodes)) return VALUE_WHY + ', and two nodes you pinned are admitted, but this page could not tell which nodes this tab uses, so nothing of value is signed. Reload this page. Transactions its record says carry no value still sign';
  if (n >= VALUE_PINS) {
    const [first, second] = nodes, pinned = u => !!u && pins.some(p => sameNode(p, u));
    const fromRecord = u => Array.isArray(record) && record.some(r => sameNode(r, u));
    if (pinned(first) && pinned(second) && !sameNode(first, second) && hostName(first) !== hostName(second)) return null;
    return VALUE_WHY + ', and two nodes you pinned are admitted, but ' + (first && second && pinned(first) && pinned(second) ? 'this tab uses ' : 'this tab connected before they were: it uses ')
      + [first, second].map(u => (u ? hostOf(u) + (pinned(u) ? ' (pinned by you)' : fromRecord(u) ? ' (named by the app\'s record, not pinned by you)' : ' (not pinned: named by Kaspa\'s public resolver)') : 'no second node')).join(' and ')
      + (first && second && sameNode(first, second) ? ', which are one node' : first && second && hostName(first) === hostName(second) ? ', which are on one host' : '') + '. Nothing of value is signed until you reload this page, which connects to your pinned nodes. Transactions its record says carry no value still sign';
  }
  return VALUE_WHY + ', and ' + (n ? 'only one of the two nodes is one you pinned (the other was named by the app\'s record or by Kaspa\'s one public resolver)' : 'neither node is one you pinned (an app\'s record or Kaspa\'s one public resolver named them; a record\'s nodes serve reading only)')
    + ': whoever runs a node you did not choose could show you a false state, so nothing of value is signed until two nodes you trust are pinned and admitted, run by different operators (this page can only check that they are different addresses, on different hosts; the Nodes button on the bar; '
    + 'a pin counts a day after you add it, once it agrees with the chain this page verified). Never paste anything into the browser\'s console to do it. Transactions its record says carry no value still sign';
}

/**
 * RE-ENTRY (nineteenth review, 1 Dec 2026). Under reader rules 4 and later an app's state rules see a sender only for a lane-intrinsic transaction:
 * its first input spends a coin in every reader's set of lane coins. A wallet's coin leaves that set when its stretch ends, when it is older than
 * the finality depth (5), or when a flood evicts it (6), and the next transaction then counts for nobody, silently. The page holds the same set,
 * so it can tell first: reentryNeed says why the wallet's coin `coin` ({ key: 'txid:index', amount }) is not in it, or null. `inSet(key)`: the
 * replay's hasCoin; `recent`: Map txid -> when this page sent that lane transaction (its change joins the set once mined, so a coin a page sent
 * in the last RECENT_MS counts as in: a coin minutes old is the newest, the last a cap evicts). The remedy (loader.js) is a re-entry: a lane
 * transaction with an empty payload, which every reader refuses as an order (so no app ever sees it) but whose change joins the set; the next
 * transaction spends that change. It needs a change of at least COIN_MIN_SOMPI and costs one fee (about 0.0017 KAS, the paper's section 7).
 */
export const RECENT_MS = 120000;
export function reentryNeed({ rules, coin, inSet, recent = null, now = Date.now(), minSompi = 10_000_000n }) {
  if (!rules || rules.senders !== 'intrinsic' || !coin || !coin.key || typeof inSet !== 'function') return null;
  if (inSet(coin.key)) return null;
  const sent = recent && recent.get(String(coin.key).split(':')[0].toLowerCase());
  if (sent !== undefined && now - sent < RECENT_MS) return null;
  let amount = 0n; try { amount = BigInt(coin.amount); } catch { /* unknown: too small */ }
  return { why: 'your wallet\'s coin is not in this lane\'s set of lane coins (it was never made in the lane, or it expired, or a flood evicted it), so your next transaction would count for nobody',
    canEnter: amount >= minSompi + 1_000_000n };
}

export const WITNESS_WAIT_MS = 15000;      // how long a lane waits for the second node before judging difficulty without it

/**
 * Is the first node's chain confirmed by a second node? Every `every` ms the first node's chain tip of the round before (ten seconds, about a hundred
 * blocks, deep) must be KNOWN to the second node: blocks of a branch mined in private never reach other nodes. `ok` once that held, until `misses`
 * rounds in a row fail. For what reads no lane (Kasia): a lane app's own check does the same and more (src/chain/lanefeed.js createLaneCheck, step 3).
 */
export function createCrossCheck({ rpc, witness, every = 10000, misses = 3 }) {
  const wit = () => (typeof witness === 'function' ? witness() : witness);
  const stats = { confirmed: 0, missed: 0, ok: false };
  let prev = null, bad = 0, timer = null;
  async function check() {
    const w = wit();
    if (!w) { stats.ok = false; bad = 0; }
    else if (prev) {
      let known = false; try { const b = (await w.getBlock({ hash: prev, includeTransactions: false })).block; known = !!(b && b.verboseData); } catch { /* never seen, or no answer */ }
      if (known) { stats.confirmed++; bad = 0; stats.ok = true; } else { stats.missed++; if (++bad >= misses) stats.ok = false; }
    }
    try { prev = (await rpc.getSink()).sink; } catch { /* no answer */ }
  }
  return { stats, check, get ok() { return !!wit() && stats.ok; }, start() { if (!timer) { check(); timer = setInterval(check, every); } }, stop() { clearInterval(timer); timer = null; } };
}

/**
 * Events in a stretch of history no node could prove (`states[i] === 'gone'`, lanefeed.js checkStretches) get p: 'unproven', whatever their sender's
 * proof: nothing ties such a stretch to the chain, so its source could have made it up whole. `stretches`: [{ firstTick }] (src/lane/replay.js).
 */
export function markUnproven(ev, stretches, states) {
  if (!states || !states.includes('gone')) return ev;
  const until = stretches.map((x, i) => (i + 1 < stretches.length ? stretches[i + 1].firstTick : Infinity));
  return ev.map(e => { const i = stretches.findIndex((x, j) => e.t >= x.firstTick && e.t < until[j]); return i >= 0 && states[i] === 'gone' ? { ...e, p: 'unproven' } : e; });
}

/** The bar's word on where the lane is read from: 'lane via feed' (or archive, node), or, before the lane is read at all, 'lane not read yet'. */
export const laneVia = s => (s && s.source ? 'lane via ' + s.source : 'lane not read yet');

/**
 * UNPROVEN HISTORY HOLDS SIGNING (thirteenth review, 1 Dec 2026). An app's state comes from its whole lane, and a stretch no node could prove
 * (lanefeed.js checkStretches 'gone') rests on its source alone: a feed can leave one out or make one up whole, its orders signed by its own keys,
 * lane-intrinsic (c: 1) within it. A clean check of the newest stretch does not cover that. So by default nothing is signed for an app while any
 * unproven stretch feeds its state, unless its record declares that it tolerates unproven history (`lane.unprovenHistory: "tolerate"`: an app whose
 * worst case is acting on a wrong picture, such as the canvas) or the person, warned, says to go on for this opening of the app (`confirmed`).
 * Returns why signing waits, or null.
 */
export const TOLERATES_UNPROVEN = rec => !!(rec && rec.lane && rec.lane.unprovenHistory === 'tolerate');
// EVERY STRETCH ACCOUNTED FOR (sixteenth review): a quiet spell between stretches that no node could read (lanefeed.js checkStretches `gaps`
// 'gone') holds signing the same way: a whole stretch could be missing there.
// HISTORY OLDER THAN NODES KEEP (lanefeed.js settleLink): orders whose senders rest on a mining header's work alone, because no node keeps the blocks
// that would tie it to the chain (`history.unlinked`), hold signing the same way.
export function historyHold(rec, history, confirmed = false) {
  const gaps = history && history.gapsUnproven > 0 ? history.gapsUnproven : 0, unlinked = history && history.unlinked > 0 ? history.unlinked : 0;
  if (!history || !(history.gone > 0 || gaps || unlinked) || TOLERATES_UNPROVEN(rec) || confirmed) return null;
  const parts = [];
  if (history.gone > 0) parts.push(history.gone + ' of the ' + history.stretches + ' stretches of this app\'s history are older than nodes keep, so nothing ties them to the chain');
  if (gaps) parts.push(gaps + ' quiet spell' + (gaps > 1 ? 's' : '') + ' between stretches could not be read from a node, so a whole stretch could be missing there');
  if (unlinked) parts.push(unlinked + ' order' + (unlinked > 1 ? 's' : '') + ' older than nodes keep name' + (unlinked > 1 ? '' : 's') + ' a sender proven by a mining header\'s work alone, with nothing tying that header to the chain');
  return parts.join('; and ') + ': whoever served them could have left orders out or made some up, and the state this app shows is built on them';
}

/**
 * LIGHT CLIENT HOLDS SIGNING (ninth review, 1 Dec 2026). While the light client (src/chain/lightclient.js) could verify the chain here (`required`: it has
 * on this page, or its anchor is recent enough that honest nodes keep its blocks) but is not verified now, nothing is signed: the app is still read and
 * shown, judged by the two-node reference, but a node that stays silent must not bring that weaker reference back for what the page signs. Returns why
 * signing waits, or null. (Before, an unavailable light client left the two-node reference to judge signing too.)
 */
export function chainHoldsSigning(lightClient) {
  if (!lightClient || lightClient.ready) return null;
  if (lightClient.state === 'refused') return "the light client refused the node's chain";
  if (!lightClient.required) return null;                              // never verified here, and an anchor older than nodes keep: section 6.4's reference
  // AWAY, RECOVERED WITHOUT A RESET (sixteenth review, 1 Dec 2026). Every anchor this page has (its saved one, the build's header) is older than nodes
  // keep, by this device's own clock: no node, honest or not, can serve the blocks to verify from, so the light client cannot verify here whoever
  // the nodes are. Until now such a device signed nothing until the person pressed Reset chain checks, which the 'away' evidence let take effect at
  // once (reference.js); the prompt protected nothing (the result is the same) and taught people to press what an attacker would ask them to. Now
  // the page goes on as a first visit with this build would: signing under the two-node reference (two nodes cross-checked, the floor, the wall
  // clock), and the bar says so. A newer build whose header is within reach verifies at once instead (its header is an anchor too). An anchor
  // within reach that the nodes do not let the client verify from still holds signing (EVER VERIFIED): that is the attack it stops.
  if (lightClient.outOfReach) return null;
  if (lightClient.state === 'starting') return 'the light client is still verifying the chain';
  return 'the light client cannot verify the chain right now (' + ((lightClient.status && lightClient.status().why) || 'no answer') + ')';
}
/** The bar's note while AWAY (above) applies: null, or why the chain is judged by the two nodes only. */
export function awayNote(lightClient) {
  if (!lightClient || lightClient.ready || !lightClient.required || !lightClient.outOfReach) return null;
  return 'this device last verified the chain more than a day ago, from a block nodes no longer keep, and this build\'s header is as old: the chain is judged by the two nodes and the build\'s floor, as on a first visit, until a newer build ships a newer header';
}

/**
 * A PIN IS CHECKED AGAINST THE WORK CHECK (sixteenth review). A waiting pin was admitted once it had, on its chain, a tip this page's LANE CHECK
 * proved; but that tip came from the nodes the resolver named, so a resolver operator who also ran the pin could vouch for it with its own branch.
 * Now the tip must be the light client's own verified tip: reached by the header-chain work check from an anchor (the build's header, or a
 * block this device verified from one). Returns that tip's hash, or null while there is none (the pin then keeps waiting).
 */
export function pinCheckTip(lightClient) {
  if (!lightClient || !lightClient.ready || typeof lightClient.status !== 'function') return null;
  const t = lightClient.status().tip;
  return t && t.hash ? String(t.hash) : null;
}

/** Feeds this opening of an app may read: not skipped for an hour after a failed check (`bad`: url -> until ms), nor dropped for the session (`session`). */
export function usableFeeds(feeds, { bad = {}, session = null, now = Date.now() } = {}) {
  return (feeds || []).filter(u => !(bad[u] > now) && !(session && session.has(u)));
}
/**
 * A CONFLICT IS NOT A LASTING VETO (sixteenth review). A conflict halt (feedConflict) keeps the feed, so one private header at the reference's work let a
 * feed halt the app on every reload. Now the halt shows its evidence (conflictEvidence) and offers to go on without that feed for the rest of the
 * session (the loader's `session` set): the person then reads the lane from the other feeds or the node, judged as before.
 */
export function conflictEvidence(c) {
  if (!c) return '';
  const hex = x => (x === null || x === undefined ? '?' : '0x' + BigInt(x).toString(16));
  return 'the feed\'s block ' + String(c.hash).slice(0, 16) + '... (DAA score ' + c.daa + ', blue score ' + c.blue + ', target ' + hex(c.target) + ', blue work ' + hex(c.blueWork)
    + '): ' + (c.nodes || []).map((v, i) => (i ? 'the second node: ' : 'the first node: ') + v).join(', ')
    + (c.nodeLane ? '; the nodes\' verified chain tip shows the lane ' + (c.nodeLane.active ? 'last moved at blue score ' + c.nodeLane.blue : 'quiet') + ' (at blue score ' + c.nodeLane.atBlue + ')' : '');
}

/**
 * THE WATCHDOG (sixteenth review, 1 Dec 2026). An app's rules can loop, crawl or run out of memory on one crafted order: the box then never answers,
 * and on a device where the box shares the page's thread the page freezes with it. The browser library reports how long each reset, batch and tick
 * took ('applied', client.js); the watchdog gives each batch max(APP_MIN_MS, APP_MS_PER_ORDER x its orders) and, past that, or when a batch that
 * did finish says it took longer, calls `onStuck(why)`: the browser halts the app with that reason and removes its frame (which stops a loop where
 * the frame runs in a process of its own). Armed only for a library that reports (`arm`, on its 'ready'): apps built before it (the canvas on Arweave)
 * are not watched. This is a stop, not a budget: time differs between devices, so it cannot decide state, and an order every device loops on stops
 * the app on every device (a per-order step budget would need a metered interpreter, which the browser does not have).
 */
export const APP_MS_PER_ORDER = 50, APP_MIN_MS = 10000;
export function createWatchdog({ onStuck = () => {}, timers = { set: (f, ms) => setTimeout(f, ms), clear: t => clearTimeout(t) } } = {}) {
  let armed = false, fired = false;
  const pending = [];                                                  // batches posted and not yet acknowledged, oldest first (the box answers in order)
  const limitOf = n => Math.max(APP_MIN_MS, n * APP_MS_PER_ORDER);
  const stuck = why => { if (fired) return; fired = true; for (const p of pending) timers.clear(p.timer); pending.length = 0; onStuck(why); };
  return {
    arm() { armed = true; },
    get armed() { return armed; },
    get pending() { return pending.length; },
    /** a reset, batch or tick of `n` orders was posted to the box */
    sent(n, what) {
      if (!armed || fired) return;
      const limit = limitOf(n), p = { n, what, limit };
      p.timer = timers.set(() => stuck('the app\'s rules have not finished ' + what + ' after ' + Math.round(limit / 1000) + ' s (a rule that loops or crawls, or an order built to make it)'), limit);
      pending.push(p);
    },
    /** the box's 'applied' answer for the oldest batch posted */
    applied(ms) {
      const p = pending.shift(); if (!p) return;
      timers.clear(p.timer);
      if (Number(ms) > p.limit) stuck('the app\'s rules took ' + Math.round(Number(ms) / 1000) + ' s on ' + p.what + ', more than the ' + Math.round(p.limit / 1000) + ' s this browser allows');
    },
    stop() { for (const p of pending) timers.clear(p.timer); pending.length = 0; },
  };
}
/**
 * THE SIGNING PREDICATE (seventeenth review, 1 Dec 2026). The one condition under which the page signs anything for a lane app, written once: every
 * signature (a dialog the person approves, a "don't ask again" grant, the signer window) waits until signingHold(app) is null. Before, the condition
 * was spread over the loader and the host, and it let the page sign on a first node's word for up to one check (lanefeed.js THE SECOND NODE
 * CONFIRMS THE BLOCK BEHIND THE STATE). `app`, a snapshot (hostLane's signState):
 *   halted        the lane failed a check, or the app's rules threw or stuck
 *   checked       a lane proof has agreed with the page at least once
 *   crossChecked  a second node is there and has confirmed the first node's chain at least once
 *   chainHold     why the light client (the paper's work check) holds signing, or null (chainHoldsSigning)
 *   historyHold   why unproven history holds signing, or null (historyHold: the record tolerates it, or the person confirmed)
 *   laneCheck     the lane check's stats: `covered` ({ tip, confirmed }), `stalled`, `clockHold`, `fresh` ({ at })
 *   viewHold      THE VIEW HOLD (below): the app is dimmed as possibly false, or null
 *   shownTip      the lane tip of the state the app was last sent
 *   fresh, now    the order asks for a fresh state (FRESHNESS), and this page's clock
 * Returns why nothing may be signed, or null. maySign(app) is signingHold(app) === null.
 */
export const NOT_COVERED = 'for 30 seconds no lane check confirmed the orders this app is showing, so nothing was signed; try again';
export const STALLED = 'the chain the nodes show has not moved for a minute, so nothing was signed; reload to read it through other nodes';
// (2 Dec 2026, the waiting dialog: ux.js signGate) the same predicate, in the same order, with a code naming which condition holds, so the page can
// tell a wait that passes by itself from one that does not. signingHold is its text: nothing about when signing is allowed changed.
export function signingHoldWhy(a) {
  const W = (code, text) => ({ code, text });
  if (!a || a.halted) return W('halted', 'this app\'s lane failed a check: nothing is signed for it until it is read again');
  if (!a.checked) return W('unchecked', 'this app\'s lane has not been checked against the chain yet: nothing is signed for it until it has');
  if (!a.crossChecked) return W('solo', 'no second node has confirmed the first node\'s chain yet: nothing is signed on one node\'s word');
  if (a.historyHold) return W('history', 'nothing is signed on history no node could prove: ' + a.historyHold);
  if (a.chainHold) return W('chain', 'nothing is signed while the chain is not verified: ' + a.chainHold + '. The app is still shown; try again in a minute, or reload to use other nodes');
  const lc = a.laneCheck || {};
  if (lc.stalled) return W('stalled', STALLED);
  if (lc.clockHold) return W('clock', 'nothing is signed while ' + lc.clockHold + '; check this device\'s clock, or reload to use other nodes');
  const c = lc.covered;
  if (!c || c.tip !== (a.shownTip === undefined ? null : a.shownTip)) return W('uncovered', NOT_COVERED);
  if (!c.confirmed) return W('unconfirmed', 'the second node has not yet confirmed, as a block of its chain, the block whose lane proof shows the state this app is showing, so nothing was signed; try again in a few seconds');
  if (a.viewHold) return W('view', 'nothing is signed while ' + a.viewHold.why + '; reload to read it through other nodes');
  const stale = a.fresh ? freshProblem(lc.fresh, a.now) : null;
  if (stale) return W('stale', 'this order asks for the newest state, and ' + stale + ', so nothing was signed; try again in a moment');
  return null;
}
export function signingHold(a) { const w = signingHoldWhy(a); return w ? w.text : null; }
/** FRESHNESS (lanefeed.js): why the lane check's `fresh` ({ at }) does not count now, or null. */
export function freshProblem(f, now = Date.now()) {
  if (!f) return 'the latest check did not find both nodes within ' + Number(FRESH_DAA) / 10 + ' s of each other with nothing newer in the lane';
  const age = Number(now === undefined ? Date.now() : now) - f.at;
  return age > FRESH_MS ? 'the latest fresh check is ' + Math.round(age / 1000) + ' s old' : null;
}
export const maySign = a => signingHold(a) === null;

/**
 * THE VIEW HOLD (twenty-second review, 1 Dec 2026). A chain that stopped moving, a tip dated far from this device's clock, and a work check that
 * cannot verify held SIGNING only: the app went on showing its last state as if current. So two nodes of one attacker could mine the few headers
 * a false lane needs once (even in advance), stop there, and show that frozen state for as long as the person looked, and one such branch served
 * every visitor they eclipsed; and on a device the work check should cover, they could make it "unavailable" and show the app under the two-node
 * reference alone. Now, past VIEW_GRACE_MS, the page stops showing the app's state as current: the app is dimmed behind a banner ("what is shown
 * may be false"), and its last state is kept only behind that banner. The view is held when
 *   frozen  the newest verified chain tip has not grown for VIEW_GRACE_MS (`movedAt`, lanefeed.js; measured on this page's clock, so a check that
 *           hangs counts too; before any tip is verified, from `startedAt`);
 *   clock   a tip has been held by the wall clock (lanefeed.js tipClockProblem) for VIEW_GRACE_MS in a row;
 *   chain   the work check is required here but has not verified (chainHoldsSigning) for VIEW_GRACE_MS in a row.
 * It lifts by itself when the condition ends (the tip moves on, the clock agrees, the work check verifies); nothing is signed meanwhile (signingHold).
 * What it leaves: within the grace the last state shows as current, so a frozen false lane is shown for at most a minute; keeping a false
 * branch moving past the checks costs its mining, every hour (the paper's section 6.4).
 */
export const VIEW_GRACE_MS = 60000;
export function createViewGuard({ grace = VIEW_GRACE_MS, startedAt = Date.now() } = {}) {
  const since = { clock: null, chain: null };
  const secs = ms => Math.round(ms / 1000);
  return {
    /** null, or { kinds: ['frozen' | 'clock' | 'chain', ...], why, since } (since: when the oldest of them began, on this page's clock) */
    judge({ now = Date.now(), movedAt = null, clockHold = null, chainHold = null } = {}) {
      const from = movedAt === null || movedAt === undefined ? Number(startedAt) : Number(movedAt);
      since.clock = clockHold ? (since.clock === null ? now : since.clock) : null;
      since.chain = chainHold ? (since.chain === null ? now : since.chain) : null;
      const kinds = [], why = [], starts = [];
      if (now - from > grace) { kinds.push('frozen'); why.push('the chain has not moved for ' + secs(now - from) + ' s'); starts.push(from); }
      if (since.clock !== null && now - since.clock > grace) { kinds.push('clock'); why.push('for ' + secs(now - since.clock) + ' s ' + clockHold); starts.push(since.clock); }
      if (since.chain !== null && now - since.chain > grace) { kinds.push('chain'); why.push('the chain cannot be checked for ' + secs(now - since.chain) + ' s (' + chainHold + ')'); starts.push(since.chain); }
      return kinds.length ? { kinds, why: why.join('; and '), since: Math.min(...starts) } : null;
    },
  };
}
/** The banner over a held app (THE VIEW HOLD): what the person reads instead of the app's state. */
export const viewHoldText = v => (v ? v.why.charAt(0).toUpperCase() + v.why.slice(1) + '. So what the app shows may be out of date or false: it is dimmed and nothing is signed until the chain is current again. Reloading reads it through other nodes.' : '');

/** What a record asks the library to do when a rule throws (client.js ON_THROW): 'skip' only if it says so, else 'halt'. */
export const onThrowOf = rec => (rec && rec.onThrow === 'skip' ? 'skip' : 'halt');

/**
 * Run an app's lane for its sandbox. `rec`: the app's record from the name registry ({ network, created, startHash, startDaa, lane: { subnetworkId,
 * start, feeds } }); `post(message)`: to the app's frame; `onStatus(s)`: for the browser's bar. Resolves to { stop, stats }.
 */
export const LIGHT_WAIT_MS = 45000;      // how long signing waits for the light client (src/chain/lightclient.js) to finish before going on without it (SHOWN FIRST)
export async function hostLane({ kaspa, rpc, rec, post, onStatus = () => {}, log = () => {}, show = ev => ev, witness = null, reference = null, onTips = () => {}, lightClient = null, onLockout = () => {}, appAcks = false, timers = undefined, onBind = () => {} }) {   // onBind({ applied, skipped }): where the box's answers go, from before the first reset   // appAcks: the app's library reports 'applied' (THE WATCHDOG)   // onLockout({ tip, floor }): tips both nodes know are more than EASY_FACTOR easier than the floor (reference.js lockoutEvidence 'basis')   // lightClient: src/chain/lightclient.js, started by the loader (null: review7's two-node reference alone)   // onTips(target): a tip both nodes know verified, giving this reference (the loader keeps it as the page's basis: reference.js nextBasis); show: what the app is shown (the blocklist's view); witness: a second node, or a function giving it once found; reference: the build's checked reference header (src/chain/reference.js)
  const sub = rec.lane.subnetworkId;
  // the reader rules the record pins (src/lane/readerrules.js): applied as that version has them, or the lane is not read at all
  const rr = readerRulesOf(rec);
  if (rr.refused) throw new Error(rr.refused);
  const feeds = (rec.lane.feeds || []).filter(u => typeof u === 'string' && /^https?:\/\/\S+$/.test(u));
  // The chain's difficulty, for judging the blocks said to have mined an order (txproof.js): a target more than EASY_FACTOR times easier than a
  // verified tip's is refused (a block anyone could mine). THE REFERENCE (src/chain/reference.js tipsReference), refreshed every minute: the easier
  // of the two nodes' verified tips that the OTHER node also knows, so neither a branch of one node's own (easy) nor one header it mined at an
  // inflated target (hard: the honest chain would look too easy and halt) counts. The page waits up to WITNESS_WAIT_MS for the second node before
  // taking one, and does not start the lane without one (an order from outside the lane could not be judged). The build's reference header
  // (`reference.floor`) bounds the reference ALWAYS: neither node alone nor both together (both come from one public list) can set one easier than
  // that (src/chain/reference.js says how generous).
  let refTarget = null;
  const floor = reference && reference.floor !== undefined ? reference.floor : null;
  const wit = () => (typeof witness === 'function' ? witness() : witness);
  const refreshTarget = async () => {
    const r = await tipsReference({ kaspa, rpc, witness: wit() || null, floor });
    // the light client's verified difficulty, once it has one (it checked the chain under Kaspa's rules from an anchor); otherwise THE REFERENCE
    if (lightClient && lightClient.ready && lightClient.target !== null) refTarget = lightClient.target; else if (r.reference !== null) refTarget = r.reference;
    if (r.cross) try { onTips(r.reference); } catch { /* storage: not this page's concern */ }   // the stored basis moves only on a tip both nodes know
    // LOCKED OUT BY THE FLOOR: tips both nodes know, more than EASY_FACTOR times easier than the floor, are refused, so every lane halts. Noted as
    // evidence a reset may cite (reference.js lockoutEvidence 'basis', which clears the basis only)
    const counted = [r.node, r.witness].filter(t => t !== null && t !== undefined);
    if (r.cross && floor !== null && counted.length) { const easiest = counted.reduce((a, b) => (b > a ? b : a)); if (easiest > floor * EASY_FACTOR) try { onLockout({ tip: easiest, floor }); } catch { /* as above */ } }
    // A VERIFIED CHAIN MAY LOWER THE BASIS (tenth review): the light client's target comes with a work proof from the anchor, so a fall in difficulty
    // it verified is the network's, not two nodes' word; the basis may follow it down at once (reference.js nextBasis `verified`), so an honest drop
    // of more than 64-fold, followed by the light client, no longer leaves the two-node reference refusing the honest chain once it is unavailable
    if (lightClient && lightClient.ready && lightClient.target !== null) try { onTips(lightClient.target, { verified: true }); } catch { /* as above */ }
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  onStatus({ phase: 'finding a second node' });
  for (let t = 0; t < WITNESS_WAIT_MS && (wit() === null || wit() === undefined); t += 500) await sleep(500);   // false: none was found
  // SHOWN FIRST, CHECKED ALONGSIDE (3 Dec 2026). The lane waited up to LIGHT_WAIT_MS for the light client before it was read, and the app saw
  // nothing until the first lane check had passed too (10 to 25 s on a returning device). Now the lane is read and the app shown while both run;
  // what they decide is unchanged, and still decides it:
  //   - a chain the light client REFUSES is a lying node: before the app is shown, no lane (thrown, as before); after, the app is halted;
  //   - SIGNING waits for the light client as the wait made it: while it is still starting, within LIGHT_WAIT_MS of the lane's start, signState's
  //     chainHold says so whether or not it is `required` (after that, chainHoldsSigning alone, as after the old wait). signingHold is unchanged;
  //   - what was read under the two-node reference before the light client verified is judged again once it has (reJudge, below): the easiest
  //     target any mined order's header was taken at must pass the verified difficulty too (else the app halts), the history is proven again
  //     against the verified chain, and a lane check runs at once;
  //   - THE VIEW HOLD runs from the moment the app is shown (a work check required here and not verified for VIEW_GRACE_MS dims it), and a check
  //     that fails halts it, as before.
  // The steps panel says the app is shown while the checks run (stats.shown; ux.js loadSteps).
  const laneT0 = Date.now();
  if (lightClient && lightClient.state === 'refused') throw new Error('the node\'s chain failed the light client: ' + lightClient.status().why + '. Reload to try other nodes');
  await refreshTarget();
  let judgedVerified = !!(lightClient && lightClient.ready && lightClient.target !== null);   // the lane is read under the light client's difficulty
  for (let i = 0; i < 20 && refTarget === null; i++) { await sleep(3000); await refreshTarget(); }
  if (refTarget === null) throw new Error("no node gave a tip that checks out, so the chain's difficulty is unknown: reload to try other nodes");
  const targetTimer = setInterval(refreshTarget, 60000);
  let easiestTaken = null;                                             // the easiest target a mined order's header was taken at (reJudge)
  const targetOk = t => { if (refTarget === null) return null; const ok = t <= refTarget * EASY_FACTOR; if (ok && t > 0n && (easiestTaken === null || t > easiestTaken)) easiestTaken = t; return ok; };
  // after the feeds, the lane archives the record lists, on Arweave or GitHub (src/chain/lanearchive.js): read as feeds, checked as feeds, for a history
  // older than the feeds and the nodes remember. Then the node.
  const archives = archivesOf(rec).map(a => (a.index
    ? createGithubArchiveReader({ kaspa, index: a.index, game: a.game, sub, trusted: a.trusted, kaspaVerify: kaspaVerifier(kaspa), targetOk, log })
    : createArchiveReader({ kaspa, gateway: a.gateway, game: a.game, app: a.app, sub, trusted: a.trusted, kaspaVerify: kaspaVerifier(kaspa), targetOk, log })));
  const sources = [...feeds, ...archives.map(r => ({ url: r.url, fetchImpl: r.fetchImpl }))];
  // an app whose record says `lane.senders: "work"` (one that grants nothing by sender; since the twentieth review not the canvas, whose published
  // rules start a cooldown by sender) takes senders proven by a mining header's work alone
  // where no parent path can be had (lanefeed.js parentPathProblem); every other app is not shown such an order from a feed
  const workSenders = rec.lane.senders === 'work';
  // HISTORY OLDER THAN NODES KEEP (lanefeed.js settleLink, createPruneJudge): a block older than every node keeps needs no parent path from a node, by
  // the light client's verified tip and both nodes' pruning points
  const olderThanKept = createPruneJudge({ nodes: () => [rpc, wit() || null], verifiedTipDaa: () => { try { const t = lightClient && lightClient.ready ? lightClient.status().tip : null; return t && t.daa !== undefined ? t.daa : null; } catch { return null; } } });
  const src = sources.length ? createLaneSource({ kaspa, node: rpc, feeds: sources, subnetworkId: sub, network: rec.network, start: { hash: rec.startHash, daa: rec.startDaa }, targetOk, workSenders, olderThanKept, log }) : rpc;
  const unlinkedNow = () => (src.stats && src.stats.feeds ? src.stats.feeds.reduce((n, f) => n + (f.unlinked || 0), 0) : 0);
  // where the lane is read from NOW: a feed, an archive, or the node (after every feed and archive failed or lied: createLaneSource falls back by itself)
  const source = () => (src === rpc || (src.stats && src.stats.using === 'node') ? 'node' : /^(arweave|archive):/.test(String((src.stats && src.stats.using) || '')) ? 'archive' : 'feed');
  const stats = { readerRules: { version: rr.version, pinned: rr.pinned, warn: rr.warn || null, old: rr.old || null }, onThrow: onThrowOf(rec), skipped: 0, source: source(), laneCheck: null, lie: null, tick: null, events: 0, feedDropped: 0 };
  // THE WATCHDOG (above): every reset, batch and tick posted to the box must be answered in time, once its library said it answers
  const wd = createWatchdog({ ...(timers ? { timers } : {}), onStuck: why => { stats.stuck = why; halt(why + '. It is stopped and its frame closed; a reload replays it (and stops at the same order on every device if the rules loop on it)', 'app'); } });
  if (appAcks) wd.arm();
  const skippedBy = n => { stats.skipped = Number(n) || 0; onStatus({ ...stats }); };
  onBind({ applied: ms => wd.applied(ms), skipped: skippedBy });
  const blame = who => (who === 'feed' && source() === 'node' ? 'node' : who);        // without a feed, the lane's data is the node's
  let lieSink = (why, who) => { if (!stats.lie) { stats.lie = why; stats.lieBy = blame(who); } };   // until the app's halt exists (below)
  // every block said to have mined an order from outside the lane must turn out to be published (lanefeed.js createMinedCheck)
  const mc = createMinedCheck({ node: rpc, witness, onLie: (why, who) => lieSink(why, who) });
  stats.mined = mc.stats;
  const idx = createLaneReplay({ rpc: src, startHash: rec.startHash, startDaa: rec.startDaa, lane: { subnetworkId: sub, start: rec.lane.start, kaspa }, network: rec.network, targetOk, readerRules: rr.version,
    // who: 'feed' when the replay knows the feed lied (it credited an order to a coin other than the lane's own): the app halts and a reload skips that feed
    onLie: (why, who = 'node') => lieSink(why, who), onMined: (h, daa, who) => mc.note(h, daa, who), log,
    // a reorganisation deeper than the replay remembers: the app halts with the reason, and a reload replays the lane from its start through the
    // feeds and the lane archives (a node no longer keeps a start older than its pruning point)
    onDeep: why => lieSink(why + '. Reload to replay it from the feeds and archives of the lane', 'node') });   // not the feed's fault: it is not skipped
  const startTick = idx.world.tick;
  onStatus({ ...stats, phase: 'replaying the lane' });
  await idx.catchUp(n => onStatus({ ...stats, source: source(), phase: 'replaying the lane: ' + n + ' blocks' }));
  stats.source = source(); stats.unlinked = unlinkedNow();
  // every 10 s the lane tip the indexer rebuilt must match a node's lane proof, checked against a header the browser verified, and the chain's tip
  // must not show lane activity the feed has not sent; and each stretch of the lane's history is proven at its last block (src/chain/lanefeed.js)
  // A failed check HALTS the app: it gets no more orders and is told why, and the loader signs nothing more for it (stats.lie). Reading again
  // (a reload) is the way on; the loader then skips the feed that failed.
  let sent = [], stopped = false, minedTimer = null, viewTimer = null, shown = null;   // shown: the lane entry the app's state reflects (what it was last sent)
  // Orders in a stretch of history no node could prove (older than nodes keep, before a quiet spell longer than the finality window: lanefeed.js
  // checkStretches 'gone') rest on their source alone, whatever their sender's proof: such a stretch could have been made up whole. They are still
  // replayed and shown, marked p: 'unproven' (for showing people: an app's state rules never read p, only the lane-intrinsic c, which this keeps:
  // protocol.js ruleSender).
  // (SHOWN FIRST: before the history has been checked at all, every order is shown marked unproven, which it is; the marks follow the check)
  const marked = ev => (stats.history ? markUnproven(ev, idx.stretches, stats.history.states) : ev.map(e => ({ ...e, p: 'unproven' })));
  const halt = (why, who = 'feed') => {
    if (stats.lie) return;
    stats.lie = why; stats.lieBy = blame(who); stopped = true; lc.stop(); clearInterval(minedTimer); clearInterval(viewTimer); stats.viewHold = null; wd.stop();
    post({ kb: KB, type: 'halt', why });
    if (stats.lieBy === 'feed') judgeFeed().then(() => onStatus({ ...stats })); else onStatus({ ...stats });
  };
  // THE FEED'S OWN EVIDENCE (lanefeed.js feedConflict): before a feed is blamed (and skipped by the loader), the blocks it sent with headers and a lane
  // proof of their own are weighed against the nodes' view. If they hold and the nodes' view cannot contain them, the app stays halted with BOTH shown
  // (lieBy 'conflict', stats.conflict) and the feed is not skipped: a reload reads it again. Meanwhile lieBy is 'judging' (the loader skips nothing).
  const judgeFeed = async () => {
    const ev = typeof src.evidence === 'function' ? src.evidence() : [];
    if (!ev.length || source() !== 'feed') return;
    stats.lieBy = 'judging';
    let v = null;
    try {
      const t = lc.stats.tip, tipDaa = lc.stats.tipDaa;
      v = await feedConflict(kaspa, { evidence: ev, laneOf: h => idx.laneOf(h), laneKey: laneKeyOf(kaspa, sub), reference: refTarget, nodes: [rpc, wit() || null],
        nodeLane: t && t.atBlue ? { active: !!t.active, blue: t.blue, tip: t.tip, atBlue: t.atBlue } : null,
        keptAfterDaa: tipDaa ? String(BigInt(tipDaa) - PRUNING_DEPTH_DAA + PRUNE_MARGIN_DAA) : null });
    } catch (e) { log('weighing the feed\'s evidence failed: ' + (e.message || e)); }
    if (v && v.conflict) {
      const c = v.conflict, t = lc.stats.tip;
      stats.lieBy = 'conflict'; stats.conflict = c; stats.conflictFeed = src.stats && src.stats.using ? src.stats.using : null; stats.conflictEvidence = conflictEvidence(c);
      stats.lie = 'CONFLICTING EVIDENCE. The feed (' + String(stats.source === 'feed' && src.stats ? src.stats.using : 'feed') + ') sent ' + c.why + ', with headers carrying at least the reference\'s work and a lane proof that matches its transactions; '
        + 'the nodes show chain tip ' + String(t && t.hash || '?').slice(0, 12) + (t && t.active ? ', the lane last moved at blue score ' + t.blue : '') + '. They cannot both be the chain. '
        + 'This page cannot tell which is (it was first told: ' + stats.lie + '). Evidence: ' + stats.conflictEvidence + '. Pin nodes you trust, ask the app\'s operator, or go on without this feed for this session (then the nodes\' view is the one read)';
      post({ kb: KB, type: 'halt', why: stats.lie });
    } else {
      stats.lieBy = 'feed';
      if (v && v.fails) stats.feedEvidence = v.fails;                   // its own evidence failed: blamed as before
    }
  };
  // THE WALL CLOCK (lanefeed.js tipClockProblem): every verified tip near this device's clock, at a DAA score that fits the time since the shipped header
  const clock = { now: () => Date.now(), ref: reference && reference.header ? { ts: Number(reference.header.timestamp), daa: String(reference.header.daaScore) } : null };
  const lc = createLaneCheck({ kaspa, rpc, laneKey: laneKeyOf(kaspa, sub), current: () => idx.laneAt(3), latest: () => idx.world.lane, tickOf: () => idx.world.tick, witness, floor, lightClient, clock,
    onLie: halt, onHistory: h => { const was = stats.history ? String(stats.history.states) : null; stats.history = h; if (stats.shown && was !== String(h.states)) sendAll(); onStatus({ ...stats }); } });   // (SHOWN FIRST: the marks follow the check)
  // the history is proven again whenever any stretch's last block changes (a new stretch, or a block added to the newest one), not only when their
  // number does: a feed adding orders to a quiet lane's last stretch must meet a proof at its own new block
  let provedKey = null;
  const proveHistory = () => { const key = idx.stretches.map(s => s.last.hash).join(','); if (key === provedKey) return null; provedKey = key; return lc.checkStretches(idx.stretches.slice()).catch(e => log('history check failed: ' + (e.message || e))); };
  const view = ev => stateView(show(marked(ev)), rr.rules);          // what the app is handed (reader rules 4: protocol.js stateView)
  const toApp = m => { if (stats.lie) return; post(m); wd.sent(m.events ? m.events.length : 0, m.type === 'tick' ? 'tick ' + m.tick : m.type === 'reset' ? 'a full list of ' + m.events.length + ' orders' : m.events.length + ' orders from number ' + m.from); };
  const sendAll = () => { if (stats.lie) return; const ev = view(idx.world.ev); sent = ev.slice(); shown = idx.world.lane; toApp({ kb: KB, type: 'reset', events: sent, startTick, tick: idx.world.tick, onThrow: stats.onThrow }); };
  // SHOWN FIRST (above): a chain refused while the lane was read is not shown at all, as before; a lie found while reading halts below, as before
  if (lightClient && lightClient.state === 'refused') throw new Error('the node\'s chain failed the light client: ' + lightClient.status().why + '. Reload to try other nodes');
  if (!stats.lie) { stats.shown = true; sendAll(); }
  // THE VIEW HOLD (above): judged every second on its own timer, so a feed or a node that never answers (a poll or a check that hangs) cannot stop
  // it. It runs from the moment the app is shown.
  const guard = createViewGuard();
  const judgeView = () => {
    if (stopped || stats.lie) return;
    const was = stats.viewHold, v = guard.judge({ now: Date.now(), movedAt: lc.stats.movedAt, clockHold: lc.stats.clockHold || null, chainHold: chainHoldsSigning(lightClient) });
    stats.viewHold = v;
    if (v || was) { stats.laneCheck = lc.stats; onStatus({ ...stats, phase: 'live' }); }   // every second while held (the banner counts), and once when it lifts
  };
  viewTimer = setInterval(judgeView, 1000);
  // THE LIGHT CLIENT WHILE THE APP IS SHOWN (SHOWN FIRST, above): a refusal halts the app; once it verifies, what was read before is judged again
  const chainRefused = () => { if (!stats.lie && lightClient && lightClient.state === 'refused') { stats.chainRefused = true; halt('the light client refused the node\'s chain: ' + lightClient.status().why, 'node'); } };
  const reJudge = () => {
    if (judgedVerified || stats.lie || !lightClient || !lightClient.ready || lightClient.target === null) return;
    judgedVerified = true;
    const t = lightClient.target;
    if (easiestTaken !== null && easiestTaken > t * EASY_FACTOR) { halt('this app\'s lane was read before the chain\'s proof of work was checked, and took an order mined at a target more than ' + EASY_FACTOR + ' times easier than the verified chain\'s. Reload to read it again', 'node'); return; }
    refreshTarget().catch(() => {});                                   // the verified difficulty judges from now on
    provedKey = null;                                                  // the history, proven again against the verified chain
    lc.check().catch(() => {}).then(() => { if (!stats.lie) proveHistory(); });
  };
  const watchChain = () => { chainRefused(); reJudge(); };
  // the first checks: the lane's history, stretch by stretch, and the chain's tip (the app is shown meanwhile, and the steps say it is being checked)
  onStatus({ ...stats, phase: 'checking the lane against the chain' });
  await lc.check();                                                  // the tip first: the history check judges blocks against the verified tip
  await proveHistory();
  await mc.check();
  lieSink = halt;
  if (stats.lie) { if (stats.lieBy === 'feed') await judgeFeed(); stopped = true; clearInterval(viewTimer); clearInterval(targetTimer); stats.viewHold = null; wd.stop(); post({ kb: KB, type: 'halt', why: stats.lie }); onStatus({ ...stats }); return { stats, resend() {}, stop() {}, get halted() { return true; } }; }
  watchChain();
  if (stats.lie) { clearInterval(targetTimer); return { stats, resend() {}, stop() {}, get halted() { return true; } }; }
  lc.start();
  minedTimer = setInterval(() => { mc.check().catch(e => log('mined-block check failed: ' + (e.message || e))); }, 10000);
  (async () => {
    while (!stopped) {
      try { await idx.poll(); } catch (e) { log('poll failed: ' + (e.message || e)); }
      if (stopped) break;
      proveHistory();                                                  // a new stretch began (the lane woke after a long quiet spell)
      const ev = view(idx.world.ev), d = diffEvents(sent, ev), tick = idx.world.tick;
      if (d.kind === 'reset') { sent = d.events; toApp({ kb: KB, type: 'reset', events: sent, startTick, tick, onThrow: stats.onThrow }); }
      else if (d.kind === 'append') { sent = sent.concat(d.events); toApp({ kb: KB, type: 'events', from: d.from, events: d.events, tick }); }
      else if (!wd.pending) toApp({ kb: KB, type: 'tick', tick });      // (a tick waits while the box is still busy: they would only queue up)
      shown = idx.world.lane;
      stats.tick = tick; stats.events = sent.length; stats.hidden = idx.world.ev.length - ev.length + ev.filter(e => e.h).length; stats.laneCheck = lc.stats;
      stats.source = source(); stats.feedDropped = src.stats ? src.stats.lies : 0; stats.unlinked = unlinkedNow();  // a feed caught lying on a transaction is dropped (lanefeed.js)
      if (lightClient) {                                               // the light client follows the chain; a rule broken later halts the app too
        const ls = lightClient.status();
        stats.chain = { state: ls.state, why: ls.why, anchorFrom: ls.anchorFrom, followed: ls.followed, retryInS: ls.nextCheckMs && ls.state !== 'verified' ? Math.round(ls.nextCheckMs / 1000) : null };
        watchChain();                                                  // a refusal halts the app; a verification judges again what was read before
      }
      onStatus({ ...stats, phase: 'live' });
      await new Promise(r => setTimeout(r, 400));
    }
  })();
  // Signing waits for a clean check that covers what the app was shown. A check that finds activity the chain does not show halts the app only after
  // three in a row (about 30 s: a block can be seconds from reaching a node), so an app could run on added orders that long. Nothing is signed for
  // it meanwhile: only when the latest check proved the very lane entry the app's state reflects (or proved the lane quiet), with no suspicion
  // pending (src/chain/lanefeed.js createLaneCheck stats.covered).
  // ... and while the light client could verify the chain but has not now, signing waits for it (chainHoldsSigning, above)
  // ... and while an unproven stretch feeds the app's state, unless its record tolerates that or the person said to go on (historyHold, above)
  let historyConfirmed = false;
  const histHold = () => { const u = unlinkedNow(); return historyHold(rec, u ? { ...(stats.history || { stretches: 0, gone: 0, gapsUnproven: 0 }), unlinked: u } : stats.history, historyConfirmed); };
  // ... and while the second node has not confirmed, in the latest check, the block whose proof shows the state shown (THE SIGNING PREDICATE, above)
  // FRESHNESS (lanefeed.js): for an order that asks for it, also a check within FRESH_MS with both nodes' tips close and nothing newer in the lane
  // (SHOWN FIRST: while the light client is still starting, within LIGHT_WAIT_MS of the lane's start, signing waits for it, as the lane did)
  const chainHoldNow = () => chainHoldsSigning(lightClient) || (lightClient && lightClient.state === 'starting' && Date.now() - laneT0 < LIGHT_WAIT_MS ? 'the light client is still verifying the chain' : null);
  const signState = (fresh = false) => ({ halted: !!stats.lie, checked: lc.stats.proofs > 0, crossChecked: !!wit() && lc.stats.witness.checked > 0,
    chainHold: chainHoldNow(), historyHold: histHold(), laneCheck: lc.stats, viewHold: stats.viewHold || null, shownTip: shown ? shown.tip : null, fresh, now: Date.now() });
  const signable = () => maySign(signState(false));
  const freshHold = () => freshProblem(lc.stats.fresh);
  const ready = fresh => maySign(signState(fresh));
  async function waitSignable(ms = 30000, { fresh = false } = {}) {
    const end = Date.now() + ms;
    if (chainHoldsSigning(lightClient) && typeof lightClient.retry === 'function') lightClient.retry();   // try now (through either node), not at the back-off's next step
    while (!stats.lie && !histHold() && !ready(fresh) && Date.now() < end) {   // (a history hold does not pass by waiting: the person decides)
      const r = lc.stats.rounds;
      lc.check().catch(() => {});                                      // one now (none if one is running), rather than waiting for the timer
      while (lc.stats.rounds === r && !stats.lie && Date.now() < end) await sleep(200);
      if (!ready(fresh)) await sleep(450);                             // the app may be one poll behind the check: let it catch up
    }
    return ready(fresh);
  }
  // THE APP'S RULES THREW (client.js 'diverged'): its state may now differ from other browsers'. Halted like a failed check: no more orders, nothing
  // signed. Blamed on the app, so no feed is skipped and no node is suspected.
  const diverged = why => halt('the app\'s own rules threw while applying its orders (' + String(why || '').slice(0, 160) + '): its state may now differ from other browsers\', so it is stopped. Reload to replay it', 'app');
  return { stats, resend: sendAll, waitSignable, diverged,
    /** RE-ENTRY: is the coin 'txid:index' in this reader's set of lane coins now? and the reader rules this lane is read under */
    coinIn: key => idx.hasCoin(key, lc.stats.tip && lc.stats.tip.atBlue ? lc.stats.tip.atBlue : null), readerRules: rr.rules,
    /** the box's 'applied' (client.js): for the watchdog */ applied: ms => wd.applied(ms),
    /** the box's 'skipped' (onThrow 'skip'): how many orders its rules threw on and skipped */ skipped: skippedBy, get freshHold() { return freshHold(); }, /** why nothing may be signed now (THE SIGNING PREDICATE), or null */ signHold: (fresh = false) => signingHold(signState(fresh)), /** the same, as { code, text } (ux.js signGate) */ signHoldWhy: (fresh = false) => signingHoldWhy(signState(fresh)), get historyHold() { return histHold(); }, confirmHistory() { historyConfirmed = true; }, get signable() { return signable(); }, get chainHold() { return chainHoldNow(); }, stop() { stopped = true; lc.stop(); wd.stop(); clearInterval(targetTimer); clearInterval(minedTimer); clearInterval(viewTimer); }, get halted() { return !!stats.lie; }, get checked() { return lc.stats.proofs > 0; },
    // cross-checked: a second node is there and has confirmed the first node's chain at least once (createLaneCheck step 3; three misses in a row halt)
    get crossChecked() { return !!wit() && lc.stats.witness.checked > 0 && !stats.lie; } };
}
