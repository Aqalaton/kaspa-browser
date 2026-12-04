// THE KASPA BROWSER (browser.html; README.md): a web page that opens server-free apps by name, in any ordinary browser.
//   1. the name -> the app's record (public/names.json today; a name registry on Kaspa later)
//   2. the app's code from any Arweave gateway, checked against the SHA-256 in its record (the gateway is not trusted)
//   3. run in a sandboxed frame: scripts only, an opaque origin (it cannot read this page, its storage or the key), and no network (a
//      Content-Security-Policy this page puts in front of the app's own HTML)
//   4. the runtime: this page reads the app's lane (feed + lane proofs), and streams the verified orders to the app (src/browser/host.js)
//   5. the wallet: an app asks to send an order, and the person is shown the order itself (never text the app wrote) before it is signed, into
//      the app's own lane only. The key is in a signer window on a site of its own, or in a wallet extension (docs/signer.md: this page builds the
//      transaction and gets back only signatures), or, where neither is there or the person chooses it, in this page.
import { loadKaspa } from '../chain/sdk.js';
import { createSender, FEE_MAX } from '../chain/sender.js';
import { showLogin, sandboxAddress, oldSharedVault } from './login.js';
import { connectNode, connectWitness, hostLane, createCrossCheck, pinnedNodes, valuePins, nodeSourceNote, pinWarning, pinCheckTip, usableFeeds, awayNote, NOT_COVERED, waitingPins, isValueOrder, valueRefusal, reentryNeed,
  recheckPins, pinVerdict, pinAnswer, sameNode, forgetNode, pinRows, pinStateText, addPin, removePin, exportPins, importPins, laneVia, viewHoldText } from './host.js';
import { KB, orderRefusal, secretInOrder, pageMarkup, pageWriter, crossCheckRefusal, visible } from './protocol.js';
import { loadReference, nextBasis, saveBasis, lockoutEvidence, resetForEvidence, scheduleReset, cancelReset, resetState, applyDueReset, noteLockout, RESET_COOLDOWN_MS } from '../chain/reference.js';
import { createLightClient, rpcSource, loadAnchor } from '../chain/lightclient.js';
import { sealApp, fetchApp, parseAddress, otherRegistry, NAME_END } from './fetch.js';
import { parseBlocklist, nameBlock, hashBlock, appEvents, reportUrl } from './blocklist.js';
import { hostKasia, kasiaRefusal, kasiaPayload, HANDSHAKE_SOMPI } from './kasia-host.js';
import { grantAllow, grantBytes, grantCovers, grantText, newTotal, unseenRefusal, unseenTake, unseenSettle, GRANT_FEE_SOMPI, UNSEEN_FEE_SOMPI } from './grant.js';
import { processWarning, signerWindowWarning, kasiaWarning, unseenAllowed } from './engine.js';
import { readerRulesOf } from '../lane/readerrules.js';
import { signWith } from './outside.js';
import { armButtons } from './arm.js';
import { openSigMemo } from './sigmemo.js';
import { setSigMemo } from '../chain/sigcheck.js';
import { signerWindow } from './popsigner.js';
import { findExtensions, extensionWallet, offeredExtensions, KASTLE_DEV_KEY } from './extsigner.js';
import { refuseFramed, refuseOpened } from './frameguard.js';
import { loadSteps, createStepClock, stepsDone, plainNotes, signGate, waitFor, timeoutAdvice, refusalAdvice, stopText, fmtSecs, HOLD_WAIT_MS, HOLD_QUIET_MS } from './ux.js';

// NOT IN ANOTHER PAGE'S FRAME (frameguard.js, twentieth review): framed, the page shows only a link that opens it directly, and nothing else runs
if (typeof window !== 'undefined' && refuseFramed(window, document)) throw new Error('framed by another page: the Kaspa Browser runs only in a tab of its own');
// NOT OPENED BY ANOTHER PAGE (frameguard.js, twenty-third review): a window another page opened can be sent to a lookalike by its opener at any
// moment, after the person logged in; there the page nulls the opener and runs nothing, saying to open it from a typed or bookmarked address
if (typeof window !== 'undefined' && refuseOpened(window, document)) throw new Error('opened by another page: the Kaspa Browser runs only in a window nothing else opened');

// A copy opened from a gateway by path (<gateway>/<id>/..., as arweave.net serves it) shares its web origin with everything on Arweave, any page of
// which could open or frame this tab and read what is typed into it. So before anything else it moves to its id's own sandbox subdomain at the same
// gateway, as turbo-gateway.com and ar.io do by themselves (login.js sandboxAddress).
// Here, and only here, the page runs on the gateway's shared origin, where versions before 1299f63 saved the wallet: if one did, it says the key
// is exposed and offers to remove the copy (login.js A WALLET AN OLD VERSION LEFT ON A SHARED ORIGIN), then moves.
{ const to = typeof location !== 'undefined' ? sandboxAddress(location) : null; if (to) { oldSharedVault({ ask: m => window.confirm(m), host: location.host }); location.replace(to); throw new Error('moving to this version\'s own subdomain: ' + to); } }
const $ = id => document.getElementById(id);
const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Trusted Types, where the browser has them (index.html's policy requires them for every HTML sink): the page writes markup in two places only, both
// built from escaped text (esc), and the app's sealed HTML into its frame. Markup that slipped past escaping and would make a frame, a script, a
// handler or a link to script is refused rather than written: a srcdoc frame it made would be of this page's origin and could run script, because
// the page's script policy must allow inline scripts (every app's frame inherits it). Without Trusted Types the same filter runs, called directly.
// Only markup is judged (inside a tag), never text, so an escaped node message that happens to read "on=" or "javascript:" passes; markup that is
// refused is shown as escaped text instead, so the bar never breaks.
const TT = typeof trustedTypes !== 'undefined' ? trustedTypes : null;
let sealedNow = null;                                                // the one app HTML the app policy lets into a frame
const pageHtml = TT ? TT.createPolicy('kb-page', { createHTML: pageMarkup }) : null;
const appHtml = TT ? TT.createPolicy('kb-app', { createHTML: s => { if (s !== sealedNow) throw new Error('refused: not the sealed app'); return s; } }) : null;
const asHtml = pageWriter(pageHtml);                                // pageMarkup in every engine (protocol.js THE SAME FILTER IN EVERY ENGINE)
const S = { phase: 'starting', node: null, verify: null, lane: null, me: null, nodesFrom: null };
// RESET CHAIN CHECKS (reference.js A RESET IS WHAT AN ATTACKER WANTS): offered on the home page and whenever a lane stops, so a page locked out is not
// undone by clearing the site's storage (and the wallet with it). It resets at once only on evidence the page can check (an anchor too old to
// verify from; tips both nodes know far easier than the floor), and then only what that evidence implicates; without evidence it is scheduled
// for RESET_COOLDOWN_MS later and can be cancelled meanwhile. The dialog says that a reset is what an attacker would want.
const RESET_BTN = '<button data-act="reset-chain" title="forget what this page saved to judge the chain; your wallet stays">Reset chain checks</button>';
const RESET_WARN = 'Resetting is what two nodes of one attacker would want you to do: it makes this page judge the chain by weaker checks (the floor of its built-in header, and the work check only while that header is under a day old), and an attacker who controls the nodes can stop a lane for free to make you reach for this button. ';
const localStore = () => { try { return window.localStorage; } catch { return null; } };
const netNow = () => (current && names[current] && names[current].network) || 'testnet-10';
const when = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
async function resetClicked() {
  const st = localStore(); if (!st) return;
  const ev = lockoutEvidence(st, netNow());
  if (ev.length) {
    const what = [ev.some(e => e.kind === 'away') ? 'the chain anchor this device saved' : null, ev.some(e => e.kind === 'basis') ? 'the difficulty basis' : null].filter(Boolean).join(' and ');
    const yes = await askWarning({ title: 'Reset chain checks?', text: RESET_WARN + 'This page found a reason it cannot get past without one: ' + ev.map(e => e.text).join('; and ') + '.',
      note: 'Only ' + what + ' (and the feeds it skips) are forgotten. Afterwards nothing is signed until a fresh check passes. Your wallet, pinned nodes and apps\' data stay.', ok: 'Reset' });
    if (!yes) return;
    console.info('reset chain checks (' + ev.map(e => e.kind).join(', ') + '): removed ' + (resetForEvidence(st, ev).join(', ') || 'nothing'));
    location.reload(); return;
  }
  const yes = await askWarning({ title: 'Schedule a reset of chain checks?', text: RESET_WARN + 'This page found no sign that it is locked out: its chain anchor is recent enough to verify from, and the nodes showed no chain far easier than its floor. A lane that stopped was stopped by a failed check, which a reload with other nodes may pass.',
    note: 'If you still want it, the reset takes effect ' + (RESET_COOLDOWN_MS / 3600000) + ' hours from now (' + when(Date.now() + RESET_COOLDOWN_MS) + '), at your first visit after that; you can cancel it until then. Your wallet, pinned nodes and apps\' data stay.', ok: 'Schedule the reset' });
  if (!yes) return;
  scheduleReset(st); location.reload();
}
document.addEventListener('click', e => {
  const b = e.target && e.target.closest ? e.target.closest('[data-act="reset-chain"], [data-act="reset-cancel"], [data-act="drop-feed"]') : null;
  if (!b) return;
  if (b.getAttribute('data-act') === 'drop-feed') { dropFeedClicked(); return; }
  if (b.getAttribute('data-act') === 'reset-cancel') { const st = localStore(); if (st) cancelReset(st); location.reload(); return; }
  resetClicked();
});
// a scheduled reset whose cooldown has passed is done now, before anything reads the chain; the bar says what was reset, when, and why
{ const st = localStore(); if (st) { const gone = applyDueReset(st); if (gone) console.info('scheduled reset of chain checks done: removed ' + (gone.join(', ') || 'nothing')); } }
const resetNote = () => {
  const st = localStore(), r = st ? resetState(st) : null;
  if (!r) return '';
  if (Number.isFinite(r.after)) return ' &middot; <span class="bad">a reset of chain checks is scheduled for ' + esc(when(r.after)) + '</span> <button data-act="reset-cancel">Cancel it</button>';
  if (Date.now() - r.done < 7 * 24 * 3600000) return ' &middot; <span class="dim">chain checks were reset ' + esc(when(r.done)) + ' (' + esc((r.why || []).join(', ') || 'by hand') + ')</span>';
  return '';
};
function bar() {
  const parts = [S.phase];
  if (S.verify) parts.push(S.verify);
  if (S.lane) parts.push(S.lane);
  if (S.node) parts.push('node ' + S.node + (S.witness ? ', checked against ' + S.witness : S.witness === false ? ', <span class="bad">no second node found: not cross-checked, so nothing is signed</span>' : ', <span class="dim">looking for a second node: not yet cross-checked, nothing is signed until it is</span>')
    + (S.nodesFrom ? ' (<span class="dim">' + esc(S.nodesFrom) + '</span>)' : ''));   // host.js nodeSourceNote: A2 is not met while the resolver names both
  if (S.pins) parts.push('<span class="bad">' + esc(S.pins) + '</span>');
  $('status').innerHTML = asHtml(parts.join(' &middot; ') + resetNote());
  // THE DETAILS LINE (ux.js): with an app open, the steps panel is what the person reads, and this line is folded under Details; on the home page
  // it shows only when it says something (an error, a scheduled reset)
  $('status').hidden = P.app ? !detailsOpen : (S.phase === 'home' && !resetNote());
  $('wallet').textContent = S.me ? S.me.slice(0, 12) + '...' + S.me.slice(-5) + (outside ? ' (' + (outside.kind === 'window' ? 'signer' : outside.label) + ')' : '') : 'Log in';
  const rec = current && names[current];
  $('report').href = reportUrl(rec ? { name: current, sha256: rec.sha256, arweave: rec.arweave } : {});
  renderProgress();
}
// ---- THE STEPS PANEL (ux.js, 2 Dec 2026): where loading stands, in plain words, read from the state above; nothing here is checked or decided
const P = { app: null, since: 0, code: {}, phase: null, events: null, checked: false, shown: false, stopped: null, appReady: false, status: null, clock: null };
let hostFailed = null;                 // { frame, why }: the lane host of that frame could not start (ux.js signGate 'hostfail')
let stepsOpen = null, detailsOpen = false, autoFold = null, notesKey = '';   // stepsOpen null: open while loading, folded once ready
function resetProgress(name) {
  Object.assign(P, { app: name, since: Date.now(), readyAt: 0, code: {}, phase: null, events: null, checked: false, shown: false, stopped: null, appReady: false, status: null, clock: name ? createStepClock(Date.now()) : null });
  hostFailed = null; stepsOpen = null; notesKey = ''; clearTimeout(autoFold); autoFold = null;
}
function progress() {
  const rec = current && names[current], lane = !!(rec && rec.lane);
  let chain = null; try { if (lane && lightClient) { const st = lightClient.status(); chain = { state: st.state, why: st.why }; } } catch { /* none yet */ }
  let hold = null; try { if (P.phase === 'live') { const w = host ? host.signHoldWhy(false) : { code: 'unchecked' }; hold = w ? w.code : null; } } catch { /* none */ }
  return { lane, code: P.code, first: S.node, witness: S.witness, chain, away: lane ? awayNote(lightClient) : null, phase: P.phase, events: P.events, checked: P.checked, shown: P.shown,
    crossChecked: !!(host && host.crossChecked), hold, stopped: P.stopped, appReady: P.appReady };
}
const ICON = { done: '\u2713', failed: '\u2715', warn: '!', view: '\u25D0', pending: '\u00B7' };
function drawSteps(box, steps) {
  box.replaceChildren(...steps.map(s => {
    const li = document.createElement('li'); li.className = 'st-' + s.state;
    const ic = document.createElement('span'); ic.className = 'ic';
    if (s.state === 'active') { const sp = document.createElement('i'); sp.className = 'spin'; ic.append(sp); } else ic.textContent = ICON[s.state] || '';
    const t = document.createElement('span'); t.textContent = s.label + (s.state === 'active' ? '\u2026' : '');
    if (s.note) { const n = document.createElement('span'); n.className = 'dim'; n.textContent = ' (' + s.note + ')'; t.append(n); }
    const tm = document.createElement('span'); tm.className = 'dim tm'; tm.textContent = s.ms !== null && s.ms !== undefined ? fmtSecs(s.ms) : '';
    li.append(ic, t, tm); return li;
  }));
}
function renderProgress() {
  const box = $('prog');
  if (!box) return;
  if (!P.app || !P.clock) { box.hidden = true; return; }
  box.hidden = false;
  const steps = P.clock.stamp(loadSteps(progress()), Date.now());
  const last = steps[steps.length - 1], failed = steps.find(s => s.state === 'failed');
  // settled: ready, stopped, or viewable with nothing still under way (a second node about to confirm is still loading)
  const settled = !!failed || last.state === 'done' || (last.state === 'view' && !steps.some(s => s.state === 'active'));
  // (SHOWN FIRST, host.js: while the app is shown and still checked, the last row, "Showing, still checking", leads)
  const active = steps.filter(s => s.state === 'active'), lead = failed ? (steps.find(s => s.state === 'failed' && s.id !== 'ready') || failed) : settled || (last.state === 'view' && P.shown) ? last : active[active.length - 1] || last;
  // fold the steps a moment after the app is ready (the person can open them again); keep them open on a failure
  if (settled && !failed && stepsOpen === null && !autoFold) autoFold = setTimeout(() => { if (stepsOpen === null) { stepsOpen = false; renderProgress(); } }, 2500);
  const open = stepsOpen === null ? true : stepsOpen;
  const icon = $('p-icon'); icon.className = 'ic st-' + lead.state;
  if (lead.state === 'active') { if (!icon.querySelector('.spin')) { const sp = document.createElement('i'); sp.className = 'spin'; icon.replaceChildren(sp); } } else icon.textContent = ICON[lead.state] || '';
  const total = steps.length, done = stepsDone(steps);
  $('p-sum').textContent = (settled && !failed ? '' : P.app + NAME_END + ': ') + lead.label + (lead.state === 'active' ? '\u2026' : lead.state === 'failed' && lead.note ? ': ' + lead.note : '');
  if (settled && !failed && !P.readyAt) P.readyAt = Date.now();
  $('p-meta').textContent = settled ? (!failed && P.readyAt ? 'loaded in ' + fmtSecs(P.readyAt - P.since) : '') : 'step ' + Math.min(done + 1, total) + ' of ' + total + (lead.ms !== null && lead.ms !== undefined ? ' \u00B7 ' + fmtSecs(lead.ms) : '');
  $('p-fill').style.width = Math.round(100 * done / total) + '%';
  $('p-bar').hidden = settled;
  $('p-list').hidden = !open; $('p-steps').setAttribute('aria-expanded', String(open)); $('p-steps').textContent = open ? 'Hide steps' : 'Steps';
  $('p-det').setAttribute('aria-expanded', String(detailsOpen)); $('p-det').textContent = detailsOpen ? 'Hide details' : 'Details';
  if (open) drawSteps($('p-list'), steps);
  renderNotes();
}
// the warnings that matter, one plain line each, with "What does this mean?" (rebuilt only when they change, so a click is never lost)
function renderNotes() {
  const rec = current && names[current], s = P.status || {}, h = s.history, st = localStore(), r = st ? resetState(st) : null;
  const notes = !rec || !rec.lane ? [] : plainNotes({ nodesFrom: S.nodesFrom, readerRules: s.readerRules, pinsText: pinsWaitText, pinBroke,
    away: awayNote(lightClient), unproven: !!((h && (h.gone || h.gapsUnproven)) || s.unlinked), tolerated: rec.lane.unprovenHistory === 'tolerate', resetAt: r && Number.isFinite(r.after) ? when(r.after) : null });
  const key = JSON.stringify(notes.map(n => [n.id, n.text]));
  if (key === notesKey) return;
  notesKey = key;
  $('p-notes').replaceChildren(...notes.map(n => {
    const d = document.createElement('div'); d.className = 'note';
    const t = document.createElement('span'); t.textContent = n.text;
    const q = document.createElement('button'); q.className = 'link'; q.textContent = 'What does this mean?'; q.onclick = () => showHelp(n.help);
    d.append(t, ' ', q);
    if (n.act) { const a = document.createElement('button'); a.className = 'link'; a.textContent = n.act === 'nodes' ? 'Pin nodes' : 'Reload'; a.onclick = () => { if (n.act === 'nodes') showNodes(); else location.reload(); }; d.append(a); }
    return d;
  }));
}
function showHelp({ title, body, more }) {
  const d = $('help');
  $('hp-title').textContent = title; $('hp-body').textContent = body; $('hp-more').href = more;
  $('hp-close').onclick = () => d.close();
  if (!d.open) d.showModal();
}

let names = {}, blocklist = null, kaspa = null, rpc = null, witness = null, witnessAsked = false, frame = null, host = null, current = null, sender = null, kasiaHost = null;
let lightClient = null;               // the header light client (src/chain/lightclient.js): verifies the node's chain from an anchor, for lane apps
let reference = null, kasiaXc = null;  // the build's checked reference header (src/chain/reference.js); Kasia's cross-check of the node (host.js)
/**
 * A second, independent node, found in the background (once; `again` after none was found). `witness`: null while it is being looked for, false when
 * none was. Until one confirms the first node's chain, nothing is signed (protocol.js crossCheckRefusal).
 */
// `witnessFrom`: the second node of the first node's own race (host.js connectNode `spare`), or null: then (and when looking again) a race of its own
let witnessFrom = null;
function findWitness(network, again = false, pins = null) {
  if (witnessAsked && !(again && witness === false)) return;
  witnessAsked = true; witness = null; S.witness = undefined; bar();
  const own = () => connectWitness(kaspa, network, rpc.url, pins, { storage: localStore() }), from = again ? null : witnessFrom;
  witnessFrom = null;
  (from ? from.then(w => w || own()) : own()).then(w => { witness = w || false; S.witness = w ? new URL(w.url).host : false; bar(); }).catch(() => { witness = false; S.witness = false; bar(); });
}
// A node that lied (a lane check blamed the nodes, the light client refused their chain) is not tried first next time (host.js REMEMBERED NODES)
const forgetNodesInUse = network => { const st = localStore(); for (const u of nodesInUse()) if (u) forgetNode(st, network, u); };
/**
 * SOONER (2 Dec 2026). The SDK, the first node, the second node, the build's reference header and the light client were started only when the app's
 * frame said 'ready', after its code had come from Arweave: one wait after the other. They depend on the network alone, not on the app's code, so
 * open() starts them while the code is fetched, and 'ready' awaits them (each once a page, as before). Nothing they do is judged differently.
 */
let chainPrep = null;
function prepChain(rec) {
  if (chainPrep) return chainPrep;
  return (chainPrep = (async () => {
    if (!kaspa) kaspa = await loadKaspa();
    const store = localStore();
    if (!rpc) {
      const pins = pinsOf(rec), both = !(pins && pins.length === 1);  // one pin: the second node comes from the resolver (connectWitness)
      let spare = null; const spareP = both ? new Promise(r => { spare = r; }) : null;
      rpc = await connectNode(kaspa, rec.network, { urls: pins, storage: store, ...(both ? { spare, attempts: 16 } : {}) });
      S.node = new URL(rpc.url).host; witnessFrom = spareP; bar();
    }
    // a second, independent node for the lane check, found in the background; the lane waits up to WITNESS_WAIT_MS for it (host.js). `witness`:
    // null while it is being found, false if none was
    findWitness(rec.network, false, pinsOf(rec));
    // the build's reference header (checked: its hash and proof of work), a floor on the difficulty one node alone can claim. Without it, no lane.
    // The newest basis this page has verified (weak subjectivity, reference.js) is kept per network in browser storage and used once it is newer
    // than the shipped header, so the 60-day limit runs from the person's last visit, not from the build.
    if (!reference) reference = await loadReference(kaspa, rec.network, { storage: store });
    // the light client: from the chain block this page verified on its last visit, or the build\'s reference header, to the node\'s tip, under Kaspa\'s
    // consensus rules (src/chain/lightclient.js, docs/light-client.md). It runs in the background, beside the lane's reading and display; signing
    // waits for it (host.js SHOWN FIRST, LIGHT_WAIT_MS). Its starting point is the NEWER of the two anchors below (lightclient.js THE NEWER ANCHOR).
    if (!lightClient) {
      const saved = store ? loadAnchor(store, rec.network) : null;
      // live following of every chain block costs about 60-110 MB an hour: only when the person turned it on (browser storage kb.lc.follow = 1);
      // otherwise the light client re-verifies from its newest verified block every 10 minutes (about 12 MB an hour)
      const followLive = (() => { try { return !!store && store.getItem('kb.lc.follow') === '1'; } catch { return false; } })();
      // the second node too: a first node that stays silent cannot switch the light client off (lightclient.js THE SECOND NODE)
      // everVerified: this device saved an anchor, so the client verified here before: it stays required however old (lightclient.js EVER VERIFIED)
      lightClient = createLightClient({ kaspa, source: rpcSource(rpc), fallback: () => (witness ? rpcSource(witness) : null), network: rec.network, storage: store, follow: followLive, log: t => console.info(t), everVerified: !!saved,
        anchors: [saved && { from: 'this page\'s last visit', ...saved }, reference.header && { from: 'the build\'s reference header', hash: reference.hash, header: reference.header }] });
      lightClient.begin();
    }
  })());
}
// node addresses pinned by the app's record or the person (host.js pinnedNodes), used instead of the public resolver; null: the resolver.
// SHIPPED: the records that came in this page's own name list (names.json): only their nodes count at once (host.js RECORD NODES)
const SHIPPED = new WeakSet();
const pinsOf = rec => { const l = pinnedNodes(rec, (() => { try { return window.localStorage; } catch { return null; } })(), Date.now(), { shipped: SHIPPED.has(rec) }); return l.length ? l : null; };
// VALUE PINS (host.js, twenty-fourth review): only the person's own admitted pins count for value; a record's nodes serve reading only
const valuePinsOf = rec => valuePins(localStore(), rec, Date.now());
// PINS WAIT (host.js A PIN IS WHAT AN ATTACKER WOULD SCRIPT): the bar names waiting pins' operators with a warning. A PIN IS CHECKED AT EVERY LANE
// CHECK (host.js recheckPins, twentieth review): at each lane check every pin still in the running, waiting or admitted, is asked whether it has the
// light client's verified tip of the round before as a chain block (the tip must be one the work check verified: host.js A PIN IS CHECKED AGAINST
// THE WORK CHECK). A pin that fails is never used again; if it is one of the two nodes in use (`pinBroke`), nothing more is signed until a reload.
// NOT ITS OWN WORD (host.js pinAnswer, twenty-first review): a pin's "yes" counts only for a tip verified through another node (the light
// client's `from`), or one another node in use also has as a chain block; each node is asked once a round.
const pinConns = new Map();            // url -> a connection to that pin, kept for the next round (or the first node / witness when it is that pin)
const pinStrikes = new Map();          // url -> "no"s in a row (host.js PIN_STRIKES)
let pinRound = -1, pinBusy = false, pinTipBefore = null, pinBroke = null;
// the two nodes in use (connected once a tab): value needs both to be admitted pins (host.js THE NODES IN USE), so pins admitted later want a reload
const nodesInUse = () => [rpc ? rpc.url : null, witness ? witness.url : null];
const notInUse = rec => { const p = valuePinsOf(rec); if (!p || p.length < 2 || !rpc) return ''; const [a, b] = nodesInUse(); return p.some(u => sameNode(u, a)) && p.some(u => sameNode(u, b)) && !sameNode(a, b) ? '' : 'two nodes you pinned are admitted but this tab still uses the nodes it connected to: reload to use them (nothing of value is signed until then). '; };
let pinsWaitText = '';                // the waiting pins' warning alone (ux.js plainNotes)
const showPins = rec => { const st = localStore(); if (!st) return; pinsWaitText = notInUse(rec) + pinWarning(waitingPins(st, rec, Date.now(), { shipped: SHIPPED.has(rec) })); S.pins = (pinBroke ? 'the pinned node ' + pinBroke + ' disagreed with the chain this page verified: nothing more is signed here; reload. ' : '') + notInUse(rec) + pinWarning(waitingPins(st, rec, Date.now(), { shipped: SHIPPED.has(rec) })); };
async function pinNode(url, network) {
  if (rpc && sameNode(rpc.url, url)) return rpc;
  if (witness && sameNode(witness.url, url)) return witness;
  if (!pinConns.has(url)) pinConns.set(url, connectNode(kaspa, network, { urls: [url], attempts: 1 }).catch(() => { pinConns.delete(url); return null; }));
  return pinConns.get(url);
}
async function checkPins(rec, h, round) {
  const st = localStore(); if (!st || !h || h.halted) return;
  if (round === pinRound || pinBusy) return;                        // one round of asking per lane check, never two at once
  pinRound = round; pinBusy = true;
  try {
    // ask about the verified tip of the round before (settled on every honest node), with the node it was verified through (lightclient.js `from`)
    const before = pinTipBefore, now = pinCheckTip(lightClient);
    pinTipBefore = now ? { hash: now, from: (() => { try { return lightClient.status().tip.from || null; } catch { return null; } })() } : null;
    if (!before) return;
    const tip = before.hash, asked = new Map();                       // url -> this round's verdict, so each node is asked once
    const verdict = url => { if (!asked.has(url)) asked.set(url, pinNode(url, rec.network).then(n => (n ? pinVerdict(n, tip) : null), () => null)); return asked.get(url); };
    const inUse = nodesInUse().filter(Boolean);
    const r = await recheckPins({ storage: st, rec, shipped: SHIPPED.has(rec), tip, strikes: pinStrikes,
      ask: url => pinAnswer({ url, tipFrom: before.from, verdict, others: inUse }) });
    const broke = r.failed.find(u => inUse.some(x => sameNode(x, u)));
    if (broke) pinBroke = new URL(broke.replace(/^ws/, 'http')).host;
    for (const u of r.failed) { const c = pinConns.get(u); pinConns.delete(u); if (c) c.then(n => { if (n && n !== rpc && n !== witness) try { n.disconnect().catch(() => {}); } catch { /* gone */ } }); }
  } finally { pinBusy = false; showPins(rec); bar(); }
}
// THE PIN PANEL (host.js, twentieth review): the Nodes button. Adds and removes pins by address, shows each pin's state (waiting with the day's
// countdown, admitted, failed and why), exports and imports them as one line, and warns never to paste anything into the console. Built with DOM
// calls only (textContent), so no node address is ever written as markup.
function showNodes() {
  if (confirming) return;
  const st = localStore(), d = $('nodesd');
  const rec = (current && names[current]) || { network: netNow() }, network = rec.network, shipped = SHIPPED.has(rec);
  $('n-net').textContent = network; $('n-msg').textContent = st ? '' : 'This browser keeps no storage for this page: pins cannot be kept.';
  const draw = () => {
    if (!st) return;
    const rows = pinRows(st, rec, Date.now(), { shipped }), now = Date.now();
    const els = rows.map(r => {
      const box = document.createElement('div'); box.className = 'pin';
      const b = document.createElement('b'); b.textContent = r.url + (r.from === 'record' ? ' (named by this app\'s record)' : '');
      const t = document.createElement('span'); t.textContent = pinStateText(r, now); t.className = r.state === 'failed' ? 'bad' : r.state === 'admitted' ? 'ok' : 'dim';
      box.append(b, t);
      if (r.from === 'you') { const x = document.createElement('button'); x.textContent = 'Remove'; x.style.marginTop = '4px'; x.onclick = () => { removePin(st, network, r.url); $('n-msg').textContent = 'removed ' + r.host; draw(); }; const row = document.createElement('div'); row.append(x); box.append(row); }
      return box;
    });
    const shippedNodes = shipped && Array.isArray(rec.nodes) && rec.nodes.length ? (() => { const p = document.createElement('div'); p.className = 'pin dim'; p.textContent = 'This app\'s record, which came with this page, names ' + rec.nodes.join(', ') + ': used at once for reading, as part of the page, but never for value: a transaction that carries value needs two nodes you pinned yourself (below), on different hosts.'; return [p]; })() : [];
    if (!els.length && !shippedNodes.length) { const p = document.createElement('p'); p.className = 'dim'; p.style.margin = '0'; p.textContent = 'No node pinned: both nodes come from the public resolver.'; els.push(p); }
    $('n-list').replaceChildren(...shippedNodes, ...els);
    $('n-export').value = exportPins(st, network);
  };
  draw();
  const tick = setInterval(draw, 1000);                                // the day's countdown
  $('n-add').onclick = () => { if (!st) return; const r = addPin(st, network, $('n-url').value); $('n-msg').textContent = r.ok ? 'pinned: it waits a day, and must agree with the chain this page verifies' : r.why; if (r.ok) $('n-url').value = ''; draw(); };
  $('n-copy').onclick = () => { $('n-export').select(); try { navigator.clipboard.writeText($('n-export').value).then(() => { $('n-msg').textContent = 'copied'; }, () => { $('n-msg').textContent = 'select the line and copy it'; }); } catch { $('n-msg').textContent = 'select the line and copy it'; } };
  $('n-imp').onclick = () => { if (!st) return; const r = importPins(st, $('n-import').value); $('n-msg').textContent = r.why ? r.why : r.added.length ? 'imported ' + r.added.length + ' pin' + (r.added.length > 1 ? 's' : '') + ' for ' + r.network + ': each waits a day again' : 'nothing new to import'; if (!r.why) $('n-import').value = ''; draw(); };
  const done = () => { clearInterval(tick); d.onclose = null; d.close(); confirming = false; ['n-add', 'n-copy', 'n-imp', 'n-close'].forEach(id => { $(id).onclick = null; }); if (current && names[current]) { showPins(names[current]); bar(); } };
  $('n-close').onclick = done; d.onclose = () => { clearInterval(tick); confirming = false; };
  confirming = true; d.showModal();
}
const LANE_WAIT_MS = 30000;           // how long a request to sign waits for a lane check that covers what the app shows (host.js waitSignable)
// THE SIGNING PREDICATE (host.js signingHold): the one condition every signature waits for, and why it is not met
const notSignable = (h, fresh = false) => (h && typeof h.signHold === 'function' && h.signHold(fresh)) || NOT_COVERED;
const grants = new Map();             // name -> the person's "don't ask again" for that app: its order kinds and limits (grant.js), until the tab closes
const unseenTotal = newTotal();       // every grant of this tab together (grant.js ALL GRANTS TOGETHER)
const laneSent = new Map();            // txid -> when this page sent that lane transaction (host.js reentryNeed `recent`)
// STUCK PAINTS (sender.js): an order still waiting is sent again with a higher fee, under a new id. One signed unseen under a grant may be raised
// only while its grant and the tab's total still hold the difference, which is then counted as spent; one the person saw may be raised up to
// FEE_MAX, which the dialog names.
const unseenByTx = new Map();          // txid -> the grant an order was signed unseen under
const kasOf = f => (Number(f) / 1e8).toFixed(4);
function onRaised(x) {
  laneSent.set(String(x.newTxId).toLowerCase(), Date.now());
  const g = unseenByTx.get(String(x.oldTxId).toLowerCase());
  if (g) { const d = x.newFee - x.oldFee; g.spent += d; unseenTotal.spent += d; unseenByTx.set(String(x.newTxId).toLowerCase(), g); }
  S.phase = 'the network is busy: an order still waiting was sent again with a higher fee (' + kasOf(x.oldFee) + ' -> ' + kasOf(x.newFee) + ' test KAS)' + (x.capped ? ', the most one transaction may cost here' : '');
  bar();
}
function mayRaise(x) {
  const g = unseenByTx.get(String(x.oldTxId).toLowerCase());
  if (!g) return true;
  const d = x.newFee - x.oldFee, ok = g.spent + g.held + d <= GRANT_FEE_SOMPI && unseenTotal.spent + unseenTotal.held + d <= UNSEEN_FEE_SOMPI;
  if (!ok) { S.phase = '<span class="bad">the network is busy and an order signed without asking is waiting: raising its fee would pass what you allowed, so it waits at its fee</span>'; bar(); }
  return ok;
}
let sigMemoReady = null;              // the memo of checked signatures, opened once (sigmemo.js)
const granted = new Set();            // `${name}:${ability}`: abilities the person allowed an app, until the tab closes ('me': it may know the address)
const BAD_FEEDS = 'kb.badfeeds', BAD_FEED_MS = 3600000;   // a lane feed whose lane failed a check is skipped for an hour (reading from a node instead)
const badFeeds = () => { try { const v = JSON.parse(localStorage.getItem(BAD_FEEDS)) || {}; return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
// A CONFLICT IS NOT A LASTING VETO (host.js): feeds the person chose to go on without after a conflict halt, for this session (this tab)
const droppedFeeds = new Set();
let conflictOn = null;                // { name, url, evidence } of the conflict halt the bar shows, if any
async function dropFeedClicked() {
  const c = conflictOn; if (!c || current !== c.name) return;
  const yes = await askWarning({ title: 'Go on without this feed?', text: 'The feed ' + c.url + " proved a lane the nodes' chain cannot hold: " + c.evidence + ". Going on without it, this page reads the lane from the other feeds or from the node, and believes the nodes' view. If both nodes are an attacker's, the feed may be the one telling the truth.",
    note: 'Only for this tab: opening the browser again weighs the feed again. Pinning nodes you trust settles it for good.', ok: 'Go on without it' });
  if (!yes || current !== c.name) return;
  droppedFeeds.add(c.url); conflictOn = null; open(c.name);
}
const skipFeed = url => { const v = badFeeds(); v[url] = Date.now() + BAD_FEED_MS; try { localStorage.setItem(BAD_FEEDS, JSON.stringify(v)); } catch { /* off */ } };
let confirming = false;
let sendLine = Promise.resolve();      // the orders being sent, one after another (see 'send')               // one order waits for the person at a time: a second request while one is open is refused, never swapped in
const ABILITY_TEXT = {                // each finishes "It asks to ..."
  me: 'know your address (every app you allow this can recognise you)',
  // the grant is the WHOLE inbox: the browser does not track which conversations an app started (kasia.kaspa, as published, learns of a new
  // conversation only from the handshake it is shown, so scoping it would need a new version of the app and a prompt per new contact)
  kasia: 'read your whole Kasia inbox: the text of every Kasia message opened for you while it is open, from anyone, not only conversations it started; and send messages in your name (it never sees your key)',
  store: 'keep up to 2 MB of data on this device between visits',
};
const listed = l => (l.length < 2 ? l.join('') : l.slice(0, -1).join('; ') + '; and ' + l[l.length - 1]);
/**
 * Ask once for everything an app may have: its address, and each ability its record lists. One prompt, not one per ability. An app with abilities has
 * no network, but anything the person signs for it is public: the prompt says so. True if allowed (or already allowed).
 */
async function allowApp(name, rec, loggedInForIt = false) {
  const want = ['me', ...((rec.caps || []).filter(c => ABILITY_TEXT[c]))].filter(c => !granted.has(name + ':' + c));
  if (!want.length) return true;
  if (!(want.length === 1 && want[0] === 'me' && loggedInForIt)) {
    const text = listed(want.map(c => ABILITY_TEXT[c])) + '.' + (want.length > 1 || want[0] !== 'me' ? ' It has no network, but anything you sign for it is public: read every message and order before you sign.' : ' Anything you sign for it is public anyway.');
    if (!(await askAbility(name, text))) return false;
  }
  for (const c of want) granted.add(name + ':' + c);
  return true;
}
/** Tell the app the person's address, if it may know it (after they logged in for it, approved one of its orders, or allowed it). */
const tellMe = (name, post) => { if (S.me && granted.has(name + ':me')) post({ kb: KB, type: 'me', address: S.me }); };
let boxSink = null;                    // where the open app's 'applied' and 'skipped' answers go (host.js hostLane onBind)
let hosting = null, kasiaStarting = null;   // the frame a lane host / a Kasia host is being started for (one at a time, per app)
// THE VIEW HOLD (host.js): past its grace the app's frame is dimmed and inert behind a banner saying what is shown may be false; the last state can
// be looked at, still dimmed, only behind that banner. It lifts when the lane check says the chain is current again (or the app is left).
// A LANE THAT STOPPED ON A FAILED CHECK IS DIMMED TOO (3 Dec 2026, SHOWN FIRST): the app is shown before its checks finish, so one that fails later
// leaves a state on show that may be false; it is dimmed behind the same banner, saying the check failed (not for the app's own rules: 'app').
const haltHold = s => (s && s.lie && s.lieBy !== 'app' ? { halted: true, why: s.chainRefused ? 'the nodes\' chain failed the proof-of-work check' : 'this app\'s data failed a check' } : null);
function showViewHold(f, v) {
  const on = !!v && !!frame && frame === f, view = $('view');
  view.classList.toggle('viewheld', on);
  if (!on) view.classList.remove('peek');
  if (frame) { if (on) frame.setAttribute('inert', ''); else frame.removeAttribute('inert'); }
  $('viewheld').hidden = !on;
  $('vh-text').textContent = on ? (v.halted ? v.why.charAt(0).toUpperCase() + v.why.slice(1) + ', so what this app shows may be false: it is dimmed and nothing is signed for it. Reloading reads it through other nodes.' : viewHoldText(v)) : '';
}
document.addEventListener('click', e => {
  const b = e.target && e.target.closest ? e.target.closest('[data-act="vh-peek"], [data-act="vh-reload"]') : null;
  if (!b) return;
  if (b.getAttribute('data-act') === 'vh-reload') location.reload(); else $('view').classList.toggle('peek');
});
const stopApp = () => { showViewHold(null, null); if (host) { host.stop(); host = null; } if (kasiaHost) { kasiaHost.stop(); kasiaHost = null; } if (kasiaXc) { kasiaXc.stop(); kasiaXc = null; } hosting = kasiaStarting = null; boxSink = null; conflictOn = null; if (frame) { frame.remove(); frame = null; } };
/** May this app use this ability? Only if its record lists it (`caps`): an app cannot ask for more than its record says. */
const hasCap = (rec, cap) => !!rec && Array.isArray(rec.caps) && rec.caps.includes(cap);
// what an app keeps between visits (`store`): the browser keeps it for it (a sealed app has no storage of its own), per app and per address
const storeKey = name => 'kb.store.' + name + '.' + S.me;
const STORE_MAX = 2 * 1024 * 1024, STORE_TOTAL = 3 * 1024 * 1024;   // per app; all apps together (a browser keeps about 5 MB a site: the wallet always fits)

async function home() {
  current = null; stopApp(); resetProgress(null);
  $('addr').value = '';
  const list = Object.entries(names).map(([n, r]) => '<li><a href="' + esc(n) + NAME_END + '" data-app="' + esc(n) + '">' + esc(n) + NAME_END + '</a> <span>' + esc(r.title || '') + (r.about ? ' &middot; ' + esc(r.about) : '') + '</span></li>').join('');
  $('home').innerHTML = asHtml('<h1>Kaspa Browser</h1><p>Opens apps that live on Kaspa and Arweave, with no server. The code comes from Arweave and is checked against its record; the app runs in a sealed box with no network; its data is read from its own Kaspa lane and checked with lane proofs; and it can only ask you to sign.</p><ul>' + list + '</ul><p class="dim">Testnet only. If every app stops on a difficulty check, ' + RESET_BTN + ' forgets what this page saved about the chain, not your wallet.</p>');
  $('home').hidden = false;
  S.phase = 'home'; S.verify = S.lane = null; bar();
}

async function open(name) {
  const rec = names[name];
  if (!rec) { resetProgress(null); S.phase = '<span class="bad">no app named ' + esc(name) + '</span>'; bar(); return; }
  // the blocklist, before anything is fetched: a blocked name, or code with a blocked hash under any name, is not opened
  const blocked = nameBlock(blocklist, name) || hashBlock(blocklist, rec.sha256);
  if (blocked) { stopApp(); current = name; resetProgress(name); P.code = { failed: 'blocked by this browser\'s list: ' + blocked.reason }; $('home').hidden = true; S.verify = S.lane = null; S.phase = '<span class="bad">' + esc(name) + NAME_END + ' is blocked by this browser\'s list: ' + esc(blocked.reason) + (blocked.added ? ' (' + esc(blocked.added) + ')' : '') + '</span>'; bar(); return; }
  stopApp();
  current = name; $('home').hidden = true; $('addr').value = name + NAME_END;
  resetProgress(name);
  // the reader rules its record pins (src/lane/readerrules.js): a version this browser does not have is refused before anything runs
  const rr = rec.lane ? readerRulesOf(rec) : null;
  if (rr && rr.refused) { P.code = { failed: 'this version of the browser cannot read this app\'s data (see Details)' }; S.verify = S.lane = null; S.phase = '<span class="bad">' + esc(name) + NAME_END + ' is not opened: ' + esc(rr.refused) + '</span>'; bar(); return; }
  S.verify = S.lane = null; S.phase = 'fetching ' + esc(name) + ' from Arweave...'; bar();
  if (rec.lane) prepChain(rec).catch(() => {});                       // SOONER: the chain side starts while the code comes ('ready' awaits it)
  let html;
  try {
    const got = await fetchApp(rec, { onTry: src => { S.phase = 'fetching from ' + esc(src) + '...'; bar(); } });
    html = got.text;
    S.verify = 'name from the built-in list &middot; <span class="ok">code checked (sha256 ' + esc(rec.sha256.slice(0, 10)) + '...)</span> from ' + esc(got.source)
      + (rec.arweave ? '' : ' <span class="dim">(this app ships with the page, not on Arweave yet: its code is only as trustworthy as this page)</span>');
    if (current === name) P.code = { done: true, source: String(got.source || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '') };
  } catch (e) { if (current === name) P.code = { failed: 'could not get it from Arweave: reload to try again (see Details)' }; S.phase = '<span class="bad">' + esc(e.message || e) + '</span>'; bar(); return; }
  if (current !== name) return;
  let sealedHtml;
  try { sealedHtml = (await sealApp(html)).html; } catch (e) { P.code = { failed: 'this app\'s code cannot be run here (see Details)' }; S.phase = '<span class="bad">' + esc(name) + NAME_END + ' cannot be run: ' + esc(e.message) + '</span>'; bar(); return; }
  if (current !== name) return;
  frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');               // NOT allow-same-origin: an opaque origin, nothing of this page is reachable
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = rec.title || name;
  sealedNow = sealedHtml; frame.srcdoc = appHtml ? appHtml.createHTML(sealedHtml) : sealedHtml;
  $('view').append(frame);
  S.phase = 'starting ' + esc(name); bar();
}

// ---- the app's messages (only from its own frame)
window.addEventListener('message', async e => {
  if (!frame || e.source !== frame.contentWindow) return;
  const m = e.data; if (!m || m.kb !== KB) return;
  // Everything below may wait (a node, the person). The answer goes only to the frame that asked, and only while it is still the open app: after
  // the person moves on, a late result is stopped and dropped, never attached to the next app (whose frame is another).
  const f = frame, name = current, rec = names[name];
  const live = () => frame === f && current === name;
  const post = msg => { if (live()) f.contentWindow.postMessage(msg, '*'); };
  if (m.type === 'ready') {
    tellMe(name, post);                                              // only to an app the person let know who they are
    if (host) { host.resend(); return; }
    if (hosting === f) return;                                      // being started already (a repeated 'ready')
    if (!rec.lane) { P.appReady = true; S.phase = '<span class="ok">' + esc(name) + ' ready</span>'; bar(); return; }     // an app without a lane of its own (Kasia reads the whole chain)
    hosting = f;
    try {
      if (!rpc) { S.phase = 'connecting to a ' + esc(rec.network) + ' node...'; bar(); }
      try { await prepChain(rec); } catch (e) { chainPrep = null; throw e; }   // (SOONER: started by open(); a failed start is tried again next time)
      S.nodesFrom = nodeSourceNote(pinsOf(rec), valuePinsOf(rec));
      if (!live()) return;
      const store = localStore();
      const now = Date.now(), bad = badFeeds();
      const recUse = { ...rec, lane: { ...rec.lane, feeds: usableFeeds(rec.lane.feeds, { bad, session: droppedFeeds, now }) } };
      const keepBasis = (t, how = {}) => { if (t === null || !store) return; reference.basis = nextBasis(reference.basis, t, Date.now(), how); saveBasis(store, rec.network, reference.basis); };   // how.verified: the light client's target (host.js)
      // signatures this page checked on earlier visits are not verified again (sigcheck.js A MEMO OF CHECKED SIGNATURES): a reload replays faster
      if (!sigMemoReady) sigMemoReady = openSigMemo().then(setSigMemo, () => {});
      await sigMemoReady;
      const h = await hostLane({ kaspa, rpc, rec: recUse, post, log: t => console.info(t), show: ev => appEvents(blocklist, ev, rec), witness: () => witness, reference, onTips: keepBasis, lightClient, appAcks: !!m.acks, onBind: b => { boxSink = { frame: f, ...b }; },
        onLockout: l => { if (store) noteLockout(store, rec.network, l); },          // evidence a reset may cite (reference.js lockoutEvidence)
        onStatus: s => {
        if (s.lie && s.lieBy === 'feed' && s.source === 'feed') for (const u of recUse.lane.feeds) skipFeed(u);   // only the feed's own failure gets it skipped
        if (s.lie && (s.lieBy === 'node' || s.lieBy === 'nodes')) forgetNodesInUse(rec.network);   // nor are the nodes it blamed tried first next time
        if (!live()) return;
        // the steps panel's state (ux.js loadSteps): the phase, the orders, the first lane proof, and a plain sentence when it stopped
        if (s.phase) P.phase = s.phase;
        if (Number.isFinite(s.events)) P.events = s.events;
        if (s.laneCheck && s.laneCheck.proofs > 0) P.checked = true;
        if (s.shown) P.shown = true;                                   // (host.js SHOWN FIRST)
        P.status = s; if (s.lie) P.stopped = stopText(s);
        // THE WATCHDOG (host.js): an app whose rules did not finish in time is stopped, and its frame removed (a loop in a frame of its own process ends there)
        if (s.stuck && frame === f) { frame.remove(); frame = null; }
        if (s.lie && s.lieBy === 'app' && s.stuck) S.phase = '<span class="bad">stopped</span>: ' + esc(s.stuck) + '. Its frame was closed and nothing more is signed for it. Reload to replay it.';
        else if (s.lie && s.lieBy === 'app') S.phase = '<span class="bad">stopped</span>: this app\'s own rules threw on its orders, so its state may differ from other browsers\'; it gets no more orders and nothing more is signed for it. Reload to replay it' + (s.onThrow === 'halt' ? ' (its record does not ask for orders its rules throw on to be skipped)' : '') + '.';
        else if (s.lie && s.lieBy === 'conflict') {
          // A CONFLICT IS NOT A LASTING VETO (host.js): the evidence is shown, and the person may go on without that feed for this tab
          conflictOn = s.conflictFeed ? { name, url: s.conflictFeed, evidence: s.conflictEvidence || '' } : null;
          S.phase = '<span class="bad">stopped on conflicting evidence</span>: this app\'s feed proved a lane the nodes\' chain cannot hold, and this page cannot tell which is the chain\'s (' + esc(s.conflictEvidence || '') + '). Nothing more is signed for it. A reload weighs both again; pinning nodes you trust settles it' + (conflictOn ? '; or <button data-act="drop-feed">Go on without this feed</button> for this tab' : '') + '. ' + RESET_BTN;
        }
        else if (s.lie) S.phase = '<span class="bad">stopped</span>: this app\'s lane failed a check, so it gets no more orders and nothing more is signed for it. Reload to read it again' + (s.lieBy === 'feed' && s.source === 'feed' ? ' (its feed is skipped for an hour; reading every block from a node is slower)' : s.lieBy === 'nodes' ? ' (two nodes disagreed: a reload picks others)' : '') + '. ' + RESET_BTN;
        else S.phase = s.phase === 'live' ? '<span class="ok">live</span>, tick ' + s.tick + ', ' + s.events + ' orders' + (s.hidden ? ' (' + s.hidden + ' hidden by the blocklist)' : '') : s.phase ? esc(s.phase) : S.phase;   // (a status without a phase: the history's)
        // THE VIEW HOLD (host.js): past its grace the app is dimmed behind a banner, and the bar says it is not current
        if (!s.lie && s.viewHold) S.phase = '<span class="bad">NOT CURRENT</span>: ' + esc(s.viewHold.why) + ', so what this app shows may be false (dimmed; nothing is signed)';
        showViewHold(f, haltHold(s) || (!s.lie && s.viewHold ? s.viewHold : null));
        const h = s.history;                                           // the lane's history, proven stretch by stretch (src/chain/lanefeed.js)
        const gapNote = h && h.gapsUnproven ? ', <span class="dim">' + h.gapsUnproven + ' quiet spell' + (h.gapsUnproven > 1 ? 's' : '') + ' between stretches not read from a node (a stretch could be missing there)</span>' : '';
        const hist = !h ? '' : h.proven === h.stretches && !h.gapsUnproven ? ', <span class="ok">history proven</span> (every stretch, and every quiet spell between them)'
          : ', history: ' + h.proven + ' of ' + h.stretches + ' stretches proven' + (h.gone ? ', <span class="dim">' + h.gone + ' too old to prove (nodes no longer keep those blocks: their orders reach the app marked unproven)</span>' : '') + gapNote;
        // OLDER READER RULES ARE SAID ON THE BAR (readerrules.js oldRulesWarning, twentieth review): a record pinning 1, 2 or 3 gets the warning
        const rrNote = (s.readerRules ? ', reader rules v' + s.readerRules.version + (s.readerRules.pinned ? '' : ' <span class="bad">(' + esc(s.readerRules.warn || 'not pinned by the record') + ')</span>')
          + (s.readerRules.old ? ' <span class="bad">(' + esc(s.readerRules.old) + ')</span>' : '') : '')
          + (s.skipped ? ', <span class="dim">' + s.skipped + ' order' + (s.skipped > 1 ? 's' : '') + ' its rules threw on, skipped as its record asks</span>' : '');
        S.lane = s.lie && s.lieBy === 'app' ? '<span class="bad">app diverged</span>' : s.lie && s.lieBy === 'conflict' ? '<span class="bad">' + esc(s.lie) + '</span>' : s.lie ? '<span class="bad">lane proof FAILED: ' + esc(s.lie) + '</span>' : (s.feedDropped ? '<span class="bad">a feed was caught lying and dropped</span>, ' : '') + (s.laneCheck && s.laneCheck.proofs ? '<span class="ok">lane proofs ok (' + s.laneCheck.proofs + ')</span> ' + laneVia(s).replace(/^lane /, '') : laneVia(s) + (s.source ? ', <span class="dim">not yet checked against the chain</span>' : '')) + hist;
        if (!s.lie && s.unlinked) S.lane += ', <span class="dim">' + s.unlinked + ' order' + (s.unlinked > 1 ? 's' : '') + ' older than nodes keep, sender proven by mining work alone</span>';
        if (!s.lie) S.lane += rrNote + ((s.history && (s.history.gone || s.history.gapsUnproven)) || s.unlinked ? (rec.lane.unprovenHistory === 'tolerate' ? ', <span class="dim">its record tolerates unproven history</span>' : ', <span class="bad">signing held on unproven history</span>') : '');
        const ch = s.chain;                                            // the light client (src/chain/lightclient.js)
        // what judges difficulty meanwhile (lanefeed.js createLaneCheck stats.difficulty): the nodes' verified tips that count, never easier than the
        // build's floor, or the floor alone while none counts
        const by = { 'two-node reference': 'the two nodes\' verified tips (never easier than the build\'s floor)', 'one-node reference': 'the node\'s verified tip (never easier than the build\'s floor)', floor: 'the build\'s floor', none: 'nothing yet' };
        const judged = by[s.laneCheck && s.laneCheck.difficulty] || 'the nodes\' verified tips, never easier than the build\'s floor';
        if (!s.lie && ch) S.lane += ch.state === 'verified' ? ', <span class="ok">chain verified</span> (light client, from ' + esc(ch.anchorFrom) + ')'
          : ', <span class="dim">chain not verified (' + esc(ch.why || ch.state) + (ch.state === 'unavailable' && ch.retryInS ? '; checking again within ' + ch.retryInS + ' s' : '') + '): difficulty judged by ' + judged + '</span>'
            + (awayNote(lightClient) ? ', <span class="bad">' + esc(awayNote(lightClient)) + '</span>' : '');
        const mb = s.mined;                                            // blocks that mined orders from outside the lane, checked as published (lanefeed.js)
        if (!s.lie && mb && (mb.confirmed || mb.old || mb.unchecked)) S.lane += ', mining blocks: ' + mb.confirmed + ' published' + (mb.old ? ', ' + mb.old + ' too old to check' : '') + (mb.unchecked ? ', <span class="dim">' + mb.unchecked + ' not checked (no second node)</span>' : '');
        bar();
        // A PIN IS CHECKED AT EVERY LANE CHECK (checkPins above): one round of asking for each lane check that ends
        if (host && s.laneCheck && !s.lie) checkPins(rec, host, s.laneCheck.rounds);
      } });
      if (!live()) { h.stop(); return; }                             // the person moved on while it started
      host = h;
      showPins(rec); bar();                                           // pins wait a day and must agree with the chain (host.js ownPins, RECORD NODES)
    } catch (err) {
      if (lightClient && lightClient.state === 'refused') forgetNodesInUse(rec.network);
      if (live()) { hostFailed = { frame: f, why: String(err.message || err) }; P.stopped = 'Stopped: the nodes\' chain did not pass a check. Reload to try other nodes (see Details).'; S.phase = '<span class="bad">' + esc(err.message || err) + '</span> ' + RESET_BTN; bar(); }
    } finally { if (hosting === f) hosting = null; }
  } else if (m.type === 'applied') {
    // THE WATCHDOG (host.js): the box says how long its last reset, batch or tick took
    if (boxSink && boxSink.frame === f) boxSink.applied(m.ms);
  } else if (m.type === 'skipped') {
    if (boxSink && boxSink.frame === f) boxSink.skipped(m.count);
  } else if (m.type === 'diverged') {
    // the app's rules threw while applying orders (client.js): its state may differ from other browsers' from here on, so it is halted
    if (host) host.diverged(String(m.why || '') + (m.what ? ', applying ' + String(m.what).slice(0, 60) : ''));
  } else if (m.type === 'login') {
    // the app asks who the person is: logging in for it says yes; someone already logged in is asked
    const was = !!S.me;
    if (!S.me) await login();
    if (S.me) await allowApp(name, rec, !was);                      // logging in for it says yes to the address; abilities are asked once
    tellMe(name, post);
  } else if (m.type === 'send') {
    const reply = r => post({ kb: KB, type: 'sent', id: m.id, ...r });
    // an order the app may not send at all is the app's own mistake: told to it at once, as before (no dialog)
    const own = rec.lane ? orderRefusal(m.order) : null;
    if (own) { reply({ ok: false, error: own }); return; }
    if (confirming) { reply({ ok: false, error: 'another request is waiting for you' }); return; }
    // ALMOST READY (ux.js signGate, 2 Dec 2026): what passes by itself (the lane not checked yet, the second node still looked for or confirming)
    // is waited out in a dialog that says what it waits for, with Cancel, and goes on to the person's approval once it holds; what waiting does not
    // change is refused, saying what happened and what to do. The app's request stays open meanwhile. Then every check below runs, as before.
    const pre = await holdUntil(name, () => signGate(gateOf(f, rec)), { live, again: () => { if (rpc) findWitness(rec.network, true, pinsOf(rec)); } });
    if (!pre.ok) { reply({ ok: false, error: pre.error }); return; }
    if (!live()) return;
    const why = !rec.lane ? 'this app has no lane to send orders into' : !host || !host.checked ? 'this app\'s lane has not been checked against the chain yet: nothing is signed for it until it has'
      : pinBroke ? 'the pinned node ' + pinBroke + ' disagreed with the chain this page verified: nothing more is signed here until you reload'
      : host.halted ? 'this app\'s lane failed a check: nothing is signed for it until it is read again' : orderRefusal(m.order);
    if (why) { reply({ ok: false, error: why }); return; }
    // single-node mode signs nothing: the person is told why, and may look for a second node again
    const solo = crossCheckRefusal({ witness, crossChecked: host.crossChecked });
    if (solo) { reply({ ok: false, error: 'not cross-checked: ' + solo }); return; }
    if (confirming) { reply({ ok: false, error: 'another request is waiting for you' }); return; }
    // the state the app shows must be covered by a clean lane check before the person is asked (host.js waitSignable): orders a feed added
    // would otherwise go unnoticed for up to three checks (about 30 s), long enough to sign on them
    // FRESHNESS (lanefeed.js): an order whose kind the app's record lists as `lane.fresh` (a first-come name, a trade), or that the app asks for so,
    // waits for a check that found both nodes' tips close and nothing newer in the lane, at most FRESH_MS old
    // VALUE (host.js VALUE NEEDS NODES YOU CHOSE, THE NODES IN USE, VALUE BY DEFAULT): a transaction carrying value (marked so, or unmarked in a record that does not opt out) is refused unless both nodes in
    // use are admitted pins (pins admitted after this tab connected need a reload), and waits for
    // a fresh state like a first-come one: viewing never waits, but acting on what one sees with value at stake should not act on a stale view
    const value = isValueOrder(rec, m.order, m.value === true);
    const vr = valueRefusal({ value, pins: valuePinsOf(rec), nodes: nodesInUse(), record: rec.nodes });
    if (vr) { reply({ ok: false, error: vr }); showRefusal(name, 'value', vr); return; }
    const fresh = value || m.fresh === true || (Array.isArray(rec.lane.fresh) && rec.lane.fresh.includes(m.order.t));
    // UNPROVEN HISTORY (host.js historyHold): while a stretch no node could prove feeds this app's state, nothing is signed for it unless its record
    // tolerates that, or the person, warned, says to go on for this opening of the app
    const hh = host.historyHold;
    if (hh) {
      const go = await askWarning({ title: 'Sign on history nothing checks?', text: hh + '. An order you sign now could act on a state other browsers do not see.',
        note: name + NAME_END + '\'s record does not say it tolerates this. Say yes only if a wrong picture of its past cannot cost you anything; it lasts until you leave the app.', ok: 'Yes, sign on it' });
      if (!go) { reply({ ok: false, error: 'nothing is signed on history no node could prove: ' + hh }); return; }
      if (!live() || !host) return;
      host.confirmHistory();
    }
    // THE SIGNING PREDICATE (host.js signingHoldWhy), waited for in the same dialog (a lane check is asked for now, as waitSignable does); then
    // waitSignable itself, as before, which returns at once when it holds
    const fin = await holdUntil(name, () => signGate({ ...gateOf(f, rec), hold: host ? host.signHoldWhy(fresh) : undefined }), { live, poke: () => (host ? host.waitSignable(15000, { fresh }) : null) });
    if (!fin.ok) { reply({ ok: false, error: fin.error }); return; }
    if (!live() || !host) return;
    if (!(await host.waitSignable(LANE_WAIT_MS, { fresh }))) { reply({ ok: false, error: notSignable(host, fresh) }); return; }
    if (!S.me) { await login(); if (!S.me) { reply({ ok: false, error: 'not logged in' }); return; } }
    if (!live()) return;
    if (confirming) { reply({ ok: false, error: 'another request is waiting for you' }); return; }
    const order = JSON.parse(JSON.stringify(m.order));            // exactly what is shown is what is signed
    // "don't ask again" is a grant with limits (grant.js); it never covers an order that looks like it carries a secret (protocol.js
    // secretInOrder). Either way the order is shown, saying why.
    // its text counts against the grant's byte budget (grant.js GRANT_BYTES): what can leave unseen per look is small, whatever its encoding
    // With the signer window, the signer shows the order (read from the transaction itself) and keeps "don't ask again"; this page asks nothing.
    const viaWindow = !!(outside && outside.kind === 'window');
    // NO UNSEEN SIGNING WHERE THE BOX SHARES THE KEY'S PROCESS (engine.js unseenAllowed, eighteenth review): there no grant is honoured
    const g = viaWindow || !UNSEEN_OK ? null : grants.get(name), covered = grantCovers(g, order.t), bytes = grantBytes(g, order);
    const secret = covered ? secretInOrder(order) : null, limit = covered && !secret ? unseenRefusal(g, unseenTotal, Date.now(), undefined, bytes) : null;
    let hold = null;
    if (viaWindow) { if (!outside.isOpen()) { walletGone(); reply({ ok: false, error: 'the signer window was closed: log in again' }); return; } outside.focus(); }
    else if (!covered || secret || limit) {
      confirming = true;
      let ok = false; try { ok = await confirmOrder(name, rec, order, secret, limit); } finally { confirming = false; }
      if (!ok) { reply({ ok: false, error: 'you cancelled it' }); return; }
    } else hold = unseenTake(g, unseenTotal, Date.now(), undefined, bytes);   // its fee is held from the budget (and the tab's total) until the real fee is known
    const settle = (fee, err) => { if (hold) { unseenSettle(g, unseenTotal, hold, fee, { submitted: !!(err && err.txId) }); hold = null; } };
    if (!live() || !host || host.halted) { settle(null); reply({ ok: false, error: 'this app\'s lane failed a check, or you left it, while you decided: nothing was signed' }); return; }
    if (!granted.has(name + ':me')) { granted.add(name + ':me'); tellMe(name, post); }   // its order is signed by this address, which is public
    // orders go out one at a time, each checked again right before it is signed: an order waiting behind others is never signed after a halt
    const go = sendLine.then(async () => {
      if (!live() || !host || host.halted) throw new Error('this app\'s lane failed a check, or you left it, before this order went out: nothing was signed');
      if (!host.crossChecked) throw new Error('this app\'s lane is no longer cross-checked by a second node: nothing was signed');
      if (pinBroke) throw new Error('the pinned node ' + pinBroke + ' disagreed with the chain this page verified: nothing was signed');
      if (value) { const v2 = valueRefusal({ value, pins: valuePinsOf(rec), nodes: nodesInUse(), record: rec.nodes }); if (v2) throw new Error(v2); }   // the nodes in use, again right before signing
      if (!(await host.waitSignable(LANE_WAIT_MS, { fresh }))) throw new Error(notSignable(host, fresh));
      const s = await senderFor(rec);
      // RE-ENTRY (host.js reentryNeed): the page knows when its wallet's coin is not in the lane's set of lane coins; the transaction would then
      // count for nobody. Before a value-bearing one the page first sends a re-entry (an empty lane transaction whose change the order spends);
      // for any other, it says so on the bar
      const need = reentryNeed({ rules: host.readerRules, coin: s.coin, inSet: host.coinIn, recent: laneSent });
      if (need) {
        if (value && need.canEnter && !outside) { const r0 = await s.reenter(); laneSent.set(String(r0.txId).toLowerCase(), Date.now()); S.phase = 'sent a re-entry transaction first: ' + esc(need.why); bar(); }
        else if (value) throw new Error(need.why + (outside ? '; with an outside signer, send any other transaction of this app first (it counts for nobody, but its change becomes your lane coin)' : '; your wallet has too little to re-enter (0.11 KAS)'));
        else { S.phase = '<span class="bad">' + esc(need.why) + '</span>'; bar(); }
      }
      const r = await s.sendOrder(order);
      laneSent.set(String(r.txId).toLowerCase(), Date.now());
      return r;
    });
    sendLine = go.catch(() => {});
    try {
      const r = await go, unseen = !!hold;
      settle(r.fee);
      if (unseen && g) unseenByTx.set(String(r.txId).toLowerCase(), g);
      if (r.capped) { S.phase = 'the network is busy: this order pays ' + kasOf(r.fee) + ' test KAS, the most one transaction may cost here, and may wait'; bar(); }
      reply({ ok: true, txId: r.txId });
    }
    catch (err) { settle(null, err); reply({ ok: false, error: String((err && err.message) || err).slice(0, 160) }); }
  } else if (m.type === 'store.load' || m.type === 'store.save') {
    // ---- `store`: what the app keeps between visits, kept by the browser per app and per address
    if (!hasCap(rec, 'store') || !S.me) return;
    if (!granted.has(name + ':store') && !(await allowApp(name, rec))) return;
    if (m.type === 'store.load') { let v = null; try { v = JSON.parse(localStorage.getItem(storeKey(name))); } catch { /* none */ } post({ kb: KB, type: 'store', value: v }); return; }
    let text; try { text = JSON.stringify(m.value); } catch { return; }
    if (!text || text.length > STORE_MAX) return;
    let used = 0;
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('kb.store.') && k !== storeKey(name)) used += (localStorage.getItem(k) || '').length; } } catch { /* off */ }
    if (used + text.length > STORE_TOTAL) return;                      // every app's data together: at most STORE_TOTAL
    try { localStorage.setItem(storeKey(name), text); } catch { /* storage full or off */ }
  } else if (m.type === 'kasia.start') {
    // ---- `kasia`: the person's Kasia messages, opened here with their key, streamed to the app
    if (!hasCap(rec, 'kasia') || kasiaHost || kasiaStarting === f) return;
    kasiaStarting = f;
    try {
    // KASIA OFF BY DEFAULT (engine.js kasiaWarning): in every engine, Kasia is off unless the person turns it on for this app (this version of it)
    if (!(await kasiaAllowed(name, rec))) { post({ kb: KB, type: 'kasia.denied' }); S.phase = '<span class="bad">Kasia is off for ' + esc(name) + NAME_END + ': an app holding your inbox could send out what it reads</span>'; bar(); return; }
    if (!S.me) { await login(); if (!S.me || !live()) return; }
    if (!granted.has(name + ':kasia') && !(await allowApp(name, rec))) { post({ kb: KB, type: 'kasia.denied' }); return; }
    tellMe(name, post);
    try {
      if (chainPrep) await chainPrep.catch(() => {});                 // a lane app's start (SOONER) may be connecting already
      if (!kaspa) kaspa = await loadKaspa();
      if (!rpc) { S.phase = 'connecting to a ' + esc(rec.network) + ' node...'; bar(); rpc = await connectNode(kaspa, rec.network, { urls: pinsOf(rec), storage: localStore() }); S.node = new URL(rpc.url).host; }
      S.nodesFrom = nodeSourceNote(pinsOf(rec), valuePinsOf(rec));
      const posKey = 'kb.kasia.pos.' + S.me;
      if (!live()) return;
      // Kasia reads no lane, but what it signs still rests on the node's chain: a second node must confirm it before anything is sent (host.js)
      findWitness(rec.network, false, pinsOf(rec));
      if (!kasiaXc) { kasiaXc = createCrossCheck({ rpc, witness: () => witness }); kasiaXc.start(); }
      if (!privateKeyHex) { post({ kb: KB, type: 'kasia.denied' }); S.phase = '<span class="bad">Kasia messages need your key in this page to open them: with the signer window or a wallet extension they cannot be read here yet</span>'; bar(); return; }
      const kh = await hostKasia({ rpc, me: S.me, privateKeyHex, post, log: t => console.info(t),
        store: { get: () => JSON.parse(localStorage.getItem(posKey)), set: v => { try { localStorage.setItem(posKey, JSON.stringify(v)); } catch { /* off */ } } },
        onStatus: s => { if (!live()) return; S.phase = s.phase === 'live' ? '<span class="ok">reading Kasia messages from the chain</span> (no indexer)' : esc(s.phase); bar(); } });
      if (!live()) { kh.stop(); return; }
      kasiaHost = kh;
    } catch (err) { if (live()) { S.phase = '<span class="bad">' + esc(err.message || err) + '</span>'; bar(); } }
    } finally { if (kasiaStarting === f) kasiaStarting = null; }
  } else if (m.type === 'kasia.send') {
    const reply = r => post({ kb: KB, type: 'sent', id: m.id, ...r });
    if (!hasCap(rec, 'kasia') || !granted.has(name + ':kasia') || !S.me || !kasiaOn(name, rec)) {   // (until the twentieth review this called kasiaDnsOk, gone since 7e4bd19: every Kasia send threw)
      reply({ ok: false, error: 'not allowed' }); return; }
    const req = { kind: m.kind, to: String(m.to || ''), alias: String(m.alias || ''), theirAlias: m.theirAlias == null ? null : String(m.theirAlias), text: m.text };
    const why = kasiaRefusal(req);
    if (why) { reply({ ok: false, error: why }); return; }
    if (confirming) { reply({ ok: false, error: 'another request is waiting for you' }); return; }
    // ALMOST READY (above): the second node is waited for in the dialog, then checked as before
    const pre = await holdUntil(name, () => signGate({ lane: true, host: true, checked: true, witness: witness === false ? false : witness ? true : null, crossChecked: !!(kasiaXc && kasiaXc.ok) }),
      { live, again: () => { if (rpc) findWitness(rec.network, true, pinsOf(rec)); } });
    if (!pre.ok) { reply({ ok: false, error: pre.error }); return; }
    const solo = crossCheckRefusal({ witness, crossChecked: !!(kasiaXc && kasiaXc.ok) });
    if (solo) { reply({ ok: false, error: 'not cross-checked: ' + solo }); return; }
    if (confirming) { reply({ ok: false, error: 'another request is waiting for you' }); return; }
    confirming = true;
    let ok = false; try { ok = await confirmKasia(name, req); } finally { confirming = false; }
    if (!ok || !live()) { reply({ ok: false, error: 'you cancelled it' }); return; }
    if (!kasiaXc || !kasiaXc.ok) { reply({ ok: false, error: 'the node is no longer cross-checked by a second node: nothing was sent' }); return; }
    try {
      const { payload, payments } = kasiaPayload(req);
      const r = await (await nativeSender(rec)).sendPayload(payload, payments);
      reply({ ok: true, txId: r.txId });
    } catch (err) { reply({ ok: false, error: String((err && err.message) || err).slice(0, 160) }); }
  }
});

// ---- the wallet
// Where the key is (docs/signer.md): `outside`, a signer window on a site of its own (popsigner.js) or a wallet extension (extsigner.js), which this
// page asks to sign each transaction it builds; or, when neither is chosen, `privateKeyHex`, in this page (login.js).
let privateKeyHex = null, outside = null;
let signerUrl = null, signerWin = null;   // the signer window's address (signer.json, served with this page), and its wallet once made
const senders = new Map();
const dropSenders = () => { for (const s of senders.values()) if (s.stop) s.stop(); senders.clear(); if (native && native.stop) native.stop(); };
let loggingIn = null;                 // the one login panel open (an app asking again waits for it; it never opens a second)
// the signer window logged out or was closed: so is this page (the next order asks to log in again, with a click that can open it)
const walletGone = () => { if (!outside || outside.isOpen()) return; outside = null; S.me = null; dropSenders(); bar(); };
const KASTLE_WARNING = 'Kastle passes on requests that any app open here sends, as if this page sent them, so an app can make Kastle ask you to sign anything, past the checks of this page. Use it only if you will approve in Kastle nothing you did not just ask for here.';
/** The places a key can be, other than this page: the signer window (if this build has one) and the wallet extensions found. */
function outsideChoices() {
  const list = [];
  const sw = signerWindowWarning();
  if (signerUrl) list.push({ id: 'window', title: 'Signer window', text: 'Your key stays in a window of its own, on another site (' + new URL(signerUrl).host + '). Apps and this page never see it.' + (sw ? ' ' + sw : '') });
  // KasWare first. KASTLE IS NOT RECOMMENDED (ninth review): its content script passes on wallet requests any window posts to this page, an app's frame
  // included, as this page's own (extsigner.js), so an app can make Kastle ask the person to sign what it likes, past this page's limits (the grant,
  // the order checks, the secret check). Since the thirteenth review it is NOT offered (extsigner.js offeredExtensions), except on a developer's device
  // with browser storage kb.dev.kastle = 1, and there still last, marked so, after the warning and a second click (chooseWallet).
  const dev = (() => { try { return window.localStorage.getItem(KASTLE_DEV_KEY) === '1'; } catch { return false; } })();
  for (const x of offeredExtensions(findExtensions(window), { dev }).sort((a, b) => (a.kind === 'kastle') - (b.kind === 'kastle'))) list.push({ id: x.kind, title: x.label + ' extension' + (x.kind === 'kastle' ? ' (not recommended)' : ''), ext: x,
    text: x.kind === 'kastle' ? KASTLE_WARNING : 'Your key stays in the ' + x.label + ' wallet extension, which shows each order before it signs.' });
  return list;
}
/** Ask where the key should be. Resolves { w, address } (an outside wallet, connected), 'page', or null (closed). Each choice is a click, which the
 * signer window needs (a pop-up opens only from one). */
function chooseWallet(list) {
  confirming = true;
  return new Promise(resolve => {
    const d = $('wchoose'), box = $('w-list'), msg = $('w-msg');
    msg.textContent = '';
    let settled = false;                                                // (a window still logging in when another choice is made is ignored)
    const done = v => { if (settled) return; settled = true; d.onclose = null; d.close(); confirming = false; resolve(v); };
    const btn = (title, text, onclick) => { const b = document.createElement('button'); b.className = 'big'; const t = document.createElement('b'); t.textContent = title; const sp = document.createElement('span'); sp.textContent = text; b.append(t, sp); b.onclick = onclick; return b; };
    box.replaceChildren(...list.map(c => btn(c.title, c.text, async () => {
      // Kastle (outsideChoices): the warning again, and a second click to go on
      if (c.ext && c.ext.kind === 'kastle' && !c.armed) { c.armed = true; msg.textContent = KASTLE_WARNING + ' Click Kastle again to use it anyway.'; return; }
      try {
        const w = c.id === 'window' ? (signerWin = signerWin || signerWindow({ url: signerUrl, network: 'testnet-10', onGone: walletGone })) : extensionWallet(c.ext.kind, c.ext.provider, 'testnet-10');
        msg.textContent = c.id === 'window' ? 'Log in in the signer window...' : 'Answer ' + c.ext.label + '...';
        const address = await w.connect();                              // (the signer window opens at once, inside this click)
        if (settled) { if (w.kind !== 'window') w.close(); return; }
        done({ w, address });
      } catch (e) { msg.textContent = String((e && e.message) || e); }
    })), btn('Key in this page', SHARED_WARNING ? 'Not recommended on this browser. ' + SHARED_WARNING : 'The wallet panel of this page: your key is kept in this page.', () => done('page')));
    $('w-close').onclick = () => done(null);
    d.onclose = () => { confirming = false; resolve(null); };
    d.showModal();
  });
}
async function login() {
  if (S.me) return;
  if (loggingIn) return loggingIn;
  if (confirming) return;                                             // another dialog is open: no login panel on top of it
  loggingIn = (async () => {
    const list = outsideChoices();
    if (list.length) {
      const c = await chooseWallet(list);
      if (!c) return;
      if (c !== 'page') { outside = c.w; privateKeyHex = null; S.me = c.address; dropSenders(); native = null; bar(); return; }
    }
    const r = await showLogin('testnet-10');
    if (!r) return;                                                   // closed without logging in
    outside = null; privateKeyHex = r.privateKeyHex; S.me = r.address; dropSenders(); native = null; bar();
  })().finally(() => { loggingIn = null; });
  return loggingIn;
}
async function senderFor(rec) {
  const k = rec.lane.subnetworkId;
  if (!senders.has(k)) {
    const s = outside                                                 // into this app's lane only
      ? createSender({ kaspa, rpc, network: rec.network, lane: k, address: S.me, sign: signWith(kaspa, outside, { app: current, lane: k }) })
      : createSender({ kaspa, rpc, privateKeyHex, network: rec.network, lane: k, onReplaced: onRaised, allowRaise: mayRaise });
    await s.refreshFeerate(); await s.refreshUtxos();
    senders.set(k, s);
  }
  return senders.get(k);
}
let native = null;
async function nativeSender(rec) {                      // ordinary transactions (no lane): Kasia's
  if (!native) { native = createSender({ kaspa, rpc, privateKeyHex, network: rec.network }); await native.refreshFeerate(); await native.refreshUtxos(); }
  return native;
}
// ---- ALMOST READY, AND WHAT TO DO (ux.js, 2 Dec 2026). One dialog, #hold: while a request to sign waits for something that passes by itself,
// it says what, counts the seconds, shows the loading steps, and has Cancel; it closes by itself when the wait is over, and the person's approval
// is asked as before. A wait that runs out (HOLD_WAIT_MS), and a refusal waiting does not change, say what happened, why that protects the
// person, and offer what to do (Reload, the Nodes panel, Reset chain checks). Only one dialog at a time, as before.
const gateOf = (f, rec) => ({ lane: !!rec.lane, hostErr: hostFailed && hostFailed.frame === f ? hostFailed.why : null, host: !!host, halted: !!(host && host.halted), haltBy: host && host.stats ? host.stats.lieBy : null,
  pinBroke, checked: !!(host && host.checked), witness: witness === false ? false : witness ? true : null, crossChecked: !!(host && host.crossChecked) });
const ACT_LABEL = { reload: 'Reload', nodes: 'Pin your own nodes', reset: 'Reset chain checks' };
const POKE = new Set(['chain', 'uncovered', 'unconfirmed', 'stale', 'stalled', 'clock', 'view']);   // waits a lane check asked for now may end sooner
function holdForm({ title, text, why = '', tech = '', busy = false }) {
  $('h-title').textContent = title; $('h-text').textContent = text; $('h-why').textContent = why; $('h-why').hidden = !why;
  $('h-bar').hidden = !busy; $('h-steps').replaceChildren(); $('h-steps').hidden = true;
  $('h-tech').textContent = tech; $('h-det').hidden = !tech; $('h-det').open = false;
}
async function holdUntil(name, gate, { live, poke = null, again = null, timeoutMs = HOLD_WAIT_MS } = {}) {
  const g0 = gate();
  if (g0.kind === 'ok') return { ok: true };
  if (g0.kind === 'refuse') { showRefusal(name, g0.code, g0.error); return { ok: false, error: g0.error }; }
  if (confirming) return { ok: false, error: 'another request is waiting for you' };
  confirming = true;
  const d = $('hold'); let stop = false, lastAgain = 0, poking = null;
  holdForm({ title: name + NAME_END + ' asks you to sign', text: 'Almost ready: ' + g0.text + '\u2026', why: 'You will still see the order and approve it before anything is signed.', busy: true });
  const cancel = document.createElement('button'); cancel.textContent = 'Cancel'; cancel.onclick = () => { stop = true; };
  $('h-acts').replaceChildren(cancel);
  d.onclose = () => { if (!d.open) stop = true; };   // (Escape; a close event still queued from the dialog's last use finds it open again, and is ignored)
  let shown = false;   // (HOLD_QUIET_MS) shown only once the wait has lasted a moment: a wait that passes at once flashes nothing
  const r = await waitFor({ gate, timeoutMs, cancelled: () => stop || !live(), onWait: (g, ms) => {
    if (!shown && ms >= HOLD_QUIET_MS) { shown = true; d.showModal(); }   // (its text and the pokes below run from the start)
    const steps = P.clock && progress().lane ? P.clock.stamp(loadSteps(progress()), Date.now()) : null;
    const step = g.code === 'starting' && steps ? steps.filter(s => s.state === 'active').pop() : null;   // still loading: say which step
    $('h-text').textContent = 'Almost ready: ' + g.text + (step ? ' (' + step.label.charAt(0).toLowerCase() + step.label.slice(1) + ')' : '') + ', ' + Math.round(ms / 1000) + ' s\u2026';
    if (steps) { $('h-steps').hidden = false; drawSteps($('h-steps'), steps); }
    if (g.code === 'none' && again && Date.now() - lastAgain > 15000) { lastAgain = Date.now(); again(); }   // no second node: look again
    if (poke && !poking && POKE.has(g.code)) poking = Promise.resolve().then(poke).catch(() => {}).finally(() => { poking = null; });
  } });
  d.onclose = null; if (d.open) d.close(); confirming = false;
  if (r.ok) return { ok: true };
  if (r.cancelled) return { ok: false, error: 'you cancelled it' };
  if (r.refused) { showRefusal(name, r.refused.code, r.refused.error); return { ok: false, error: r.refused.error }; }
  const a = timeoutAdvice(r.timedOut.code);
  showInfo({ title: 'Nothing was signed for ' + name + NAME_END, text: a.tip + ' Nothing was signed.', why: 'Try: ' + a.try, acts: a.acts, tech: r.timedOut.error });
  return { ok: false, error: r.timedOut.error + ' (waited ' + Math.round(timeoutMs / 1000) + ' s)' };
}
/** A refusal waiting does not change (ux.js refusalAdvice): what happened, why it protects the person, what to do. None for an app without a lane. */
function showRefusal(name, code, tech) {
  if (code === 'nolane') return;
  const a = refusalAdvice(code, tech);
  showInfo({ title: 'Can\'t sign for ' + name + NAME_END, text: a.what, why: a.why, acts: a.acts, tech });
}
function showInfo({ title, text, why, acts, tech = '' }) {
  if (confirming) return;
  confirming = true;
  const d = $('hold');
  holdForm({ title, text, why, tech });
  const done = () => { d.onclose = null; if (d.open) d.close(); confirming = false; };
  const close = document.createElement('button'); close.textContent = acts.length ? 'Not now' : 'Close'; close.onclick = done;
  const btns = acts.map((act, i) => { const b = document.createElement('button'); b.textContent = ACT_LABEL[act]; if (i === 0) b.className = 'main';
    b.onclick = () => { done(); if (act === 'reload') location.reload(); else if (act === 'nodes') showNodes(); else if (act === 'reset') resetClicked(); }; return b; });
  if (!btns.length) close.className = 'main';
  $('h-acts').replaceChildren(close, ...btns);
  d.onclose = () => { if (!d.open) confirming = false; };
  d.showModal(); (btns[0] || close).focus();
}
/** A warning the person must answer: { title, text, note, ok } -> true only on the (held) yes button. One dialog at a time: with another open, no. */
function askWarning({ title, text, note = '', ok = 'Yes' }) {
  if (confirming) return Promise.resolve(false);
  confirming = true;
  return new Promise(resolve => {
    const d = $('warn');
    $('g-title').textContent = title; $('g-text').textContent = text; $('g-note').textContent = note; $('g-ok').textContent = ok;
    let arm = null;
    const done = v => { if (arm) arm.stop(); d.onclose = null; d.close(); $('g-ok').onclick = $('g-no').onclick = null; confirming = false; resolve(v); };
    $('g-ok').onclick = () => { if (!$('g-ok').disabled) done(true); }; $('g-no').onclick = () => done(false); d.onclose = () => { if (arm) arm.stop(); confirming = false; resolve(false); };
    d.showModal(); $('g-no').focus();
    arm = armButtons(d, [$('g-ok')], { say: t => { $('g-held').textContent = t; } });
  });
}
// Kasia, in every engine (engine.js kasiaWarning): on only for an app, and that version of its code, the person turned it on for, on this device.
// (The key keeps its thirteenth-review name, so a person who turned Kasia on for an app in Chromium is not asked again for the same version.)
const KASIA_ON_KEY = name => 'kb.kasia-dns.' + name;
const kasiaOn = (name, rec) => { try { return localStorage.getItem(KASIA_ON_KEY(name)) === rec.sha256; } catch { return false; } };
async function kasiaAllowed(name, rec) {
  if (kasiaOn(name, rec)) return true;
  const yes = await askWarning({ title: 'Turn Kasia on for ' + name + NAME_END + '?', text: kasiaWarning(), note: 'Kept for this version of the app on this device; a new version asks again.', ok: 'Turn Kasia on for this app' });
  if (yes) try { localStorage.setItem(KASIA_ON_KEY(name), rec.sha256); } catch { /* storage off: asked again next time */ }
  return yes;
}
/** Ask the person to allow an app an ability (once per tab). */
function askAbility(name, what) {
  if (confirming) return Promise.resolve(false);                    // another dialog is open: say no now; the app may ask again
  confirming = true;
  return new Promise(resolve => {
    const d = $('perm');
    $('p-app').textContent = name + NAME_END; $('p-what').textContent = what;
    let arm = null;                                                   // Allow is held until the pointer has come onto the dialog (arm.js)
    const done = ok => { if (arm) arm.stop(); d.onclose = null; d.close(); $('p-ok').onclick = $('p-no').onclick = null; confirming = false; resolve(ok); };
    $('p-ok').onclick = () => { if (!$('p-ok').disabled) done(true); }; $('p-no').onclick = () => done(false); d.onclose = () => { if (arm) arm.stop(); confirming = false; resolve(false); };
    d.showModal(); $('p-no').focus();
    arm = armButtons(d, [$('p-ok')], { say: t => { $('p-held').textContent = t; } });
  });
}
/** In every signing dialog, on a browser where an app's box shares this page's process (engine.js): the same warning as the wallet panel's. */
const SHARED_WARNING = processWarning();
/** Whether an order may be signed unseen here at all (engine.js unseenAllowed): not where an app's box shares this page's process with the key. */
const UNSEEN_OK = unseenAllowed();
const sayShared = id => { const w = outside ? null : SHARED_WARNING; $(id).textContent = w || ''; $(id).hidden = !w; };   // (an outside wallet's key is not here)
/** Show what a Kasia request will send, as the browser will seal it (never text the app wrote about it). */
function confirmKasia(name, r) {
  return new Promise(resolve => {
    const d = $('kconfirm');
    sayShared('k-process');
    $('k-app').textContent = name + NAME_END; $('k-to').textContent = visible(r.to);
    $('k-what').textContent = r.kind === 'handshake'
      ? (r.theirAlias ? 'Accept the conversation (a reply handshake).' : 'Start a conversation (a handshake).') + ' It pays them ' + Number(HANDSHAKE_SOMPI) / 1e8 + ' test KAS, as Kasia does.'
      : 'This encrypted message (only they can read it):';
    $('k-text').textContent = r.kind === 'comm' ? visible(r.text) : '';
    $('k-text').hidden = r.kind !== 'comm';
    let arm = null;
    const done = ok => { if (arm) arm.stop(); d.onclose = null; d.close(); $('k-ok').onclick = $('k-no').onclick = null; resolve(ok); };
    $('k-ok').onclick = () => { if (!$('k-ok').disabled) done(true); }; $('k-no').onclick = () => done(false); d.onclose = () => { if (arm) arm.stop(); resolve(false); };
    d.showModal(); $('k-no').focus();
    arm = armButtons(d, [$('k-ok')], { say: t => { $('k-held').textContent = t; } });
  });
}
function confirmOrder(name, rec, order, secret = null, limit = null) {
  return new Promise(resolve => {
    const d = $('confirm');
    sayShared('c-process');
    $('c-app').textContent = name + NAME_END;
    $('c-lane').textContent = rec.lane.subnetworkId.slice(0, 8);
    if ($('c-feemax')) $('c-feemax').textContent = String(Number(FEE_MAX) / 1e8);
    $('c-order').textContent = visible(JSON.stringify(order, null, 1));
    $('c-kind').textContent = order.t;
    $('c-again').checked = false;
    $('c-secret').textContent = secret ? 'Shown although you said not to ask again: ' + secret + '. Never type your secret phrase or key into an app.' : '';
    $('c-secret').hidden = !secret;
    $('c-limit').textContent = limit ? 'Shown although you said not to ask again: ' + limit + '. Tick the box again to allow more.' : '';
    $('c-limit').hidden = !limit;
    $('c-limits').textContent = grantText();
    // an app that holds any ability (Kasia messages, stored data) never gets "don't ask again": what it signs is public, so each order is read
    // (nor with a wallet extension, which asks about every order itself)
    // (nor where the box shares this page's process with the key: engine.js unseenAllowed)
    $('c-againbox').hidden = !!(rec.caps && rec.caps.length) || !!outside || !UNSEEN_OK;
    // ticking the box: this kind joins the app's grant while the grant still holds; a used-up or expired grant is replaced by a fresh one
    // (one that could not take another order of this size is replaced, or ticking again after its byte budget ran out would change nothing)
    const allow = () => grants.set(name, grantAllow(grants.get(name), order, Date.now()));
    // CLICKJACKING (eleventh review): Sign and the checkbox are held until the pointer has moved onto the dialog and 600 ms have passed (arm.js), and
    // "don't ask again" takes a SECOND, separate step: ticking the box shows a button of its own, held the same way from when it appears; only
    // pressing it makes the grant. A stray click or two cannot both sign and allow what follows unseen.
    let arm = null, armGrant = null, grantOk = false;
    $('c-grantrow').hidden = true; $('c-granted').textContent = 'A second step, so that no stray click allows it:'; $('c-grant').hidden = false;
    $('c-again').onchange = () => {
      grantOk = false;
      if (armGrant) { armGrant.stop(); armGrant = null; }
      $('c-grantrow').hidden = !$('c-again').checked; $('c-grant').hidden = false; $('c-granted').textContent = 'A second step, so that no stray click allows it:';
      if ($('c-again').checked) armGrant = armButtons($('c-grantrow'), [$('c-grant')], { say: t => { if (t) $('c-held').textContent = t; } });
    };
    $('c-grant').onclick = () => {
      if ($('c-grant').disabled || !$('c-again').checked) return;
      grantOk = true; $('c-grant').hidden = true;
      $('c-granted').textContent = 'Allowed once you sign: "' + order.t + '" orders from this app will not be shown ' + grantText() + '.';
    };
    const stopArms = () => { if (arm) arm.stop(); if (armGrant) armGrant.stop(); arm = armGrant = null; $('c-again').onchange = null; $('c-grant').onclick = null; };
    const done = ok => { stopArms(); d.close(); $('c-ok').onclick = $('c-no').onclick = null; if (ok && $('c-again').checked && grantOk) allow(); resolve(ok); };
    $('c-ok').onclick = () => { if (!$('c-ok').disabled) done(true); }; $('c-no').onclick = () => done(false);
    d.onclose = () => { stopArms(); resolve(false); };
    d.showModal(); $('c-no').focus();
    arm = armButtons(d, [$('c-ok'), $('c-again')], { say: t => { $('c-held').textContent = t; } });
  });
}

// ---- the address bar
// An app's address is a path ending in its name: https://<site>/canvas.kaspa (the Arweave manifest's fallback and GitHub Pages' 404.html send any
// path to this page). Moving between apps changes the path without reloading. Old #canvas links still open.
const base = () => location.pathname.replace(/[^/]*$/, '');
const fromPath = () => { const last = decodeURIComponent(location.pathname.split('/').pop() || ''); return /\.kaspa$/i.test(last) ? parseAddress(last) : null; };
const goTo = n => { history.pushState(null, '', base() + (n ? n + NAME_END : '')); route(); };
const go = () => {
  const v = $('addr').value, other = otherRegistry(v), n = parseAddress(v);
  if (other) { S.phase = '<span class="bad">' + esc(v.trim()) + ' is a ' + other + ' name: this browser opens ' + NAME_END + ' names (its own registry)</span>'; bar(); return; }
  goTo(n);
};
$('go').addEventListener('click', go);
$('addr').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
$('homebtn').addEventListener('click', () => goTo(null));
$('nodes').addEventListener('click', showNodes);
$('p-steps').addEventListener('click', () => { stepsOpen = !(stepsOpen === null ? true : stepsOpen); renderProgress(); });
$('p-det').addEventListener('click', () => { detailsOpen = !detailsOpen; bar(); });
setInterval(() => { if (P.app) renderProgress(); }, 1000);          // the seconds on the steps panel
// The bar's Log in: logging in while an app is open is logging in for it (it may then know the address); already logged in, nothing is told.
$('wallet').addEventListener('click', async () => {
  if (S.me && outside && outside.focus) { outside.focus(); return; }   // logged in through the signer window: bring it forward
  const was = !!S.me;
  await login();
  if (!was && S.me && frame && current) { granted.add(current + ':me'); tellMe(current, m => frame.contentWindow.postMessage(m, '*')); }
});
$('home').addEventListener('click', e => { const a = e.target.closest && e.target.closest('a[data-app]'); if (a) { e.preventDefault(); goTo(a.dataset.app); } });
const route = () => {
  const hashName = parseAddress(location.hash.slice(1));
  if (hashName) { history.replaceState(null, '', base() + hashName + NAME_END); }      // an old #canvas link (it wins over the path): the same app at its path
  const n = fromPath(); if (n) open(n); else home();
};
window.addEventListener('popstate', route);
window.addEventListener('hashchange', route);

(async () => {
  // the signer window this build uses, if any (signer.json { url }: a page on another site; docs/signer.md). Without one, extensions or this page.
  // the three files are asked for at once (2 Dec 2026: one after another), and read in the same order as before
  const ask = f => { const p = fetch(f, { cache: 'no-store' }).then(r => r.json()); p.catch(() => {}); return p; };
  const signerP = ask('signer.json'), namesP = ask('names.json'), blockP = ask('blocklist.json');
  try { const sj = await signerP; if (sj && typeof sj.url === 'string' && sj.url) { new URL(sj.url); signerUrl = sj.url; } } catch { /* none */ }
  try { names = (await namesP).names || {}; for (const r of Object.values(names)) if (r && typeof r === 'object') SHIPPED.add(r); }
  catch (e) { S.phase = '<span class="bad">the name list could not be read</span>'; bar(); return; }
  // fails closed: without its blocklist the browser opens nothing
  try { blocklist = parseBlocklist(await blockP); }
  catch (e) { S.phase = '<span class="bad">the blocklist could not be read (' + esc(e.message || e) + '), so nothing is opened</span>'; bar(); return; }
  route();
})();
