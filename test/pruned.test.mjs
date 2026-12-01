// HISTORY OLDER THAN NODES KEEP (1 Dec 2026). The canvas stopped opening once its lane's start block was older than nodes keep (about 30 hours):
// its feed sends each old order's mining proof without a parent path, the page asked a node for one, the node no longer had those blocks, the feed
// was "not believed" and the page read the node instead, from the record's start block, which the node answered with "cannot find header". Here a
// mock node that answers "cannot find header" for every block below its pruning point, and a feed that holds them: the app must open, with that
// history marked unproven, and the node is never asked to list the chain from the start. Real SDK, real signatures, real (easiest-target) headers.
// Run: npm test
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const { createLaneFeedRpc, createLaneSource, createPruneJudge, txIdOf, PRUNE_MARGIN_DAA, PRUNING_DEPTH_DAA } = await import('../src/chain/lanefeed.js');
const { hostLane, historyHold, laneVia } = await import('../src/browser/host.js');
const { sighashAll } = await import('../src/chain/sigcheck.js');
const { encodeOrder } = await import('../src/chain/sender.js');
const { txHash, merkleRoot, merklePath } = await import('../src/chain/txproof.js');
const { schnorr } = await import('@noble/curves/secp256k1');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const hex = b => Buffer.from(b).toString('hex');
const SUB = '73fac52e00000000000000000000000000000000', NET = 'testnet-10', ZERO = '00'.repeat(32);
const keyOf = () => { const priv = schnorr.utils.randomPrivateKey(), spk = '000020' + hex(schnorr.getPublicKey(priv)) + 'ac'; return { priv, spk, addr: k.addressFromScriptPublicKey(spk, NET).toString(), entry: { amount: '500000', scriptPublicKey: spk } }; };
function orderTx(o, who, prev) {
  const t = { version: 1, lockTime: '0', subnetworkId: SUB, gas: '0', payload: hex(encodeOrder(o)), storageMass: '1500',
    inputs: [{ previousOutpoint: prev, signatureScript: '', sequence: '0', computeBudget: 11 }], outputs: [{ value: '10000000', scriptPublicKey: who.spk }] };
  t.inputs[0].signatureScript = '41' + hex(schnorr.sign(sighashAll({ ...t, inputs: [{ ...t.inputs[0], verboseData: { utxoEntry: who.entry } }] }, 0), who.priv)) + '01';
  return t;
}
function mine(txs, { daa = 5000n, blue = 5000n, parents = [ZERO] } = {}) {
  const hashMerkleRoot = merkleRoot(txs.map(txHash));
  for (let nonce = 0n; nonce < 5000n; nonce++) {
    const f = { version: 1, parentsByLevel: [parents], hashMerkleRoot, acceptedIdMerkleRoot: ZERO, utxoCommitment: ZERO, timestamp: 1700000000000n, bits: 0x207fffff, nonce, daaScore: BigInt(daa), blueWork: '00', blueScore: BigInt(blue), pruningPoint: ZERO };
    const H = new k.Header(f), [work] = new k.PoW(H).checkWork(nonce);
    if (work) return { hash: H.finalize(), header: { ...f, timestamp: '1700000000000', nonce: String(nonce), daaScore: String(daa), blueScore: String(blue) }, transactions: txs };
  }
  throw new Error('could not mine a test block');
}
const proofOf = (m, i) => ({ block: m.hash, header: m.header, index: i, path: merklePath(m.transactions.map(txHash), i) });

// two paints from outside coins, mined in one block, accepted by an old lane block: named coins and mining proofs, NO parent path (as the live feed sends)
const a = keyOf(), b = keyOf();
const t1 = orderTx({ t: 'paint', x: 1, y: 1, c: 3 }, a, { transactionId: '11'.repeat(32), index: 0 });
const t2 = orderTx({ t: 'paint', x: 2, y: 2, c: 4 }, b, { transactionId: '12'.repeat(32), index: 0 });
const minedOld = mine([t1, t2]);
const START = '63'.repeat(32), START_DAA = 100_000n, LANE_DAA = 100_005n;
const laneBlock = (hash, daa, txs) => ({ hash, blueScore: String(daa - 5n), daaScore: String(daa), parentTimestamp: '1700000000000', parentSeqCommit: 'dd'.repeat(32),
  txs: txs.map(([t, who, i], n) => ({ transactionId: txIdOf(k, t), mergeIndex: n + 1, tx: t, entry0: who.entry, mined: proofOf(minedOld, i) })) });
const OLD_BLOCK = laneBlock('cc'.repeat(32), LANE_DAA, [[t1, a, 0], [t2, b, 1]]);

// the node: its pruning point at DAA score 2,000,000, its tip 1,200,000 above; every block below the pruning point is gone ("cannot find header")
const PP_DAA = 2_000_000n, TIP_DAA = PP_DAA + 1_200_000n, PP = 'ab'.repeat(32);
const sink = mine([], { daa: TIP_DAA, blue: TIP_DAA - 100n });
const cannotFind = h => new Error('RPC Server (remote error) -> cannot find header ' + h);
function mockNode() {
  const asked = [];
  return { asked, url: 'wss://node.test',
    getBlockDagInfo: async () => ({ virtualDaaScore: String(TIP_DAA), pruningPointHash: PP }),
    getSink: async () => ({ sink: sink.hash }),
    getBlock: async ({ hash }) => {
      if (hash === sink.hash) return { block: { header: sink.header, verboseData: { selectedParentHash: 'ef'.repeat(32), isChainBlock: true } } };
      if (hash === PP) return { block: { header: { daaScore: String(PP_DAA) }, verboseData: { isChainBlock: true } } };
      throw cannotFind(hash);
    },
    getVirtualChainFromBlockV2: async ({ startHash }) => { asked.push(startHash); throw cannotFind(startHash); },
    getVirtualChainFromBlock: async ({ startHash }) => { throw cannotFind(startHash); },
    getSeqCommitLaneProof: async () => { throw new Error('RPC Server (remote error) -> cannot find header'); },
  };
}
// the feed: from the start it sends the old lane block; after that, nothing new
const FEED = 'https://feed.test';
const feedAnswer = url => {
  const u = new URL(url), have = (u.searchParams.get('have') || '').split(',');
  return JSON.stringify(have.length === 1 && have[0] === START ? { removed: [], blocks: [OLD_BLOCK] } : { removed: [], blocks: [] });
};
globalThis.fetch = async url => { const body = feedAnswer(String(url)); return { ok: true, status: 200, text: async () => body }; };

// ---- the judge: is a block older than every honest node keeps?
{
  const node = mockNode();
  const judge = createPruneJudge({ nodes: [node] });
  ok(await judge(LANE_DAA) === true, 'a block below the node\'s pruning point counts as older than nodes keep');
  ok(await judge(PP_DAA + PRUNE_MARGIN_DAA + 1n) === false, '...one newer than its pruning point (by the margin) does not: nodes still keep it');
  const tipSays = createPruneJudge({ nodes: [node], verifiedTipDaa: () => LANE_DAA + PRUNING_DEPTH_DAA - 2n * PRUNE_MARGIN_DAA });
  ok(await tipSays(LANE_DAA) === false, '...nor one the verified tip places within the pruning depth, whatever a node\'s pruning point says');
  const silent = createPruneJudge({ nodes: [{ getBlockDagInfo: async () => { throw new Error('no answer'); } }] });
  ok(await silent(LANE_DAA) === false, '...and with no node answering and no verified tip, nothing is excused');
  const other = createPruneJudge({ nodes: [node, { getBlockDagInfo: async () => ({ pruningPointHash: PP }), getBlock: async () => ({ block: { header: { daaScore: '1000' } } }) }] });
  ok(await other(LANE_DAA) === false, '...nor when the second node still keeps it (an older pruning point)');
}

// ---- a feed's old order with no parent path: taken (work only, marked) only when the block is older than nodes keep
{
  const node = mockNode(), judge = createPruneJudge({ nodes: [node] });
  const read = async (block, olderThanKept) => {
    const body = JSON.stringify({ removed: [], blocks: [block] });
    const f = createLaneFeedRpc({ kaspa: k, url: FEED, subnetworkId: SUB, network: NET, targetOk: () => true, linkOf: async () => null, olderThanKept, fetchImpl: async () => ({ ok: true, text: async () => body }) });
    try { const r = await f.getVirtualChainFromBlockV2({ startHash: START }); return { txs: r.chainBlockAcceptedTransactions[0].acceptedTransactions, stats: f.stats }; } catch (e) { return { why: e.message, lie: !!e.lie }; }
  };
  const old = await read(OLD_BLOCK, judge);
  ok(old.txs && old.txs.length === 2 && old.txs.every(t => t.senderProof === 'mined' && t.unlinked) && old.stats.unlinked === 2,
    'an old order (no node keeps its blocks) whose feed sent no parent path is taken, its sender marked p "mined" (work alone) and counted as unlinked');
  const recent = await read(laneBlock('cd'.repeat(32), PP_DAA + PRUNE_MARGIN_DAA + 10n, [[t1, a, 0]]), judge);
  ok(!recent.txs && !recent.lie && /no parent path/.test(recent.why || ''), 'a recent one (nodes keep its blocks) with no path is still not believed from the feed (sixth review)');
  const strict = await read(OLD_BLOCK, null);
  ok(!strict.txs && /no parent path/.test(strict.why || ''), '...and without the judge (as before) neither is an old one');
}

// ---- the source: a feed resting after a failure is asked again at once when the node no longer keeps the block the lane is read from
{
  const node = mockNode();
  let calls = 0;
  const src = createLaneSource({ kaspa: k, node, feeds: [{ url: FEED, fetchImpl: async u => { calls++; if (calls === 1) return { ok: false, status: 502, text: async () => 'bad gateway' }; const body = feedAnswer(u); return { ok: true, text: async () => body }; } }],
    subnetworkId: SUB, network: NET, targetOk: () => true, olderThanKept: createPruneJudge({ nodes: [node] }) });
  let r = null, why = null; try { r = await src.getVirtualChainFromBlockV2({ startHash: START }); } catch (e) { why = e.message; }
  ok(r && r.chainBlockAcceptedTransactions.length === 1 && src.stats.using === FEED && node.asked.length === 1,
    'the feed failed once, the node cannot find the start block: the feed is asked again at once and the lane reads on' + (why ? ' (' + why + ')' : ''));
  const none = createLaneSource({ kaspa: k, node: mockNode(), feeds: [{ url: FEED, fetchImpl: async () => ({ ok: false, status: 502, text: async () => 'bad gateway' }) }], subnetworkId: SUB, network: NET });
  let w2 = ''; try { await none.getVirtualChainFromBlockV2({ startHash: START }); } catch (e) { w2 = e.message; }
  ok(/no longer keeps block 636363636363/.test(w2) && /no feed or archive/.test(w2), 'with no feed answering either, the error says the node no longer keeps the start block');
}

// ---- THE APP OPENS: hostLane with the canvas record (it tolerates unproven history), the mock node and the feed
const canvasRec = { network: NET, created: '2026-11-28T23:46:42.270Z', startHash: START, startDaa: String(START_DAA), readerRules: 3,
  lane: { subnetworkId: SUB, start: null, feeds: [FEED], unprovenHistory: 'tolerate' } };
async function open(rec, lightClient = null) {
  const node = mockNode(), posts = [], statuses = [];
  let h = null, err = null;
  try { h = await hostLane({ kaspa: k, rpc: node, rec, post: m => posts.push(m), onStatus: s => statuses.push(s), witness: false, reference: null, lightClient }); }
  catch (e) { err = e; }
  return { h, err, node, posts, statuses };
}
{
  const r = await open(canvasRec);
  ok(r.h && !r.err, 'the canvas opens though its start block is older than nodes keep' + (r.err ? ' (it failed: ' + r.err.message + ')' : ''));
  const reset = r.posts.find(m => m.type === 'reset');
  ok(!!reset && reset.events.length === 2 && reset.events.every(e => e.p === 'unproven'), 'the app is sent both old paints, marked p "unproven"');
  ok(r.h && !r.h.halted && !r.h.stats.lie, '...and it is not halted' + (r.h && r.h.stats.lie ? ' (' + r.h.stats.lie + ')' : ''));
  const hi = r.h && r.h.stats.history;
  ok(hi && hi.stretches === 1 && hi.gone === 1 && hi.bad === 0 && hi.states.join() === 'gone', 'the history check marks the stretch older than nodes keep "gone" (unproven), not "bad"');
  ok(r.node.asked.length === 0, 'the node is never asked to list the chain from the start block');
  ok(r.h && r.h.stats.unlinked === 2 && r.h.stats.source === 'feed', 'the bar is told the lane is read from the feed, with 2 orders whose senders rest on work alone');
  ok(r.h && r.h.historyHold === null, 'the canvas record tolerates unproven history: signing is not held for it');
  ok(r.statuses.length && laneVia(r.statuses[0]) === 'lane not read yet' && laneVia({ source: 'feed' }) === 'lane via feed',
    'before the lane is read the bar says "lane not read yet", not "lane via undefined"');
  if (r.h) r.h.stop();
}
{
  const strictRec = { ...canvasRec, lane: { ...canvasRec.lane, unprovenHistory: undefined } };
  const r = await open(strictRec);
  ok(r.h && !r.h.halted && r.posts.some(m => m.type === 'reset'), 'a record that does not tolerate unproven history opens too');
  ok(r.h && /older than nodes keep/.test(r.h.historyHold || '') && /mining header's work alone/.test(r.h.historyHold || ''), '...with signing held, saying why');
  ok(/mining header's work alone/.test(historyHold(strictRec, { stretches: 1, gone: 0, gapsUnproven: 0, unlinked: 1 }) || ''), 'an unlinked order alone, in a proven stretch, holds signing for a strict record');
  if (r.h) r.h.stop();
}

// ---- THE VIEW HOLD in the running app (twenty-second review). The mock node's chain never moves; and a work check required here that stays
// unavailable. Before, both held signing only and the app's state stayed on show as current; now, past the grace, hostLane says the view is held
// (stats.viewHold, sent with every status while it lasts), and the page dims the app behind a banner. Old code: stats.viewHold never set.
{
  const wait = ms => new Promise(z => setTimeout(z, ms));
  const realNow = Date.now; let skew = 0;
  Date.now = () => realNow() + skew;
  try {
    const frozen = await open(canvasRec);
    await wait(1300);
    const early = frozen.h && frozen.h.stats.viewHold;
    skew = 120000; await wait(1300);                                   // two minutes later by this page's clock; the chain has not moved
    const held = frozen.h && frozen.h.stats.viewHold, last = frozen.statuses[frozen.statuses.length - 1];
    ok(frozen.h && !early && !!held && held.kinds.includes('frozen') && !!(last && last.viewHold),
      'THE FIX (view hold, running app): a chain frozen past the grace holds the app VIEW (hostLane stats.viewHold, sent to the page), not only signing: ' + (held ? held.why : 'nothing held'));
    if (frozen.h) frozen.h.stop();
    skew = 0;
    const st = { state: 'unavailable', why: 'no node answered', tip: null };
    const fake = { get state() { return st.state; }, ready: false, required: true, outOfReach: false, target: null, status: () => ({ ...st }), retry() {} };
    const down = await open(canvasRec, fake);
    await wait(1300);
    skew = 70000; await wait(1300);
    const v = down.h && down.h.stats.viewHold;
    ok(down.h && !!v && v.kinds.includes('chain') && /cannot be checked/.test(v.why),
      'THE FIX (view hold, running app): a work check required here and unavailable past the grace holds the view: ' + (v ? v.why : 'nothing held'));
    if (down.h) down.h.stop();
  } finally { Date.now = realNow; }
}

console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
