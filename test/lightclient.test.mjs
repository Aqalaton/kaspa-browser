// The header light client (src/chain/lightclient.js) on a REAL stretch of testnet-10, recorded read-only by tools/lightclient-bench.mjs --record
// (test/fixtures/lightclient-tn10.json.gz: the work proof from the build's reference header to the tip, the last minute of the selected chain, and
// about 200 s of following it), and the attacks it must refuse. Run: npm test
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const LC = await import('../src/chain/lightclient.js');
const { decodeFixture, fixtureSource } = await import('./lightclient-fixture.mjs');
const { createLaneCheck } = await import('../src/chain/lanefeed.js');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const d = decodeFixture(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'test/fixtures/lightclient-tn10.json.gz')))));
const L = LC.NETS['testnet-10'].maxBlockLevel;

// ---- numbers, as consensus has them
{
  const bits = [...new Set([...d.blocks.values()].map(b => Number(b.header.bits)))];
  ok(bits.length > 5 && bits.every(b => LC.bitsOfTarget(LC.targetOfBits(b)) === b), 'compact bits <-> target round-trip on all ' + bits.length + ' difficulties in the recording (Uint256 from/compact_target_bits)');
  ok(LC.workOfBits(0x1d00ffff) === 4295032833n, 'calc_work: 2^256 / (target + 1), the Bitcoin genesis vector (0x1d00ffff -> 4295032833)');
  ok(LC.levelOf(1n << 200n, 250) === 49 && LC.levelOf(1n << 255n, 250) === 0, 'calc_level_from_pow: maxBlockLevel - bitlen(pow), never below 0');
  ok(LC.samplesIn(39n, 40n, 40) === 1n && LC.samplesIn(40n, 79n, 40) === 0n && LC.samplesIn(0n, 120n, 40) === 3n, 'sample positions are the multiples of 40 in (selected parent DAA, DAA]');
}

// ---- the real chain: verified from the build's reference header, then followed
const source = fixtureSource(d);
// the replay's clock: the recording's start, then just after the newest block served (as it was while recording)
const client = LC.createLightClient({ kaspa: k, source, anchors: [{ from: 'shipped', hash: d.reference.hash, header: d.reference.header }], nowFn: () => Math.max(d.startedAt, source.served.maxTs + 1000) });
await client.start();
const st = client.status();
ok(client.ready, 'the real chain verifies from the shipped header (' + ((d.startedAt - Number(d.reference.header.timestamp)) / 3600e3).toFixed(2) + ' h earlier): ' + (st.why || JSON.stringify(st.proof) + ' ' + JSON.stringify(st.stretch)));
for (let i = 0; i < 80; i++) { const before = client.status().followed; await client.follow(); if (client.status().followed === before && i > 2) break; }
const fs2 = client.status();
ok(client.ready && fs2.followed > 300, 'and is followed block by block for the recording\'s ' + Math.round((d.recordedAt - d.startedAt) / 1000) + ' s: ' + fs2.followed + ' chain blocks, every one checked');

// the consecutive real chain blocks in the recording (from the final tip down by selected parent)
const chain = (() => {
  const out = [];
  let h = client.status().tip.hash;
  while (d.blocks.has(h)) { const b = d.blocks.get(h); const n = LC.norm(b.header, h); n.verbose = b.verbose; out.push(n); if (!b.verbose) break; h = b.verbose.sp; }
  return out.reverse();
})();
ok(chain.length > 1000 && chain[chain.length - 1].ts - chain[0].ts > 250000, 'the recording holds ' + chain.length + ' consecutive chain blocks over ' + Math.round((chain[chain.length - 1].ts - chain[0].ts) / 1000) + ' s');
// Kaspa's difficulty rule on the real chain: how many steps had to keep their bits exactly, and how far the others moved
{
  let copies = 0, samples = 0, maxUp = 0, pmtChecked = 0;
  for (let i = 1; i < chain.length; i++) {
    const p = chain[i - 1], c = chain[i];
    if (LC.samplesIn(p.daa, c.daa, LC.DIFF_SAMPLE_RATE) === 0n) { copies++; if (c.bits !== p.bits) maxUp = Infinity; }
    else { samples++; maxUp = Math.max(maxUp, Number(c.target * 1000000n / p.target) / 1e6 - 1); }
  }
  ok(copies > 10 * samples && maxUp < 0.01, 'real chain: ' + copies + ' steps took no sample and kept their selected parent\'s bits EXACTLY; at the ' + samples + ' sample steps the target moved at most ' + (maxUp * 100).toFixed(3) + '%');
  const run = LC.createChainRun(chain[0], { nowFn: () => d.recordedAt });
  let why = null;
  for (let i = 1; i < chain.length && !why; i++) { why = run.add(chain[i], chain[i].verbose); if (LC.pastMedianEstimate(run.kept, chain[i].daa) !== null) pmtChecked++; }
  ok(!why && pmtChecked > 20, 'the whole recorded chain passes every step rule (' + pmtChecked + ' blocks also against the past median time, estimated from the chain)' + (why ? ': ' + why : ''));
}

// ---- attacks. A forged header must hash and meet its own (easier) target: mine it.
const plain = v => (typeof v === 'bigint' ? String(v) : v);
function forge(base, changes, { mine = true } = {}) {
  const hd = { ...base.raw, ...changes };
  const f = { version: hd.version, parentsByLevel: hd.parentsByLevel, hashMerkleRoot: hd.hashMerkleRoot, acceptedIdMerkleRoot: hd.acceptedIdMerkleRoot, utxoCommitment: hd.utxoCommitment,
    timestamp: BigInt(hd.timestamp), bits: hd.bits, nonce: BigInt(hd.nonce), daaScore: BigInt(hd.daaScore), blueWork: hd.blueWork, blueScore: BigInt(hd.blueScore), pruningPoint: hd.pruningPoint };
  let H = new k.Header(f);
  if (mine) {
    const P = new k.PoW(H);                                          // the pre-PoW hash leaves out nonce and timestamp: one matrix, many nonces
    let n = 0n; while (!P.checkWork(n)[0]) n++;
    P.free(); H.free(); f.nonce = n; H = new k.Header(f);
  }
  const hash = H.finalize(); H.free();
  const out = LC.norm({ ...hd, nonce: String(f.nonce), timestamp: String(f.timestamp), daaScore: String(f.daaScore), blueScore: String(f.blueScore) }, hash);
  out.verbose = base.verbose;
  return out;
}
const runTo = i => { const r = LC.createChainRun(chain[0], { nowFn: () => d.recordedAt }); for (let j = 1; j <= i; j++) { const w = r.add(chain[j], chain[j].verbose); if (w) throw new Error(w); } return r; };
const copyAt = chain.findIndex((c, i) => i > 400 && LC.samplesIn(chain[i - 1].daa, c.daa, 40) === 0n);
const sampleAt = chain.findIndex((c, i) => i > 400 && LC.samplesIn(chain[i - 1].daa, c.daa, 40) > 0n);
const easy = (t, x) => LC.bitsOfTarget(t * x);
{
  // a header with fake easy bits (1/64 of the difficulty: what the old floor let through) where no sample entered: Kaspa's rule says the bits stay
  const r = runTo(copyAt - 1), fake = forge(chain[copyAt], { bits: easy(chain[copyAt].target, 64n) });
  ok(LC.checkPow(k, fake, L).ok, 'forged: a real chain block re-mined at 1/64 of its difficulty (its hash and proof of work are valid)');
  ok(/DAA rule/.test(r.add(fake, fake.verbose) || ''), '...is refused where no sample entered its window: "' + (runTo(copyAt - 1).add(fake, fake.verbose) || '') + '"');
  ok(runTo(copyAt - 1).add(chain[copyAt], chain[copyAt].verbose) === null, '...while the real block there passes');
  // at a step where a sample enters, the bound: difficulty may not fall faster than time passes
  const r2 = runTo(sampleAt - 1), fake2 = forge(chain[sampleAt], { bits: easy(chain[sampleAt].target, 64n) });
  const why2 = r2.add(fake2, fake2.verbose) || '';
  ok(/faster than time passes/.test(why2), 'the same at a step where a sample enters the window: "' + why2.slice(0, 90) + '..."');
  ok(runTo(sampleAt - 1).add(chain[sampleAt], chain[sampleAt].verbose) === null, '...while the real block there passes');
}
{
  // a branch at a fraction of the difficulty: from a real chain block, 30 headers at 1/4096 of it, each crossing a sample position so its bits may
  // change, scores and blue work grown as an honest chain's would, timestamps 4 s apart (as fast as samples come)
  const forkAt = sampleAt - 1, r = runTo(forkAt);
  let prev = chain[forkAt], why = null, made = 0;
  const target = prev.target * 4096n;
  for (let i = 0; i < 30 && !why; i++) {
    const next = forge(prev, { parentsByLevel: [[prev.hash], ...prev.raw.parentsByLevel.slice(1)], bits: LC.bitsOfTarget(target), timestamp: String(prev.ts + 4000),
      daaScore: String((prev.daa / 40n + 1n) * 40n), blueScore: String(prev.blue + 1n), blueWork: (prev.bw + LC.workOfTarget(prev.target)).toString(16).padStart(48, "0") });
    next.verbose = { sp: prev.hash, blues: [prev.hash], reds: [], chain: true };
    why = r.add(next, { sp: prev.hash, blues: Array(Number(next.blue - prev.blue)).fill(prev.hash), reds: Array(Number(next.daa - prev.daa) - Number(next.blue - prev.blue)).fill(prev.hash) });
    made++; prev = next;
  }
  ok(why && made === 1, 'a branch mined at 1/4096 of the difficulty is refused at its first block: "' + String(why).slice(0, 100) + '"');
}
{
  // a header off the chain: a real block of the recording that is not a chain block, inside the range the light client verified
  const off = [...d.blocks.entries()].find(([h, b]) => b.verbose && !b.verbose.chain && client.run && client.run.covers(b.header.daaScore) && !client.run.has(h));
  ok(!!off && client.onChain(off[0], off[1].header.daaScore) === 'no', 'a real block off the selected chain, inside the verified range: onChain says "no" (a lane proof there is refused)');
  ok(client.onChain(chain[chain.length - 10].hash, chain[chain.length - 10].daa) === 'yes', '...and a chain block says "yes"');
  // a real block presented as the next chain block although its selected parent is another
  const r = runTo(600), notChild = chain[602];
  ok(/previous chain block/.test(r.add(notChild, notChild.verbose) || ''), 'a chain block that does not name the previous one as its selected parent is refused (no skipping blocks)');
}
{
  // timestamps. kHeavyHash takes the timestamp in (PowHash::new(pre_pow_hash, timestamp)), so restamping a real header means mining it again: here at
  // 1/64 of the difficulty to keep the test fast, at a step where a sample enters (so the bits may move), the timestamp rules fire before the bound
  const i = chain.findLastIndex((c, j) => j > 0 && LC.samplesIn(chain[j - 1].daa, c.daa, 40) > 0n);
  const bits = easy(chain[i].target, 64n);
  const ahead = forge(chain[i], { timestamp: String(d.recordedAt + 200000), bits });
  ok(/132 s ahead/.test(runTo(i - 1).add(ahead, ahead.verbose) || ''), 'a header stamped 200 s after this page\'s clock is refused (consensus: 132 s)');
  const back = forge(chain[i], { timestamp: String(chain[i].ts - 300000), bits });
  const pmt = LC.pastMedianEstimate(runTo(i - 1).kept, chain[i].daa);
  ok(pmt !== null && /past median time/.test(runTo(i - 1).add(back, back.verbose) || ''), 'a header stamped 5 minutes back, before the past median time (' + Math.round((chain[i].ts - pmt) / 1000) + ' s before the real one), is refused');
}
{
  // the work proof. (a) A node that stopped: the same real chain judged 10 hours later has a tenth of the work the network made in that time.
  const anchor = LC.norm(d.reference.header, d.reference.hash);
  const p = await LC.proveWork({ kaspa: k, source: fixtureSource(d), anchor, tipHash: d.sinks[0], nowMs: d.startedAt });
  ok(p.ok && p.counted >= LC.MIN_COUNT, 'work proof on the real chain: ' + p.counted + ' level-' + p.mu + ' blocks in ' + p.headers + ' headers, ' + (Number(p.work * 1000n / (p.need * LC.WORK_SLACK)) / 10) + '% of the work the network made since the anchor');
  const late = await LC.proveWork({ kaspa: k, source: fixtureSource(d), anchor, tipHash: d.sinks[0], nowMs: d.startedAt + 10 * 3600e3, mu: p.mu });
  ok(!late.ok && /of the work the network made/.test(late.why), '...the same chain shown 10 h later (a node holding back the chain) is refused: ' + late.why);
  // (b) a long-range branch from the anchor itself: 40 headers at 1/4096 of its difficulty, stamped up to now, naming only real high-level parents
  //     the attacker can name (the anchor's own); it costs nothing like the hour of the network's work it stands for
  const blocks = new Map(d.blocks);
  let prev = anchor; prev.verbose = { sp: null };
  const t4096 = anchor.target * 4096n, w = LC.workOfTarget(t4096);
  const step = Math.floor((d.startedAt - anchor.ts) / 40);
  for (let i = 0; i < 40; i++) {
    const n = forge(prev, { parentsByLevel: [[prev.hash]], bits: LC.bitsOfTarget(t4096),
      timestamp: String(prev.ts + step), daaScore: String(prev.daa + 1n), blueScore: String(prev.blue + 1n), blueWork: (prev.bw + w).toString(16).padStart(48, "0") });
    blocks.set(n.hash, { header: { ...n.raw, hash: n.hash }, verbose: { sp: prev.hash, blues: [prev.hash], reds: [], chain: true } });
    n.verbose = { sp: prev.hash };
    prev = n;
  }
  const fakeSrc = fixtureSource(d, { blocks, sink: prev.hash });
  const lr = await LC.proveWork({ kaspa: k, source: fakeSrc, anchor, tipHash: prev.hash, nowMs: d.startedAt });
  ok(!lr.ok && /of the work the network made/.test(lr.why || ''), 'a branch from the anchor mined at 1/4096 of its difficulty, stamped up to now, is refused by the work proof: ' + lr.why);
  const lcl = LC.createLightClient({ kaspa: k, source: fakeSrc, anchors: [{ from: 'shipped', hash: d.reference.hash, header: d.reference.header }], nowFn: () => d.startedAt });
  await lcl.start();
  ok(lcl.state === 'refused', '...and the light client REFUSES that node (a broken rule, not a node that did not answer): ' + lcl.status().why);
  // (c) a chain that does not descend from the anchor: an anchor the node's chain never built on
  //     (a real block of the recording that is newer than the tip, so not in its past)
  const t0 = d.blocks.get(d.sinks[0]).header;
  const [sh, sb] = [...d.blocks.entries()].find(([h, b]) => BigInt(b.header.daaScore) > BigInt(t0.daaScore) + 50n);
  const stranger = LC.norm(sb.header, sh);
  const nd = await LC.proveWork({ kaspa: k, source: fixtureSource(d), anchor: stranger, tipHash: d.sinks[0], nowMs: d.startedAt });
  ok(!nd.ok && /descend/.test(nd.why || ''), 'a chain that does not descend from the anchor is refused: ' + nd.why);
  // (d) a node that cannot give the anchor's blocks is "unavailable", not a liar: the page falls back to the floor (and says so)
  const empty = { async sink() { return d.sinks[0]; }, async block(h) { throw new Error('cannot find header ' + h.slice(0, 8)); }, async chainFrom() { throw new Error('no'); } };
  const un = LC.createLightClient({ kaspa: k, source: empty, anchors: [{ from: 'shipped', hash: d.reference.hash, header: d.reference.header }], nowFn: () => d.startedAt });
  await un.start();
  ok(un.state === 'unavailable', 'a node that does not answer leaves the light client "unavailable" (the lane falls back to the floor, and says so)');
}

// ---- the lane check with a light client: a proof at a block off the verified chain is a lie; the difficulty is the verified one
{
  const Z = '00'.repeat(32);
  const tip = chain[chain.length - 3], tipP = chain[chain.length - 4];
  const node = { getSink: async () => ({ sink: tip.hash }), getBlockDagInfo: async () => ({ virtualDaaScore: String(tip.daa) }), getSeqCommitLaneProof: async () => ({ junk: true }),
    getBlock: async ({ hash }) => ({ block: hash === tip.hash ? { header: tip.raw, verboseData: { selectedParentHash: tipP.hash, isChainBlock: true } } : { header: tipP.raw, verboseData: {} } }) };
  const laneKey = Z;
  const run = async lightClient => { const lies = []; const c = createLaneCheck({ kaspa: k, rpc: node, laneKey, current: () => null, lightClient, onLie: w => lies.push(w), verifyProof: () => ({ active: false }) }); await c.check(); return { why: lies[0] || '', stats: c.stats }; };
  const onIt = await run({ ready: true, target: tip.target, onChain: () => 'yes', follow: async () => {} });
  ok(!onIt.why && onIt.stats.difficulty === 'light client' && onIt.stats.onChain.yes === 1, 'lane check: a proof at a block on the verified chain counts, and the difficulty is the light client\'s');
  const offIt = await run({ ready: true, target: tip.target, onChain: () => 'no', follow: async () => {} });
  ok(/not on the chain the light client verified/.test(offIt.why), '...a proof at a block the light client knows is off the chain is a lie: "' + offIt.why.slice(0, 90) + '"');
  const strict = await run({ ready: true, target: tip.target / 8n, onChain: () => 'unknown', follow: async () => {} });
  ok(/far easier/.test(strict.why), '...a block it cannot place is judged against the VERIFIED difficulty (x' + 4 + '), not the build\'s generous floor');
  const none = await run({ ready: false, state: 'unavailable', target: null, onChain: () => 'unknown' });
  ok(!/light client/.test(none.why) && none.stats.difficulty === 'floor', '...an unavailable light client leaves the old floor to judge, and the status says "floor"');
}

client.stop();
console.log(fails ? '\n' + fails + ' FAILED' : '\nall light client tests passed');
process.exit(fails ? 1 : 0);
