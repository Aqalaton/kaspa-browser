// The lane's history between quiet spells, with the real Kaspa SDK (public/kaspa): after a quiet spell longer than the finality depth Kaspa restarts
// the lane's tip, so the replayer splits the history into stretches, each proven at its own last block; and a lane that went quiet is not mistaken for
// a lying feed. Run: npm test
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const { laneExpired, sameLane, laneNext, laneKeyOf, LANE_FINALITY_DEPTH: F } = await import('../src/chain/lanefeed.js');
const { createLaneReplay } = await import('../src/lane/replay.js');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const throws = f => { try { f(); return null; } catch (e) { return e.message; } };
const hex = (n, len = 64) => n.toString(16).padStart(len, '0');

// ---- expiry, and the false alarm it caused
ok(!laneExpired(1000, 1000 + F) && laneExpired(1000, 1000 + F + 1), 'a lane entry expires one block after the finality depth (' + F + ' blocks), as consensus has it');
const lane = { tip: hex(7), blue: '1000' };
ok(sameLane({ active: false }, lane, true, BigInt(1000 + F + 50)) === true, 'a lane quiet for longer than the finality depth shows no entry: the right answer, not a lying feed');
ok(/no entry/.test(throws(() => sameLane({ active: false }, lane, true, 1500n))), 'a lane still live that shows no entry is still caught');
ok(sameLane({ active: true, tip: hex(7), blueScore: 1000n }, lane, true, 9999999n) === true, 'a node that still shows the old entry must show the same one (it does)');
ok(/do not hash/.test(throws(() => sameLane({ active: true, tip: hex(8), blueScore: 1000n }, lane, true, 9999999n))), '...and a different tip there is caught');

// ---- stretches: a quiet spell longer than the finality depth starts a new one; a reorganisation puts them back
const sub = '73fac52e00000000000000000000000000000000', laneKey = laneKeyOf(k, sub);
const block = (n, blue) => ({ chainBlockHeader: { hash: hex(1000 + n), daaScore: String(blue + 5) }, acceptedTransactions: [],
  laneCtx: { blueScore: String(blue), daaScore: String(blue + 5), parentTimestamp: String(1_700_000_000_000 + n), parentSeqCommit: hex(500 + n),
    txs: [{ transactionId: hex(2000 + n), version: 1, mergeIndex: 1 }] } });
const quietGap = F + 500;
const blocks = [block(1, 1000), block(2, 1010), block(3, 1010 + quietGap), block(4, 1020 + quietGap)];
let answers = [{ chainBlockAcceptedTransactions: blocks, removedChainBlockHashes: [] }];
const rpc = { async getVirtualChainFromBlockV2() { return answers.shift() || { chainBlockAcceptedTransactions: [], removedChainBlockHashes: [] }; } };
const idx = createLaneReplay({ rpc, startHash: hex(999), startDaa: '900', lane: { subnetworkId: sub, start: null, kaspa: k } });
await idx.catchUp();
const st = idx.stretches;
ok(st.length === 2 && st[0].last.hash === hex(1002) && st[1].last.hash === hex(1004), 'two stretches: blocks 1-2, then 3-4 after a quiet spell of ' + quietGap + ' blocks');
const fresh = laneNext(k, laneKey, null, blocks[2].laneCtx), then = laneNext(k, laneKey, fresh, blocks[3].laneCtx);
ok(st[1].last.lane.tip === then.tip && st[0].last.lane.tip !== st[1].last.lane.tip, 'the second stretch restarts from the chain\'s commitment, not from the first stretch\'s tip (as consensus does)');
ok(idx.world.lane.tip === st[1].last.lane.tip, 'the newest lane state is the last stretch\'s');
answers = [{ chainBlockAcceptedTransactions: [], removedChainBlockHashes: [hex(1003), hex(1004)] }];
await idx.poll();
ok(idx.stretches.length === 1 && idx.stretches[0].last.hash === hex(1002) && idx.world.lane.tip === idx.stretches[0].last.lane.tip, 'a reorganisation that removes blocks 3-4 puts the stretches back to one, ending at block 2');
answers = [{ chainBlockAcceptedTransactions: [], removedChainBlockHashes: [hex(1002)] }];
await idx.poll();
ok(idx.stretches.length === 1 && idx.stretches[0].last.hash === hex(1001), '...and removing block 2 moves that stretch\'s end back to block 1');

// ---- blocks out of order are refused (a source slipping in a block dated before the real ones, or a stretch of its own)
{
  const lies = [];
  let answers2 = [{ chainBlockAcceptedTransactions: [block(1, 1000), block(2, 1010), block(3, 990), block(4, 1010), block(5, 1020)], removedChainBlockHashes: [] }];
  const rpc2 = { async getVirtualChainFromBlockV2() { return answers2.shift() || { chainBlockAcceptedTransactions: [], removedChainBlockHashes: [] }; } };
  const idx2 = createLaneReplay({ rpc: rpc2, startHash: hex(999), startDaa: '900', lane: { subnetworkId: sub, start: null, kaspa: k }, onLie: w => lies.push(w) });
  await idx2.catchUp();
  ok(lies.length === 2 && idx2.stretches.length === 1 && idx2.stretches[0].last.hash === hex(1005), 'a block older than the one before it, or one repeating the lane\'s last blue score, is a lie and is not played');
  const lies3 = [];
  let answers3 = [{ chainBlockAcceptedTransactions: [block(1, 800)], removedChainBlockHashes: [] }];
  const idx3 = createLaneReplay({ rpc: { async getVirtualChainFromBlockV2() { return answers3.shift() || { chainBlockAcceptedTransactions: [], removedChainBlockHashes: [] }; } }, startHash: hex(999), startDaa: '900', lane: { subnetworkId: sub, start: null, kaspa: k }, onLie: w => lies3.push(w) });
  await idx3.catchUp();
  ok(lies3.length === 1 && idx3.stretches.length === 0, 'a block dated before the app\'s own start is a lie');
}

console.log(fails ? fails + ' FAILED' : 'all lane checks passed');
process.exit(fails ? 1 : 0);
