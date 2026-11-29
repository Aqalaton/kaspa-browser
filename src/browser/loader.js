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
import { showLanding } from '../auth.js';
import { connectNode, hostLane } from './host.js';
import { KB, orderRefusal } from './protocol.js';
import { sandboxedHtml, fetchApp, parseAddress, otherRegistry, NAME_END } from './fetch.js';
import { parseBlocklist, nameBlock, hashBlock, visibleEvents, reportUrl } from './blocklist.js';

const $ = id => document.getElementById(id);
const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = { phase: 'starting', node: null, verify: null, lane: null, me: null };
function bar() {
  const parts = [S.phase];
  if (S.verify) parts.push(S.verify);
  if (S.lane) parts.push(S.lane);
  if (S.node) parts.push('node ' + S.node);
  $('status').innerHTML = parts.join(' &middot; ');
  $('wallet').textContent = S.me ? S.me.slice(0, 12) + '...' + S.me.slice(-5) : 'Log in';
  const rec = current && names[current];
  $('report').href = reportUrl(rec ? { name: current, sha256: rec.sha256, arweave: rec.arweave } : {});
}

let names = {}, blocklist = null, kaspa = null, rpc = null, frame = null, host = null, current = null, sender = null;
const allowed = new Set();            // `${name}:${kind}`: order kinds the person said not to ask about again, until the tab closes

async function home() {
  current = null; if (host) { host.stop(); host = null; } if (frame) { frame.remove(); frame = null; }
  $('addr').value = '';
  const list = Object.entries(names).map(([n, r]) => '<li><a href="#' + n + '">' + n + NAME_END + '</a> <span>' + (r.title || '') + (r.about ? ' &middot; ' + r.about : '') + '</span></li>').join('');
  $('home').innerHTML = '<h1>Kaspa Browser</h1><p>Opens apps that live on Kaspa and Arweave, with no server. The code comes from Arweave and is checked against its record; the app runs in a sealed box with no network; its data is read from its own Kaspa lane and checked with lane proofs; and it can only ask you to sign.</p><ul>' + list + '</ul><p class="dim">Testnet only.</p>';
  $('home').hidden = false;
  S.phase = 'home'; S.verify = S.lane = null; bar();
}

async function open(name) {
  const rec = names[name];
  if (!rec) { S.phase = '<span class="bad">no app named ' + esc(name) + '</span>'; bar(); return; }
  // the blocklist, before anything is fetched: a blocked name, or code with a blocked hash under any name, is not opened
  const blocked = nameBlock(blocklist, name) || hashBlock(blocklist, rec.sha256);
  if (blocked) { if (host) { host.stop(); host = null; } if (frame) { frame.remove(); frame = null; } current = name; $('home').hidden = true; S.verify = S.lane = null; S.phase = '<span class="bad">' + esc(name) + NAME_END + ' is blocked by this browser\'s list: ' + esc(blocked.reason) + (blocked.added ? ' (' + esc(blocked.added) + ')' : '') + '</span>'; bar(); return; }
  if (host) { host.stop(); host = null; } if (frame) { frame.remove(); frame = null; }
  current = name; $('home').hidden = true; $('addr').value = name + NAME_END;
  S.verify = S.lane = null; S.phase = 'fetching ' + name + ' from Arweave...'; bar();
  let html;
  try {
    const got = await fetchApp(rec, { onTry: src => { S.phase = 'fetching from ' + src + '...'; bar(); } });
    html = got.text;
    S.verify = 'name from the built-in list &middot; <span class="ok">code checked (sha256 ' + rec.sha256.slice(0, 10) + '...)</span> from ' + got.source;
  } catch (e) { S.phase = '<span class="bad">' + (e.message || e) + '</span>'; bar(); return; }
  if (current !== name) return;
  frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');               // NOT allow-same-origin: an opaque origin, nothing of this page is reachable
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = rec.title || name;
  frame.srcdoc = sandboxedHtml(html);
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
    try {
      if (!kaspa) kaspa = await loadKaspa();
      if (!rpc) { S.phase = 'connecting to a ' + rec.network + ' node...'; bar(); rpc = await connectNode(kaspa, rec.network); S.node = new URL(rpc.url).host; }
      host = await hostLane({ kaspa, rpc, rec, post, log: t => console.info(t), show: ev => visibleEvents(blocklist, ev), onStatus: s => {
        if (current !== name) return;
        S.phase = s.phase === 'live' ? '<span class="ok">live</span>, tick ' + s.tick + ', ' + s.events + ' orders' + (s.hidden ? ' (' + s.hidden + ' hidden by the blocklist)' : '') : s.phase;
        S.lane = s.lie ? '<span class="bad">lane proof FAILED: ' + s.lie + '</span>' : s.laneCheck && s.laneCheck.checked ? '<span class="ok">lane proofs ok (' + s.laneCheck.checked + ')</span> via ' + s.source : 'lane via ' + s.source;
        bar();
      } });
    } catch (err) { S.phase = '<span class="bad">' + (err.message || err) + '</span>'; bar(); }
  } else if (m.type === 'login') {
    await login();
    if (S.me) post({ kb: KB, type: 'me', address: S.me });
  } else if (m.type === 'send') {
    const reply = r => post({ kb: KB, type: 'sent', id: m.id, ...r });
    const why = orderRefusal(m.order);
    if (why) { reply({ ok: false, error: why }); return; }
    if (!S.me) { await login(); if (!S.me) { reply({ ok: false, error: 'not logged in' }); return; } post({ kb: KB, type: 'me', address: S.me }); }
    const order = JSON.parse(JSON.stringify(m.order));            // exactly what is shown is what is signed
    if (!allowed.has(name + ':' + order.t) && !(await confirmOrder(name, rec, order))) { reply({ ok: false, error: 'you cancelled it' }); return; }
    try {
      const s = await senderFor(rec);
      const r = await s.sendOrder(order);
      reply({ ok: true, txId: r.txId });
    } catch (err) { reply({ ok: false, error: String((err && err.message) || err).slice(0, 160) }); }
  }
});

// ---- the wallet
let privateKeyHex = null;
const senders = new Map();
async function login() {
  if (S.me) return;
  const r = await showLanding('testnet-10', { title: 'Kaspa Browser', tag: 'log in once; apps can only ask you to sign' });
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
const go = () => {
  const v = $('addr').value, other = otherRegistry(v), n = parseAddress(v);
  if (other) { S.phase = '<span class="bad">' + v.trim() + ' is a ' + other + ' name: this browser opens ' + NAME_END + ' names (its own registry)</span>'; bar(); return; }
  if (n) location.hash = n; else home();
};
$('go').addEventListener('click', go);
$('addr').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
$('homebtn').addEventListener('click', () => { location.hash = ''; home(); });
$('wallet').addEventListener('click', async () => { await login(); if (frame && S.me) frame.contentWindow.postMessage({ kb: KB, type: 'me', address: S.me }, '*'); });
const route = () => { const n = parseAddress(location.hash.slice(1)); if (n) open(n); else home(); };
window.addEventListener('hashchange', route);

(async () => {
  try { names = (await (await fetch('names.json', { cache: 'no-store' })).json()).names || {}; }
  catch (e) { S.phase = '<span class="bad">the name list could not be read</span>'; bar(); return; }
  // fails closed: without its blocklist the browser opens nothing
  try { blocklist = parseBlocklist(await (await fetch('blocklist.json', { cache: 'no-store' })).json()); }
  catch (e) { S.phase = '<span class="bad">the blocklist could not be read (' + esc(e.message || e) + '), so nothing is opened</span>'; bar(); return; }
  route();
})();
