// THE KASPA BROWSER (browser.html; README.md): a web page that opens server-free apps by name, in any ordinary browser.
//   1. the name -> the app's record (public/names.json today; a name registry on Kaspa later)
//   2. the app's code from any Arweave gateway, checked against the SHA-256 in its record (the gateway is not trusted)
//   3. run in a sandboxed frame: scripts only, an opaque origin (it cannot read this page, its storage or the key), and no network (a
//      Content-Security-Policy this page puts in front of the app's own HTML)
//   4. the runtime: this page reads the app's lane (feed + lane proofs), and streams the verified orders to the app (src/browser/host.js)
//   5. the wallet: the key stays in this page; an app asks to send an order, and this page shows the person the order itself (never text the
//      app wrote) before signing it, into the app's own lane only.
import { loadKaspa } from '../chain/sdk.js';
import { createSender } from '../chain/sender.js';
import { showLogin } from './login.js';
import { connectNode, connectWitness, hostLane } from './host.js';
import { KB, orderRefusal } from './protocol.js';
import { sealApp, fetchApp, parseAddress, otherRegistry, NAME_END } from './fetch.js';
import { parseBlocklist, nameBlock, hashBlock, visibleEvents, reportUrl } from './blocklist.js';
import { hostKasia, kasiaRefusal, kasiaPayload, HANDSHAKE_SOMPI } from './kasia-host.js';

const $ = id => document.getElementById(id);
const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = { phase: 'starting', node: null, verify: null, lane: null, me: null };
function bar() {
  const parts = [S.phase];
  if (S.verify) parts.push(S.verify);
  if (S.lane) parts.push(S.lane);
  if (S.node) parts.push('node ' + S.node + (S.witness ? ', checked against ' + S.witness : ''));
  $('status').innerHTML = parts.join(' &middot; ');
  $('wallet').textContent = S.me ? S.me.slice(0, 12) + '...' + S.me.slice(-5) : 'Log in';
  const rec = current && names[current];
  $('report').href = reportUrl(rec ? { name: current, sha256: rec.sha256, arweave: rec.arweave } : {});
}

let names = {}, blocklist = null, kaspa = null, rpc = null, witness = null, witnessAsked = false, frame = null, host = null, current = null, sender = null, kasiaHost = null;
const allowed = new Set();            // `${name}:${kind}`: order kinds the person said not to ask about again, until the tab closes
const granted = new Set();            // `${name}:${ability}`: abilities the person allowed an app, until the tab closes
const stopApp = () => { if (host) { host.stop(); host = null; } if (kasiaHost) { kasiaHost.stop(); kasiaHost = null; } if (frame) { frame.remove(); frame = null; } };
/** May this app use this ability? Only if its record lists it (`caps`): an app cannot ask for more than its record says. */
const hasCap = (rec, cap) => !!rec && Array.isArray(rec.caps) && rec.caps.includes(cap);
// what an app keeps between visits (`store`): the browser keeps it for it (a sealed app has no storage of its own), per app and per address
const storeKey = name => 'kb.store.' + name + '.' + S.me;
const STORE_MAX = 2 * 1024 * 1024;

async function home() {
  current = null; stopApp();
  $('addr').value = '';
  const list = Object.entries(names).map(([n, r]) => '<li><a href="' + n + NAME_END + '" data-app="' + n + '">' + n + NAME_END + '</a> <span>' + (r.title || '') + (r.about ? ' &middot; ' + r.about : '') + '</span></li>').join('');
  $('home').innerHTML = '<h1>Kaspa Browser</h1><p>Opens apps that live on Kaspa and Arweave, with no server. The code comes from Arweave and is checked against its record; the app runs in a sealed box with no network; its data is read from its own Kaspa lane and checked with lane proofs; and it can only ask you to sign.</p><ul>' + list + '</ul><p class="dim">Testnet only.</p>';
  $('home').hidden = false;
  S.phase = 'home'; S.verify = S.lane = null; bar();
}

async function open(name) {
  const rec = names[name];
  if (!rec) { S.phase = '<span class="bad">no app named ' + esc(name) + '</span>'; bar(); return; }
  // the blocklist, before anything is fetched: a blocked name, or code with a blocked hash under any name, is not opened
  const blocked = nameBlock(blocklist, name) || hashBlock(blocklist, rec.sha256);
  if (blocked) { stopApp(); current = name; $('home').hidden = true; S.verify = S.lane = null; S.phase = '<span class="bad">' + esc(name) + NAME_END + ' is blocked by this browser\'s list: ' + esc(blocked.reason) + (blocked.added ? ' (' + esc(blocked.added) + ')' : '') + '</span>'; bar(); return; }
  stopApp();
  current = name; $('home').hidden = true; $('addr').value = name + NAME_END;
  S.verify = S.lane = null; S.phase = 'fetching ' + name + ' from Arweave...'; bar();
  let html;
  try {
    const got = await fetchApp(rec, { onTry: src => { S.phase = 'fetching from ' + src + '...'; bar(); } });
    html = got.text;
    S.verify = 'name from the built-in list &middot; <span class="ok">code checked (sha256 ' + rec.sha256.slice(0, 10) + '...)</span> from ' + got.source;
  } catch (e) { S.phase = '<span class="bad">' + (e.message || e) + '</span>'; bar(); return; }
  if (current !== name) return;
  let sealedHtml;
  try { sealedHtml = (await sealApp(html)).html; } catch (e) { S.phase = '<span class="bad">' + esc(name) + NAME_END + ' cannot be run: ' + esc(e.message) + '</span>'; bar(); return; }
  if (current !== name) return;
  frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');               // NOT allow-same-origin: an opaque origin, nothing of this page is reachable
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = rec.title || name;
  frame.srcdoc = sealedHtml;
  $('view').append(frame);
  S.phase = 'starting ' + name; bar();
}

// ---- the app's messages (only from its own frame)
window.addEventListener('message', async e => {
  if (!frame || e.source !== frame.contentWindow) return;
  const m = e.data; if (!m || m.kb !== KB) return;
  const name = current, rec = names[name], post = msg => frame && frame.contentWindow.postMessage(msg, '*');
  if (m.type === 'ready') {
    if (S.me) post({ kb: KB, type: 'me', address: S.me });
    if (host) { host.resend(); return; }
    if (!rec.lane) { S.phase = '<span class="ok">' + esc(name) + ' ready</span>'; bar(); return; }     // an app without a lane of its own (Kasia reads the whole chain)
    try {
      if (!kaspa) kaspa = await loadKaspa();
      if (!rpc) { S.phase = 'connecting to a ' + rec.network + ' node...'; bar(); rpc = await connectNode(kaspa, rec.network); S.node = new URL(rpc.url).host; }
      // a second, independent node for the lane check, found in the background (opening the app never waits for it)
      if (!witnessAsked) { witnessAsked = true; connectWitness(kaspa, rec.network, rpc.url).then(w => { witness = w; S.witness = w ? new URL(w.url).host : null; bar(); }).catch(() => {}); }
      host = await hostLane({ kaspa, rpc, rec, post, log: t => console.info(t), show: ev => visibleEvents(blocklist, ev), witness: () => witness, onStatus: s => {
        if (current !== name) return;
        S.phase = s.phase === 'live' ? '<span class="ok">live</span>, tick ' + s.tick + ', ' + s.events + ' orders' + (s.hidden ? ' (' + s.hidden + ' hidden by the blocklist)' : '') : s.phase;
        const h = s.history;                                           // the lane's history, proven stretch by stretch (src/chain/lanefeed.js)
        const hist = !h ? '' : h.proven === h.stretches ? ', <span class="ok">history proven</span>'
          : ', history: ' + h.proven + ' of ' + h.stretches + ' stretches proven' + (h.gone ? ', <span class="dim">' + h.gone + ' too old to prove (nodes no longer keep those blocks)</span>' : '');
        S.lane = s.lie ? '<span class="bad">lane proof FAILED: ' + s.lie + '</span>' : (s.laneCheck && s.laneCheck.checked ? '<span class="ok">lane proofs ok (' + s.laneCheck.checked + ')</span> via ' + s.source : 'lane via ' + s.source) + hist;
        bar();
      } });
    } catch (err) { S.phase = '<span class="bad">' + (err.message || err) + '</span>'; bar(); }
  } else if (m.type === 'login') {
    await login();
    if (S.me) post({ kb: KB, type: 'me', address: S.me });
  } else if (m.type === 'send') {
    const reply = r => post({ kb: KB, type: 'sent', id: m.id, ...r });
    const why = !rec.lane ? 'this app has no lane to send orders into' : orderRefusal(m.order);
    if (why) { reply({ ok: false, error: why }); return; }
    if (!S.me) { await login(); if (!S.me) { reply({ ok: false, error: 'not logged in' }); return; } post({ kb: KB, type: 'me', address: S.me }); }
    const order = JSON.parse(JSON.stringify(m.order));            // exactly what is shown is what is signed
    if (!allowed.has(name + ':' + order.t) && !(await confirmOrder(name, rec, order))) { reply({ ok: false, error: 'you cancelled it' }); return; }
    try {
      const s = await senderFor(rec);
      const r = await s.sendOrder(order);
      reply({ ok: true, txId: r.txId });
    } catch (err) { reply({ ok: false, error: String((err && err.message) || err).slice(0, 160) }); }
  } else if (m.type === 'store.load' || m.type === 'store.save') {
    // ---- `store`: what the app keeps between visits, kept by the browser per app and per address
    if (!hasCap(rec, 'store') || !S.me) return;
    if (m.type === 'store.load') { let v = null; try { v = JSON.parse(localStorage.getItem(storeKey(name))); } catch { /* none */ } post({ kb: KB, type: 'store', value: v }); return; }
    let text; try { text = JSON.stringify(m.value); } catch { return; }
    if (text && text.length <= STORE_MAX) { try { localStorage.setItem(storeKey(name), text); } catch { /* storage full or off */ } }
  } else if (m.type === 'kasia.start') {
    // ---- `kasia`: the person's Kasia messages, opened here with their key, streamed to the app
    if (!hasCap(rec, 'kasia') || kasiaHost) return;
    if (!S.me) { await login(); if (!S.me) return; post({ kb: KB, type: 'me', address: S.me }); }
    if (!granted.has(name + ':kasia') && !(await askAbility(name, 'read and send your Kasia messages. It will see the text of your messages (sealed for your key, opened here), never your key, and it has no network to pass them on.'))) { post({ kb: KB, type: 'kasia.denied' }); return; }
    granted.add(name + ':kasia');
    try {
      if (!kaspa) kaspa = await loadKaspa();
      if (!rpc) { S.phase = 'connecting to a ' + rec.network + ' node...'; bar(); rpc = await connectNode(kaspa, rec.network); S.node = new URL(rpc.url).host; }
      const posKey = 'kb.kasia.pos.' + S.me;
      kasiaHost = await hostKasia({ rpc, me: S.me, privateKeyHex, post, log: t => console.info(t),
        store: { get: () => JSON.parse(localStorage.getItem(posKey)), set: v => { try { localStorage.setItem(posKey, JSON.stringify(v)); } catch { /* off */ } } },
        onStatus: s => { if (current !== name) return; S.phase = s.phase === 'live' ? '<span class="ok">reading Kasia messages from the chain</span> (no indexer)' : s.phase; bar(); } });
    } catch (err) { S.phase = '<span class="bad">' + esc(err.message || err) + '</span>'; bar(); }
  } else if (m.type === 'kasia.send') {
    const reply = r => post({ kb: KB, type: 'sent', id: m.id, ...r });
    if (!hasCap(rec, 'kasia') || !granted.has(name + ':kasia') || !S.me) { reply({ ok: false, error: 'not allowed' }); return; }
    const req = { kind: m.kind, to: String(m.to || ''), alias: String(m.alias || ''), theirAlias: m.theirAlias == null ? null : String(m.theirAlias), text: m.text };
    const why = kasiaRefusal(req);
    if (why) { reply({ ok: false, error: why }); return; }
    if (!(await confirmKasia(name, req))) { reply({ ok: false, error: 'you cancelled it' }); return; }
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
async function login() {
  if (S.me) return;
  const r = await showLogin('testnet-10');
  if (!r) return;                                                     // closed without logging in
  privateKeyHex = r.privateKeyHex; S.me = r.address; bar();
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
/** Ask the person to allow an app an ability (once per tab). */
function askAbility(name, what) {
  return new Promise(resolve => {
    const d = $('perm');
    $('p-app').textContent = name + NAME_END; $('p-what').textContent = what;
    const done = ok => { d.onclose = null; d.close(); $('p-ok').onclick = $('p-no').onclick = null; resolve(ok); };
    $('p-ok').onclick = () => done(true); $('p-no').onclick = () => done(false); d.onclose = () => resolve(false);
    d.showModal();
  });
}
/** Show what a Kasia request will send, as the browser will seal it (never text the app wrote about it). */
function confirmKasia(name, r) {
  return new Promise(resolve => {
    const d = $('kconfirm');
    $('k-app').textContent = name + NAME_END; $('k-to').textContent = r.to;
    $('k-what').textContent = r.kind === 'handshake'
      ? (r.theirAlias ? 'Accept the conversation (a reply handshake).' : 'Start a conversation (a handshake).') + ' It pays them ' + Number(HANDSHAKE_SOMPI) / 1e8 + ' test KAS, as Kasia does.'
      : 'This encrypted message (only they can read it):';
    $('k-text').textContent = r.kind === 'comm' ? r.text : '';
    $('k-text').hidden = r.kind !== 'comm';
    const done = ok => { d.onclose = null; d.close(); $('k-ok').onclick = $('k-no').onclick = null; resolve(ok); };
    $('k-ok').onclick = () => done(true); $('k-no').onclick = () => done(false); d.onclose = () => resolve(false);
    d.showModal();
  });
}
function confirmOrder(name, rec, order) {
  return new Promise(resolve => {
    const d = $('confirm');
    $('c-app').textContent = name + NAME_END;
    $('c-lane').textContent = rec.lane.subnetworkId.slice(0, 8);
    $('c-order').textContent = JSON.stringify(order, null, 1);
    $('c-kind').textContent = order.t;
    $('c-again').checked = false;
    const done = ok => { d.close(); $('c-ok').onclick = $('c-no').onclick = null; if (ok && $('c-again').checked) allowed.add(name + ':' + order.t); resolve(ok); };
    $('c-ok').onclick = () => done(true); $('c-no').onclick = () => done(false);
    d.onclose = () => resolve(false);
    d.showModal();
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
$('wallet').addEventListener('click', async () => { await login(); if (frame && S.me) frame.contentWindow.postMessage({ kb: KB, type: 'me', address: S.me }, '*'); });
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
