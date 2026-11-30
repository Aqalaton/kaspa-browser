// Writes public/reference-header.json: a recent chain block header of testnet-10, the build's difficulty reference (src/chain/reference.js). Run by
// `npm run build` before Vite. TESTNET ONLY.
//   node tools/reference-header.mjs            from a node through Kaspa's public resolver (needs a global WebSocket: Node 22)
// (Not from the public REST API: it gives only the first level of a header's parents, so its headers do not hash to their blocks.)
// The header is checked here (its hash and proof of work, as the page will) before it is written. When no source answers, the header already in the
// file is kept, with a warning saying how old it is (the page makes its floor more generous with age); with no file at all, the build stops.
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'reference-header.json');
const NETWORK = 'testnet-10';
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const { checkReference } = await import('../src/chain/reference.js');

const plain = v => (typeof v === 'bigint' ? String(v) : Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([a, b]) => [a, plain(b)])) : v);
const FIELDS = ['version', 'parentsByLevel', 'hashMerkleRoot', 'acceptedIdMerkleRoot', 'utxoCommitment', 'timestamp', 'bits', 'nonce', 'daaScore', 'blueWork', 'blueScore', 'pruningPoint'];
const pick = h => Object.fromEntries(FIELDS.map(f => [f, plain(h[f])]));
const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);

async function fromNode() {
  if (typeof globalThis.WebSocket !== 'function') throw new Error('no WebSocket in this Node (Node 22 has one)');
  const r = new k.RpcClient({ resolver: new k.Resolver(), encoding: k.Encoding.Borsh, networkId: NETWORK });
  try {
    await within(r.connect(), 30000);
    if (!(await within(r.getServerInfo(), 10000)).isSynced) throw new Error('the node is not synced');
    const sink = (await r.getSink()).sink, b = (await r.getBlock({ hash: sink, includeTransactions: false })).block;
    return { hash: sink, header: pick(b.header), from: r.url };
  } finally { try { await r.disconnect(); } catch { /* gone */ } }
}
let got = null;
for (const source of [fromNode]) {
  try {
    const r = await source(), ref = { network: NETWORK, hash: r.hash, header: r.header, daaScore: r.header.daaScore, written: new Date().toISOString(), from: r.from };
    checkReference(k, ref, NETWORK);                                   // as the page will check it
    got = ref; break;
  } catch (e) { console.warn('reference header: ' + source.name + ' failed: ' + (e.message || e)); }
}
if (got) {
  fs.writeFileSync(OUT, JSON.stringify(got, null, 1) + '\n');
  console.log('reference header: ' + got.hash.slice(0, 16) + ' at DAA score ' + got.daaScore + ' (' + new Date(Number(got.header.timestamp)).toISOString() + '), from ' + got.from);
} else {
  let old = null; try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')); checkReference(k, old, NETWORK); } catch (e) { old = null; }
  if (!old) { console.error('reference header: no source answered and there is no valid ' + path.relative(ROOT, OUT) + ': the build has no difficulty reference'); process.exit(1); }
  const days = Math.floor((Date.now() - Number(old.header.timestamp)) / 86400000);
  console.warn('reference header: KEPT the one in the file, ' + days + ' days old (written ' + old.written + ')');
}
process.exit(0);
