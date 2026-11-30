// THE KASPA BROWSER (browser.html; README.md): a web page that opens server-free apps by name, in any ordinary browser.
//   1. the name -> the app's record: `name.kaspa` from public/names.json (a name registry on Kaspa later); `name.k` from dotK, a second
//      namespace on Kaspa itself, checked on the browser's own node (dotk.js), and labelled as such in the bar
//   2. the app's code from any Arweave gateway, checked against the SHA-256 in its record (the gateway is not trusted)
//   3. run in a sandboxed frame: scripts only, an opaque origin (it cannot read this page, its storage or the key), and no network (a
//      Content-Security-Policy this page puts in front of the app's own HTML)
//   4. the runtime: this page reads the app's lane (feed + lane proofs), and streams the verified orders to the app (src/browser/host.js)
//   5. the wallet: the key stays in this page; an app asks to send an order, and this page shows the person the order itself (never text the
//      app wrote) before signing it, into the app's own lane only.
import { loadKaspa } from '../chain/sdk.js';
import { createSender } from '../chain/sender.js';
import { showLogin, sandboxAddress } from './login.js';
import { connectNode, connectWitness, hostLane } from './host.js';
import { KB, orderRefusal, secretInOrder, pageMarkup } from './protocol.js';
import { sealApp, fetchApp, parseAddress, otherRegistry, NAME_END } from './fetch.js';
import { parseBlocklist, nameBlock, hashBlock, visibleEvents, reportUrl } from './blocklist.js';
import { hostKasia, kasiaRefusal, kasiaPayload, HANDSHAKE_SOMPI } from './kasia-host.js';
import { parseKAddress, resolveK, nodeOfRpc, K_END, DOTK_NETWORK } from './dotk.js';
import { newGrant, grantCovers, grantRefusal, grantTake, grantSettle, grantText } from './grant.js';

// A copy opened from a gateway by path (<gateway>/<id>/..., as arweave.net serves it) shares its web origin with everything on Arweave, any page of
// which could open or frame this tab and read what is typed into it. So before anything else it moves to its id's own sandbox subdomain at the same
// gateway, as turbo-gateway.com and ar.io do by themselves (login.js sandboxAddress).
{ const to = typeof location !== 'undefined' ? sandboxAddress(location) : null; if (to) { location.replace(to); throw new Error('moving to this version\'s own subdomain: ' + to); } }
const $ = id => document.getElementById(id);
const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Trusted Types, where the browser has them (index.html's policy requires them for every HTML sink): the page writes markup in two places only, both
// built from escaped text (esc), and the app's sealed HTML into its frame. Markup that slipped past escaping and would make a frame, a script, a
// handler or a link to script is refused rather than written: a srcdoc frame it made would be of this page's origin and could run script, because
// the page's script policy must allow inline scripts (every app's frame inherits it). Without Trusted Types, escaping is the only guard.
// Only markup is judged (inside a tag), never text, so an escaped node message that happens to read "on=" or "javascript:" passes; markup that is
// refused is shown as escaped text instead, so the bar never breaks.
const TT = typeof trustedTypes !== 'undefined' ? trustedTypes : null;
let sealedNow = null;                                                // the one app HTML the app policy lets into a frame
const pageHtml = TT ? TT.createPolicy('kb-page', { createHTML: pageMarkup }) : null;
const appHtml = TT ? TT.createPolicy('kb-app', { createHTML: s => { if (s !== sealedNow) throw new Error('refused: not the sealed app'); return s; } }) : null;
const asHtml = s => (pageHtml ? pageHtml.createHTML(s) : s);
const S = { phase: 'starting', node: null, verify: null, lane: null, me: null };
function bar() {
  const parts = [S.phase];
  if (S.verify) parts.push(S.verify);
  if (S.lane) parts.push(S.lane);
  if (S.node) parts.push('node ' + S.node + (S.witness ? ', checked against ' + S.witness : S.witness === false ? ', <span class="dim">no second node found: not cross-checked</span>' : ', <span class="dim">looking for a second node: not yet cross-checked</span>'));
  $('status').innerHTML = asHtml(parts.join(' &middot; '));
  $('wallet').textContent = S.me ? S.me.slice(0, 12) + '...' + S.me.slice(-5) : 'Log in';
  const rec = current && recOf(current);
  $('report').href = reportUrl(rec ? { name: current, sha256: rec.sha256, arweave: rec.arweave } : {});
}

// An app is known by its id: "canvas" for canvas.kaspa (the list's own names, as before), "canvas.k" for a dotK name. The two never share
// anything (grants, abilities, stored data), so canvas.k cannot pass for canvas.kaspa.
const isK = id => String(id).endsWith(K_END);
const shown = id => (isK(id) ? id : id + NAME_END);
const kRecs = new Map();              // id -> the record a .k name resolved to when it was last opened (looked up again on every open: owners change)
const recOf = id => (isK(id) ? kRecs.get(id) : names[id]);
let names = {}, blocklist = null, kaspa = null, rpc = null, witness = null, witnessAsked = false, frame = null, host = null, current = null, sender = null, kasiaHost = null;
const grants = new Map();             // name -> the person's "don't ask again" for that app: its order kinds and limits (grant.js), until the tab closes
const granted = new Set();            // `${name}:${ability}`: abilities the person allowed an app, until the tab closes ('me': it may know the address)
const BAD_FEEDS = 'kb.badfeeds', BAD_FEED_MS = 3600000;   // a lane feed whose lane failed a check is skipped for an hour (reading from a node instead)
const badFeeds = () => { try { const v = JSON.parse(localStorage.getItem(BAD_FEEDS)) || {}; return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const skipFeed = url => { const v = badFeeds(); v[url] = Date.now() + BAD_FEED_MS; try { localStorage.setItem(BAD_FEEDS, JSON.stringify(v)); } catch { /* off */ } };
let confirming = false;
let sendLine = Promise.resolve();      // the orders being sent, one after another (see 'send')               // one order waits for the person at a time: a second request while one is open is refused, never swapped in
const ABILITY_TEXT = {                // each finishes "It asks to ..."
  me: 'know your address (every app you allow this can recognise you)',
  kasia: 'read and send your Kasia messages (it sees their text, never your key)',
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
let hosting = null, kasiaStarting = null;   // the frame a lane host / a Kasia host is being started for (one at a time, per app)
const stopApp = () => { if (host) { host.stop(); host = null; } if (kasiaHost) { kasiaHost.stop(); kasiaHost = null; } hosting = kasiaStarting = null; if (frame) { frame.remove(); frame = null; } };
/** May this app use this ability? Only if its record lists it (`caps`): an app cannot ask for more than its record says. */
const hasCap = (rec, cap) => !!rec && Array.isArray(rec.caps) && rec.caps.includes(cap);
// what an app keeps between visits (`store`): the browser keeps it for it (a sealed app has no storage of its own), per app and per address
const storeKey = name => 'kb.store.' + name + '.' + S.me;
const STORE_MAX = 2 * 1024 * 1024, STORE_TOTAL = 3 * 1024 * 1024;   // per app; all apps together (a browser keeps about 5 MB a site: the wallet always fits)

async function home() {
  current = null; stopApp();
  $('addr').value = '';
  const list = Object.entries(names).map(([n, r]) => '<li><a href="' + esc(n) + NAME_END + '" data-app="' + esc(n) + '">' + esc(n) + NAME_END + '</a> <span>' + esc(r.title || '') + (r.about ? ' &middot; ' + esc(r.about) : '') + '</span></li>').join('');
  $('home').innerHTML = asHtml('<h1>Kaspa Browser</h1><p>Opens apps that live on Kaspa and Arweave, with no server. The code comes from Arweave and is checked against its record; the app runs in a sealed box with no network; its data is read from its own Kaspa lane and checked with lane proofs; and it can only ask you to sign.</p><ul>' + list + '</ul><p class="dim">Names ending in .k are read from dotK (a name registry on Kaspa) when the name\'s records hold a "kb.app" app record; the bar says which list a name came from. Testnet only.</p>');
  $('home').hidden = false;
  S.phase = 'home'; S.verify = S.lane = null; bar();
}

/** The blocklist's word on an app, before anything is fetched or run: a blocked name, or code with a blocked hash under any name. True if blocked. */
function refuseBlocked(name, sha256) {
  const blocked = nameBlock(blocklist, name) || (sha256 ? hashBlock(blocklist, sha256) : null);
  if (!blocked) return false;
  stopApp(); current = name; $('home').hidden = true; S.verify = S.lane = null; kRecs.delete(name);
  S.phase = '<span class="bad">' + esc(shown(name)) + ' is blocked by this browser\'s list: ' + esc(blocked.reason) + (blocked.added ? ' (' + esc(blocked.added) + ')' : '') + '</span>'; bar();
  return true;
}
/** Where an app's name came from, for the bar: the .kaspa list, or dotK, checked on the node or (when no node could say) on dotK's API's word. */
const nameSource = rec => (rec.from !== 'dotk' ? 'name from the .kaspa list'
  : 'name from dotK (.k), ' + (rec.proof.how === 'node' ? '<span class="ok">its deed and card checked on the node</span>'
    : '<span class="bad">unverified (dotK API)</span> <span class="dim">(' + esc(rec.proof.why) + ')</span>'));
/**
 * A .k name's app record, looked up in dotK and checked on the browser's own node (dotk.js), or null (the bar says why). The node is the one the
 * app's lane will be read from (testnet-10); without one, the name is taken on dotK's API's word, labelled so.
 */
async function lookupK(id) {
  try {
    if (!kaspa) { S.phase = 'loading the Kaspa SDK to check ' + esc(id) + '...'; bar(); kaspa = await loadKaspa(); }
    if (!rpc) { S.phase = 'connecting to a ' + DOTK_NETWORK + ' node to check ' + esc(id) + '...'; bar(); rpc = await connectNode(kaspa, DOTK_NETWORK); S.node = new URL(rpc.url).host; }
  } catch (e) { console.info('no node for dotK: ' + (e.message || e)); }
  if (current !== id) return null;
  S.phase = 'looking up ' + esc(id) + ' in dotK...'; bar();
  try { const rec = await resolveK(id.slice(0, -K_END.length), { node: rpc ? nodeOfRpc(rpc) : null }); kRecs.set(id, rec); return rec; }
  catch (e) { if (current === id) { S.phase = '<span class="bad">' + esc(id) + ': ' + esc(e.message || e) + '</span>'; bar(); } return null; }
}

async function open(name) {
  let rec = isK(name) ? null : names[name];
  if (!rec && !isK(name)) { S.phase = '<span class="bad">no app named ' + esc(name) + '</span>'; bar(); return; }
  if (refuseBlocked(name, rec && rec.sha256)) return;
  stopApp();
  current = name; $('home').hidden = true; $('addr').value = shown(name);
  S.verify = S.lane = null;
  if (isK(name)) {
    kRecs.delete(name);                                             // nothing of an earlier lookup is used: the record is the one read now
    rec = await lookupK(name);
    if (!rec || current !== name || refuseBlocked(name, rec.sha256)) return;
  }
  S.phase = 'fetching ' + esc(shown(name)) + ' from Arweave...'; bar();
  let html;
  try {
    const got = await fetchApp(rec, { onTry: src => { S.phase = 'fetching from ' + esc(src) + '...'; bar(); } });
    html = got.text;
    S.verify = nameSource(rec) + ' &middot; <span class="ok">code checked (sha256 ' + esc(rec.sha256.slice(0, 10)) + '...)</span> from ' + esc(got.source);
  } catch (e) { S.phase = '<span class="bad">' + esc(e.message || e) + '</span>'; bar(); return; }
  if (current !== name) return;
  let sealedHtml;
  try { sealedHtml = (await sealApp(html)).html; } catch (e) { S.phase = '<span class="bad">' + esc(shown(name)) + ' cannot be run: ' + esc(e.message) + '</span>'; bar(); return; }
  if (current !== name) return;
  frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');               // NOT allow-same-origin: an opaque origin, nothing of this page is reachable
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = rec.title || name;
  sealedNow = sealedHtml; frame.srcdoc = appHtml ? appHtml.createHTML(sealedHtml) : sealedHtml;
  $('view').append(frame);
  S.phase = 'starting ' + esc(shown(name)); bar();
}

// ---- the app's messages (only from its own frame)
window.addEventListener('message', async e => {
  if (!frame || e.source !== frame.contentWindow) return;
  const m = e.data; if (!m || m.kb !== KB) return;
  // Everything below may wait (a node, the person). The answer goes only to the frame that asked, and only while it is still the open app: after
  // the person moves on, a late result is stopped and dropped, never attached to the next app (whose frame is another).
  const f = frame, name = current, rec = recOf(name);
  const live = () => frame === f && current === name;
  const post = msg => { if (live()) f.contentWindow.postMessage(msg, '*'); };
  if (m.type === 'ready') {
    tellMe(name, post);                                              // only to an app the person let know who they are
    if (host) { host.resend(); return; }
    if (hosting === f) return;                                      // being started already (a repeated 'ready')
    if (!rec.lane) { S.phase = '<span class="ok">' + esc(name) + ' ready</span>'; bar(); return; }     // an app without a lane of its own (Kasia reads the whole chain)
    hosting = f;
    try {
      if (!kaspa) kaspa = await loadKaspa();
      if (!rpc) { S.phase = 'connecting to a ' + esc(rec.network) + ' node...'; bar(); rpc = await connectNode(kaspa, rec.network); S.node = new URL(rpc.url).host; }
      if (!live()) return;
      // a second, independent node for the lane check, found in the background; the lane waits up to WITNESS_WAIT_MS for it (host.js). `witness`:
      // null while it is being found, false if none was
      if (!witnessAsked) { witnessAsked = true; connectWitness(kaspa, rec.network, rpc.url).then(w => { witness = w || false; S.witness = w ? new URL(w.url).host : false; bar(); }).catch(() => { witness = false; S.witness = false; bar(); }); }
      const now = Date.now(), bad = badFeeds();
      const recUse = { ...rec, lane: { ...rec.lane, feeds: (rec.lane.feeds || []).filter(u => !(bad[u] > now)) } };
      const h = await hostLane({ kaspa, rpc, rec: recUse, post, log: t => console.info(t), show: ev => visibleEvents(blocklist, ev), witness: () => witness, onStatus: s => {
        if (s.lie && s.lieBy === 'feed' && s.source === 'feed') for (const u of recUse.lane.feeds) skipFeed(u);   // only the feed's own failure gets it skipped
        if (!live()) return;
        if (s.lie) S.phase = '<span class="bad">stopped</span>: this app\'s lane failed a check, so it gets no more orders and nothing more is signed for it. Reload to read it again' + (s.lieBy === 'feed' && s.source === 'feed' ? ' (its feed is skipped for an hour; reading every block from a node is slower)' : s.lieBy === 'nodes' ? ' (two nodes disagreed: a reload picks others)' : '') + '.';
        else S.phase = s.phase === 'live' ? '<span class="ok">live</span>, tick ' + s.tick + ', ' + s.events + ' orders' + (s.hidden ? ' (' + s.hidden + ' hidden by the blocklist)' : '') : esc(s.phase);
        const h = s.history;                                           // the lane's history, proven stretch by stretch (src/chain/lanefeed.js)
        const hist = !h ? '' : h.proven === h.stretches ? ', <span class="ok">history proven</span> (every stretch the feed sent)'
          : ', history: ' + h.proven + ' of ' + h.stretches + ' stretches proven' + (h.gone ? ', <span class="dim">' + h.gone + ' too old to prove (nodes no longer keep those blocks)</span>' : '');
        S.lane = s.lie ? '<span class="bad">lane proof FAILED: ' + esc(s.lie) + '</span>' : (s.feedDropped ? '<span class="bad">a feed was caught lying and dropped</span>, ' : '') + (s.laneCheck && s.laneCheck.proofs ? '<span class="ok">lane proofs ok (' + s.laneCheck.proofs + ')</span> via ' + s.source : 'lane via ' + s.source + ', <span class="dim">not yet checked against the chain</span>') + hist;
        const mb = s.mined;                                            // blocks that mined orders from outside the lane, checked as published (lanefeed.js)
        if (!s.lie && mb && (mb.confirmed || mb.old || mb.unchecked)) S.lane += ', mining blocks: ' + mb.confirmed + ' published' + (mb.old ? ', ' + mb.old + ' too old to check' : '') + (mb.unchecked ? ', <span class="dim">' + mb.unchecked + ' not checked (no second node)</span>' : '');
        bar();
      } });
      if (!live()) { h.stop(); return; }                             // the person moved on while it started
      host = h;
    } catch (err) { if (live()) { S.phase = '<span class="bad">' + esc(err.message || err) + '</span>'; bar(); } }
    finally { if (hosting === f) hosting = null; }
  } else if (m.type === 'login') {
    // the app asks who the person is: logging in for it says yes; someone already logged in is asked
    const was = !!S.me;
    if (!S.me) await login();
    if (S.me) await allowApp(name, rec, !was);                      // logging in for it says yes to the address; abilities are asked once
    tellMe(name, post);
  } else if (m.type === 'send') {
    const reply = r => post({ kb: KB, type: 'sent', id: m.id, ...r });
    const why = !rec.lane ? 'this app has no lane to send orders into' : !host || !host.checked ? 'this app\'s lane has not been checked against the chain yet: nothing is signed for it until it has'
      : host.halted ? 'this app\'s lane failed a check: nothing is signed for it until it is read again' : orderRefusal(m.order);
    if (why) { reply({ ok: false, error: why }); return; }
    if (confirming) { reply({ ok: false, error: 'another request is waiting for you' }); return; }
    if (!S.me) { await login(); if (!S.me) { reply({ ok: false, error: 'not logged in' }); return; } }
    if (!live()) return;
    if (confirming) { reply({ ok: false, error: 'another request is waiting for you' }); return; }
    const order = JSON.parse(JSON.stringify(m.order));            // exactly what is shown is what is signed
    // "don't ask again" is a grant with limits (grant.js); it never covers an order that looks like it carries a secret (protocol.js
    // secretInOrder). Either way the order is shown, saying why.
    const g = grants.get(name), covered = grantCovers(g, order.t);
    const secret = covered ? secretInOrder(order) : null, limit = covered && !secret ? grantRefusal(g, Date.now()) : null;
    let hold = null;
    if (!covered || secret || limit) {
      confirming = true;
      let ok = false; try { ok = await confirmOrder(name, rec, order, secret, limit); } finally { confirming = false; }
      if (!ok) { reply({ ok: false, error: 'you cancelled it' }); return; }
    } else hold = grantTake(g, Date.now());                         // its fee is held from the budget until the real fee is known
    const settle = (fee, err) => { if (hold) { grantSettle(g, hold, fee, { submitted: !!(err && err.txId) }); hold = null; } };
    if (!live() || !host || host.halted) { settle(null); reply({ ok: false, error: 'this app\'s lane failed a check, or you left it, while you decided: nothing was signed' }); return; }
    if (!granted.has(name + ':me')) { granted.add(name + ':me'); tellMe(name, post); }   // its order is signed by this address, which is public
    // orders go out one at a time, each checked again right before it is signed: an order waiting behind others is never signed after a halt
    const go = sendLine.then(async () => {
      if (!live() || !host || host.halted) throw new Error('this app\'s lane failed a check, or you left it, before this order went out: nothing was signed');
      return (await senderFor(rec)).sendOrder(order);
    });
    sendLine = go.catch(() => {});
    try { const r = await go; settle(r.fee); reply({ ok: true, txId: r.txId }); }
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
    if (!S.me) { await login(); if (!S.me || !live()) return; }
    if (!granted.has(name + ':kasia') && !(await allowApp(name, rec))) { post({ kb: KB, type: 'kasia.denied' }); return; }
    tellMe(name, post);
    try {
      if (!kaspa) kaspa = await loadKaspa();
      if (!rpc) { S.phase = 'connecting to a ' + esc(rec.network) + ' node...'; bar(); rpc = await connectNode(kaspa, rec.network); S.node = new URL(rpc.url).host; }
      const posKey = 'kb.kasia.pos.' + S.me;
      if (!live()) return;
      const kh = await hostKasia({ rpc, me: S.me, privateKeyHex, post, log: t => console.info(t),
        store: { get: () => JSON.parse(localStorage.getItem(posKey)), set: v => { try { localStorage.setItem(posKey, JSON.stringify(v)); } catch { /* off */ } } },
        onStatus: s => { if (!live()) return; S.phase = s.phase === 'live' ? '<span class="ok">reading Kasia messages from the chain</span> (no indexer)' : esc(s.phase); bar(); } });
      if (!live()) { kh.stop(); return; }
      kasiaHost = kh;
    } catch (err) { if (live()) { S.phase = '<span class="bad">' + esc(err.message || err) + '</span>'; bar(); } }
    } finally { if (kasiaStarting === f) kasiaStarting = null; }
  } else if (m.type === 'kasia.send') {
    const reply = r => post({ kb: KB, type: 'sent', id: m.id, ...r });
    if (!hasCap(rec, 'kasia') || !granted.has(name + ':kasia') || !S.me) { reply({ ok: false, error: 'not allowed' }); return; }
    const req = { kind: m.kind, to: String(m.to || ''), alias: String(m.alias || ''), theirAlias: m.theirAlias == null ? null : String(m.theirAlias), text: m.text };
    const why = kasiaRefusal(req);
    if (why) { reply({ ok: false, error: why }); return; }
    if (confirming) { reply({ ok: false, error: 'another request is waiting for you' }); return; }
    confirming = true;
    let ok = false; try { ok = await confirmKasia(name, req); } finally { confirming = false; }
    if (!ok || !live()) { reply({ ok: false, error: 'you cancelled it' }); return; }
    try {
      const { payload, payments } = kasiaPayload(req);
      const r = await (await nativeSender(rec)).sendPayload(payload, payments);
      reply({ ok: true, txId: r.txId });
    } catch (err) { reply({ ok: false, error: String((err && err.message) || err).slice(0, 160) }); }
  }
});

// ---- the wallet
let privateKeyHex = null;
const senders = new Map();
let loggingIn = null;                 // the one login panel open (an app asking again waits for it; it never opens a second)
async function login() {
  if (S.me) return;
  if (loggingIn) return loggingIn;
  if (confirming) return;                                             // another dialog is open: no login panel on top of it
  loggingIn = (async () => {
    const r = await showLogin('testnet-10');
    if (!r) return;                                                   // closed without logging in
    privateKeyHex = r.privateKeyHex; S.me = r.address; bar();
  })().finally(() => { loggingIn = null; });
  return loggingIn;
}
async function senderFor(rec) {
  const k = rec.lane.subnetworkId;
  if (!senders.has(k)) {
    const s = createSender({ kaspa, rpc, privateKeyHex, network: rec.network, lane: k });   // into this app's lane only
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
/** Text as the person must see it: characters that reorder or hide text (direction overrides, zero-width marks) shown as \u codes, so an order
 * cannot look like something it is not. The order signed is the one built from the app's object, not from this text. */
const visible = t => String(t).replace(/[\p{Cf}\p{Co}\p{Cn}\p{Cs}\u2028\u2029\u0000-\u0008\u000b-\u001f\u007f-\u009f\u115f\u1160\u3164\uffa0]/gu,
  c => { const n = c.codePointAt(0); return n > 0xffff ? '\\u{' + n.toString(16) + '}' : '\\u' + n.toString(16).padStart(4, '0'); });
/** Ask the person to allow an app an ability (once per tab). */
function askAbility(name, what) {
  if (confirming) return Promise.resolve(false);                    // another dialog is open: say no now; the app may ask again
  confirming = true;
  return new Promise(resolve => {
    const d = $('perm');
    $('p-app').textContent = shown(name); $('p-what').textContent = what;
    const done = ok => { d.onclose = null; d.close(); $('p-ok').onclick = $('p-no').onclick = null; confirming = false; resolve(ok); };
    $('p-ok').onclick = () => done(true); $('p-no').onclick = () => done(false); d.onclose = () => { confirming = false; resolve(false); };
    d.showModal();
  });
}
/** Show what a Kasia request will send, as the browser will seal it (never text the app wrote about it). */
function confirmKasia(name, r) {
  return new Promise(resolve => {
    const d = $('kconfirm');
    $('k-app').textContent = shown(name); $('k-to').textContent = visible(r.to);
    $('k-what').textContent = r.kind === 'handshake'
      ? (r.theirAlias ? 'Accept the conversation (a reply handshake).' : 'Start a conversation (a handshake).') + ' It pays them ' + Number(HANDSHAKE_SOMPI) / 1e8 + ' test KAS, as Kasia does.'
      : 'This encrypted message (only they can read it):';
    $('k-text').textContent = r.kind === 'comm' ? visible(r.text) : '';
    $('k-text').hidden = r.kind !== 'comm';
    const done = ok => { d.onclose = null; d.close(); $('k-ok').onclick = $('k-no').onclick = null; resolve(ok); };
    $('k-ok').onclick = () => done(true); $('k-no').onclick = () => done(false); d.onclose = () => resolve(false);
    d.showModal();
  });
}
function confirmOrder(name, rec, order, secret = null, limit = null) {
  return new Promise(resolve => {
    const d = $('confirm');
    $('c-app').textContent = shown(name);
    $('c-lane').textContent = rec.lane.subnetworkId.slice(0, 8);
    $('c-order').textContent = visible(JSON.stringify(order, null, 1));
    $('c-kind').textContent = order.t;
    $('c-again').checked = false;
    $('c-secret').textContent = secret ? 'Shown although you said not to ask again: ' + secret + '. Never type your secret phrase or key into an app.' : '';
    $('c-secret').hidden = !secret;
    $('c-limit').textContent = limit ? 'Shown although you said not to ask again: ' + limit + '. Tick the box again to allow more.' : '';
    $('c-limit').hidden = !limit;
    $('c-limits').textContent = grantText();
    // the person decides looking at this dialog, not the bar: say here when the lane rests on one node's word (no second node, or none yet)
    $('c-xcheck').textContent = witness ? '' : "Not cross-checked: this app's lane is checked against one node only (" + (witness === false ? 'no second node was found' : 'the second node is still being looked for') + '). A node showing a chain of its own could show you a false state of the app.';
    $('c-xcheck').hidden = !!witness;
    // an app that holds any ability (Kasia messages, stored data) never gets "don't ask again": what it signs is public, so each order is read
    $('c-again').closest('label').hidden = !!(rec.caps && rec.caps.length);
    // ticking the box: this kind joins the app's grant while the grant still holds; a used-up or expired grant is replaced by a fresh one
    const allow = () => { const g = grants.get(name); if (g && !grantRefusal(g, Date.now())) g.kinds.add(order.t); else grants.set(name, newGrant(order.t, Date.now())); };
    const done = ok => { d.close(); $('c-ok').onclick = $('c-no').onclick = null; if (ok && $('c-again').checked) allow(); resolve(ok); };
    $('c-ok').onclick = () => done(true); $('c-no').onclick = () => done(false);
    d.onclose = () => resolve(false);
    d.showModal();
  });
}

// ---- the address bar
// An app's address is a path ending in its name: https://<site>/canvas.kaspa, or https://<site>/name.k for a dotK name (the Arweave manifest's
// fallback and GitHub Pages' 404.html send any path to this page). Moving between apps changes the path without reloading. Old #canvas links still open.
const base = () => location.pathname.replace(/[^/]*$/, '');
/** The app id a typed or linked name means: "canvas" (canvas.kaspa), "name.k" (a dotK name), or null. */
const idOf = s => { const k = parseKAddress(s); return k ? k + K_END : parseAddress(s); };
const fromPath = () => { const last = decodeURIComponent(location.pathname.split('/').pop() || ''); return /\.(kaspa|k)$/i.test(last) ? idOf(last) : null; };
const goTo = n => { history.pushState(null, '', base() + (n ? shown(n) : '')); route(); };
const go = () => {
  const v = $('addr').value, other = otherRegistry(v), n = idOf(v);
  if (other) { S.phase = '<span class="bad">' + esc(v.trim()) + ' is a ' + other + ' name: this browser opens ' + NAME_END + ' names (its own list) and .k names (dotK)</span>'; bar(); return; }
  goTo(n);
};
$('go').addEventListener('click', go);
$('addr').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
$('homebtn').addEventListener('click', () => goTo(null));
// The bar's Log in: logging in while an app is open is logging in for it (it may then know the address); already logged in, nothing is told.
$('wallet').addEventListener('click', async () => {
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
  try { names = (await (await fetch('names.json', { cache: 'no-store' })).json()).names || {}; }
  catch (e) { S.phase = '<span class="bad">the name list could not be read</span>'; bar(); return; }
  // fails closed: without its blocklist the browser opens nothing
  try { blocklist = parseBlocklist(await (await fetch('blocklist.json', { cache: 'no-store' })).json()); }
  catch (e) { S.phase = '<span class="bad">the blocklist could not be read (' + esc(e.message || e) + '), so nothing is opened</span>'; bar(); return; }
  route();
})();
