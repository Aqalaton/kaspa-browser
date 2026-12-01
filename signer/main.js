// The signer window (docs/signer.md): the key's page, on a site of its own. The Kaspa Browser's page opens it as a pop-up window; the person logs
// in HERE (the same wallet panel as the browser's, src/browser/login.js), and the browser's page is told only the address. Asked to sign, this page
// reads the order out of the transaction itself (src/signer/txcheck.js readLaneTx) and shows it, with its lane and exact fee, and signs only a lane
// order that spends this wallet's own coins and pays nobody. "Don't ask again" is a grant kept HERE, with the browser's limits (src/browser/grant.js).
//
// Who may ask: only the window that opened this one (window.opener), and only while it is at an origin on this signer's list (ALLOW, fixed when the
// signer is built: vite.signer.config.js). The opener names its origin in the address (#from=); messages are posted only to that origin, so a page
// at another origin that opened this window with someone else's #from gets nothing, and its messages (whose origin the browser stamps) are ignored.
import { loadKaspa } from '../src/chain/sdk.js';
import { showLogin } from '../src/browser/login.js';
import { readLaneTx, SIGNER_PROTOCOL } from '../src/signer/txcheck.js';
import { visible, secretInOrder } from '../src/browser/protocol.js';
import { newGrant, grantCovers, grantRefusal, grantTake, grantSettle, grantText, orderBytes } from '../src/browser/grant.js';

/* global __KB_SIGNER_ALLOW__ */
const ALLOW = typeof __KB_SIGNER_ALLOW__ !== 'undefined' ? __KB_SIGNER_ALLOW__ : [];
const NETWORK = 'testnet-10';
const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const kas = s => (Number(s) / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
const say = (...nodes) => { $('state').replaceChildren(...nodes); };

const from = new URLSearchParams(location.hash.slice(1)).get('from') || '';
let kaspa = null, key = null, me = null, mySpk = null, busy = false, asking = 0;
const grants = new Map();                        // `${lane}:${kind}` -> grant (grant.js), until this window closes
const post = m => { try { window.opener.postMessage({ kbs: SIGNER_PROTOCOL, ...m }, from); } catch { /* the opener is gone */ } };

function showState() {
  const p = el('p', null); p.style.margin = '0';
  if (!me) p.append(el('span', 'Working for '), el('b', from), el('span', '. Not logged in: the browser asks you to when an app wants your address or a signature.', 'dim'));
  else {
    p.append(el('span', 'Logged in as '), el('span', me.slice(0, 16) + '...' + me.slice(-6), 'mono'), el('span', ', for '), el('b', from), el('span', '.'));
    const out = el('button', 'Log out'); out.style.marginTop = '10px';
    out.onclick = () => { key = null; me = null; mySpk = null; grants.clear(); post({ type: 'bye' }); showState(); };
    const note = el('p', 'Your key is in this window only: the browser\'s page and its apps never see it. Keep this window open while you use apps; closing it logs you out of them.', 'dim');
    note.style.margin = '8px 0 0';
    say(p, note, out); return;
  }
  say(p);
}

/** Show the order and wait for the person: true to sign. `note`: why it is shown although "don't ask again" was ticked. */
function ask({ order, fee, lane }, app, note) {
  return new Promise(resolve => {
    asking++; document.title = '(Sign?) Kaspa signer';
    $('a-title').textContent = (app || 'An app') + ' asks you to sign';
    $('a-from').textContent = 'Asked by ' + from + (app ? ' for the app it calls "' + app + '" (its own name for it: what matters is the lane and the order).' : '.');
    $('a-lane').textContent = lane;
    $('a-fee').textContent = kas(fee) + ' test KAS (exactly)';
    $('a-addr').textContent = me;
    $('a-order').textContent = visible(JSON.stringify(order, null, 1));
    $('a-note').textContent = note || ''; $('a-note').hidden = !note;
    $('a-kind').textContent = order.t; $('a-limits').textContent = grantText().replace('closing the tab', 'closing this window');
    $('a-again').checked = false;
    $('ask').hidden = false;
    try { window.focus(); } catch { /* a browser may not allow it */ }
    $('a-ok').focus();
    const done = ok => { $('a-ok').onclick = $('a-no').onclick = null; $('ask').hidden = true; asking--; document.title = 'Kaspa signer'; resolve(ok); };
    $('a-ok').onclick = () => done(true);
    $('a-no').onclick = () => done(false);
  });
}

function logSigned(order, fee, unseen) {
  $('done').hidden = false;
  const li = el('li', (unseen ? 'without asking: ' : '') + order.t + ', fee ' + kas(fee) + ' test KAS');
  $('log').prepend(li);
  while ($('log').children.length > 30) $('log').lastChild.remove();
}

async function hello(m) {
  if (m.network !== NETWORK) return { error: 'this signer is for ' + NETWORK + ' only' };
  if (!key) {
    const r = await showLogin(NETWORK, { warn: false });
    if (!r) return { error: 'you closed the wallet without logging in', code: 'closed' };
    key = new kaspa.PrivateKey(r.privateKeyHex); me = r.address;
    const s = kaspa.payToAddressScript(me);
    mySpk = Number(s.version).toString(16).padStart(4, '0') + String(s.script).toLowerCase();
    showState();
  }
  return { address: me };
}

async function sign(m) {
  if (m.network !== NETWORK) return { error: 'this signer is for ' + NETWORK + ' only' };
  if (!key) return { error: 'not logged in to the signer window', code: 'closed' };
  let r;
  try { r = readLaneTx(m.tx, { spk: mySpk, lane: /^[0-9a-f]{40}$/i.test(String(m.lane)) ? m.lane : null }); }
  catch (e) { return { error: 'the signer refused it: ' + e.message }; }
  const app = String(m.app || '').slice(0, 40).replace(/[^\w.-]/g, '');
  const gk = r.lane + ':' + r.order.t, g = grants.get(gk), bytes = orderBytes(r.order);
  const covered = grantCovers(g, r.order.t), secret = covered ? secretInOrder(r.order) : null, limit = covered && !secret ? grantRefusal(g, Date.now(), r.fee, bytes) : null;
  let unseen = false;
  if (!covered || secret || limit) {
    const note = secret ? 'Shown although you said not to ask again: ' + secret + '. Never type your secret phrase or key into an app.' : limit ? 'Shown although you said not to ask again: ' + limit + '.' : '';
    if (!(await ask(r, app, note))) return { error: 'you cancelled it' };
    if (!key) return { error: 'you logged out', code: 'closed' };
    if ($('a-again').checked) { if (g && !grantRefusal(g, Date.now(), r.fee, bytes)) g.kinds.add(r.order.t); else grants.set(gk, newGrant(r.order.t, Date.now())); }
  } else {
    // signed without showing: the fee is exact here (the transaction says it), so it is counted at once
    grantSettle(g, grantTake(g, Date.now(), r.fee, bytes), r.fee, { submitted: true });
    unseen = true;
  }
  const tx = kaspa.Transaction.deserializeFromSafeJSON(m.tx);
  const signed = kaspa.signTransaction(tx, [key], true);
  logSigned(r.order, r.fee, unseen);
  return { tx: signed.serializeToSafeJSON() };
}

(async () => {
  // never in a frame: a page that framed this one could lay its own picture over the Sign button
  if (window.top !== window.self) { document.body.textContent = 'The Kaspa signer does not run inside another page.'; return; }
  if (!window.opener || !ALLOW.includes(from)) {
    const p = el('p', 'This is the Kaspa signer: open it from the Kaspa Browser (its Log in button). It works only for: ' + (ALLOW.join(', ') || 'no browser yet') + '.');
    p.style.margin = '0'; say(p); return;
  }
  say(el('p', 'Loading the Kaspa SDK...', 'dim'));
  try { kaspa = await loadKaspa(); } catch (e) { say(el('p', 'The Kaspa SDK could not be loaded: ' + (e.message || e), 'bad')); return; }
  showState();
  window.addEventListener('message', async e => {
    if (e.source !== window.opener || e.origin !== from) return;     // only the window that opened this one, at the origin it named
    const m = e.data;
    if (!m || typeof m !== 'object' || m.kbs !== SIGNER_PROTOCOL || !Number.isInteger(m.id)) return;
    if (m.type !== 'hello' && m.type !== 'sign') return;
    const reply = r => post({ type: m.type === 'hello' ? 'hello' : 'signed', id: m.id, ...r });
    if (busy) { reply({ error: 'another request is waiting for you in the signer window' }); return; }
    busy = true;
    try { reply(m.type === 'hello' ? await hello(m) : await sign(m)); }
    catch (err) { reply({ error: String((err && err.message) || err).slice(0, 200) }); }
    finally { busy = false; }
  });
  window.addEventListener('pagehide', () => post({ type: 'bye' }));
  post({ type: 'ready' });
})();
