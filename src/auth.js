// The landing page and the password gate. TESTNET ONLY.
//
// A player brings (or makes) a testnet key. If they choose to be remembered, the key is encrypted with their
// password (PBKDF2 -> AES-GCM, in the browser) and only the ciphertext is stored; coming back needs the password.
// Once unlocked the key lives in memory only, and "Lock" in the game forgets it again. Nothing here is sent
// anywhere: the only network call is the SDK loading and, later, the game's own chain traffic.
import { loadKaspa } from './chain/sdk.js';

const params = new URLSearchParams(location.search);
export const SLOT = params.get('p') || 'main';        // ?p=two is a second login on the same browser
const VAULT = 'pmmo.vault.' + SLOT;
const LEGACY = 'pmmo.key.' + SLOT;                    // before the gate existed, the key was kept as plain text
const FAUCET = 'https://faucet-tn10.kaspanet.io';
const ITER = 250_000;

// ---- the vault ----------------------------------------------------------------------------------------------
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = u8 => btoa(String.fromCharCode(...u8));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } }, del: k => { try { localStorage.removeItem(k); } catch {} } };

async function deriveKey(password, salt, iter) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function saveVault(privateKeyHex, address, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ITER);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify({ k: privateKeyHex }))));
  return store.set(VAULT, JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct), iter: ITER, address }));
}

function readVault() { try { const v = JSON.parse(store.get(VAULT)); return v && v.v === 1 ? v : null; } catch { return null; } }

/** The address of the saved login (kept in the clear next to the encrypted key), or null: where the world-first picture looks before the player logs in. */
export function savedAddress() { const v = readVault(); return v && typeof v.address === 'string' ? v.address : null; }

/** Once the world is drawn behind it, the landing page lets it show through (src/preview.js). */
export function seeThroughGate() { const g = document.getElementById('gate'); if (g) g.classList.add('see'); }

async function openVault(password) {
  const v = readVault();
  const key = await deriveKey(password, unb64(v.salt), v.iter);
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, key, unb64(v.ct));
    return JSON.parse(dec.decode(plain)).k;
  } catch { throw new Error('wrong password'); }       // AES-GCM refuses anything that was not encrypted with this password
}

// ---- keys ---------------------------------------------------------------------------------------------------
const hex64 = s => /^[0-9a-fA-F]{64}$/.test(s.trim());

function makeKey(kaspa) {
  for (let i = 0; i < 20; i++) {                        // a random 32 bytes is a valid key almost always; retry if not
    const hex = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
    try { new kaspa.PrivateKey(hex); return hex; } catch {}
  }
  throw new Error('could not make a key');
}

function describe(kaspa, hex, network) {
  const kp = new kaspa.PrivateKey(hex.trim().toLowerCase()).toKeypair();
  return { address: kp.toAddress(network).toString(), publicKey: String(kp.publicKey).toLowerCase(), xOnly: String(kp.xOnlyPublicKey).toLowerCase() };
}

/** Does what the player typed as a "public key" belong to this private key? Accepts an address, a 33-byte or an x-only key. */
function publicMatches(typed, d) {
  const t = typed.trim().toLowerCase().replace(/^0x/, '');
  return !t || t === d.address.toLowerCase() || t === d.publicKey || t === d.xOnly || ('02' + t) === d.publicKey || ('03' + t) === d.publicKey;
}

// ---- the page -----------------------------------------------------------------------------------------------
const CSS = `
#gate { position: fixed; inset: 0; z-index: 50; overflow: auto; background: linear-gradient(#8fc7e8 0%, #8fc7e8 38%, #4f9d44 38%, #3f8a3a 100%); font: 13px/1.45 monospace; color: #e8e2d0; }
#gate.see { background: linear-gradient(rgba(26,22,16,.10) 0%, rgba(26,22,16,.35) 55%, rgba(26,22,16,.6) 100%); }
#gate.see .tag { color: #f4ecd8; text-shadow: 1px 1px 0 #1a1610; }
#gate .wrap { max-width: 520px; margin: 0 auto; padding: 34px 16px 40px; }
#gate h1 { margin: 0 0 4px; font-size: 26px; color: #fff; text-shadow: 2px 2px 0 #1a1610; letter-spacing: 1px; }
#gate .tag { margin: 0 0 18px; color: #1a1610; font-weight: bold; }
#gate .card { background: #3b3328; border: 2px solid #1a1610; box-shadow: inset 0 0 0 2px #5a4d3a; padding: 14px 16px; margin-bottom: 12px; }
#gate h2 { margin: 0 0 8px; font-size: 14px; color: #ffb84a; }
#gate label { display: block; margin: 8px 0 3px; color: #c8b78e; font-size: 12px; }
#gate input[type=text], #gate input[type=password] { width: 100%; box-sizing: border-box; font: inherit; color: #ffe27a; background: #261f16; border: 2px solid #1a1610; padding: 7px 8px; outline: none; }
#gate input:focus { border-color: #ffb84a; }
#gate .row { display: flex; gap: 8px; align-items: center; }
#gate .row > :first-child { flex: 1; }
#gate button { font: inherit; color: #ffb84a; background: #5a4d3a; border: 2px solid #1a1610; box-shadow: inset 1px 1px 0 #7a6a50, inset -1px -1px 0 #261f16; padding: 7px 12px; cursor: pointer; text-shadow: 1px 1px 0 #000; }
#gate button:hover { background: #6b5c45; color: #fff; }
#gate button:disabled { opacity: .45; cursor: default; }
#gate button.go { background: #4b7a2a; color: #fff; width: 100%; margin-top: 12px; padding: 10px; }
#gate button.link { background: none; border: none; box-shadow: none; color: #9fd0ff; padding: 2px 0; text-decoration: underline; text-shadow: none; }
#gate .warn { background: #4a2a22; border: 2px solid #1a1610; color: #ffb4a0; padding: 8px 10px; margin-bottom: 12px; }
#gate .note { color: #c8b78e; font-size: 12px; margin-top: 6px; }
#gate .err { color: #ff8a7a; margin-top: 8px; min-height: 1em; }
#gate .ok { color: #9fe07a; }
#gate .addr { word-break: break-all; color: #9fd0ff; cursor: pointer; }
#gate a { color: #9fd0ff; }
#gate .hide { display: none; }
#gate .sep { text-align: center; color: #c8b78e; margin: 4px 0; }
@media (max-width: 560px), (pointer: coarse) { #gate .wrap { padding: calc(20px + env(safe-area-inset-top)) 12px 40px; } #gate h1 { font-size: 22px; } #gate .card { padding: 12px; }
  #gate input[type=text], #gate input[type=password] { font-size: 16px; padding: 10px 8px; } #gate button { padding: 11px 12px; } #gate .row { flex-wrap: wrap; } }
`;

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v); }
  for (const kid of kids) el.append(kid);
  return el;
};

/** Show the landing page. Resolves with {privateKeyHex, address} once the player is in. */
export function showLanding(network = 'testnet-10', { title = 'Kaspa Browser', tag = 'apps that live on Kaspa and Arweave' } = {}) {   // (title, tag: another app on the same login, e.g. the canvas)
  const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
  const root = h('div', { id: 'gate' });
  const wrap = h('div', { class: 'wrap' });
  root.append(wrap);
  document.body.appendChild(root);

  return new Promise(resolve => {
    let kaspa = null, attempts = 0, lockedUntil = 0;
    const done = (privateKeyHex, address) => { root.remove(); style.remove(); resolve({ privateKeyHex, address, kaspa }); };
    const ready = loadKaspa().then(k => (kaspa = k));
    const needCrypto = !(window.crypto && crypto.subtle);

    const head = () => [
      h('h1', {}, title),
      h('p', { class: 'tag' }, tag),
      h('div', { class: 'warn' }, 'TESTNET ONLY. Never type a private key that holds real money. Whoever has a private key controls its coins. Yours is encrypted with your password in this browser and is never sent anywhere.'),
      needCrypto ? h('div', { class: 'warn' }, 'This page is not in a secure context, so the browser will not do encryption here. Open it on https:// or localhost.') : '',
    ];

    const faucetCard = (address) => {
      const a = h('div', { class: 'addr', title: 'click to copy' }, address || '(your address appears here once you have a key)');
      a.addEventListener('click', () => { if (address && navigator.clipboard) navigator.clipboard.writeText(address).then(() => { a.textContent = 'copied!'; setTimeout(() => (a.textContent = address), 900); }); });
      return h('div', { class: 'card' },
        h('h2', {}, 'Free test coins'),
        h('div', {}, 'Every order an app sends costs a tiny fee, paid in test KAS (no value). Get some from the testnet-10 faucet: ',
          h('a', { href: FAUCET, target: '_blank', rel: 'noopener noreferrer' }, 'faucet-tn10.kaspanet.io'), ' and paste your address:'),
        a);
    };

    // ---- welcome back: only the password is needed
    function renderUnlock() {
      const v = readVault();
      wrap.textContent = '';
      const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'password' });
      const err = h('div', { class: 'err' });
      const btn = h('button', { class: 'go' }, 'Unlock and play');
      async function unlock() {
        if (performance.now() < lockedUntil) { err.textContent = 'wait a moment before trying again'; return; }
        err.textContent = ''; btn.disabled = true;
        try {
          await ready;
          const hex = await openVault(pw.value);
          done(hex, v.address);
        } catch (e) {
          attempts++; lockedUntil = performance.now() + Math.min(8000, 700 * attempts);     // a growing pause between wrong guesses
          err.textContent = e.message === 'wrong password' ? 'Wrong password.' : 'Could not unlock: ' + e.message;
          btn.disabled = false; pw.select();
        }
      }
      btn.addEventListener('click', unlock);
      pw.addEventListener('keydown', e => { if (e.key === 'Enter') unlock(); });
      wrap.append(...head(),
        h('div', { class: 'card' },
          h('h2', {}, 'Welcome back'),
          h('div', { class: 'note' }, 'Saved login' + (SLOT === 'main' ? '' : ' (' + SLOT + ')') + ':'),
          h('div', { class: 'addr' }, v.address),
          h('label', {}, 'Password'), pw, err, btn,
          h('div', { class: 'row', style: 'margin-top:10px' },
            h('button', { class: 'link', onclick: () => renderNew() }, 'Use a different login'),
            h('button', { class: 'link', onclick: () => { if (confirm('Forget this saved login on this browser?\n\nYou will need the private key again to play with this address. It cannot be recovered from here.')) { store.del(VAULT); renderNew(); } } }, 'Forget this login'))),
        faucetCard(v.address));
      setTimeout(() => pw.focus(), 50);
    }

    // ---- new player or a key to bring
    function renderNew() {
      wrap.textContent = '';
      const legacy = store.get(LEGACY);
      const keyIn = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'private key (64 hex characters)' });
      const showBtn = h('button', { type: 'button' }, 'show');
      showBtn.addEventListener('click', () => { keyIn.type = keyIn.type === 'password' ? 'text' : 'password'; showBtn.textContent = keyIn.type === 'password' ? 'show' : 'hide'; });
      const pubIn = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'public key or kaspatest: address (optional, checked against the private key)' });
      const pw1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'password to protect this login' });
      const pw2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'password again' });
      const remember = h('input', { type: 'checkbox', checked: '' });
      const err = h('div', { class: 'err' }), info = h('div', { class: 'note' });
      const btn = h('button', { class: 'go' }, 'Save and play');
      const faucetSlot = h('div');
      const setFaucet = (addr) => { faucetSlot.textContent = ''; faucetSlot.append(faucetCard(addr)); };
      setFaucet(null);

      async function derive() {
        await ready;
        if (!hex64(keyIn.value)) throw new Error('The private key must be 64 hex characters (0-9, a-f).');
        let d;
        try { d = describe(kaspa, keyIn.value, network); } catch { throw new Error('That is not a valid private key.'); }
        if (!publicMatches(pubIn.value, d)) throw new Error('That public key / address does not belong to this private key.');
        return d;
      }
      keyIn.addEventListener('change', async () => { try { const d = await derive(); info.textContent = 'This key plays as ' + d.address; setFaucet(d.address); err.textContent = ''; } catch (e) { info.textContent = ''; } });

      const makeBtn = h('button', { type: 'button' }, 'Create a new wallet for me');
      makeBtn.addEventListener('click', async () => {
        await ready; keyIn.value = makeKey(kaspa); keyIn.type = 'text'; showBtn.textContent = 'hide';
        const d = describe(kaspa, keyIn.value, network);
        info.innerHTML = ''; info.append(h('span', { class: 'ok' }, 'New wallet made. '), 'Write the private key down somewhere safe: if you lose the password or clear this browser, it is the only way back in. Your address: ' + d.address);
        setFaucet(d.address); err.textContent = '';
      });

      async function go() {
        err.textContent = ''; btn.disabled = true;
        try {
          const d = await derive();
          if (remember.checked) {
            if (needCrypto) throw new Error('Encryption is not available here; untick "remember" to play without saving.');
            if (pw1.value.length < 6) throw new Error('Choose a password of at least 6 characters.');
            if (pw1.value !== pw2.value) throw new Error('The two passwords do not match.');
            btn.textContent = 'Encrypting...';
            if (!(await saveVault(keyIn.value.trim().toLowerCase(), d.address, pw1.value))) throw new Error('Could not save in this browser (storage is blocked).');
            store.del(LEGACY);                           // the old unprotected copy goes
          }
          done(keyIn.value.trim().toLowerCase(), d.address);
        } catch (e) { err.textContent = e.message; btn.disabled = false; btn.textContent = 'Save and play'; }
      }
      btn.addEventListener('click', go);
      for (const el of [keyIn, pubIn, pw1, pw2]) el.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });

      const parts = [...head()];
      if (legacy && hex64(legacy)) {
        const useOld = h('button', { type: 'button' }, 'Protect it with a password');
        useOld.addEventListener('click', async () => { await ready; keyIn.value = legacy; const d = describe(kaspa, legacy, network); info.textContent = 'This key plays as ' + d.address; setFaucet(d.address); pw1.focus(); });
        parts.push(h('div', { class: 'card' }, h('h2', {}, 'An unprotected login was found'), h('div', { class: 'note' }, 'An earlier version kept your key in this browser as plain text. Put it behind a password now: it is removed once you save.'), h('div', { style: 'margin-top:8px' }, useOld)));
      }
      parts.push(
        h('div', { class: 'card' }, h('h2', {}, 'New here?'), h('div', {}, 'Make a free testnet wallet in one click.'), h('div', { style: 'margin-top:8px' }, makeBtn)),
        h('div', { class: 'card' },
          h('h2', {}, 'Your login'),
          h('label', {}, 'Private key'), h('div', { class: 'row' }, keyIn, showBtn),
          h('label', {}, 'Public key or address (optional)'), pubIn,
          info,
          h('label', {}, 'Password (encrypts the saved login on this browser)'), pw1, pw2,
          h('label', {}, h('span', {}, remember, ' remember me on this browser (needs the password to come back)')),
          err, btn),
        faucetSlot);
      wrap.append(...parts);
    }

    (readVault() ? renderUnlock : renderNew)();
  });
}
