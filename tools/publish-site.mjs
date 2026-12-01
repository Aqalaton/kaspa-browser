// Publish the browser itself to Arweave: every file of the built site (dist/, `npm run build`) as an item, and an Arweave path manifest tying them
// into one site under one id, so a version can be opened at https://<gateway>/<manifest id>/ (and at any path, e.g. /canvas.kaspa: the manifest's
// fallback is the browser's page) and never changes.
//   AR_KEY=<key> node tools/publish-site.mjs                        Arweave TESTNET (ar.io's free testnet; items up to 5 MiB)
//   AR_KEY=<key> ARWEAVE_MAINNET=yes node tools/publish-site.mjs    Arweave MAINNET through ArDrive Turbo's FREE tier, with the owner's go-ahead:
//        the SDK is gzipped and every item is under 105 KiB; the upload STOPS at the first item that is not free (the key holds no credits, so a
//        paid item is refused, never charged). Items already uploaded (site-items.json, by SHA-256) are reused, so a new version uploads only
//        what changed.
//   STAGE=<dir> ...                                                 write the exact layout to <dir> instead of uploading (to test it first)
//   RELEASE_KEY=<key file>[,...] ...                                 also sign the version's release.json (tools/release-manifest.mjs, docs/page-verify.md):
//        every file as served here (the SDK in its pieces) with its SHA-256. It goes into the path manifest as a file like any other, so the version's
//        Arweave id commits to it; site-versions.json records its hash. Without a key, no release.json: the page-verify extension blocks that version.
// After uploading, every file is read back through a gateway AT ITS PATH in the manifest and its SHA-256 checked; only then is the version
// recorded in site-versions.json.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildDataItem, upload, AR_TESTNET_UPLOAD, AR_TESTNET_GATEWAY, AR_MAINNET_UPLOAD } from '../src/arweave.js';
import { loadSigner } from './arweave-signer.mjs';
import { payloadFor, filesOfMap, signPayload, keysFromEnv } from './release-manifest.mjs';
import { signingBytes } from '../verify/extension/core.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), DIST = path.join(ROOT, 'dist');
const MAINNET = process.env.ARWEAVE_MAINNET === 'yes', STAGE = process.env.STAGE || null;
const NET = MAINNET ? 'arweave-mainnet' : 'arweave-testnet';
const ENDPOINT = MAINNET ? AR_MAINNET_UPLOAD : AR_TESTNET_UPLOAD;
const READ_GATEWAY = MAINNET ? 'https://turbo-gateway.com' : AR_TESTNET_GATEWAY;          // Turbo's gateway serves its uploads at once
const OPEN_GATEWAY = MAINNET ? 'https://arweave.net' : AR_TESTNET_GATEWAY;
const PIECE = MAINNET ? 100_000 : 4 * 1024 * 1024, GZIP = MAINNET;
const FREE_ITEM_MAX = 107_520;                                                              // Turbo's freeUploadLimitBytes (29 Nov 2026)
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const typeOf = p => TYPES[path.extname(p)] || (path.basename(p) === 'LICENSE' ? 'text/plain' : 'application/octet-stream');

// ---- the files, with the SDK in pieces
const files = new Map();                                            // path in the site -> bytes
(function walk(dir, rel = '') { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name), r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(p, r); else files.set(r, fs.readFileSync(p)); } })(DIST);
if (!files.has('index.html')) { console.error('dist/ has no index.html: run npm run build first'); process.exit(1); }
function inPieces(sitePath, listName, stem) {
  const whole = files.get(sitePath); if (!whole) return;
  files.delete(sitePath);
  const body = GZIP ? zlib.gzipSync(whole, { level: 9 }) : whole, parts = [];
  for (let i = 0, n = 0; i < body.length; i += PIECE, n++) { const name = stem + '.' + n; files.set('kaspa/' + name, body.subarray(i, i + PIECE)); parts.push(name); }
  files.set('kaspa/' + listName, Buffer.from(JSON.stringify({ parts, sha256: sha(whole), bytes: whole.length, ...(GZIP ? { gzip: true } : {}) }) + '\n'));
}
inPieces('kaspa/kaspa_bg.wasm', 'wasm.json', GZIP ? 'kaspa_bg.wasm.gz' : 'kaspa_bg.wasm');
if (MAINNET) inPieces('kaspa/kaspa.js', 'js.json', 'kaspa.js.gz');
const commit = (() => { try { return execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim(); } catch { return 'unknown'; } })();
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const releaseKeys = keysFromEnv();
let releaseSha = null;
if (releaseKeys.length) {
  const text = await signPayload(payloadFor(filesOfMap(files), { version, commit }), releaseKeys);
  files.set('release.json', Buffer.from(text));
  releaseSha = crypto.createHash('sha256').update(signingBytes(JSON.parse(text).payload)).digest('hex');
  console.log('release.json signed by', releaseKeys.length, 'key(s); release', releaseSha.slice(0, 16));
}
console.log(NET, '|', files.size, 'files,', [...files.values()].reduce((n, b) => n + b.length, 0), 'bytes | commit', commit);
if (MAINNET) for (const [p, b] of files) if (b.length > FREE_ITEM_MAX - 2048) { console.error(p + ' is ' + b.length + ' bytes: over the free item size, nothing uploaded'); process.exit(1); }

if (STAGE) {                                                        // the exact layout, to test before uploading
  fs.rmSync(STAGE, { recursive: true, force: true });
  for (const [p, b] of files) { fs.mkdirSync(path.dirname(path.join(STAGE, p)), { recursive: true }); fs.writeFileSync(path.join(STAGE, p), b); }
  console.log('staged in', STAGE, '(nothing uploaded)'); process.exit(0);
}

// ---- upload each file (reusing items already uploaded with the same bytes), then the manifest
if (!process.env.AR_KEY) { console.error('AR_KEY=<arweave key file> is needed'); process.exit(1); }
const signer = loadSigner(process.env.AR_KEY);
const cacheFile = path.join(ROOT, 'site-items.json');
const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : { note: 'Arweave items of the browser\'s files, by SHA-256, per network: tools/publish-site.mjs reuses them.', items: {} };
cache.items[NET] = cache.items[NET] || {};
const saveCache = () => fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 1) + '\n');
async function put(bytes, tags) {
  const item = await buildDataItem({ data: new Uint8Array(bytes), signer, tags });
  if (MAINNET && item.bytes.length > FREE_ITEM_MAX) throw new Error('an item is ' + item.bytes.length + ' bytes, over the free limit');
  const up = await upload(item, { endpoint: ENDPOINT });
  if (MAINNET && !up.free) throw new Error('Turbo did not take an item for free: stopping (nothing paid). Answer: ' + JSON.stringify(up.answer).slice(0, 200));
  return up.id;
}
const paths = {};
let uploaded = 0, reused = 0;
try {
  for (const [p, bytes] of files) {
    const h = sha(bytes), known = cache.items[NET][h];
    if (known) { paths[p] = { id: known }; reused++; continue; }
    const id = await put(bytes, [{ name: 'Content-Type', value: typeOf(p) }, { name: 'App-Name', value: 'KaspaBrowser' }, { name: 'Kind', value: 'site-file' }, { name: 'Path', value: p }, { name: 'SHA-256', value: h }]);
    paths[p] = { id }; cache.items[NET][h] = id; saveCache(); uploaded++;
    console.log('  ' + p.padEnd(34), String(bytes.length).padStart(8), 'bytes ->', id);
  }
} catch (e) { console.error('STOPPED:', e.message); console.error(uploaded, 'items uploaded before stopping (kept in site-items.json for next time)'); process.exit(1); }
console.log(uploaded, 'uploaded,', reused, 'reused');
const manifest = { manifest: 'arweave/paths', version: '0.2.0', index: { path: 'index.html' }, fallback: { id: paths['index.html'].id }, paths };
let mId;
try { mId = await put(new TextEncoder().encode(JSON.stringify(manifest)), [{ name: 'Content-Type', value: 'application/x.arweave-manifest+json' }, { name: 'App-Name', value: 'KaspaBrowser' }, { name: 'Kind', value: 'site' }, { name: 'Version', value: version }, { name: 'Commit', value: commit }]); }
catch (e) { console.error('STOPPED at the manifest:', e.message); process.exit(1); }
console.log('manifest', mId);

// ---- read every file back at its path in the manifest
const base = READ_GATEWAY + '/' + mId + '/', pending = new Set(files.keys());
for (let round = 0; round < 60 && pending.size; round++) {
  await Promise.all([...pending].map(async p => { try { const r = await fetch(base + p); if (r.ok && sha(Buffer.from(await r.arrayBuffer())) === sha(files.get(p))) pending.delete(p); } catch { /* not yet */ } }));
  if (pending.size) await new Promise(r => setTimeout(r, 5000));
}
if (pending.size) { console.error('not served (or not matching) yet through', READ_GATEWAY + ':', [...pending].slice(0, 8).join(', '), '- NOT recorded; manifest', mId); process.exit(1); }
console.log('every file read back through', READ_GATEWAY, 'at its path: all match');
const listFile = path.join(ROOT, 'site-versions.json');
const list = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')) : { note: 'Versions of the Kaspa browser itself stored on Arweave (tools/publish-site.mjs). Open one at <gateway>/<manifest>/.', versions: [] };
list.versions.push({ manifest: mId, url: OPEN_GATEWAY + '/' + mId + '/', network: NET, version, commit, files: files.size, uploaded, reused, ...(releaseSha ? { release: releaseSha } : {}), at: new Date().toISOString().slice(0, 10) });
fs.writeFileSync(listFile, JSON.stringify(list, null, 1) + '\n');
console.log('recorded in site-versions.json:', OPEN_GATEWAY + '/' + mId + '/');
