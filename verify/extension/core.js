// Page verification, the part shared by the extension (background.js), the tools (tools/release-manifest.mjs, tools/verify-site.mjs) and the tests.
// Plain ES module, WebCrypto only (Ed25519, SHA-256, SHA-384, RSA-PSS): it runs unchanged in Chromium, Firefox and Node.
//
// A RELEASE is the signed list of every file one version of the Kaspa Browser serves (path -> SHA-256). It is published next to the page as
// release.json, but where it comes from does not matter: it counts only if enough of the release keys pinned in the extension signed it.
//   { "kaspaBrowserRelease": 1, "payload": "<JSON text>", "signatures": [{ "key": "<ed25519 public key, hex>", "sig": "<hex>" }] }
// The payload is signed as the bytes of DOMAIN + "\n" + payload (the exact text, so no JSON canonicalisation is needed):
//   { format: 1, name: "kaspa-browser", version, commit, seq, created, fallback: "index.html", files: { "<path>": "<sha256 hex>" } }
// `seq` only grows from one release to the next (the build uses the time in seconds); `fallback` is the file served for a page path that is not a
// file (an Arweave path manifest's fallback, GitHub Pages' 404.html): /canvas.kaspa is the browser's page.

export const DOMAIN = 'kaspa-browser-release-v1';
export const RELEASE_FILE = 'release.json';
const enc = new TextEncoder();
const subtle = globalThis.crypto.subtle;

export const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
export const unhex = s => { if (!/^([0-9a-f]{2})*$/i.test(String(s))) throw new Error('not hex'); const o = new Uint8Array(s.length / 2); for (let i = 0; i < o.length; i++) o[i] = parseInt(s.substr(i * 2, 2), 16); return o; };
export const b64u = b => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
export const b64 = b => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = s => { const t = atob(s), o = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) o[i] = t.charCodeAt(i); return o; };
export const sha256Hex = async bytes => hex(new Uint8Array(await subtle.digest('SHA-256', bytes)));
export const signingBytes = payloadText => enc.encode(DOMAIN + '\n' + payloadText);

/** A release key's short id (first 16 hex digits of the SHA-256 of the public key), for showing. */
export const keyId = async pubHex => (await sha256Hex(unhex(pubHex))).slice(0, 16);

const PATH_OK = p => typeof p === 'string' && p.length > 0 && p.length < 512 && !p.startsWith('/') && !p.split('/').some(s => s === '' || s === '.' || s === '..');

/** Check a payload's shape: the problem, or null. */
export function payloadProblem(p) {
  if (!p || typeof p !== 'object') return 'the release is not an object';
  if (p.format !== 1 || p.name !== 'kaspa-browser') return 'not a Kasweave Browser release (format 1)';
  if (!Number.isSafeInteger(p.seq) || p.seq < 0) return 'the release has no sequence number';
  if (!p.files || typeof p.files !== 'object') return 'the release lists no files';
  const paths = Object.keys(p.files);
  if (!paths.length || paths.length > 5000) return 'the release lists no files (or too many)';
  for (const k of paths) if (!PATH_OK(k) || !/^[0-9a-f]{64}$/.test(String(p.files[k]))) return 'a bad entry in the file list: ' + String(k).slice(0, 80);
  if (!(p.fallback in p.files)) return 'the fallback page is not in the file list';
  return null;
}

/**
 * Open a release (its JSON text) with the pinned keys: { ok: true, release, payloadSha, signers } or { ok: false, problem }.
 * pin: { keys: [hex public keys], threshold = 1, minSeq = 0, revoked = [payload SHA-256 hex] }
 */
export async function openRelease(text, pin) {
  const keys = [...new Set((pin && pin.keys) || [])].filter(k => /^[0-9a-f]{64}$/i.test(k)).map(k => k.toLowerCase());
  const threshold = Math.max(1, (pin && pin.threshold) || 1);
  if (!keys.length) return { ok: false, problem: 'no release key is pinned in the extension' };
  let r; try { r = JSON.parse(text); } catch { return { ok: false, problem: 'release.json is not JSON' }; }
  if (!r || r.kaspaBrowserRelease !== 1 || typeof r.payload !== 'string' || !Array.isArray(r.signatures)) return { ok: false, problem: 'release.json is not a signed release' };
  const msg = signingBytes(r.payload), signers = new Set();
  for (const s of r.signatures.slice(0, 16)) {
    const k = String(s && s.key).toLowerCase();
    if (!keys.includes(k) || signers.has(k) || !/^[0-9a-f]{128}$/i.test(String(s.sig))) continue;
    try {
      const pub = await subtle.importKey('raw', unhex(k), { name: 'Ed25519' }, false, ['verify']);
      if (await subtle.verify({ name: 'Ed25519' }, pub, unhex(s.sig), msg)) signers.add(k);
    } catch { /* a bad key or signature counts for nothing */ }
  }
  if (signers.size < threshold) return { ok: false, problem: signers.size ? 'signed by ' + signers.size + ' pinned key(s), ' + threshold + ' needed' : 'not signed by a pinned release key' };
  let p; try { p = JSON.parse(r.payload); } catch { return { ok: false, problem: 'the signed payload is not JSON' }; }
  const bad = payloadProblem(p); if (bad) return { ok: false, problem: bad };
  const payloadSha = await sha256Hex(msg);
  if (((pin && pin.revoked) || []).includes(payloadSha)) return { ok: false, problem: 'this release was revoked' };
  if (p.seq < ((pin && pin.minSeq) || 0)) return { ok: false, problem: 'this release is older than the oldest one the extension accepts (seq ' + p.seq + ')' };
  return { ok: true, release: p, payloadSha, signers: [...signers] };
}

/** Sign a payload (object) with Ed25519 private keys (WebCrypto CryptoKeys, or PKCS#8 bytes): the release.json text. */
export async function signRelease(payload, signers) {
  const bad = payloadProblem(payload); if (bad) throw new Error(bad);
  const text = JSON.stringify(payload), msg = signingBytes(text), signatures = [];
  for (const { privateKey, publicKey } of signers) {
    const k = privateKey instanceof Uint8Array ? await subtle.importKey('pkcs8', privateKey, { name: 'Ed25519' }, false, ['sign']) : privateKey;
    signatures.push({ key: publicKey, sig: hex(new Uint8Array(await subtle.sign({ name: 'Ed25519' }, k, msg))) });
  }
  return JSON.stringify({ kaspaBrowserRelease: 1, payload: text, signatures }, null, 1) + '\n';
}

// ---- where a release is served (scopes)

/** An Arweave id's sandbox subdomain (lowercase base32 of the id's 32 bytes, as ar.io gateways name it; src/browser/login.js sandboxOf). */
export function sandboxOf(id) {
  const t = atob(id.replace(/-/g, '+').replace(/_/g, '/') + '='), A = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0, v = 0, out = '';
  for (let i = 0; i < t.length; i++) { v = (v << 8) | t.charCodeAt(i); bits += 8; while (bits >= 5) { out += A[(v >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) out += A[(v << (5 - bits)) & 31];
  return out;
}

/**
 * Every URL prefix the extension guards, from its config:
 *   prefixes: ["https://host/path/"]                       a release served at a fixed place (GitHub Pages, a local test server)
 *   arweave: { gateways: ["arweave.net"], manifests: [id] } every known version on every listed gateway, by path and on its sandbox subdomain
 */
export function scopesOf(config) {
  const out = new Set();
  for (const p of (config && config.prefixes) || []) { const u = new URL(p); if (u.protocol === 'https:' || u.protocol === 'http:') out.add(u.origin + u.pathname.replace(/[^/]*$/, '')); }
  const a = (config && config.arweave) || {};
  for (const g of a.gateways || []) for (const id of a.manifests || []) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(id) || !/^[a-z0-9.-]+$/i.test(g)) continue;
    out.add('https://' + g + '/' + id + '/'); out.add('https://' + sandboxOf(id) + '.' + g + '/' + id + '/');
  }
  return [...out];
}

/**
 * What the extension guards: { prefixes, origins }. An origin is DEDICATED when it serves nothing but the release (an Arweave sandbox subdomain,
 * an ArNS name's subdomain, a domain of its own): there EVERY request is guarded, because the web's boundary is the origin, not a path, and an
 * unchecked page at the same origin could read the page's storage (the saved wallet) and script its windows. A host the config lists as shared
 * (`sharedHosts`, and the bare gateway hosts, which serve all of Arweave by path) is guarded at the release's prefix only.
 */
export function guardOf(config) {
  const prefixes = scopesOf(config);
  const shared = new Set([...((config && config.sharedHosts) || []), ...(((config && config.arweave) || {}).gateways || [])].map(h => String(h).toLowerCase()));
  const origins = [...new Set(prefixes.map(p => new URL(p)).filter(u => !shared.has(u.hostname.toLowerCase())).map(u => u.origin))];
  return { prefixes, origins };
}

/**
 * The place a URL is in, and its path there ('' is the page): { prefix, path }; { prefix: null, outside: true, origin } for a URL at a dedicated
 * origin but outside every release prefix; null if the URL is not guarded. Query and fragment are not part of the path. `guard`: guardOf(), or
 * a list of prefixes.
 */
export function placeOf(url, guard) {
  const scopes = Array.isArray(guard) ? guard : guard.prefixes, origins = Array.isArray(guard) ? [] : guard.origins;
  let u; try { u = new URL(url); } catch { return null; }
  const bare = u.origin + u.pathname;
  let best = null;
  for (const s of scopes) if ((bare.startsWith(s) || bare + '/' === s) && (!best || s.length > best.length)) best = s;
  if (!best) return origins.includes(u.origin) ? { prefix: null, path: null, outside: true, origin: u.origin } : null;
  let path = bare.length >= best.length ? bare.slice(best.length) : '';
  try { path = decodeURIComponent(path); } catch { return { prefix: best, path: null }; }
  return { prefix: best, path };
}

/**
 * What a response at `path` must hash to: { sha, file } or null if the release does not list it. A document (a page load, not a fetch) at a path
 * that is not a file gets the release's fallback page, as the gateway's manifest fallback serves it; '' and directories get index.html.
 */
export function expectedFor(release, path, isDocument) {
  if (path === null) return null;
  let p = path === '' || path.endsWith('/') ? path + 'index.html' : path;
  if (p in release.files) return { sha: release.files[p], file: p };
  if (isDocument) return { sha: release.files[release.fallback], file: release.fallback };
  return null;
}

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json', wasm: 'application/wasm', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8' };
/** The Content-Type the extension serves a verified file with (the server's headers are dropped). */
export const typeOf = file => (/(^|\/)LICENSE$/.test(file) ? 'text/plain; charset=utf-8' : TYPES[(file.match(/\.([a-z0-9]+)$/i) || [])[1]] || 'application/octet-stream');

// ---- Arweave: an ANS-104 data item's id commits to its data (id = SHA-256 of the signature; the signature, RSA-PSS by the owner, covers the
// deep hash of ["dataitem", "1", signature type, owner, target, anchor, tag bytes, data]). Given an item's full bytes from ANY gateway, this checks
// that they are the item `id` names, trusting nobody: the item id alone pins the bytes. (Arweave type 1 signatures only.)
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const sha384 = async b => new Uint8Array(await subtle.digest('SHA-384', b));
async function deepHash(x) {
  if (Array.isArray(x)) {
    let acc = await sha384(cat(enc.encode('list'), enc.encode(String(x.length))));
    for (const c of x) acc = await sha384(cat(acc, await deepHash(c)));
    return acc;
  }
  return sha384(cat(await sha384(cat(enc.encode('blob'), enc.encode(String(x.length)))), await sha384(x)));
}
export async function itemProblem(bytes, id) {
  try {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint16(0, true) !== 1) return 'not an Arweave-signed (type 1) data item';
    let i = 2; const sig = bytes.subarray(i, i + 512); i += 512; const owner = bytes.subarray(i, i + 512); i += 512;
    let target = new Uint8Array(0), anchor = new Uint8Array(0);
    if (bytes[i++]) { target = bytes.subarray(i, i + 32); i += 32; }
    if (bytes[i++]) { anchor = bytes.subarray(i, i + 32); i += 32; }
    i += 8; const nBytes = dv.getUint32(i, true); i += 8;
    const tags = bytes.subarray(i, i + nBytes), data = bytes.subarray(i + nBytes);
    if (b64u(new Uint8Array(await subtle.digest('SHA-256', sig))) !== id) return 'the item\'s signature does not hash to its id';
    const msg = await deepHash([enc.encode('dataitem'), enc.encode('1'), enc.encode('1'), owner, target, anchor, tags, data]);
    const key = await subtle.importKey('jwk', { kty: 'RSA', n: b64u(owner), e: 'AQAB', alg: 'PS256', ext: true }, { name: 'RSA-PSS', hash: 'SHA-256' }, false, ['verify']);
    if (!(await subtle.verify({ name: 'RSA-PSS', saltLength: 32 }, key, sig, msg))) return 'the item\'s signature does not check';
    return null;
  } catch (e) { return 'not a data item (' + e.message + ')'; }
}
