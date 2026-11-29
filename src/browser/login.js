// The browser's login: a wallet panel that drops down on the right, under the wallet button (README.md). TESTNET ONLY.
// The key stays in this page: kept in memory once unlocked, and saved only if the person chooses, encrypted with their password (PBKDF2-SHA256
// 250,000 rounds -> AES-GCM; only the ciphertext and the address are stored). Nothing here is sent anywhere.
// The real login always dims the whole page, the browser's own bar included: an app can only draw inside its box (and has no network).
// Every field says what it needs under itself, as you type; a button is never silently greyed out: pressing it points at what is missing.
//   showLogin(network) -> Promise<{ privateKeyHex, address } | null>   (null: closed without logging in)
import { loadKaspa } from '../chain/sdk.js';

const VAULT = 'kb.vault', OLD_VAULT = 'pmmo.vault.main';          // OLD_VAULT: a login saved by the earlier full-page gate, still read
const ITER = 250_000, FAUCET = 'https://faucet-tn10.kaspanet.io', PW_MIN = 8;
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = u8 => btoa(String.fromCharCode(...u8)), unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } }, del: k => { try { localStorage.removeItem(k); } catch {} } };
const short = a => a.slice(0, 16) + '...' + a.slice(-6);

async function deriveKey(password, salt, iter) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const readVault = () => { for (const k of [VAULT, OLD_VAULT]) { try { const v = JSON.parse(store.get(k)); if (v && v.v === 1 && v.address) return { ...v, key: k }; } catch {} } return null; };
async function saveVault(privateKeyHex, address, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(password, salt, ITER), enc.encode(JSON.stringify({ k: privateKeyHex }))));
  return store.set(VAULT, JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct), iter: ITER, address }));
}
async function openVault(v, password) {
  try { return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, await deriveKey(password, unb64(v.salt), v.iter), unb64(v.ct)))).k; }
  catch { throw new Error('Wrong password.'); }                     // AES-GCM refuses anything not encrypted with this password
}
const forget = () => { store.del(VAULT); store.del(OLD_VAULT); };

/** What is wrong with a pasted private key, or null if it has the right shape (64 hex). Spaces and a 0x in front are ignored. */
export function keyProblem(raw) {
  const v = String(raw).replace(/\s+/g, '').replace(/^0x/i, '');
  if (!v) return 'Paste your private key: 64 characters, 0-9 and a-f.';
  const bad = v.match(/[^0-9a-fA-F]/);
  if (bad) return 'A private key only has 0-9 and a-f. "' + bad[0] + '" is not allowed. (A 12 or 24 word phrase is not supported here.)';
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
#kblogin button.main { width: 100%; margin-top: 12px; background: #49c5b6; color: #062220; border: 0; border-radius: 9px; padding: 11px; font: inherit; font-weight: 650; cursor: pointer; }
#kblogin button.main:hover { background: #5dd6c7; }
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
@media (max-width: 480px) {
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

/** Show the login panel. Resolves { privateKeyHex, address }, or null if the person closes it. */
export function showLogin(network = 'testnet-10') {
  if (!document.getElementById('kblogin-css')) document.head.append(h('style', { id: 'kblogin-css' }, CSS));
  const d = h('dialog', { id: 'kblogin', 'aria-label': 'Kaspa wallet' }), card = h('div', { class: 'card' }), body = h('div', { class: 'body' });
  const anchor = document.getElementById('wallet');                 // the panel hangs just under the wallet button
  if (anchor) d.style.setProperty('--kb-top', Math.round(anchor.getBoundingClientRect().bottom + 8) + 'px');
  const ready = loadKaspa();
  const addressOf = async hex => { const k = await ready; return new k.PrivateKey(hex).toKeypair().toAddress(network).toString(); };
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
        try { const hex = await openVault(v, pw.input.value); if (v.key === OLD_VAULT) { await saveVault(hex, v.address, pw.input.value); store.del(OLD_VAULT); } finish({ privateKeyHex: hex, address: v.address }); }
        catch (e) {
          tries++; waitUntil = performance.now() + Math.min(8000, 700 * tries); busy(btn, false, 'Unlock'); pw.input.select();
          clearInterval(timer);
          const tick = () => { const s = Math.ceil((waitUntil - performance.now()) / 1000); if (s > 0) pw.say(e.message + ' Try again in ' + s + ' s.', 'bad'); else { clearInterval(timer); pw.say(e.message + ' Try again.', 'bad'); } };
          tick(); timer = setInterval(tick, 250);
        }
      };
      btn.onclick = go; enter([pw.input], go);
      show(head('Welcome back', 'Unlock the key saved on this device.'),
        h('div', { class: 'mono addr', title: v.address }, short(v.address)), pw.el, btn,
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => chooseView() }, 'Use another key'),
          h('button', { class: 'link', onclick: () => { if (confirm('Forget the saved login on this device?\n\nYou will need its private key to use this address again. It cannot be recovered from here.')) { forget(); chooseView(); } } }, 'Forget this login')));
    }

    // ---- new here: create, or bring a key
    function chooseView() {
      show(head('Connect a wallet', 'Apps ask, you sign. Your key never leaves this page.'),
        h('div', { class: 'choice' },
          h('button', { class: 'big', onclick: () => createView() }, h('b', {}, 'Create a new wallet'), h('span', {}, 'A free testnet wallet, made here in a second.')),
          h('button', { class: 'big', onclick: () => keyView() }, h('b', {}, 'I already have a key'), h('span', {}, 'Paste a testnet private key (64 characters, 0-9 and a-f).'))),
        h('p', { class: 'note' }, 'Never use a key that holds real KAS. The real wallet always dims the whole page, including the bar at the top.'));
    }

    // step 1 of creating: show the key and make sure it is saved
    let made = null;                                                  // the key made here, kept while going back and forth between the steps
    async function createView() {
      if (!made) {
        show(head('Your new wallet', 'Making it...', 'Step 1 of 2'));
        const k = await ready;
        let hex = null;
        for (let i = 0; i < 20 && !hex; i++) { const c = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join(''); try { new k.PrivateKey(c); hex = c; } catch {} }
        made = { hex, address: await addressOf(hex), saved: false };
      }
      const { hex, address } = made;
      const savedBox = h('input', { type: 'checkbox', checked: made.saved }), savedRow = h('label', { class: 'check' }, savedBox, h('span', {}, 'I have saved my private key somewhere safe'));
      const savedMsg = h('div', { class: 'msg', 'aria-live': 'polite' }), status = h('div', { class: 'msg', 'aria-live': 'polite' });
      const setSaved = on => { made.saved = savedBox.checked = on; if (on) { savedRow.classList.remove('bad'); savedMsg.textContent = ''; savedMsg.className = 'msg'; } };
      savedBox.addEventListener('change', () => setSaved(savedBox.checked));
      const copyBtn = h('button', { class: 'small', onclick: async () => {
        try { await navigator.clipboard.writeText(hex); status.textContent = 'Copied. Paste it somewhere safe (a password manager is best), then tick the box.'; status.className = 'msg good'; }
        catch { status.textContent = 'This browser did not allow copying. Use Download, or select the key and copy it by hand.'; status.className = 'msg bad'; }
      } }, 'Copy');
      const dlBtn = h('button', { class: 'small', onclick: () => {
        const a = h('a', { href: URL.createObjectURL(new Blob(['Kaspa TESTNET key (Kaspa Browser)\nAddress: ' + address + '\nPrivate key: ' + hex + '\n\nKeep this safe. Whoever has the private key controls the address.\n'], { type: 'text/plain' })), download: 'kaspa-testnet-key.txt' });
        a.click(); setSaved(true); status.textContent = 'Downloaded kaspa-testnet-key.txt. Keep that file safe.'; status.className = 'msg good';
      } }, 'Download');
      const next = () => {
        if (!savedBox.checked) { savedRow.classList.add('bad'); savedMsg.textContent = 'Save your key first (Copy or Download), then tick this box. Without the key, this wallet is lost if this browser forgets it.'; savedMsg.className = 'msg bad'; savedBox.focus(); return; }
        passwordView(hex, address, () => createView(), 'Step 2 of 2');
      };
      show(head('Your new wallet', 'Save the private key now: it is the only way back to this wallet.', 'Step 1 of 2'),
        h('label', {}, 'Address (share this)'), h('div', { class: 'mono addr' }, address),
        h('label', {}, 'Private key (keep it secret)'), h('div', { class: 'mono secret' }, hex),
        h('div', { class: 'row', style: 'margin-top:8px' }, copyBtn, dlBtn), status,
        savedRow, savedMsg,
        h('button', { class: 'main', onclick: next }, 'Next'),
        h('p', { class: 'note' }, 'Free test coins for this address: ', h('a', { href: FAUCET, target: '_blank', rel: 'noopener noreferrer' }, 'the testnet-10 faucet'), '.'),
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => { made = null; chooseView(); } }, 'Back')));
    }

    // step 1 of bringing a key: paste it, see which address it is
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
      key.input.addEventListener('input', check);
      const next = async () => {
        submitted = true; await check();
        if (!address) { key.input.focus(); return; }
        passwordView(cleanKey(key.input.value), address, () => keyView(), 'Step 2 of 2');
      };
      enter([key.input], next);
      show(head('Use your key', 'It stays in this page: apps can only ask you to sign.', 'Step 1 of 2'), keyEl,
        h('button', { class: 'main', onclick: next }, 'Next'),
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => chooseView() }, 'Back')));
    }

    // step 2 (both ways): remember this wallet on this device with a password, or not
    function passwordView(hex, address, back, step) {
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
        if (await saveVault(hex, address, pw1.input.value)) { made = null; finish({ privateKeyHex: hex, address }); return; }
        busy(btn, false, 'Save and log in');
        banner.textContent = 'This browser does not allow saving here (private window?). Use "Log in without saving" below.';
      };
      btn.onclick = go; enter([pw1.input, pw2.input], go);
      show(head('Remember this wallet', 'Choose a password to unlock it on this device next time. It encrypts the key here; it is not sent anywhere.', step),
        h('div', { class: 'mono addr', title: address }, short(address)), pw1.el, pw2.el, banner, btn,
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: back }, 'Back'),
          h('button', { class: 'link', onclick: () => { made = null; finish({ privateKeyHex: hex, address }); } }, 'Log in without saving')));
    }

    d.showModal();
    const v = readVault();
    if (v) unlockView(v); else chooseView();
  });
}
