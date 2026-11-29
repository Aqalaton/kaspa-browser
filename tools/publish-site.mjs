// Publish the browser itself to Arweave: every file of the built site (dist/, `npm run build`) as an item, and an Arweave path manifest tying them
// into one site under one id, so a version can be opened at https://<gateway>/<manifest id>/ and never changes.
//   AR_KEY=<arweave key file> node tools/publish-site.mjs
// TESTNET ONLY by default (ar.io's free testnet service; an item may be at most 5 MiB, so the 11 MB Kaspa SDK binary is stored in pieces that
// src/chain/sdk.js joins and checks). After uploading, every file is read back through the gateway AT ITS PATH in the manifest and its SHA-256
// checked; only then is the version recorded in site-versions.json.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildDataItem, upload, AR_TESTNET_UPLOAD, AR_TESTNET_GATEWAY } from '../src/arweave.js';
import { loadSigner } from './arweave-signer.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), DIST = path.join(ROOT, 'dist');
if (!process.env.AR_KEY) { console.error('AR_KEY=<arweave key file> is needed'); process.exit(1); }
if (process.env.AR_UPLOAD && process.env.AR_UPLOAD !== AR_TESTNET_UPLOAD && process.env.ARWEAVE_MAINNET !== 'yes') { console.error('mainnet uploads cost AR: set ARWEAVE_MAINNET=yes only with the owner\'s go-ahead'); process.exit(1); }
const ENDPOINT = process.env.AR_UPLOAD || AR_TESTNET_UPLOAD, GATEWAY = process.env.AR_GATEWAY || AR_TESTNET_GATEWAY;
const PIECE = 4 * 1024 * 1024;
const signer = loadSigner(process.env.AR_KEY);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const typeOf = p => TYPES[path.extname(p)] || (path.basename(p) === 'LICENSE' ? 'text/plain' : 'application/octet-stream');

// the files, with the SDK binary in pieces
const files = new Map();                                            // path in the site -> bytes
(function walk(dir, rel = '') { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name), r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(p, r); else files.set(r, fs.readFileSync(p)); } })(DIST);
if (!files.has('index.html')) { console.error('dist/ has no index.html: run npm run build first'); process.exit(1); }
const wasm = files.get('kaspa/kaspa_bg.wasm');
if (wasm) {
  files.delete('kaspa/kaspa_bg.wasm');
  const parts = [];
  for (let i = 0, n = 0; i < wasm.length; i += PIECE, n++) { const name = 'kaspa_bg.wasm.' + n; files.set('kaspa/' + name, wasm.subarray(i, i + PIECE)); parts.push(name); }
  files.set('kaspa/wasm.json', Buffer.from(JSON.stringify({ parts, sha256: sha(wasm), bytes: wasm.length }) + '\n'));
}
const commit = (() => { try { return execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim(); } catch { return 'unknown'; } })();
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
console.log(files.size, 'files,', [...files.values()].reduce((n, b) => n + b.length, 0), 'bytes | commit', commit);

// each file as an item
const paths = {};
for (const [p, bytes] of files) {
  if (bytes.length > 5 * 1024 * 1024) { console.error(p + ' is over 5 MiB'); process.exit(1); }
  const item = await buildDataItem({ data: new Uint8Array(bytes), signer, tags: [{ name: 'Content-Type', value: typeOf(p) }, { name: 'App-Name', value: 'KaspaBrowser' }, { name: 'Kind', value: 'site-file' }, { name: 'Path', value: p }, { name: 'SHA-256', value: sha(bytes) }] });
  const up = await upload(item, { endpoint: ENDPOINT });
  paths[p] = { id: up.id };
  console.log('  ' + p.padEnd(40), String(bytes.length).padStart(9), 'bytes ->', up.id, up.free ? '(free)' : '');
}
// the manifest
// fallback: any path the manifest does not list (canvas.kaspa, kasia.kaspa) gets the browser's page, which opens the app the path names
const manifest = { manifest: 'arweave/paths', version: '0.2.0', index: { path: 'index.html' }, fallback: { id: paths['index.html'].id }, paths };
const mItem = await buildDataItem({ data: new TextEncoder().encode(JSON.stringify(manifest)), signer, tags: [{ name: 'Content-Type', value: 'application/x.arweave-manifest+json' }, { name: 'App-Name', value: 'KaspaBrowser' }, { name: 'Kind', value: 'site' }, { name: 'Version', value: version }, { name: 'Commit', value: commit }] });
const m = await upload(mItem, { endpoint: ENDPOINT });
const url = GATEWAY + '/' + m.id + '/';
console.log('manifest', m.id, '->', url);

// read every file back at its path in the manifest
const pending = new Set(files.keys());
for (let round = 0; round < 40 && pending.size; round++) {
  for (const p of [...pending]) {
    try { const r = await fetch(url + p); if (r.ok && sha(Buffer.from(await r.arrayBuffer())) === sha(files.get(p))) pending.delete(p); } catch { /* not yet */ }
  }
  if (pending.size) await new Promise(r => setTimeout(r, 5000));
}
if (pending.size) { console.error('not served (or not matching) yet:', [...pending].join(', '), '- NOT recorded'); process.exit(1); }
console.log('every file read back through', GATEWAY, 'at its path: all match');
const listFile = path.join(ROOT, 'site-versions.json');
const list = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')) : { note: 'Versions of the Kaspa browser itself stored on Arweave (tools/publish-site.mjs). Open one at <gateway>/<manifest>/.', versions: [] };
list.versions.push({ manifest: m.id, url, network: ENDPOINT === AR_TESTNET_UPLOAD ? 'arweave-testnet (ar.io)' : 'arweave', version, commit, files: files.size, at: new Date().toISOString().slice(0, 10) });
fs.writeFileSync(listFile, JSON.stringify(list, null, 1) + '\n');
console.log('recorded in site-versions.json');
