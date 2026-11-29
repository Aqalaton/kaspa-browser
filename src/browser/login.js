// The browser's login: a popup over the whole page (README.md). TESTNET ONLY.
// The key stays in this page: kept in memory once unlocked, and saved only if the person chooses, encrypted with their password (PBKDF2-SHA256
// 250,000 rounds -> AES-GCM; only the ciphertext and the address are stored). Nothing here is sent anywhere.
// The real login always dims the whole page, the browser's own bar included: an app can only draw inside its box (and has no network).
//   showLogin(network) -> Promise<{ privateKeyHex, address } | null>   (null: closed without logging in)
import { loadKaspa } from '../chain/sdk.js';

const VAULT = 'kb.vault', OLD_VAULT = 'pmmo.vault.main';          // OLD_VAULT: a login saved by the earlier full-page gate, still read
const ITER = 250_000, FAUCET = 'https://faucet-tn10.kaspanet.io';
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

const CSS = `
#kblogin { border: 0; padding: 0; background: transparent; max-width: min(440px, calc(100vw - 24px)); width: 100%; color: #ecebe6; font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
#kblogin::backdrop { background: rgba(6, 6, 10, .72); backdrop-filter: blur(3px); }
#kblogin .card { background: #1c1c24; border: 1px solid #33333e; border-radius: 14px; padding: 18px 18px 16px; box-shadow: 0 18px 60px rgba(0,0,0,.55); }
#kblogin .top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
#kblogin h2 { margin: 0; font-size: 18px; }
#kblogin .x { background: none; border: 0; color: #9b9aa6; font-size: 22px; line-height: 1; cursor: pointer; padding: 2px 6px; border-radius: 6px; }
#kblogin .x:hover { background: #2a2a35; color: #ecebe6; }
#kblogin .sub { color: #9b9aa6; font-size: 12.5px; margin: 0 0 14px; }
#kblogin .choice { display: grid; gap: 10px; }
#kblogin .big { text-align: left; background: #24242e; border: 1px solid #33333e; border-radius: 10px; padding: 12px 14px; color: #ecebe6; font: inherit; cursor: pointer; }
#kblogin .big:hover { border-color: #49c5b6; background: #262f33; }
#kblogin .big b { display: block; font-size: 15px; margin-bottom: 2px; }
#kblogin .big span { color: #9b9aa6; font-size: 12.5px; }
#kblogin label { display: block; font-size: 12.5px; color: #b9b8c3; margin: 12px 0 4px; }
#kblogin input[type=password], #kblogin input[type=text] { width: 100%; box-sizing: border-box; background: #0f0f14; color: #ecebe6; border: 1px solid #33333e; border-radius: 8px; padding: 9px 10px; font: inherit; }
#kblogin input:focus { outline: 2px solid #49c5b6; outline-offset: -1px; border-color: transparent; }
#kblogin .row { display: flex; gap: 8px; align-items: center; }
#kblogin .row > input { flex: 1; min-width: 0; }
#kblogin button.main { width: 100%; margin-top: 14px; background: #49c5b6; color: #062220; border: 0; border-radius: 9px; padding: 11px; font: inherit; font-weight: 650; cursor: pointer; }
#kblogin button.main:disabled { opacity: .5; cursor: default; }
#kblogin button.small { background: #2a2a35; color: #ecebe6; border: 1px solid #33333e; border-radius: 8px; padding: 8px 10px; font: inherit; font-size: 12.5px; cursor: pointer; white-space: nowrap; }
#kblogin .link { background: none; border: 0; color: #7fd3c8; padding: 0; font: inherit; font-size: 12.5px; cursor: pointer; text-decoration: underline; }
#kblogin .addr { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; background: #0f0f14; border: 1px solid #33333e; border-radius: 8px; padding: 8px 10px; overflow-wrap: anywhere; }
#kblogin .secret { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; background: #2a1f12; border: 1px solid #6b4a1c; color: #ffd9a3; border-radius: 8px; padding: 8px 10px; overflow-wrap: anywhere; }
#kblogin .check { display: flex; gap: 8px; align-items: flex-start; margin-top: 12px; font-size: 13px; color: #d8d7e0; }
#kblogin .check input { margin-top: 3px; }
#kblogin .err { color: #ff8f8f; font-size: 13px; min-height: 1.2em; margin-top: 8px; }
#kblogin .note { color: #9b9aa6; font-size: 12px; margin-top: 10px; }
#kblogin .ok { color: #7ee2b0; }
#kblogin .links { display: flex; justify-content: space-between; gap: 10px; margin-top: 12px; flex-wrap: wrap; }
#kblogin a { color: #7fd3c8; }
@media (max-width: 480px) { #kblogin .card { padding: 16px 14px 14px; } #kblogin input[type=password], #kblogin input[type=text] { font-size: 16px; } }
`;
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v); }
  for (const kid of kids) if (kid != null) el.append(kid);
  return el;
};

/** Show the login popup. Resolves { privateKeyHex, address }, or null if the person closes it. */
export function showLogin(network = 'testnet-10') {
  if (!document.getElementById('kblogin-css')) document.head.append(h('style', { id: 'kblogin-css' }, CSS));
  const d = h('dialog', { id: 'kblogin', 'aria-label': 'Log in' }), card = h('div', { class: 'card' });
  d.append(card); document.body.append(d);
  const ready = loadKaspa();
  const addressOf = async hex => { const k = await ready; return new k.PrivateKey(hex).toKeypair().toAddress(network).toString(); };
  return new Promise(resolve => {
    let settled = false;
    const finish = r => { if (settled) return; settled = true; d.close(); d.remove(); resolve(r); };
    d.addEventListener('cancel', e => { e.preventDefault(); finish(null); });           // Esc
    d.addEventListener('click', e => { if (e.target === d) finish(null); });             // a click outside the card
    const head = (title, sub) => [h('div', { class: 'top' }, h('h2', {}, title), h('button', { class: 'x', 'aria-label': 'Close', onclick: () => finish(null) }, '×')),
      h('p', { class: 'sub' }, sub)];
    const show = (...els) => { card.textContent = ''; card.append(...els); const f = card.querySelector('input:not([type=checkbox]), button.big, button.main'); if (f) setTimeout(() => f.focus(), 30); };

    // the password part, shared by "create" and "use a key": remembering is optional
    function rememberPart() {
      const remember = h('input', { type: 'checkbox', checked: true }), pw1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'at least 8 characters' }), pw2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'again' });
      const fields = h('div', {}, h('label', {}, 'Password (to unlock it next time)'), pw1, h('label', {}, 'Password again'), pw2);
      remember.addEventListener('change', () => { fields.hidden = !remember.checked; });
      return {
        el: h('div', {}, h('label', { class: 'check' }, remember, h('span', {}, 'Remember me on this device, encrypted with a password')), fields),
        async apply(hex, address) {
          if (!remember.checked) return;
          if (pw1.value.length < 8) throw new Error('Choose a password of at least 8 characters, or untick "remember me".');
          if (pw1.value !== pw2.value) throw new Error('The two passwords are not the same.');
          if (!(await saveVault(hex, address, pw1.value))) throw new Error('This browser does not allow saving here. Untick "remember me" to continue.');
        },
        inputs: [pw1, pw2],
      };
    }

    // ---- welcome back
    function unlockView(v) {
      const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'your password' }), err = h('div', { class: 'err' });
      const btn = h('button', { class: 'main' }, 'Unlock');
      let tries = 0, waitUntil = 0;
      const go = async () => {
        if (performance.now() < waitUntil) { err.textContent = 'Wait a moment before trying again.'; return; }
        btn.disabled = true; err.textContent = ''; btn.textContent = 'Unlocking...';
        try { const hex = await openVault(v, pw.value); if (v.key === OLD_VAULT) { await saveVault(hex, v.address, pw.value); store.del(OLD_VAULT); } finish({ privateKeyHex: hex, address: v.address }); }
        catch (e) { tries++; waitUntil = performance.now() + Math.min(8000, 700 * tries); err.textContent = e.message; btn.disabled = false; btn.textContent = 'Unlock'; pw.select(); }
      };
      btn.onclick = go; pw.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
      show(...head('Welcome back', 'Kaspa testnet only. Your key never leaves this page.'),
        h('div', { class: 'addr', title: v.address }, short(v.address)), h('label', {}, 'Password'), pw, err, btn,
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => chooseView() }, 'Use another key'),
          h('button', { class: 'link', onclick: () => { if (confirm('Forget the saved login on this device?\n\nYou will need its private key to use this address again. It cannot be recovered from here.')) { forget(); chooseView(); } } }, 'Forget this login')));
    }

    // ---- new here: create, or bring a key
    function chooseView() {
      show(...head('Log in', 'Kaspa testnet only. Apps ask, you sign: your key never leaves this page.'),
        h('div', { class: 'choice' },
          h('button', { class: 'big', onclick: () => createView() }, h('b', {}, 'Create a new key'), h('span', {}, 'A free testnet wallet, made here in a second.')),
          h('button', { class: 'big', onclick: () => keyView() }, h('b', {}, 'I already have a key'), h('span', {}, 'Paste a testnet private key (64 hex characters).'))),
        h('p', { class: 'note' }, 'Never use a key that holds real money. The real login always covers the whole page, including the bar at the top.'));
    }

    async function createView() {
      show(...head('Your new key', 'Making it...'));
      const k = await ready;
      let hex = null;
      for (let i = 0; i < 20 && !hex; i++) { const c = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join(''); try { new k.PrivateKey(c); hex = c; } catch {} }
      const address = await addressOf(hex);
      const saved = h('input', { type: 'checkbox' }), err = h('div', { class: 'err' }), rem = rememberPart();
      const btn = h('button', { class: 'main', disabled: true }, 'Continue');
      saved.addEventListener('change', () => { btn.disabled = !saved.checked; });
      const copyBtn = h('button', { class: 'small', onclick: () => navigator.clipboard && navigator.clipboard.writeText(hex).then(() => { copyBtn.textContent = 'Copied'; setTimeout(() => (copyBtn.textContent = 'Copy'), 1200); }) }, 'Copy');
      const dlBtn = h('button', { class: 'small', onclick: () => { const a = h('a', { href: URL.createObjectURL(new Blob(['Kaspa TESTNET key (Kaspa Browser)\nAddress: ' + address + '\nPrivate key: ' + hex + '\n\nKeep this safe. Whoever has the private key controls the address.\n'], { type: 'text/plain' })), download: 'kaspa-testnet-key.txt' }); a.click(); } }, 'Download');
      btn.onclick = async () => { btn.disabled = true; err.textContent = ''; try { await rem.apply(hex, address); finish({ privateKeyHex: hex, address }); } catch (e) { err.textContent = e.message; btn.disabled = false; } };
      show(...head('Your new key', 'Save the private key now: it is the only way back to this address.'),
        h('label', {}, 'Your address (share this)'), h('div', { class: 'addr' }, address),
        h('label', {}, 'Your private key (keep it secret)'), h('div', { class: 'secret' }, hex),
        h('div', { class: 'row', style: 'margin-top:8px' }, copyBtn, dlBtn),
        h('label', { class: 'check' }, saved, h('span', {}, 'I have saved my private key somewhere safe')),
        rem.el, err, btn,
        h('p', { class: 'note' }, 'Free test coins for this address: ', h('a', { href: FAUCET, target: '_blank', rel: 'noopener noreferrer' }, 'the testnet-10 faucet'), '.'),
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => chooseView() }, 'Back')));
    }

    function keyView() {
      const keyIn = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: '64 hex characters' });
      const showBtn = h('button', { class: 'small', type: 'button' }, 'Show');
      showBtn.onclick = () => { keyIn.type = keyIn.type === 'password' ? 'text' : 'password'; showBtn.textContent = keyIn.type === 'password' ? 'Show' : 'Hide'; };
      const who = h('div', { class: 'note' }), err = h('div', { class: 'err' }), rem = rememberPart(), btn = h('button', { class: 'main' }, 'Log in');
      let address = null;
      const check = async () => {
        address = null; who.textContent = '';
        const v = keyIn.value.trim().toLowerCase();
        if (!v) return;
        if (!/^[0-9a-f]{64}$/.test(v)) { who.textContent = 'A private key is 64 hex characters (0-9, a-f).'; return; }
        try { address = await addressOf(v); who.textContent = ''; who.append(h('span', { class: 'ok' }, 'This key is '), short(address)); } catch { who.textContent = 'That is not a valid key.'; }
      };
      keyIn.addEventListener('input', check);
      const go = async () => {
        await check();
        if (!address) { err.textContent = 'Paste a valid private key first.'; return; }
        btn.disabled = true; err.textContent = '';
        try { const hex = keyIn.value.trim().toLowerCase(); await rem.apply(hex, address); finish({ privateKeyHex: hex, address }); } catch (e) { err.textContent = e.message; btn.disabled = false; }
      };
      btn.onclick = go;
      for (const el of [keyIn, ...rem.inputs]) el.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
      show(...head('Use your key', 'Testnet only. It stays in this page: apps can only ask you to sign.'),
        h('label', {}, 'Private key'), h('div', { class: 'row' }, keyIn, showBtn), who,
        rem.el, err, btn,
        h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => chooseView() }, 'Back')));
    }

    d.showModal();
    const v = readVault();
    if (v) unlockView(v); else chooseView();
  });
}
