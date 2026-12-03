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
  const settled = b => BigInt(b.header.daaScore) <= client.run.last.daa - LC.TIP_UNSETTLED_DAA;
  const off = [...d.blocks.entries()].find(([h, b]) => b.verbose && !b.verbose.chain && client.run && client.run.covers(b.header.daaScore) && !client.run.has(h) && settled(b));
  ok(!!off && client.onChain(off[0], off[1].header.daaScore) === 'no', 'a real block off the selected chain, inside the verified range: onChain says "no" (a lane proof there is refused)');
  ok(client.onChain(chain[chain.length - 10].hash, chain[chain.length - 10].daa) === 'yes', '...and a chain block says "yes"');
  // THE TIP STILL MOVES (3 Dec 2026): the verified run reaches the tip as it was when verified, and testnet-10 reorganises its newest blocks every few
  // seconds. A block that replaced one of them is on the node's chain but not in the run: "no" there halted the canvas ("the app's data failed a
  // safety check") on an honest chain. Within TIP_UNSETTLED_DAA of the run's newest block, a block the run does not list is "unknown".
  const tipDaa = client.run.last.daa, other = 'ab'.repeat(32);
  ok(client.onChain(other, tipDaa - 3n) === 'unknown', 'a block the run does not list, 3 DAA below its newest (a reorganised tip): "unknown", not "no"');
  ok(client.onChain(other, tipDaa - LC.TIP_UNSETTLED_DAA + 1n) === 'unknown', '...and just inside the unsettled margin');
  ok(client.onChain(other, tipDaa - LC.TIP_UNSETTLED_DAA) === (client.run.covers(tipDaa - LC.TIP_UNSETTLED_DAA) ? 'no' : 'unknown'), '...while at the margin and below, inside the verified range, it is "no" as before');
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
  // a SHORT gap (a reload a minute after the last visit saved its anchor): no level is sparse enough to count, so the selected chain's own work is
  // counted, block by block (until 1 Dec 2026 nothing was counted there and an honest node was refused for "0.00%")
  const tS = chain[chain.length - 1], aS = chain.findLast(c => c.ts <= tS.ts - 60000);
  const short = await LC.proveWork({ kaspa: k, source: fixtureSource(d), anchor: LC.norm(aS.raw, aS.hash), tipHash: tS.hash, nowMs: tS.ts + 5000 });
  ok(short.ok && short.counted === 0, 'a work proof over a 65 s gap counts the selected chain\'s work (' + short.headers + ' headers): ' + (short.why || 'ok, ' + (Number(short.work * 1000n / (short.need * LC.WORK_SLACK)) / 10) + '% of what the network puts on the chain'));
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
  // TOO LITTLE WORK IS NOT A BROKEN RULE (tenth review): the same chain is what the honest network looks like after its hash rate fell 4096-fold, so the
  // client is 'unavailable' (the lane is read under section 6.4's reference, nothing signed while it is required), not 'refused' (every lane app halted
  // for good, with no attacker). Fails on the old code, which refused it.
  ok(lcl.state === 'unavailable' && /hash rate fell, or the nodes show a branch/.test(lcl.status().why || '') && lcl.required,
    '...and the light client is UNAVAILABLE, not refused (a drop in hash rate looks the same), and required, so signing waits: ' + String(lcl.status().why).slice(0, 120));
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
  ok(un.state === 'unavailable', 'a node that does not answer leaves the light client "unavailable" (the lane falls back to the two-node reference, bounded by the floor, and says so)');
  // (e) NINTH REVIEW: a dishonest first node that stays silent must not switch the light client off. (1) The second node is asked: with it the client
  //     verifies (before 1 Dec 2026 it stayed "unavailable"). (2) While the client could verify but is not verified, the page signs nothing.
  const { chainHoldsSigning } = await import('../src/browser/host.js');
  const viaTwo = LC.createLightClient({ kaspa: k, source: empty, fallback: () => fixtureSource(d), anchors: [{ from: 'shipped', hash: d.reference.hash, header: d.reference.header }], nowFn: () => d.startedAt });
  await viaTwo.start();
  ok(viaTwo.ready && viaTwo.status().via === 'second node', 'THE FIX (fails on the old code): a silent first node, an honest second one: the light client verifies through the second node (' + viaTwo.state + ', ' + (viaTwo.status().why || viaTwo.status().via) + ')');
  ok(un.required && /cannot verify the chain right now/.test(chainHoldsSigning(un) || ''), 'THE FIX: with no node answering, a light client that could verify (its anchor is recent) holds signing: "' + chainHoldsSigning(un) + '"');
  ok(chainHoldsSigning(viaTwo) === null && chainHoldsSigning(null) === null, '...a verified light client, or none, holds nothing');
  const stale = LC.createLightClient({ kaspa: k, source: empty, anchors: [{ from: 'shipped', hash: d.reference.hash, header: d.reference.header }], nowFn: () => d.startedAt + 3 * 86400000 });
  await stale.start();
  ok(stale.state === 'unavailable' && !stale.required && chainHoldsSigning(stale) === null, '...but on a device that never verified, an anchor older than nodes keep (three days) cannot be verified from by anyone: section 6.4\'s reference judges signing, as before');
  // EVER VERIFIED (eleventh review): a device that verified before (it saved an anchor) keeps the client required however old the anchor: two nodes
  // serving too little work, or nothing, no longer bring the two-node reference back for signing. The person is told that Reset chain checks is the
  // way back. Fails on the old code (required was false for any anchor over a day old).
  const seen = LC.createLightClient({ kaspa: k, source: empty, everVerified: true, anchors: [{ from: 'this page\'s last visit', hash: d.reference.hash, header: d.reference.header }], nowFn: () => d.startedAt + 3 * 86400000 });
  await seen.start();
  // AWAY, RECOVERED WITHOUT A RESET (sixteenth review): three days away, every anchor is older than nodes keep by the device's own clock, so no node can
  // serve the blocks to verify from: the page goes on under the two-node reference, as a first visit would, and the bar says why. Before, it signed
  // nothing until the person pressed Reset chain checks (fails on the old code).
  const H16 = await import('../src/browser/host.js');
  ok(seen.state === 'unavailable' && seen.required && seen.outOfReach && chainHoldsSigning(seen) === null && /more than a day ago/.test((H16.awayNote || (() => ''))(seen) || ''),
    'THE FIX (away recovers): a device that verified before, three days away (every anchor older than nodes keep), signs under the two-node reference without a reset, and the bar says so');
  const shortForged = LC.createLightClient({ kaspa: k, source: fakeSrc, everVerified: true, anchors: [{ from: 'this page\'s last visit', hash: d.reference.hash, header: d.reference.header }], nowFn: () => d.startedAt + 6 * 3600000 });
  await shortForged.start();
  ok(shortForged.state !== 'verified' && shortForged.required && !shortForged.outOfReach && chainHoldsSigning(shortForged) !== null, '...but a device six hours away (its anchor within reach) shown a branch with too little work still signs nothing (the downgrade attack: it can make the client unavailable, not bring the weaker check back)');
  // THE VIEW HOLD (twenty-second review): that downgrade held signing only; the app went on showing its state, judged by the two-node reference the
  // attacker's nodes supply. Now a work check required here and unavailable past the grace holds the VIEW too (dimmed as possibly false). The
  // chain is moving all along (movedAt = now), so the work check alone holds it. Old code: no view guard, so nothing holds the view.
  const H22 = await import('../src/browser/host.js');
  const T22 = 1_000_000, guard = H22.createViewGuard ? H22.createViewGuard({ startedAt: T22 }) : { judge: () => null };
  const at = (dt, lc) => guard.judge({ now: T22 + dt, movedAt: T22 + dt, clockHold: null, chainHold: chainHoldsSigning(lc) });
  const v0 = at(0, shortForged), v30 = at(30000, shortForged), v61 = at(61000, shortForged), vUn = at(65000, un);
  ok(v0 === null && v30 === null && !!v61 && v61.kinds.join() === 'chain' && /cannot be checked for 61 s/.test(v61.why) && !!vUn && /cannot be checked/.test(vUn.why),
    'THE FIX (view hold): the work check required here (a device six hours away, or a first visit with a recent build) and unavailable past the grace holds the VIEW, not only signing: ' + (v61 && v61.why));
  ok(at(66000, viaTwo) === null && at(67000, seen) === null && H22.createViewGuard && H22.createViewGuard({ startedAt: T22 }).judge({ now: T22 + 999999, movedAt: T22 + 999999, chainHold: chainHoldsSigning(stale) }) === null,
    '...it lifts once the work check verifies; and where no node could verify (anchors older than nodes keep: AWAY, or a first visit with an old build) it holds nothing');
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
  // an unavailable light client: the nodes' tips that count judge, never easier than the floor, and the label says which (until 1 Dec 2026 it said
  // "floor" whatever judged)
  const down = { ready: false, state: 'unavailable', target: null, onChain: () => 'unknown' };
  const label = async (floor, witness = null, checks = 1) => {
    const c = createLaneCheck({ kaspa: k, rpc: node, laneKey, current: () => null, lightClient: down, floor, witness, onLie: () => {}, verifyProof: () => ({ active: false }) });
    for (let i = 0; i < checks; i++) await c.check();
    return c.stats.difficulty;
  };
  const lone = await label(tip.target * 64n);
  ok(lone === 'one-node reference', '...an unavailable light client leaves the node\'s verified tip (bounded by the floor) to judge, and the status says so: "' + lone + '"');
  const two = await label(tip.target * 64n, node, 2);
  ok(two === 'two-node reference', '...with a second node that knows the tip: "' + two + '"');
  const fl = await label(tip.target / 2n);
  ok(fl === 'floor', '...and "floor" only when the floor is what bounds it: "' + fl + '"');
}

// ---- re-checks (the default mode): a node that fails is tried again with back-off, and the client is verified again from the last block it verified;
//      the earlier pass's chain blocks stay placed; a rule broken at a re-check is final. (Until 1 Dec 2026 a failed re-check was never retried, and a
//      refused one left the client "verified" on its old chain.)
{
  const newest = client.status().tip.hash;                            // the followed tip, minutes after the recording's first sink
  // the first pass ends about 40 s after a real block off the chain (so that block lies in the part of the pass the re-check keeps), and starts from a
  // chain block 80 s before its tip (a trusted anchor, as a saved one is); the re-check then goes to the newest tip, minutes later
  const offX = [...d.blocks.values()].filter(b => b.verbose && !b.verbose.chain).map(b => BigInt(b.header.daaScore)).sort((a, b) => (a < b ? -1 : 1)).find(x => x > chain[0].daa + 1200n);
  const tip1 = chain.find(c => c.daa >= offX + 400n), anchor1 = chain.findLast(c => c.daa <= tip1.daa - 800n);
  const base = fixtureSource(d), extra = new Map();
  let down = false, sinkNow = tip1.hash;
  const no = () => { throw new Error('the node did not answer'); };
  const flaky = {
    async block(h) { if (down) no(); return extra.has(h) ? { header: { ...extra.get(h).raw }, verbose: extra.get(h).verbose } : base.block(h); },
    async chainFrom(h) { if (down) no(); return base.chainFrom(h); },
    async sink() { if (down) no(); return sinkNow; },
  };
  let pending = null; const delays = [];
  const timers = { set: (f, ms) => { pending = f; delays.push(ms); return 1; }, clear: () => { pending = null; } };
  const fire = async () => { const f = pending; pending = null; if (f) await f(); };
  const rc = LC.createLightClient({ kaspa: k, source: flaky, anchors: [{ from: 'a saved anchor', hash: anchor1.hash, header: anchor1.raw }], nowFn: () => Math.max(d.startedAt, base.served.maxTs + 1000), timers });
  await rc.begin();
  ok(rc.ready && delays[0] === LC.REVERIFY_MS, 're-checks: verified, and the next re-check is in 10 minutes');
  const pass1 = rc.run;
  down = true; sinkNow = newest;
  await fire();
  ok(rc.state === 'unavailable' && delays.at(-1) === LC.RETRY_MS, '...a re-check the node does not answer leaves it "unavailable", tried again in 30 s: ' + rc.status().why);
  for (let i = 0; i < 6; i++) await fire();
  ok(rc.state === 'unavailable' && delays.slice(-7).join() === '30000,60000,120000,240000,480000,600000,600000', '...then 1, 2, 4, 8 and every 10 minutes while it does not (' + delays.slice(-7).map(x => x / 1000 + ' s').join(', ') + ')');
  down = false;
  await fire();
  ok(rc.ready && rc.status().anchorFrom === 'the last verified chain' && rc.status().tip.hash === newest && delays.at(-1) === LC.REVERIFY_MS, '...and once it answers, the client is "verified" again from the last block it verified, re-checked every 10 minutes');
  // the first pass stays placed up to the re-check's anchor: its chain blocks say "yes", a block off the chain inside it says "no"
  const p = rc.passes[0] || { lo: -1n, hi: -1n };
  const old = [...pass1.hashes].find(([h, daa]) => daa < p.hi && !rc.run.has(h));
  ok(rc.passes.length === 1 && !!old && rc.onChain(old[0], old[1]) === 'yes', '...the first pass\'s chain blocks stay placed (' + (p.size || 0) + ' blocks): a lane proof there counts');
  const inside = ([h, b]) => b.verbose && !b.verbose.chain && !pass1.has(h) && BigInt(b.header.daaScore) >= p.lo && BigInt(b.header.daaScore) <= p.hi;
  const off = [...d.blocks.entries()].find(inside);
  ok(!!off && rc.onChain(off[0], off[1].header.daaScore) === 'no', '...and a real block off the chain inside the first pass says "no" (a lane proof there is refused)');
  const gap = [...d.blocks.entries()].find(([h, b]) => b.verbose && !b.verbose.chain && BigInt(b.header.daaScore) > p.hi && BigInt(b.header.daaScore) < rc.run.firstDaa);
  ok(!!gap && rc.onChain(gap[0], gap[1].header.daaScore) === 'unknown', '...while a block between the two passes (only the work proof covers it) says "unknown"');
  // a re-check that finds a broken rule (here a tip whose proof of work fails) refuses, and nothing is tried again
  const t = chain[chain.length - 1], bad = forge(t, { nonce: String(BigInt(t.raw.nonce) + 1n) }, { mine: false });
  extra.set(bad.hash, bad); sinkNow = bad.hash;
  await rc.start();
  ok(rc.state === 'refused' && pending === null, '...a re-check that finds a broken rule REFUSES the node, for good (no retry): ' + String(rc.status().why).slice(0, 90));
  rc.stop();
}

// ---- ONE FETCH PER BLOCK (2 Dec 2026): a pass asks the node for each block once, and verifies exactly as before (the refusals above all ran
// through the same shared fetches, each use checking hash and proof of work itself)
{
  const base = fixtureSource(d), asked = new Map();
  const counting = { ...base, async block(h) { const k = String(h).toLowerCase(); asked.set(k, (asked.get(k) || 0) + 1); return base.block(h); } };
  const one = LC.createLightClient({ kaspa: k, source: counting, anchors: [{ from: 'shipped', hash: d.reference.hash, header: d.reference.header }], nowFn: () => Math.max(d.startedAt, base.served.maxTs + 1000) });
  await one.start();
  const twice = [...asked.values()].filter(n => n > 1).length, s1 = one.status();
  ok(one.ready && twice === 0 && asked.size > 300 && s1.stretch.blocks === st.stretch.blocks && s1.proof.counted === st.proof.counted,
    'a pass asks the node for each of its ' + asked.size + ' blocks once (' + twice + ' asked twice), and verifies the same chain (' + s1.stretch.blocks + ' stretch blocks, ' + s1.proof.counted + ' counted)');
  // the shared answer is still checked by each use: a forged header served through memoSource fails its proof of work as a fresh one does
  let calls = 0;
  const m = LC.memoSource({ url: 'x', block: async h => { calls++; if (calls === 1) throw new Error('no answer'); return base.block(h); } });
  const h0 = [...d.blocks.keys()][0];
  let first = null; try { await m.block(h0); } catch (e) { first = e.message; }
  const [a1, a2] = await Promise.all([m.block(h0), m.block(h0)]);
  ok(first === 'no answer' && a1 === a2 && calls === 2, 'memoSource: a failed request is asked again, and two asks at once share one request');
}

// ---- THE NEWER ANCHOR (3 Dec 2026): the saved anchor and the build's shipped header are both trusted; the walk starts from the newer, whichever
// it is, and a device that verified before stays `required` either way
{
  const base = fixtureSource(d), sink0 = base ? d.blocks.get(d.sinks[0]).header : null;
  const newer = chain.findLast(c => c.daa <= BigInt(sink0.daaScore) - 400n);
  const older = { hash: d.reference.hash, header: d.reference.header };
  const run = async (saved, build) => {
    const src = fixtureSource(d);
    const c = LC.createLightClient({ kaspa: k, source: src, everVerified: true, anchors: [{ from: "this page's last visit", ...saved }, { from: "the build's reference header", ...build }], nowFn: () => Math.max(d.startedAt, src.served.maxTs + 1000) });
    await c.start(); return c;
  };
  const a = await run(older, { hash: newer.hash, header: newer.raw });
  ok(a.ready && a.status().anchorFrom === "the build's reference header" && a.required, 'THE NEWER ANCHOR: a build header newer than the saved anchor is where the work check starts (' + (a.status().why || a.status().anchorFrom) + '), and it stays required');
  const b = await run({ hash: newer.hash, header: newer.raw }, older);
  ok(b.ready && b.status().anchorFrom === "this page's last visit" && b.required, '...and a saved anchor newer than the build header is (' + (b.status().why || b.status().anchorFrom) + ')');
}

// ---- QUICK FIRST ROUNDS (3 Dec 2026): the lane check's rounds after start() come 3 s apart twice, then every 10 s
{
  const delays = []; let fire = null;
  const timers = { set: (f, ms) => { delays.push(ms); fire = f; return delays.length; }, clear: () => { fire = null; } };
  const node = { getSink: async () => { throw new Error('no answer'); }, getBlockDagInfo: async () => { throw new Error('no answer'); } };
  const c = createLaneCheck({ kaspa: k, rpc: node, laneKey: '00'.repeat(32), current: () => null, onLie: () => {}, timers });
  c.start();
  for (let i = 0; i < 4; i++) { const f = fire; if (f) f(); await new Promise(r => setTimeout(r, 20)); }
  ok(delays.slice(0, 5).join() === '3000,3000,10000,10000,10000', 'QUICK FIRST ROUNDS: the lane check runs its next two rounds 3 s apart, then every 10 s (' + delays.slice(0, 5).join(', ') + ')');
  c.stop(); const n = delays.length; if (fire) fire();
  ok(delays.length === n, '...and stop() stops them');
}

client.stop();
console.log(fails ? '\n' + fails + ' FAILED' : '\nall light client tests passed');
process.exit(fails ? 1 : 0);
