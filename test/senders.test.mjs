// Who sent an order, with the real Kaspa SDK, real Schnorr and ECDSA signatures and real (easy-target) mined block headers. Kaspa's transaction id
// leaves signatures out, so a feed or node could swap an order's signature and the coin it names; the signatures must be the ones a real block
// mined (src/chain/txproof.js: the block's header and the merkle path to the transaction's full hash). Also: a feed cannot drop an order by not
// naming its coin; a node's sender counts only if its signature checks, with the address worked out from the coin's script. Run: npm test
// (Found by independent reviews of the white paper.)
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
const { txHash, merkleRoot, merklePath } = await import('../src/chain/txproof.js');
const { schnorr, secp256k1 } = await import('@noble/curves/secp256k1');
const { sha256 } = await import('@noble/hashes/sha256');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const hex = b => Buffer.from(b).toString('hex');
const SUB = '73fac52e00000000000000000000000000000000', NET = 'testnet-10', ZERO = '00'.repeat(32);
const empty = { chainBlockAcceptedTransactions: [], removedChainBlockHashes: [] };
const anyTarget = () => true;                                         // the tests mine at the easiest target; one test judges it for real

// a key, its plain coin, and an order signed for that coin
const keyOf = () => { const priv = schnorr.utils.randomPrivateKey(), spk = '000020' + hex(schnorr.getPublicKey(priv)) + 'ac'; return { priv, spk, addr: k.addressFromScriptPublicKey(spk, NET).toString(), entry: { amount: '500000', scriptPublicKey: spk } }; };
const victim = keyOf(), attacker = keyOf();
function orderTx(o, who, prev = { transactionId: '11'.repeat(32), index: 0 }) {
  const t = { version: 1, lockTime: '0', subnetworkId: SUB, gas: '0', payload: hex(encodeOrder(o)), storageMass: '1500',
    inputs: [{ previousOutpoint: prev, signatureScript: '', sequence: '0', computeBudget: 11 }], outputs: [{ value: '100000', scriptPublicKey: who.spk }] };
  t.inputs[0].signatureScript = '41' + hex(schnorr.sign(sighashAll({ ...t, inputs: [{ ...t.inputs[0], verboseData: { utxoEntry: who.entry } }] }, 0), who.priv)) + '01';
  return t;
}
const resign = (t, who) => { const u = { ...t, inputs: [{ ...t.inputs[0] }] };   // the same transaction (same id), signed again by `who` for `who`'s coin
  u.inputs[0].signatureScript = '41' + hex(schnorr.sign(sighashAll({ ...u, inputs: [{ ...u.inputs[0], verboseData: { utxoEntry: who.entry } }] }, 0), who.priv)) + '01'; return u; };
// a block that mined `txs`: a real header (it hashes to its block and meets its own, easiest, target) whose merkle root covers their full hashes
function mine(txs, bits = 0x207fffff) {
  const hashMerkleRoot = merkleRoot(txs.map(txHash));
  for (let nonce = 0n; nonce < 5000n; nonce++) {
    const f = { version: 1, parentsByLevel: [[ZERO]], hashMerkleRoot, acceptedIdMerkleRoot: ZERO, utxoCommitment: ZERO, timestamp: 1700000000000n, bits, nonce, daaScore: 5000n, blueWork: '00', blueScore: 5000n, pruningPoint: ZERO };
    const H = new k.Header(f), [work] = new k.PoW(H).checkWork(nonce);
    if (work) return { hash: H.finalize(), header: { ...f, timestamp: '1700000000000', nonce: String(nonce), daaScore: '5000', blueScore: '5000' }, transactions: txs };
  }
  throw new Error('could not mine a test block');
}
const proofOf = (m, i) => ({ block: m.hash, header: m.header, index: i, path: merklePath(m.transactions.map(txHash), i) });
const tx = orderTx({ t: 'paint', x: 1, y: 1, c: 3 }, victim), TXID = txIdOf(k, tx);
const minedBlock = mine([orderTx({ t: 'other', n: 1 }, attacker), tx, orderTx({ t: 'other', n: 2 }, attacker)]);   // tx is the second of three

// ---- a feed
async function viaFeed(entries, targetOk = anyTarget) {
  const body = JSON.stringify({ blocks: [{ hash: 'cc'.repeat(32), blueScore: '5000', daaScore: '5005', parentTimestamp: '1700000000000', parentSeqCommit: 'dd'.repeat(32), txs: entries }] });
  const feed = createLaneFeedRpc({ kaspa: k, url: 'http://feed', subnetworkId: SUB, network: NET, targetOk, fetchImpl: async () => ({ ok: true, text: async () => body }) });
  let first = true;
  const src = { getVirtualChainFromBlockV2: async a => (first ? (first = false, feed.getVirtualChainFromBlockV2(a)) : empty) };
  const idx = createLaneReplay({ rpc: src, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET });
  try { await idx.catchUp(); return { senders: idx.world.ev.map(e => e.a) }; } catch (e) { return { lie: !!e.lie, why: e.message }; }
}
const entry = (t, extra = {}) => ({ transactionId: TXID, mergeIndex: 1, tx: t, entry0: victim.entry, mined: proofOf(minedBlock, 1), ...extra });
const honest = await viaFeed([entry(tx)]);
ok(honest.senders && honest.senders.length === 1 && honest.senders[0] === victim.addr, 'a feed that names the coin and proves the signatures were mined: the order counts for the key that signed it');
const censor = await viaFeed([entry(tx, { entry0: undefined })]);
ok(censor.lie && /did not name the plain coin/.test(censor.why), 'a feed that leaves out the coin of a plainly signed order is caught (it would have dropped the order silently)');
const unproven = await viaFeed([entry(tx, { mined: undefined })]);
ok(unproven.lie && /not proven mined/.test(unproven.why), 'a feed that does not prove an order\'s signatures were mined is caught');
const stolen = await viaFeed([entry(resign(tx, attacker), { entry0: attacker.entry })]);
ok(stolen.lie && /not the ones that block mined/.test(stolen.why), 'THE ATTACK: a feed that re-signs a victim\'s order with its own key and names its own coin (same id, every lane proof still passing) is caught: those signatures were never mined');
const easy = await viaFeed([entry(tx)], t => t <= 1000n);
ok(easy.lie && /far easier/.test(easy.why), 'a feed whose "mining" block has a target far easier than the chain\'s (a block anyone could mine) is caught');
const badPath = await viaFeed([entry(tx, { mined: { ...proofOf(minedBlock, 1), index: 0 } })]);
ok(badPath.lie && /not the ones that block mined/.test(badPath.why), 'a merkle path that does not lead from the order to the block\'s root is caught');

// ---- a node: it says which block mined each lane transaction; the browser fetches that block and checks it
async function viaNode(t, { blk = minedBlock, label = null, coin = victim.entry } = {}) {
  const block = { chainBlockHeader: { hash: 'cc'.repeat(32), blueScore: '5000', daaScore: '5005', timestamp: '1700000000100', acceptedIdMerkleRoot: 'ab'.repeat(32) },
    acceptedTransactions: [{ ...t, inputs: [{ ...t.inputs[0], ...(coin ? { verboseData: { utxoEntry: { ...coin, verboseData: label ? { scriptPublicKeyAddress: label } : {} } } } : {}) }],
      verboseData: { transactionId: txIdOf(k, t), blockHash: blk.hash } }] };
  let once = true;
  const node = { getVirtualChainFromBlockV2: async () => (once ? (once = false, { chainBlockAcceptedTransactions: [block], removedChainBlockHashes: [] }) : empty),
    getBlock: async ({ hash }) => (hash === blk.hash ? { block: { header: blk.header, transactions: blk.transactions } } : { block: { header: { timestamp: '1700000000000', acceptedIdMerkleRoot: 'dd'.repeat(32) } } }) };
  const lies = [];
  const idx = createLaneReplay({ rpc: node, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, targetOk: anyTarget, onLie: w => lies.push(w) });
  await idx.catchUp();
  return { senders: idx.world.ev.map(e => e.a), lies };
}
const nodeHonest = await viaNode(tx, { label: 'kaspatest:qzlabelthenodemadeupxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' });
ok(nodeHonest.senders.length === 1 && nodeHonest.senders[0] === victim.addr && nodeHonest.lies.length === 0, 'a node\'s order whose mined signatures check counts for the address of its coin\'s script, not for the label the node put on it');
const nodeStolen = await viaNode(resign(tx, attacker), { coin: attacker.entry });
ok(nodeStolen.senders.length === 0 && nodeStolen.lies.length === 1 && /not the ones a real block mined/.test(nodeStolen.lies[0]), 'THE ATTACK by a node: re-signing a victim\'s order with its own key and coin is caught, and the order counts for nobody');
const nodeForged = await viaNode(resign(tx, attacker), { coin: victim.entry });
ok(nodeForged.senders.length === 0 && nodeForged.lies.length === 1, 'a node whose order signature was never mined is caught, and the order counts for nobody');
const nodeNoCoin = await viaNode(tx, { coin: null });
ok(nodeNoCoin.senders.length === 0 && nodeNoCoin.lies.length === 1 && /did not give the plain coin/.test(nodeNoCoin.lies[0]), 'a node that leaves out the coin of a plainly signed order is caught (it would have dropped the order silently)');

// ---- ECDSA coins (Kaspa's other plain coin): Kaspa's ECDSA signature hash, counted for their own address
{
  const D = sha256(new TextEncoder().encode('TransactionSigningHashECDSA')), ecdsaHash = h => { const m = new Uint8Array(64); m.set(D); m.set(h, 32); return sha256(m); };
  const epriv = secp256k1.utils.randomPrivateKey(), espk = '000021' + hex(secp256k1.getPublicKey(epriv, true)) + 'ab', eentry = { amount: '500000', scriptPublicKey: espk };
  const etx = { ...tx, inputs: [{ ...tx.inputs[0], signatureScript: '' }], outputs: [{ value: '100000', scriptPublicKey: espk }] };
  etx.inputs[0].signatureScript = '41' + hex(secp256k1.sign(ecdsaHash(sighashAll({ ...etx, inputs: [{ ...etx.inputs[0], verboseData: { utxoEntry: eentry } }] }, 0)), epriv).toCompactRawBytes()) + '01';
  const eaddr = k.addressFromScriptPublicKey(espk, NET).toString(), em = mine([etx]);
  const good = await viaFeed([{ transactionId: txIdOf(k, etx), mergeIndex: 1, tx: etx, entry0: eentry, mined: proofOf(em, 0) }]);
  ok(good.senders && good.senders.length === 1 && good.senders[0] === eaddr && eaddr.startsWith('kaspatest:qy'), 'an order from an ECDSA coin, mined and signed with Kaspa\'s ECDSA hash, counts for its own address');
  const bad = { ...etx, inputs: [{ ...etx.inputs[0], signatureScript: '41' + '11'.repeat(64) + '01' }] }, bm = mine([bad]);
  const forgedE = await viaFeed([{ transactionId: txIdOf(k, bad), mergeIndex: 1, tx: bad, entry0: eentry, mined: proofOf(bm, 0) }]);
  ok(forgedE.lie && /did not sign/.test(forgedE.why), 'a mined but forged ECDSA signature is caught (a miner\'s block can hold a copy that was never accepted)');
}

// ---- a coin made by an earlier lane transaction: whoever spends it must still have signed for it
{
  const t1 = orderTx({ t: 'paint', x: 2, y: 2, c: 1 }, attacker), m1 = mine([t1]);
  t1.outputs = [{ value: '100000', scriptPublicKey: victim.spk }];                    // its coin carries the victim's script
  const t1s = resign(t1, attacker), m1s = mine([t1s]), id1 = txIdOf(k, t1s);
  const t2 = { ...tx, inputs: [{ previousOutpoint: { transactionId: id1, index: 0 }, signatureScript: '41' + '00'.repeat(64) + '01', sequence: '0', computeBudget: 11 }], outputs: [] };
  const r = await viaFeed([{ transactionId: id1, mergeIndex: 1, tx: t1s, entry0: attacker.entry, mined: proofOf(m1s, 0) }, { transactionId: txIdOf(k, t2), mergeIndex: 2, tx: t2 }]);
  ok(r.lie && /without a valid signature/.test(r.why), 'spending a coin an earlier lane transaction made, without a valid signature for it, is caught (it would have counted for the coin\'s script)');
  void m1;
}

// ---- a node that changes or empties an order's payload under its real id is caught (the id covers the payload)
{
  const swapped = { ...tx, payload: hex(encodeOrder({ t: 'paint', x: 9, y: 9, c: 0 })) };
  const block = { chainBlockHeader: { hash: 'cc'.repeat(32), blueScore: '5000', daaScore: '5005', timestamp: '1700000000100', acceptedIdMerkleRoot: 'ab'.repeat(32) },
    acceptedTransactions: [{ ...swapped, inputs: [{ ...tx.inputs[0], verboseData: { utxoEntry: victim.entry } }], verboseData: { transactionId: TXID, blockHash: minedBlock.hash } }] };
  let once = true; const lies = [];
  const node = { getVirtualChainFromBlockV2: async () => (once ? (once = false, { chainBlockAcceptedTransactions: [block], removedChainBlockHashes: [] }) : empty),
    getBlock: async ({ hash }) => (hash === minedBlock.hash ? { block: { header: minedBlock.header, transactions: minedBlock.transactions } } : { block: { header: { timestamp: '1700000000000', acceptedIdMerkleRoot: 'dd'.repeat(32) } } }) };
  const idx = createLaneReplay({ rpc: node, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, targetOk: anyTarget, onLie: w => lies.push(w) });
  await idx.catchUp();
  ok(idx.world.ev.length === 0 && lies.length === 1 && /do not hash to its id/.test(lies[0]), 'a node that rewrites an order\'s payload under its real id is caught, and the rewritten order is not played');
}

console.log(fails ? fails + ' FAILED' : 'all sender checks passed');
process.exit(fails ? 1 : 0);
