// The browser's login: a wallet panel that drops down on the right, under the wallet button (README.md). TESTNET ONLY.
// The key stays in this page: kept in memory once unlocked, and saved only if the person chooses, encrypted with their password (PBKDF2-SHA256
// 600,000 rounds, the common recommendation for PBKDF2-SHA256 today -> AES-GCM; a wallet saved with fewer rounds opens and is saved again with 600,000; only the ciphertext and the address are stored). Nothing here is sent anywhere.
// The real login always dims the whole page, the browser's own bar included: an app can only draw inside its box (and has no network).
// Every field says what it needs under itself, as you type; a button is never silently greyed out: pressing it points at what is missing.
// A wallet is a 24-word secret phrase (seed.js: the same words open the same address in other Kaspa wallets); a bare private key still works,
// and a new wallet can be made as just a private key, with no words (keyMadeView: shown once, checked back, then saved like a pasted key).
//   showLogin(network) -> Promise<{ privateKeyHex, address } | null>   (null: closed without logging in)
import { loadKaspa } from '../chain/sdk.js';
import { phraseProblem, walletFromPhrase, newWallet, quizPositions, phraseWords, isSeedWord, suggestWord, keyAddress, newKeyWallet } from './seed.js';
import { processWarning } from './engine.js';

const VAULT = 'kb.vault', OLD_VAULT = 'pmmo.vault.main';          // OLD_VAULT: a login saved by the earlier full-page gate, still read
const ITER = 600_000, FAUCET = 'https://faucet-tn10.kaspanet.io', PW_MIN = 8;
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = u8 => btoa(String.fromCharCode(...u8)), unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } }, del: k => { try { localStorage.removeItem(k); } catch {} } };
const short = a => a.slice(0, 16) + '...' + a.slice(-6);
// A page whose web origin other people's pages share could have a saved wallet read by any of them, so such a copy saves none: GitHub Pages (one
// origin per account), and a gateway serving Arweave data by path (<gateway>/<43-character id>/..., as arweave.net does), whose origin serves
// everything on Arweave. Gateways that move each id to a sandbox subdomain of its own (52 base32 letters, as turbo-gateway.com and ar.io do), and
// Arweave names, which have their own subdomain, are not shared.
// DEDICATED_HOSTS: GitHub Pages origins of an organisation that publishes this browser and NOTHING else (kaspabrowser.github.io, the
// kaspabrowser organisation, 2 Dec 2026). Their origin is shared by no one else's pages, so a wallet may be saved there. The rule that keeps it
// so: never publish any other GitHub Pages site from that organisation (README).
export const DEDICATED_HOSTS = ['kaspabrowser.github.io'];
export const sharedOrigin = (host, path = '/') => (/\.github\.io$/i.test(String(host)) && !DEDICATED_HOSTS.includes(String(host).toLowerCase()))
  || (/^\/[A-Za-z0-9_-]{43}(\/|$)/.test(String(path)) && !/^[a-z2-7]{52}\./i.test(String(host)));
const SHARED_ORIGIN = typeof location !== 'undefined' && sharedOrigin(location.hostname, location.pathname);
/** An Arweave id's sandbox subdomain label, as ar.io gateways name it: the id's 32 bytes in lower-case base32, no padding (52 letters). */
export function sandboxOf(id) {
  const b = Uint8Array.from(atob(String(id).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const A = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0, v = 0, out = '';
  for (const x of b) { v = ((v << 8) | x) & 0xffff; bits += 8; while (bits >= 5) { out += A[(v >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += A[(v << (5 - bits)) & 31];
  return out;
}
/** Where a copy opened by path at a gateway should move to: the same address on its id's own sandbox subdomain; null if it is not such a copy. */
export function sandboxAddress(loc) {
  const m = String(loc.pathname).match(/^\/([A-Za-z0-9_-]{43})(\/|$)/);
  if (!m || loc.protocol !== 'https:' || /\.github\.io$/i.test(loc.hostname) || /^[a-z2-7]{52}\./i.test(loc.hostname)) return null;
  return 'https://' + sandboxOf(m[1]) + '.' + loc.host + loc.pathname + loc.search + loc.hash;
}

// A WALLET AN OLD VERSION LEFT ON A SHARED ORIGIN (twenty-fifth review, 1 Dec 2026). Versions before 1299f63 neither moved to a sandbox subdomain
// nor declined to save on a shared origin: opened at arweave.net/<id>/ they saved the wallet (encrypted with the password) in arweave.net's
// storage, which every page uploaded to Arweave and opened there can read, and try passwords against offline; such a page could also open the
// old copy and read what is typed into it. This page cannot reach that storage from its own subdomain. Only in the moment it runs by path at
// the gateway, before it moves (loader.js), is it on that origin: there, if it finds such a saved wallet, it says the key must be treated as
// exposed and offers to remove the copy, so pages opened later cannot take it. A copy already taken cannot be called back.
export function oldSharedVault({ get = store.get, del = store.del, ask = null, host = '' } = {}) {
  const found = [VAULT, OLD_VAULT].map(k => { try { const v = JSON.parse(get(k)); return v && typeof v === 'object' && v.address ? { key: k, address: String(v.address) } : null; } catch { return null; } }).filter(Boolean);
  if (!found.length) return { found, removed: false };
  const msg = 'A wallet saved by an old version of the Kaspa Browser (before 1299f63) is stored at ' + (host || 'this address') + ', which every page '
    + 'uploaded to Arweave shares: any of them, opened here, could have copied it and can try passwords offline. Treat the key of '
    + found.map(f => f.address).join(' and ') + ' as exposed. It is a testnet key; if you used its recovery phrase anywhere else, move those funds now.\n\n'
    + 'OK removes the saved copy from this shared address, so pages opened later cannot take it (have your phrase or key written down: this cannot be undone). Cancel leaves it.';
  let yes = false; try { yes = !!(ask && ask(msg)); } catch { yes = false; }
  if (yes) found.forEach(f => del(f.key));
  return { found, removed: yes, message: msg };
}

async function deriveKey(password, salt, iter) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const readVault = () => { for (const k of [VAULT, OLD_VAULT]) { try { const v = JSON.parse(store.get(k)); if (v && v.v === 1 && v.address) return { ...v, key: k }; } catch {} } return null; };
/** The saved form of a wallet: the key (and the phrase, if any) encrypted with the password; only the ciphertext and the address are in it. */
export async function sealVault(privateKeyHex, address, password, phrase = null) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(password, salt, ITER), enc.encode(JSON.stringify(phrase ? { k: privateKeyHex, m: phrase } : { k: privateKeyHex }))));
  return { v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct), iter: ITER, address };
}
const saveVault = async (privateKeyHex, address, password, phrase = null) => store.set(VAULT, JSON.stringify(await sealVault(privateKeyHex, address, password, phrase)));
export async function openVaultAll(v, password) {
  try { return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, await deriveKey(password, unb64(v.salt), v.iter), unb64(v.ct)))); }
  catch { throw new Error('Wrong password.'); }                     // AES-GCM refuses anything not encrypted with this password
}
const forget = () => { store.del(VAULT); store.del(OLD_VAULT); };

/** What is wrong with a pasted private key, or null if it has the right shape (64 hex). Spaces and a 0x in front are ignored. */
export function keyProblem(raw) {
  const v = String(raw).replace(/\s+/g, '').replace(/^0x/i, '');
  if (!v) return 'Paste your private key: 64 characters, 0-9 and a-f.';
  const bad = v.match(/[^0-9a-fA-F]/);
  if (/[a-z]{3,}\s+[a-z]{3,}/i.test(String(raw).trim())) return 'This looks like a secret phrase (words), not a private key: choose "Secret phrase" above.';
  if (bad) return 'A private key only has 0-9 and a-f. "' + bad[0] + '" is not allowed.';
  if (v.length !== 64) return 'A private key is 64 characters long. This one has ' + v.length + (v.length < 64 ? ': part of it is missing.' : ': there is extra.');
  return null;
}
const cleanKey = raw => String(raw).replace(/\s+/g, '').replace(/^0x/i, '').toLowerCase();

const CSS = `
#kblogin { position: fixed; inset: var(--kb-top, 56px) 12px auto auto; margin: 0; border: 0; padding: 0; background: transparent; width: 360px; max-width: calc(100vw - 24px);
  max-height: calc(100dvh - var(--kb-top, 56px) - 12px); overflow: auto; color: #ecebe6; font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; animation: kbin .16s ease-out; }
#kblogin::backdrop { background: rgba(6, 6, 10, .55); }
@keyframes kbin { from { opacity: 0; transform: translateY(-8px); } }
@media (prefers-reduced-motion: reduce) { #kblogin { animation: none; } }
#kblogin .card { background: #1c1c24; border: 1px solid #33333e; border-radius: 14px; box-shadow: 0 18px 60px rgba(0,0,0,.55); overflow: hidden; }
#kblogin .bar { display: flex; align-items: center; gap: 8px; padding: 10px 10px 10px 14px; border-bottom: 1px solid #2a2a35; background: #191920; }
#kblogin .dot { width: 18px; height: 18px; border-radius: 50%; background: radial-gradient(circle at 35% 35%, #7ff0e0, #2a9d8f); flex: none; }
#kblogin .brand { font-weight: 650; font-size: 13.5px; }
#kblogin .net { font-size: 11px; color: #ffd28a; background: #2e2516; border: 1px solid #5c4520; border-radius: 99px; padding: 1px 8px; }
#kblogin .x { margin-left: auto; background: none; border: 0; color: #9b9aa6; font-size: 22px; line-height: 1; cursor: pointer; padding: 2px 7px; border-radius: 6px; }
#kblogin .x:hover { background: #2a2a35; color: #ecebe6; }
#kblogin .body { padding: 14px 16px 16px; }
#kblogin .step { font-size: 11.5px; color: #7fd3c8; text-transform: uppercase; letter-spacing: .04em; margin-bottom: 2px; }
#kblogin h2 { margin: 0; font-size: 17px; }
#kblogin .sub { color: #9b9aa6; font-size: 12.5px; margin: 3px 0 12px; }
#kblogin .choice { display: grid; gap: 10px; }
#kblogin .big { text-align: left; background: #24242e; border: 1px solid #33333e; border-radius: 10px; padding: 12px 14px; color: #ecebe6; font: inherit; cursor: pointer; }
#kblogin .big:hover, #kblogin .big:focus-visible { border-color: #49c5b6; background: #262f33; outline: none; }
#kblogin .big b { display: block; font-size: 14.5px; margin-bottom: 2px; }
#kblogin .big span { color: #9b9aa6; font-size: 12.5px; }
#kblogin label { display: block; font-size: 12.5px; color: #b9b8c3; margin: 12px 0 4px; }
#kblogin input[type=password], #kblogin input[type=text] { width: 100%; box-sizing: border-box; background: #0f0f14; color: #ecebe6; border: 1px solid #33333e; border-radius: 8px; padding: 9px 10px; font: inherit; }
#kblogin input:focus { outline: 2px solid #49c5b6; outline-offset: -1px; border-color: transparent; }
#kblogin input.bad { border-color: #e06c6c; }
#kblogin input.bad:focus { outline-color: #e06c6c; }
#kblogin .msg { font-size: 12.5px; min-height: 1.3em; margin-top: 4px; color: #8d8c98; }
#kblogin .msg.bad { color: #ff9a9a; }
#kblogin .msg.good { color: #7ee2b0; }
#kblogin .row { display: flex; gap: 8px; align-items: center; }
#kblogin .row > input { flex: 1; min-width: 0; }
#kblogin a.main { display: block; box-sizing: border-box; text-align: center; text-decoration: none; }
#kblogin button.main, #kblogin a.main { width: 100%; margin-top: 12px; background: #49c5b6; color: #062220; border: 0; border-radius: 9px; padding: 11px; font: inherit; font-weight: 650; cursor: pointer; }
#kblogin button.main:hover, #kblogin a.main:hover { background: #5dd6c7; }
#kblogin button.main[aria-busy=true] { opacity: .6; cursor: progress; }
#kblogin button.small { background: #2a2a35; color: #ecebe6; border: 1px solid #33333e; border-radius: 8px; padding: 8px 12px; font: inherit; font-size: 12.5px; cursor: pointer; white-space: nowrap; }
#kblogin button.small:hover { border-color: #49c5b6; }
#kblogin .link { background: none; border: 0; color: #7fd3c8; padding: 0; font: inherit; font-size: 12.5px; cursor: pointer; text-decoration: underline; }
#kblogin .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; border-radius: 8px; padding: 8px 10px; overflow-wrap: anywhere; }
#kblogin .addr { background: #0f0f14; border: 1px solid #33333e; }
#kblogin .secret { background: #2a1f12; border: 1px solid #6b4a1c; color: #ffd9a3; }
#kblogin .check { display: flex; gap: 9px; align-items: flex-start; margin: 12px 0 0; padding: 9px 10px; border: 1px solid #33333e; border-radius: 8px; font-size: 13px; color: #d8d7e0; cursor: pointer; }
#kblogin .check.bad { border-color: #e06c6c; background: #2a1a1c; }
#kblogin .check input { margin-top: 3px; accent-color: #49c5b6; }
#kblogin .banner { font-size: 12.5px; color: #ff9a9a; background: #2a1a1c; border: 1px solid #5a2d30; border-radius: 8px; padding: 8px 10px; margin-top: 10px; }
#kblogin .banner:empty { display: none; }
#kblogin .note { color: #9b9aa6; font-size: 12px; margin-top: 10px; }
#kblogin .links { display: flex; justify-content: space-between; gap: 10px; margin-top: 12px; flex-wrap: wrap; }
#kblogin a { color: #7fd3c8; }
#kblogin .wordsbox { position: relative; margin-top: 4px; }
#kblogin .words { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 0; padding: 0; list-style: none; }
#kblogin .words li { display: flex; gap: 6px; align-items: baseline; background: #0f0f14; border: 1px solid #33333e; border-radius: 7px; padding: 5px 7px; font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; min-width: 0; }
#kblogin .words li i { font-style: normal; color: #6f6e7a; font-size: 11px; min-width: 1.4em; text-align: right; }
#kblogin .wordsbox.hidden .words { filter: blur(6px); user-select: none; }
#kblogin .reveal { position: absolute; inset: 0; display: grid; place-content: center; gap: 4px; text-align: center; background: rgba(15, 15, 20, .45); border: 0; border-radius: 8px; color: #ecebe6; font: inherit; cursor: pointer; }
#kblogin .reveal b { font-size: 14px; }
#kblogin .reveal span { font-size: 12px; color: #b9b8c3; }
#kblogin .wordsbox:not(.hidden) .reveal { display: none; }
#kblogin .wordsbox .secret { margin: 0; min-height: 58px; font-size: 14px; letter-spacing: .02em; }
#kblogin .wordsbox.hidden .secret { filter: blur(6px); user-select: none; }
#kblogin .big .tag { display: inline; font-size: 11px; font-weight: 600; color: #7fd3c8; margin-left: 6px; }
#kblogin .warn { font-size: 12.5px; color: #ffd9a3; background: #2a1f12; border: 1px solid #6b4a1c; border-radius: 8px; padding: 8px 10px; margin: 0 0 10px; }
#kblogin .tabs { display: grid; grid-template-columns: 1fr 1fr; background: #0f0f14; border: 1px solid #33333e; border-radius: 9px; padding: 3px; gap: 3px; margin-bottom: 4px; }
#kblogin .tabs button { background: none; border: 0; border-radius: 7px; color: #b9b8c3; padding: 7px; font: inherit; font-size: 13px; cursor: pointer; }
#kblogin .tabs button[aria-selected=true] { background: #2a2a35; color: #ecebe6; font-weight: 600; }
#kblogin textarea { width: 100%; box-sizing: border-box; min-height: 92px; resize: vertical; background: #0f0f14; color: #ecebe6; border: 1px solid #33333e; border-radius: 8px; padding: 9px 10px; font: 13.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
#kblogin textarea:focus { outline: 2px solid #49c5b6; outline-offset: -1px; border-color: transparent; }
#kblogin textarea.bad { border-color: #e06c6c; }
#kblogin .quiz { display: grid; grid-template-columns: 1fr; gap: 2px; }
@media (max-width: 480px) {
  #kblogin .words { grid-template-columns: repeat(2, 1fr); }
  #kblogin textarea { font-size: 16px; }
  #kblogin { inset: auto 0 0 0; width: 100%; max-width: 100%; max-height: 92dvh; animation-name: kbup; }
  #kblogin .card { border-radius: 16px 16px 0 0; }
  #kblogin input[type=password], #kblogin input[type=text] { font-size: 16px; }
}
@keyframes kbup { from { opacity: 0; transform: translateY(16px); } }
`;
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v); }
  for (const kid of kids) if (kid != null) el.append(kid);
  return el;
};
let fieldNo = 0;
/** A labelled input with its own message line underneath: say(text, 'bad' | 'good' | '') */
function field(labelText, input, hint = '') {
  const id = 'kbf' + (++fieldNo), msg = h('div', { class: 'msg', id: id + 'm', 'aria-live': 'polite' }, hint);
  input.id = id; input.setAttribute('aria-describedby', id + 'm');
  return {
    input, msg,
    el: h('div', {}, h('label', { for: id }, labelText), input, msg),
    say(text, kind = '') { msg.textContent = text; msg.className = 'msg' + (kind ? ' ' + kind : ''); input.classList.toggle('bad', kind === 'bad'); input.setAttribute('aria-invalid', kind === 'bad' ? 'true' : 'false'); },
  };
}
const busy = (btn, on, text) => { btn.setAttribute('aria-busy', on ? 'true' : 'false'); if (text) btn.textContent = text; };

/** Show the login panel. Resolves { privateKeyHex, address }, or null if the person closes it. `warn`: false in the signer window (signer/),
 * whose page runs no app, so the warning about sharing a process with apps does not apply there. */
export function showLogin(network = 'testnet-10', { warn = true } = {}) {
  if (!document.getElementById('kblogin-css')) document.head.append(h('style', { id: 'kblogin-css' }, CSS));
  const d = h('dialog', { id: 'kblogin', 'aria-label': 'Kaspa wallet' }), card = h('div', { class: 'card' }), body = h('div', { class: 'body' });
  const anchor = document.getElementById('wallet');                 // the panel hangs just under the wallet button
  if (anchor) d.style.setProperty('--kb-top', Math.round(anchor.getBoundingClientRect().bottom + 8) + 'px');
  const ready = loadKaspa();
  const addressOf = async hex => keyAddress(await ready, hex, network);
  return new Promise(resolve => {
    let settled = false;
    const finish = r => { if (settled) return; settled = true; d.close(); d.remove(); resolve(r); };
    card.append(h('div', { class: 'bar' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', { class: 'brand' }, 'Kaspa wallet'),
      h('span', { class: 'net', title: 'Test coins only: never use a key that holds real KAS' }, network), h('button', { class: 'x', 'aria-label': 'Close', onclick: () => finish(null) }, '×')), body);
    d.append(card); document.body.append(d);
    d.addEventListener('cancel', e => { e.preventDefault(); finish(null); });           // Esc
    d.addEventListener('click', e => { if (e.target === d) finish(null); });             // a click outside the panel
    const head = (title, sub, step) => [step ? h('div', { class: 'step' }, step) : null, h('h2', {}, title), h('p', { class: 'sub' }, sub)];
    const show = (...els) => { body.textContent = ''; body.append(...els.flat().filter(Boolean)); const f = body.querySelector('input:not([type=checkbox]), button.big, button.main'); if (f) setTimeout(() => f.focus(), 30); };
    // on a browser where an app's box shares this page's process (engine.js): said before any words or key are typed, and before unlocking
    const sharedWarn = () => { const w = warn ? processWarning() : null; return w ? h('p', { class: 'warn', id: 'kb-process' }, w) : null; };
    const enter = (inputs, go) => { for (const el of inputs) el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } }); };

    // ---- welcome back
    function unlockView(v) {
      const pw = field('Password', h('input', { type: 'password', autocomplete: 'current-password' }));
      const btn = h('button', { class: 'main' }, 'Unlock');
      let tries = 0, waitUntil = 0, timer = 0;
      pw.input.addEventListener('input', () => { if (performance.now() >= waitUntil) pw.say(''); });
      const go = async () => {
        if (btn.getAttribute('aria-busy') === 'true') return;
        if (!pw.input.value) { pw.say('Type the password you chose for this device.', 'bad'); pw.input.focus(); return; }
        if (performance.now() < waitUntil) return;
        busy(btn, true, 'Unlocking...'); pw.say('');
        try {
          const all = await openVaultAll(v, pw.input.value), hex = all.k, address = await addressOf(hex);   // worked out from the key: the stored address is only a label
          if (address !== v.address) throw new Error('This saved login does not match its own key (it was changed). Use "Forget this login", then your words.');
          if (v.key === OLD_VAULT || !(v.iter >= ITER)) { await saveVault(hex, address, pw.input.value, all.m || null); if (v.key === OLD_VAULT) store.del(OLD_VAULT); }
          finish({ privateKeyHex: hex, address });
        }
        catch (e) {
          tries++; waitUntil = performance.now() + Math.min(8000, 700 * tries); busy(btn, false, 'Unlock'); pw.input.select();
          clearInterval(timer);
          const tick = () => { const s = Math.ceil((waitUntil - performance.now()) / 1000); if (s > 0) pw.say(e.message + ' Try again in ' + s + ' s.', 'bad'); else { clearInterval(timer); pw.say(e.message + ' Try again.', 'bad'); } };
          tick(); timer = setInterval(tick, 250);
        }
      };
      btn.onclick = go; enter([pw.input], go);
      show(head('Welcome back', 'Unlock the key saved on this device.'), sharedWarn(),
        h('div', { class: 'mono addr', title: v.address }, short(v.address)), pw.el, btn,
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => chooseView() }, 'Use another key'),
          h('button', { class: 'link', onclick: () => { if (confirm('Forget the saved login on this device?\n\nYou will need its private key to use this address again. It cannot be recovered from here.')) { forget(); chooseView(); } } }, 'Forget this login')));
    }

    // ---- new here: create, or bring a wallet
    function chooseView() {
      made = null; madeKey = null;
      show(head('Connect a wallet', 'Apps ask, you sign. Your keys never leave this page.'), sharedWarn(),
        h('div', { class: 'choice' },
          h('button', { class: 'big', onclick: () => createView() }, h('b', {}, 'Create a new wallet', h('span', { class: 'tag' }, 'Recommended')), h('span', {}, 'A free testnet wallet with a 24-word secret phrase.')),
          h('button', { class: 'big', onclick: () => keyMadeView() }, h('b', {}, 'Create with a private key only'), h('span', {}, 'No words: one 64-character key that you must keep safe yourself.')),
          h('button', { class: 'big', onclick: () => importView('phrase') }, h('b', {}, 'I already have a wallet'), h('span', {}, 'Open it with its 12 or 24 words, or a private key.'))),
        h('p', { class: 'note' }, 'Never use a wallet that holds real KAS. The real wallet always dims the whole page, including the bar at the top.'));
    }

    // creating, step 1 of 3: the 24 words, hidden until revealed
    let made = null;                                                  // the wallet made here, kept while going back and forth between the steps
    async function createView() {
      if (!made) {
        show(head('Your secret phrase', 'Making it...', 'Step 1 of 3'));
        made = newWallet(await ready, network);
        made.quiz = quizPositions(24);
      }
      const words = made.phrase.split(' ');
      const msg = h('div', { class: 'msg', 'aria-live': 'polite' });
      const say = (t, kind) => { msg.textContent = t; msg.className = 'msg' + (kind ? ' ' + kind : ''); };
      const box = h('div', { class: 'wordsbox' + (made.seen ? '' : ' hidden') },
        h('ol', { class: 'words', 'aria-label': 'Your 24 words, in order' }, ...words.map((w, i) => h('li', {}, h('i', {}, String(i + 1)), w))),
        h('button', { class: 'reveal', onclick: () => { made.seen = true; box.classList.remove('hidden'); say(''); } },
          h('b', {}, 'Click to show your 24 words'), h('span', {}, 'Make sure nobody is watching your screen.')));
      const copyBtn = h('button', { class: 'small', onclick: async () => {
        if (!made.seen) { say('Show the words first.', 'bad'); return; }
        try { await navigator.clipboard.writeText(made.phrase); say('Copied. Paste it somewhere safe, then clear your clipboard.', 'good'); }
        catch { say('This browser did not allow copying. Write the words down, or use Download.', 'bad'); }
      } }, 'Copy');
      const dlBtn = h('button', { class: 'small', onclick: () => {
        if (!made.seen) { say('Show the words first.', 'bad'); return; }
        const text = 'Kaspa TESTNET wallet (Kaspa Browser)\nAddress: ' + made.address + '\n\nSecret phrase (24 words, in order):\n' + words.map((w, i) => String(i + 1).padStart(2) + '. ' + w).join('\n') +
          "\n\nKeep this safe. Whoever has these words controls the wallet. Path m/44'/111111'/0'/0/0 (the standard Kaspa wallet path).\n";
        h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: 'kaspa-testnet-wallet.txt' }).click();
        say('Downloaded kaspa-testnet-wallet.txt. Keep that file safe.', 'good');
      } }, 'Download');
      const next = () => {
        if (!made.seen) { say('Show your 24 words and write them down first.', 'bad'); box.querySelector('.reveal').focus(); return; }
        quizView();
      };
      show(head('Your secret phrase', 'These 24 words are your wallet. Write them down in order and keep them offline. Type them only into this panel, never into an app: an app can send what you type into it out in its orders.', 'Step 1 of 3'),
        h('p', { class: 'warn' }, 'Anyone with these words controls this wallet. Nobody, not even this browser, can get them back for you.'),
        box, h('div', { class: 'row', style: 'margin-top:8px; justify-content:flex-end' }, copyBtn, dlBtn), msg,
        h('button', { class: 'main', onclick: next }, 'I wrote them down'),
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => chooseView() }, 'Back')));
    }

    // creating, step 2 of 3: three of the words asked back
    function quizView() {
      const words = made.phrase.split(' ');
      const fields = made.quiz.map(n => {
        const f = field('Word #' + n, h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }));
        f.n = n;
        f.right = () => { const w = phraseWords(f.input.value); return w.length === 1 && w[0] === words[n - 1]; };
        f.input.addEventListener('input', () => { if (f.right()) f.say('Correct.', 'good'); else if (f.msg.className !== 'msg') f.say(''); });
        return f;
      });
      const next = () => {
        let first = null;
        for (const f of fields) {
          if (f.right()) continue;
          const w = phraseWords(f.input.value);
          if (!w.length) f.say('Type word #' + f.n + ' of your phrase.', 'bad');
          else if (w.length > 1) f.say('Type only word #' + f.n + ', one word.', 'bad');
          else if (!isSeedWord(w[0])) { const s = suggestWord(w[0]); f.say('"' + w[0] + '" is not a seed word.' + (s ? ' Did you mean "' + s + '"?' : '') + ' Check it against what you wrote down.', 'bad'); }
          else f.say('That is not word #' + f.n + '. Go back to look at your phrase again.', 'bad');
          first = first || f.input;
        }
        if (first) { first.focus(); return; }
        passwordView(made.privateKeyHex, made.address, () => quizView(), 'Step 3 of 3', made.phrase);
      };
      enter(fields.map(f => f.input), next);
      show(head('Check your phrase', 'Type these words from what you wrote down, to be sure it is right.', 'Step 2 of 3'),
        h('div', { class: 'quiz' }, ...fields.map(f => f.el)),
        h('button', { class: 'main', onclick: next }, 'Next'),
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => createView() }, 'Back to my words')));
    }

    // creating with a private key only, step 1 of 3: the key, hidden until revealed, shown in this one place (no words to recover it)
    let madeKey = null;                                               // { privateKeyHex, address, seen }, kept while going back and forth
    async function keyMadeView() {
      if (!madeKey) {
        show(head('Your private key', 'Making it...', 'Step 1 of 3'));
        madeKey = newKeyWallet(await ready, network);
      }
      const msg = h('div', { class: 'msg', 'aria-live': 'polite' });
      const say = (t, kind) => { msg.textContent = t; msg.className = 'msg' + (kind ? ' ' + kind : ''); };
      const keyText = document.createTextNode(madeKey.privateKeyHex);
      const box = h('div', { class: 'wordsbox' + (madeKey.seen ? '' : ' hidden') },
        h('div', { class: 'mono secret', 'aria-label': 'Your private key, 64 characters' }, keyText),
        h('button', { class: 'reveal', onclick: () => { madeKey.seen = true; box.classList.remove('hidden'); say(''); } },
          h('b', {}, 'Click to show your private key'), h('span', {}, 'Make sure nobody is watching your screen.')));
      const copyBtn = h('button', { class: 'small', onclick: async () => {
        if (!madeKey.seen) { say('Show the key first.', 'bad'); return; }
        try { await navigator.clipboard.writeText(madeKey.privateKeyHex); say('Copied. Paste it somewhere safe, then clear your clipboard.', 'good'); }
        catch { say('This browser did not allow copying. Write the key down, or use Download.', 'bad'); }
      } }, 'Copy');
      const dlBtn = h('button', { class: 'small', onclick: () => {
        if (!madeKey.seen) { say('Show the key first.', 'bad'); return; }
        const text = 'Kaspa TESTNET wallet (Kaspa Browser)\nAddress: ' + madeKey.address + '\n\nPrivate key (64 characters):\n' + madeKey.privateKeyHex +
          '\n\nKeep this safe. Whoever has this key controls the wallet. There are no words: this key is the only way into it.\n';
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        h('a', { href: url, download: 'kaspa-testnet-key.txt' }).click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
        say('Downloaded kaspa-testnet-key.txt. Keep that file safe.', 'good');
      } }, 'Download');
      const leave = to => { keyText.data = ''; to(); };              // the key's text leaves the page with this step (it is shown here only)
      const next = () => {
        if (!madeKey.seen) { say('Show your private key and save it first.', 'bad'); box.querySelector('.reveal').focus(); return; }
        leave(keyCheckView);
      };
      show(head('Your private key', 'This wallet has no secret phrase: these 64 characters are the whole wallet. Type them only into this panel, never into an app: an app can send what you type into it out in its orders.', 'Step 1 of 3'),
        h('p', { class: 'warn' }, 'This key is the only way into this wallet. Save it somewhere safe: there are no words to recover it, and nobody, not even this browser, can get it back for you.'),
        box, h('div', { class: 'row', style: 'margin-top:8px; justify-content:flex-end' }, copyBtn, dlBtn), msg,
        h('button', { class: 'main', onclick: next }, 'I saved it'),
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => leave(chooseView) }, 'Back')));
    }

    // creating with a private key only, step 2 of 3: its last 6 characters typed back from what was saved
    function keyCheckView() {
      const want = madeKey.privateKeyHex.slice(-6);
      const f = field('The last 6 characters of your key', h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', maxlength: '12' }));
      const typed = () => f.input.value.replace(/\s+/g, '').toLowerCase();
      f.input.addEventListener('input', () => { if (typed() === want) f.say('Correct.', 'good'); else if (f.msg.className !== 'msg') f.say(''); });
      const next = () => {
        const t = typed();
        if (t !== want) {
          f.say(!t ? 'Type the last 6 characters of the key you saved.' : t.length !== 6 ? 'Type exactly 6 characters: the last 6 of your key.'
            : /[^0-9a-f]/.test(t) ? 'A key only has 0-9 and a-f.' : 'That is not how your key ends. Go back to look at it again.', 'bad');
          f.input.focus(); return;
        }
        f.input.value = '';
        passwordView(madeKey.privateKeyHex, madeKey.address, () => keyCheckView(), 'Step 3 of 3');
      };
      enter([f.input], next);
      show(head('Check your key', 'Type the last 6 characters from the copy you saved, to be sure it is there.', 'Step 2 of 3'), f.el,
        h('button', { class: 'main', onclick: next }, 'Next'),
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => keyMadeView() }, 'Back to my key')));
    }

    // bringing a wallet, step 1 of 2: its words (or, on the other tab, a private key)
    function tabs(active) {
      const t = (id, label) => h('button', { role: 'tab', 'aria-selected': String(active === id), onclick: () => { if (active !== id) importView(id); } }, label);
      return h('div', { class: 'tabs', role: 'tablist' }, t('phrase', 'Secret phrase'), t('key', 'Private key'));
    }
    function importView(mode) {
      if (mode === 'key') return keyView();
      const phrase = field('Your 12 or 24 words', h('textarea', { autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', rows: 4, placeholder: 'word word word ...' }),
        'Type or paste them in order, with spaces between them.');
      let wallet = null, asked = 0, submitted = false;
      const check = async () => {
        const n = ++asked; wallet = null;
        const p = phraseProblem(phrase.input.value, !submitted);
        if (p) { phrase.say(p.msg, p.kind); return; }
        try { const w = walletFromPhrase(await ready, phrase.input.value, network); if (n !== asked) return; wallet = w; phrase.say('Phrase OK. This wallet is ' + short(w.address), 'good'); }
        catch (e) { if (n === asked) phrase.say(e.message, 'bad'); }
      };
      phrase.input.addEventListener('input', () => { submitted = false; check(); });
      const next = async () => {
        submitted = true; await check();
        if (!wallet) { phrase.input.focus(); return; }
        passwordView(wallet.privateKeyHex, wallet.address, () => importView('phrase'), 'Step 2 of 2', wallet.phrase);
      };
      phrase.input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); next(); } });
      show(head('Open your wallet', 'Your words stay in this page: apps can only ask you to sign. Type them only into this panel, over a dimmed page with its top bar dimmed too, never into an app.', 'Step 1 of 2'), sharedWarn(), tabs('phrase'), phrase.el,
        h('button', { class: 'main', onclick: next }, 'Next'),
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => chooseView() }, 'Back')));
    }

    // bringing a private key instead: paste it, see which address it is
    function keyView() {
      const key = field('Private key', h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }), '64 characters, 0-9 and a-f.');
      const showBtn = h('button', { class: 'small', type: 'button' }, 'Show');
      showBtn.onclick = () => { key.input.type = key.input.type === 'password' ? 'text' : 'password'; showBtn.textContent = key.input.type === 'password' ? 'Show' : 'Hide'; };
      const keyEl = h('div', {}, h('label', { for: key.input.id }, 'Private key'), h('div', { class: 'row' }, key.input, showBtn), key.msg);
      let address = null, asked = 0, submitted = false;
      const check = async () => {
        const n = ++asked; address = null;
        const problem = keyProblem(key.input.value), len = cleanKey(key.input.value).length;
        if (problem) {
          const typing = !submitted && /^[0-9a-f]*$/.test(cleanKey(key.input.value)) && len < 64;     // still pasting or typing: a count, not an error
          key.say(len && typing ? len + ' of 64 characters' : (len || submitted ? problem : '64 characters, 0-9 and a-f.'), typing && !submitted ? '' : 'bad');
          return;
        }
        try { const a = await addressOf(cleanKey(key.input.value)); if (n !== asked) return; address = a; key.say('Key OK. This wallet is ' + short(a), 'good'); }
        catch { if (n === asked) key.say('This is not a valid Kaspa private key (it is out of range). Check that it was copied whole.', 'bad'); }
      };
      key.input.addEventListener('input', () => { submitted = false; check(); });
      const next = async () => {
        submitted = true; await check();
        if (!address) { key.input.focus(); return; }
        passwordView(cleanKey(key.input.value), address, () => keyView(), 'Step 2 of 2');
      };
      enter([key.input], next);
      show(head('Open your wallet', 'Your key stays in this page: apps can only ask you to sign. Type it only into this panel, over a dimmed page with its top bar dimmed too, never into an app.', 'Step 1 of 2'), sharedWarn(), tabs('key'), keyEl,
        h('button', { class: 'main', onclick: next }, 'Next'),
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => chooseView() }, 'Back')));
    }

    // step 2 (both ways): remember this wallet on this device with a password, or not
    function passwordView(hex, address, back, step, phrase = null) {
      const pw1 = field('New password', h('input', { type: 'password', autocomplete: 'new-password' }), 'At least ' + PW_MIN + ' characters.');
      const pw2 = field('Confirm password', h('input', { type: 'password', autocomplete: 'new-password' }));
      const banner = h('div', { class: 'banner', role: 'alert' }), btn = h('button', { class: 'main' }, 'Save and log in');
      let submitted = false;
      const check = () => {
        const a = pw1.input.value, b = pw2.input.value;
        let ok = true;
        if (a.length >= PW_MIN) pw1.say('Long enough.', 'good');
        else { ok = false; pw1.say(a.length ? (PW_MIN - a.length) + ' more character' + (PW_MIN - a.length === 1 ? '' : 's') + ' needed (at least ' + PW_MIN + ').' : 'At least ' + PW_MIN + ' characters.', submitted ? 'bad' : ''); }
        if (!b) { ok = false; pw2.say(submitted ? 'Type the same password again.' : '', submitted ? 'bad' : ''); }
        else if (a === b) pw2.say('Passwords match.', 'good');
        else { ok = false; const early = !submitted && b.length < a.length && a.startsWith(b); pw2.say(early ? '' : 'Does not match the password above.', early ? '' : 'bad'); }
        return ok;
      };
      pw1.input.addEventListener('input', check); pw2.input.addEventListener('input', check);
      const go = async () => {
        if (btn.getAttribute('aria-busy') === 'true') return;
        submitted = true; banner.textContent = '';
        if (!check()) { (pw1.input.value.length < PW_MIN ? pw1.input : pw2.input).focus(); return; }
        busy(btn, true, 'Saving...');
        if (await saveVault(hex, address, pw1.input.value, phrase)) { made = null; madeKey = null; finish({ privateKeyHex: hex, address }); return; }
        busy(btn, false, 'Save and log in');
        banner.textContent = 'This browser does not allow saving here (private window?). Use "Log in without saving" below.';
      };
      btn.onclick = go; enter([pw1.input, pw2.input], go);
      show(head('Remember this wallet', 'Choose a password to unlock it on this device next time. It encrypts the key here; it is not sent anywhere.', step),
        h('div', { class: 'mono addr', title: address }, short(address)), pw1.el, pw2.el, banner, btn,
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: back }, 'Back'),
          h('button', { class: 'link', onclick: () => { made = null; madeKey = null; finish({ privateKeyHex: hex, address }); } }, 'Log in without saving')));
    }

    d.showModal();
    // A copy whose origin other people's pages share (GitHub Pages) takes no wallet at all: words typed here could be read by any page of that origin
    // that opened or framed this tab. (A copy opened by path at a gateway has already moved to its own subdomain: loader.js.)
    if (SHARED_ORIGIN) {
      show(head('This copy cannot log in', 'It is served from ' + location.hostname + ', a web address that other pages share. Any of them could open or frame this tab and read what you type, so this copy never asks for your words or key. Apps here can be looked at, not used. To log in, open the copy on Arweave.'),
        h('a', { class: 'main btn', href: 'https://kaspabrowser.github.io/kaspa-browser/', rel: 'noopener noreferrer' }, 'Open the copy that can log in'),
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => finish(null) }, 'Close')));
      return;
    }
    const v = readVault();
    if (v) unlockView(v); else chooseView();
  });
}
