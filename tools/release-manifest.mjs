// The release manifest of a built version of the browser: every file under a directory (dist/ by default) with its SHA-256, signed with the release
// key(s), written as <dir>/release.json (verify/extension/core.js has the format; docs/page-verify.md says what it protects).
//   node tools/release-manifest.mjs --new-key release-key.local.json     make a release key (Ed25519; *.local.json is git-ignored). Only the OWNER
//                                                                          makes the real one, and its public key goes into verify/extension/config.json
//   RELEASE_KEY=release-key.local.json node tools/release-manifest.mjs [dir]   sign dir/ (run after `npm run build`, or on a STAGE= layout of
//                                                                          tools/publish-site.mjs, which is what Arweave serves); several keys: a,b
//   node tools/release-manifest.mjs --check [dir]                          print the list without signing
// The list covers exactly the files in the directory except release.json itself; the page loads nothing else from its own site.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
process.removeAllListeners('warning');                       // Node 18 calls WebCrypto Ed25519 experimental
const { signRelease, openRelease, RELEASE_FILE, hex, keyId } = await import('../verify/extension/core.js');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A new Ed25519 release key: { publicKey: hex(32), privateKey: hex(PKCS#8) }. */
export async function newReleaseKey() {
  const k = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  return { kind: 'kaspa-browser release key (Ed25519)', publicKey: hex(new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', k.publicKey))), privateKey: hex(new Uint8Array(await globalThis.crypto.subtle.exportKey('pkcs8', k.privateKey))) };
}
const signerOf = k => ({ publicKey: k.publicKey, privateKey: Uint8Array.from(Buffer.from(k.privateKey, 'hex')) });

/** Every file under `dir` (not release.json): { path: sha256 hex }, sorted. */
export function filesOf(dir) {
  const out = {};
  (function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, e.name), r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (r !== RELEASE_FILE) out[r] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  })(dir, '');
  return out;
}

/** The payload for a file list ({ path: sha256 hex }). */
export function payloadFor(files, { seq = Math.floor(Date.now() / 1000), version, commit } = {}) {
  if (!files['index.html']) throw new Error('no index.html in the files: run npm run build first');
  if (!version) version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  if (!commit) { try { commit = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim(); } catch { commit = 'unknown'; } }
  return { format: 1, name: 'kaspa-browser', version, commit, seq, created: new Date(seq * 1000).toISOString(), fallback: 'index.html', files };
}
export const payloadOf = (dir, opts) => payloadFor(filesOf(dir), opts);
/** The files of a Map (path -> bytes), as tools/publish-site.mjs holds them (the SDK in pieces): { path: sha256 hex }, sorted. */
export const filesOfMap = m => Object.fromEntries([...m.keys()].filter(p => p !== RELEASE_FILE).sort().map(p => [p, crypto.createHash('sha256').update(m.get(p)).digest('hex')]));

/** Sign a payload with key objects ({publicKey, privateKey} as in a key file): the release.json text, checked to open with those keys. */
export async function signPayload(payload, keys) {
  const text = await signRelease(payload, keys.map(signerOf));
  const back = await openRelease(text, { keys: keys.map(k => k.publicKey), threshold: keys.length });
  if (!back.ok) throw new Error('the release does not open with its own keys: ' + back.problem);
  return text;
}
/** The key files named in RELEASE_KEY (comma-separated), or []. */
export const keysFromEnv = () => String(process.env.RELEASE_KEY || '').split(',').filter(Boolean).map(f => JSON.parse(fs.readFileSync(f, 'utf8')));

/** Sign `dir`; writes dir/release.json and returns its text. */
export async function signDir(dir, keys, opts) {
  const text = await signPayload(payloadOf(dir, opts), keys);
  fs.writeFileSync(path.join(dir, RELEASE_FILE), text);
  return text;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--new-key') {
    const file = args[1]; if (!file || !file.endsWith('.local.json')) { console.error('give a file name ending in .local.json (git-ignored)'); process.exit(1); }
    if (fs.existsSync(file)) { console.error(file + ' exists: not overwriting a key'); process.exit(1); }
    const k = await newReleaseKey();
    fs.writeFileSync(file, JSON.stringify(k, null, 1) + '\n', { mode: 0o600 });
    console.log('release key written to', file, '\npublic key', k.publicKey, '(id ' + await keyId(k.publicKey) + '): put it in verify/extension/config.json "keys"');
    process.exit(0);
  }
  const check = args[0] === '--check', dir = path.resolve(args.filter(a => !a.startsWith('--'))[0] || path.join(ROOT, 'dist'));
  if (check) { const p = payloadOf(dir); console.log(JSON.stringify(p, null, 1)); process.exit(0); }
  const keys = keysFromEnv();
  if (!keys.length) { console.error('RELEASE_KEY=<key file>[,<key file>] is needed (make one with --new-key); nothing signed'); process.exit(1); }
  const text = await signDir(dir, keys);
  const p = JSON.parse(JSON.parse(text).payload);
  console.log('signed', Object.keys(p.files).length, 'files of', dir, '| version', p.version, 'commit', p.commit, 'seq', p.seq, '| keys', (await Promise.all(keys.map(k => keyId(k.publicKey)))).join(', '));
}
