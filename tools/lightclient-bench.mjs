// The light client (src/chain/lightclient.js) against a live testnet-10 node, READ-ONLY: how many headers, bytes and seconds it takes to verify the
// chain from the build's reference header, to follow it, and to catch up densely; optionally records what it fetched as a test fixture.
//   node tools/lightclient-bench.mjs [--follow 60] [--dense 300] [--deep] [--record test/fixtures/lightclient-tn10.json.gz]
// Needs a global WebSocket (Node 22). TESTNET ONLY: it signs and sends nothing.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i < 0 ? def : (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true); };
let bytesIn = 0;
const WS = globalThis.WebSocket;
if (typeof WS !== 'function') { console.error('needs Node 22 (global WebSocket)'); process.exit(1); }
globalThis.WebSocket = class extends WS { constructor(...a) { super(...a); this.addEventListener('message', e => { const d = e.data; bytesIn += typeof d === 'string' ? d.length : (d.byteLength ?? d.size ?? 0); }); } };
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const LC = await import('../src/chain/lightclient.js');
const { encodeFixture } = await import('../test/lightclient-fixture.mjs');

const rpc = new k.RpcClient({ resolver: new k.Resolver(), encoding: k.Encoding.Borsh, networkId: 'testnet-10' });
await rpc.connect();
console.log('node', rpc.url);
const rec = { blocks: new Map(), chains: [], sinks: [] };
const live = LC.rpcSource(rpc);
const source = {
  async block(h) { const b = await live.block(h); rec.blocks.set(String(h).toLowerCase(), b); return b; },
  async chainFrom(h) { const r = await live.chainFrom(h); rec.chains.push({ from: String(h).toLowerCase(), added: r.added.map(x => x.toLowerCase()), removed: r.removed.map(x => x.toLowerCase()) }); return r; },
  async sink() { const s = await live.sink(); rec.sinks.push(s.toLowerCase()); return s; },
};
const ref = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/reference-header.json'), 'utf8'));
const startedAt = Date.now();
const mb = n => (n / 1048576).toFixed(2) + ' MB';

// 1. from the shipped reference header
let b0 = bytesIn, t0 = Date.now();
const client = LC.createLightClient({ kaspa: k, source, anchors: [{ from: 'shipped', hash: ref.hash, header: ref.header }], network: 'testnet-10', log: console.log });
await client.start();
const s = client.status();
console.log('VERIFY from shipped header (' + ((startedAt - Number(ref.header.timestamp)) / 3600e3).toFixed(2) + ' h old):', s.state, s.why || '', JSON.stringify(s.proof), JSON.stringify(s.stretch), "proofMs", s.proofMs, "stretchMs", s.stretchMs,
  'headers', s.headers, 'bytes', mb(bytesIn - b0), 'ms', Date.now() - t0);
const result = { node: rpc.url, at: new Date(startedAt).toISOString(), anchorAgeH: (startedAt - Number(ref.header.timestamp)) / 3600e3, verify: { state: s.state, why: s.why, proof: s.proof, stretch: s.stretch, headers: s.headers, bytes: bytesIn - b0, ms: Date.now() - t0 } };

// 2. follow
const followS = Number(arg('follow', 0));
if (followS && s.state === 'verified') {
  b0 = bytesIn; t0 = Date.now(); const f0 = client.status().followed;
  while (Date.now() - t0 < followS * 1000) { await new Promise(r => setTimeout(r, 5000)); await client.follow(); }
  const f = client.status();
  console.log('FOLLOW', followS, 's:', f.state, f.why || '', 'blocks', f.followed - f0, 'bytes', mb(bytesIn - b0), 'per s', ((bytesIn - b0) / followS / 1024).toFixed(1) + ' KB');
  result.follow = { seconds: followS, blocks: f.followed - f0, bytes: bytesIn - b0, state: f.state, why: f.why };
}
const recordedAt = Date.now();
const recordPath = arg('record', null);
if (recordPath) {
  const fx = encodeFixture({ startedAt, recordedAt, sinks: rec.sinks, chains: rec.chains, blocks: rec.blocks, reference: ref });
  fs.writeFileSync(path.resolve(ROOT, recordPath), zlib.gzipSync(Buffer.from(JSON.stringify(fx)), { level: 9 }));
  console.log('recorded', rec.blocks.size, 'blocks,', rec.chains.length, 'chain answers to', recordPath, mb(fs.statSync(path.resolve(ROOT, recordPath)).size));
}

// 3. dense catch-up: every chain block over the last N seconds (not recorded)
const denseS = Number(arg('dense', 0));
if (denseS) {
  const tipHash = (await live.sink()).toLowerCase(), tb = await live.block(tipHash);
  const tip = LC.norm(tb.header, tipHash); tip.verbose = tb.verbose;
  b0 = bytesIn; t0 = Date.now();
  try {
    const d = await LC.verifyStretch({ kaspa: k, source: live, tip, nowMs: Date.now(), stretchMs: denseS * 1000 });
    const ms = Date.now() - t0, per = (bytesIn - b0) / d.headers;
    console.log('DENSE', denseS, 's of chain:', d.blocks, 'chain blocks,', d.headers, 'headers,', mb(bytesIn - b0), (d.headers / (ms / 1000)).toFixed(0) + ' headers/s,', (per / 1024).toFixed(2) + ' KB/header');
    const perHour = d.blocks / denseS * 3600;
    console.log('  => 1 hour:', perHour.toFixed(0), 'headers,', mb(perHour * per), ',', (perHour / (d.headers / (ms / 1000))).toFixed(0), 's; 1 day:', mb(perHour * 24 * per), ',', (perHour * 24 / (d.headers / (ms / 1000)) / 60).toFixed(0), 'min');
    result.dense = { seconds: denseS, blocks: d.blocks, headers: d.headers, bytes: bytesIn - b0, ms };
  } catch (e) { console.log('DENSE failed:', e.message); result.dense = { failed: e.message }; }
}

// 4. deeper anchors (a level parent hours back, taken as trusted here only to measure the proof's size)
if (arg('deep', false)) {
  const tipHash = (await live.sink()).toLowerCase(), tb = await live.block(tipHash);
  const tip = LC.norm(tb.header, tipHash);
  result.deep = [];
  for (const lvl of [30, 33, 35, 37]) {
    const ah = (tip.parents[lvl] || [])[0]; if (!ah) continue;
    let ab; try { ab = await live.block(ah); } catch (e) { console.log('level', lvl, 'anchor unavailable:', e.message.slice(0, 80)); continue; }
    const anchor = LC.norm(ab.header, ah);
    b0 = bytesIn; t0 = Date.now();
    const p = await LC.proveWork({ kaspa: k, source: live, anchor, tipHash, nowMs: Date.now() });
    const h = (Date.now() - anchor.ts) / 3600e3;
    console.log('PROOF over', h.toFixed(1), 'h:', p.ok ? 'ok' : 'FAILED ' + p.why, 'mu', p.mu, 'counted', p.counted, 'headers', p.headers, mb(bytesIn - b0), (Date.now() - t0) + ' ms', 'work/need', p.need ? (Number(p.work * 1000n / (p.need * 4n)) / 10).toFixed(1) + '% of the network' : '');
    result.deep.push({ hours: h, ok: p.ok, why: p.why, mu: p.mu, counted: p.counted, headers: p.headers, bytes: bytesIn - b0, ms: Date.now() - t0 });
  }
}
fs.writeFileSync(path.join(ROOT, 'docs', 'light-client-bench.json'), JSON.stringify(result, (a, b) => (typeof b === 'bigint' ? String(b) : b), 1) + '\n');
client.stop();
await rpc.disconnect();
process.exit(0);
