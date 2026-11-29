// Who sent an order, with the real Kaspa SDK and real Schnorr signatures: a lane feed cannot drop an order by not naming its coin, and a node's word
// on a sender counts only if the signature checks, with the address worked out from the coin's script, never from the node's label. Run: npm test
// (Found by independent reviews of the white paper: a feed that named no coin made an order count for nobody without changing the lane tip, and in
// node mode the node's claimed sender was believed with no signature check.)
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const { createLaneFeedRpc, txIdOf } = await import('../src/chain/lanefeed.js');
const { createLaneReplay } = await import('../src/lane/replay.js');
const { sighashAll } = await import('../src/chain/sigcheck.js');
const { encodeOrder } = await import('../src/chain/sender.js');
const { schnorr } = await import('@noble/curves/secp256k1');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const hex = b => Buffer.from(b).toString('hex');
const SUB = '73fac52e00000000000000000000000000000000', NET = 'testnet-10';
const priv = schnorr.utils.randomPrivateKey(), pub = schnorr.getPublicKey(priv);
const spk = '000020' + hex(pub) + 'ac', entry0 = { amount: '500000', scriptPublicKey: spk };
const realAddr = k.addressFromScriptPublicKey(spk, NET).toString();
const tx = { version: 1, lockTime: '0', subnetworkId: SUB, gas: '0', payload: hex(encodeOrder({ t: 'paint', x: 1, y: 1, c: 3 })),
  inputs: [{ previousOutpoint: { transactionId: '11'.repeat(32), index: 0 }, signatureScript: '', sequence: '0', computeBudget: 11 }],
  outputs: [{ value: '100000', scriptPublicKey: spk }] };
tx.inputs[0].signatureScript = '41' + hex(schnorr.sign(sighashAll({ ...tx, inputs: [{ ...tx.inputs[0], verboseData: { utxoEntry: entry0 } }] }, 0), priv)) + '01';
const TXID = 'aa'.repeat(32);
const stubId = { ...k, Transaction: class { constructor() { this.id = TXID; } }, addressFromScriptPublicKey: (s, n) => k.addressFromScriptPublicKey(s, n) };   // the tx id hash stubbed only
const empty = { chainBlockAcceptedTransactions: [], removedChainBlockHashes: [] };

// ---- a feed: with the coin named the order counts for its signer; without it, the feed is caught
async function viaFeed(withCoin) {
  const body = JSON.stringify({ blocks: [{ hash: 'cc'.repeat(32), blueScore: '5000', daaScore: '5005', parentTimestamp: '1700000000000', parentSeqCommit: 'dd'.repeat(32),
    txs: [{ transactionId: TXID, mergeIndex: 1, tx, ...(withCoin ? { entry0 } : {}) }] }] });
  const feed = createLaneFeedRpc({ kaspa: stubId, url: 'http://feed', subnetworkId: SUB, network: NET, fetchImpl: async () => ({ ok: true, text: async () => body }) });
  let first = true;
  const src = { getVirtualChainFromBlockV2: async a => (first ? (first = false, feed.getVirtualChainFromBlockV2(a)) : empty) };
  const idx = createLaneReplay({ rpc: src, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET });
  try { await idx.catchUp(); return { senders: idx.world.ev.map(e => e.a) }; } catch (e) { return { lie: !!e.lie, why: e.message }; }
}
const honest = await viaFeed(true), censor = await viaFeed(false);
ok(honest.senders && honest.senders.length === 1 && honest.senders[0] === realAddr, 'a feed that names the coin: the order counts for the key that signed it');
ok(censor.lie && /did not name the plain coin/.test(censor.why), 'a feed that leaves out the coin of a plainly signed order is caught lying (it would have dropped the order silently)');

// ---- a node: its word on the sender counts only if the signature checks; the address comes from the coin's script
async function viaNode(sigScript, label) {
  const block = { chainBlockHeader: { hash: 'cc'.repeat(32), blueScore: '5000', daaScore: '5005', timestamp: '1700000000100', acceptedIdMerkleRoot: 'ab'.repeat(32) },
    acceptedTransactions: [{ ...tx, inputs: [{ ...tx.inputs[0], signatureScript: sigScript,
      verboseData: { utxoEntry: { ...entry0, verboseData: { scriptPublicKeyAddress: label } } } }], verboseData: { transactionId: txIdOf(k, tx) } }] };   // the real id (signatures are not in it)
  let once = true;
  const node = { getVirtualChainFromBlockV2: async () => (once ? (once = false, { chainBlockAcceptedTransactions: [block], removedChainBlockHashes: [] }) : empty),
    getBlock: async () => ({ block: { header: { timestamp: '1700000000000', acceptedIdMerkleRoot: 'dd'.repeat(32) } } }) };
  const lies = [];
  const idx = createLaneReplay({ rpc: node, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, onLie: w => lies.push(w) });
  await idx.catchUp();
  return { senders: idx.world.ev.map(e => e.a), lies };
}
const forged = await viaNode('41' + '00'.repeat(64) + '01', 'kaspatest:someone-who-never-signed');
ok(forged.senders.length === 0 && forged.lies.length === 1 && /signature does not match/.test(forged.lies[0]), 'a node whose order signature does not check is caught lying, and the order counts for nobody');
const relabelled = await viaNode(tx.inputs[0].signatureScript, 'kaspatest:qzlabelthenodemadeupxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
ok(relabelled.senders.length === 1 && relabelled.senders[0] === realAddr && relabelled.lies.length === 0, 'a correctly signed order counts for the address of its coin\'s script, not for the label the node put on it');

const noCoin = await (async () => {
  const block = { chainBlockHeader: { hash: 'cc'.repeat(32), blueScore: '5000', daaScore: '5005', timestamp: '1700000000100', acceptedIdMerkleRoot: 'ab'.repeat(32) },
    acceptedTransactions: [{ ...tx, verboseData: { transactionId: txIdOf(k, tx) } }] };              // the node leaves out the coin the order spends
  let once = true;
  const node = { getVirtualChainFromBlockV2: async () => (once ? (once = false, { chainBlockAcceptedTransactions: [block], removedChainBlockHashes: [] }) : empty),
    getBlock: async () => ({ block: { header: { timestamp: '1700000000000', acceptedIdMerkleRoot: 'dd'.repeat(32) } } }) };
  const lies = [];
  const idx = createLaneReplay({ rpc: node, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, onLie: w => lies.push(w) });
  await idx.catchUp();
  return lies;
})();
ok(noCoin.length === 1 && /did not give the plain coin/.test(noCoin[0]), 'a node that leaves out the coin of a plainly signed order is caught (it would have dropped the order silently)');

// ---- ECDSA coins (Kaspa's other plain coin): checked with Kaspa's ECDSA signature hash, counted for their own address, never called a lie
{
  const { secp256k1 } = await import('@noble/curves/secp256k1');
  const { sha256 } = await import('@noble/hashes/sha256');
  const D = sha256(new TextEncoder().encode('TransactionSigningHashECDSA')), ecdsaHash = h => { const m = new Uint8Array(64); m.set(D); m.set(h, 32); return sha256(m); };
  const epriv = secp256k1.utils.randomPrivateKey(), epub = secp256k1.getPublicKey(epriv, true);
  const espk = '000021' + hex(epub) + 'ac'.replace('ac', 'ab'), eentry = { amount: '500000', scriptPublicKey: espk };
  const etx = { ...tx, inputs: [{ ...tx.inputs[0], signatureScript: '' }], outputs: [{ value: '100000', scriptPublicKey: espk }] };
  const sh = sighashAll({ ...etx, inputs: [{ ...etx.inputs[0], verboseData: { utxoEntry: eentry } }] }, 0);
  etx.inputs[0].signatureScript = '41' + hex(secp256k1.sign(ecdsaHash(sh), epriv).toCompactRawBytes()) + '01';
  const eaddr = k.addressFromScriptPublicKey(espk, NET).toString();
  const feedOf = t => { const body = JSON.stringify({ blocks: [{ hash: 'cc'.repeat(32), blueScore: '5000', daaScore: '5005', parentTimestamp: '1700000000000', parentSeqCommit: 'dd'.repeat(32), txs: [{ transactionId: TXID, mergeIndex: 1, tx: t, entry0: eentry }] }] });
    return createLaneFeedRpc({ kaspa: stubId, url: 'http://feed', subnetworkId: SUB, network: NET, fetchImpl: async () => ({ ok: true, text: async () => body }) }); };
  const run = async t => { const f = feedOf(t); let first = true; const idx = createLaneReplay({ rpc: { getVirtualChainFromBlockV2: async a => (first ? (first = false, f.getVirtualChainFromBlockV2(a)) : empty) }, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET });
    try { await idx.catchUp(); return idx.world.ev.map(e => e.a); } catch (e) { return 'lie: ' + e.message; } };
  const good = await run(etx), forgedE = await run({ ...etx, inputs: [{ ...etx.inputs[0], signatureScript: '41' + '11'.repeat(64) + '01' }] });
  if (!(Array.isArray(good) && good[0] === eaddr)) console.log('   got', good, 'want', eaddr);
  ok(Array.isArray(good) && good.length === 1 && good[0] === eaddr && eaddr.startsWith('kaspatest:qy'), 'an order from an ECDSA coin, signed with Kaspa\'s ECDSA hash, counts for its own address (an honest feed naming it is not a liar)');
  ok(typeof forgedE === 'string' && /did not sign/.test(forgedE), 'a forged ECDSA signature is caught');
}

// ---- a coin made by an earlier lane transaction: whoever spends it must still have signed for it
{
  const realId = t => new k.Transaction({ version: 1, lockTime: 0n, subnetworkId: t.subnetworkId, gas: 0n, payload: t.payload,
    inputs: t.inputs.map(i => ({ previousOutpoint: i.previousOutpoint, signatureScript: i.signatureScript, sequence: 0n, sigOpCount: 0, computeBudget: 11 })),
    outputs: t.outputs.map(o => ({ value: BigInt(o.value), scriptPublicKey: o.scriptPublicKey })) }).id;
  const victimSpk = '000020' + '33'.repeat(32) + 'ac';                          // a coin carrying someone else's script
  const t1 = { ...tx, outputs: [{ value: '100000', scriptPublicKey: victimSpk }] };
  t1.inputs = [{ ...tx.inputs[0], signatureScript: '41' + hex(schnorr.sign(sighashAll({ ...t1, inputs: [{ ...tx.inputs[0], verboseData: { utxoEntry: entry0 } }] }, 0), priv)) + '01' }];
  const id1 = realId(t1);
  const t2 = { ...tx, inputs: [{ previousOutpoint: { transactionId: id1, index: 0 }, signatureScript: '41' + '00'.repeat(64) + '01', sequence: '0', computeBudget: 11 }], outputs: [] };
  const id2 = realId(t2);
  const body = JSON.stringify({ blocks: [{ hash: 'cc'.repeat(32), blueScore: '5000', daaScore: '5005', parentTimestamp: '1700000000000', parentSeqCommit: 'dd'.repeat(32),
    txs: [{ transactionId: id1, mergeIndex: 1, tx: t1, entry0 }, { transactionId: id2, mergeIndex: 2, tx: t2 }] }] });
  const feed = createLaneFeedRpc({ kaspa: k, url: 'http://feed', subnetworkId: SUB, network: NET, fetchImpl: async () => ({ ok: true, text: async () => body }) });
  let caught = null; try { await feed.getVirtualChainFromBlockV2({ startHash: 'ee'.repeat(32) }); } catch (e) { caught = e; }
  ok(caught && caught.lie && /without a valid signature/.test(caught.message), 'spending a coin an earlier lane transaction made, without a valid signature for it, is caught (it would have counted for the coin\'s script)');
}

// ---- a node that changes or empties an order's payload under its real id is caught (the id covers the payload)
{
  const swapped = { ...tx, payload: hex(encodeOrder({ t: 'paint', x: 9, y: 9, c: 0 })) };
  const block = { chainBlockHeader: { hash: 'cc'.repeat(32), blueScore: '5000', daaScore: '5005', timestamp: '1700000000100', acceptedIdMerkleRoot: 'ab'.repeat(32) },
    acceptedTransactions: [{ ...swapped, inputs: [{ ...tx.inputs[0], verboseData: { utxoEntry: entry0 } }], verboseData: { transactionId: txIdOf(k, tx) } }] };
  let once = true; const lies = [];
  const node = { getVirtualChainFromBlockV2: async () => (once ? (once = false, { chainBlockAcceptedTransactions: [block], removedChainBlockHashes: [] }) : empty),
    getBlock: async () => ({ block: { header: { timestamp: '1700000000000', acceptedIdMerkleRoot: 'dd'.repeat(32) } } }) };
  const idx = createLaneReplay({ rpc: node, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, onLie: w => lies.push(w) });
  await idx.catchUp();
  ok(idx.world.ev.length === 0 && lies.length === 1 && /do not hash to its id/.test(lies[0]), 'a node that rewrites an order\'s payload under its real id is caught, and the rewritten order is not played');
}

console.log(fails ? fails + ' FAILED' : 'all sender checks passed');
process.exit(fails ? 1 : 0);
