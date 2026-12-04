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
const { sighashAll, sighashOf } = await import('../src/chain/sigcheck.js');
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
    inputs: [{ previousOutpoint: prev, signatureScript: '', sequence: '0', computeBudget: 11 }], outputs: [{ value: '10000000', scriptPublicKey: who.spk }] };
  t.inputs[0].signatureScript = '41' + hex(schnorr.sign(sighashAll({ ...t, inputs: [{ ...t.inputs[0], verboseData: { utxoEntry: who.entry } }] }, 0), who.priv)) + '01';
  return t;
}
const resign = (t, who) => { const u = { ...t, inputs: [{ ...t.inputs[0] }] };   // the same transaction (same id), signed again by `who` for `who`'s coin
  u.inputs[0].signatureScript = '41' + hex(schnorr.sign(sighashAll({ ...u, inputs: [{ ...u.inputs[0], verboseData: { utxoEntry: who.entry } }] }, 0), who.priv)) + '01'; return u; };
// a block that mined `txs`: a real header (it hashes to its block and meets its own, easiest, target) whose merkle root covers their full hashes
function mine(txs, bits = 0x207fffff, { parents = [ZERO], daa = 5000n, blue = 5000n } = {}) {
  const hashMerkleRoot = merkleRoot(txs.map(txHash));
  for (let nonce = 0n; nonce < 5000n; nonce++) {
    const f = { version: 1, parentsByLevel: [parents], hashMerkleRoot, acceptedIdMerkleRoot: ZERO, utxoCommitment: ZERO, timestamp: 1700000000000n, bits, nonce, daaScore: BigInt(daa), blueWork: '00', blueScore: BigInt(blue), pruningPoint: ZERO };
    const H = new k.Header(f), [work] = new k.PoW(H).checkWork(nonce);
    if (work) return { hash: H.finalize(), header: { ...f, timestamp: '1700000000000', nonce: String(nonce), daaScore: String(daa), blueScore: String(blue) }, transactions: txs };
  }
  throw new Error('could not mine a test block');
}
// the chain block that ACCEPTED transactions mined in `minedHashes`: a real header naming them as parents, at the lane block's DAA and blue scores
const acceptOver = (minedHashes, { daa = 5005n, blue = 5000n } = {}) => mine([], 0x207fffff, { parents: [...new Set(minedHashes)], daa, blue });
const linkOf = a => [{ hash: a.hash, header: a.header }];
// a feed block: its hash is that of a real chain block over the blocks that mined its entries, and each mining proof carries the parent path from it
// (one hop), unless the entry says `noLinks` or brings its own `links`
function feedBlock(entries) {
  const wants = e => e.mined && e.mined.block && e.mined.links === undefined && !e.noLinks;
  const acc = entries.some(wants) ? acceptOver(entries.filter(wants).map(e => e.mined.block)) : null;
  const txs = entries.map(e => { const { noLinks: _n, ...rest } = e; return wants(e) ? { ...rest, mined: { ...rest.mined, links: linkOf(acc) } } : rest; });
  const own = entries.find(e => e.mined && Array.isArray(e.mined.links) && e.mined.links[0]);   // a path the entry brings: the block is its first header
  return { hash: acc ? acc.hash : own ? own.mined.links[0].hash : 'cc'.repeat(32), blueScore: '5000', daaScore: '5005', parentTimestamp: '1700000000000', parentSeqCommit: 'dd'.repeat(32), txs };
}
const proofOf = (m, i) => ({ block: m.hash, header: m.header, index: i, path: merklePath(m.transactions.map(txHash), i) });
const tx = orderTx({ t: 'paint', x: 1, y: 1, c: 3 }, victim), TXID = txIdOf(k, tx);
const minedBlock = mine([orderTx({ t: 'other', n: 1 }, attacker), tx, orderTx({ t: 'other', n: 2 }, attacker)]);   // tx is the second of three

// ---- a feed
async function viaFeed(entries, targetOk = anyTarget, opts = {}) {
  const body = JSON.stringify({ blocks: [feedBlock(entries)] });
  const feed = createLaneFeedRpc({ kaspa: k, url: 'http://feed', subnetworkId: SUB, network: NET, targetOk, fetchImpl: async () => ({ ok: true, text: async () => body }), ...opts });
  let first = true;
  const src = { getVirtualChainFromBlockV2: async a => (first ? (first = false, feed.getVirtualChainFromBlockV2(a)) : empty) };
  const notes = [];
  const idx = createLaneReplay({ rpc: src, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, onMined: (h, d, w) => notes.push([h, d, w]) });
  try { await idx.catchUp(); return { senders: idx.world.ev.map(e => e.a), proofs: idx.world.ev.map(e => e.p), notes, stats: feed.stats }; } catch (e) { return { lie: !!e.lie, why: e.message }; }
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

// ---- the PREVIOUS transaction: the one that made the coin an order spends. Its id covers its outputs' values and scripts (not signature scripts), and
// the order's input names that id, so a previous transaction that hashes to it shows the coin's real script and amount (lanefeed.js coinFromPrev).
// The order's signature is checked against THAT coin: a re-signed copy fails with no mining proof at all, and even when a miner mined it.
{
  const { coinFromPrev } = await import('../src/chain/lanefeed.js');
  const OTHER = { transactionId: '44'.repeat(32), index: 3 };
  const prevOf = (version, outputs) => (version === 0
    ? { version: 0, lockTime: '0', subnetworkId: '00'.repeat(20), gas: '0', payload: '', outputs,
      inputs: [{ previousOutpoint: OTHER, signatureScript: '41' + 'ab'.repeat(64) + '01', sequence: '0', sigOpCount: 1 }] }
    : { version: 1, lockTime: '0', subnetworkId: '00'.repeat(20), gas: '0', payload: 'beef', outputs,
      inputs: [{ previousOutpoint: OTHER, signatureScript: '41' + 'cd'.repeat(64) + '01', sequence: '0', computeBudget: 11 }] });
  for (const v of [0, 1]) {
    // the victim's coin is output 1 of a version-v transaction; output 0 is somebody else's
    const prev = prevOf(v, [{ value: '777', scriptPublicKey: attacker.spk }, { value: '500000', scriptPublicKey: victim.spk }]), pid = txIdOf(k, prev);
    const order = orderTx({ t: 'paint', x: 5, y: 5, c: 2 }, victim, { transactionId: pid, index: 1 }), oid = txIdOf(k, order);
    const ent = (t, extra = {}) => ({ transactionId: oid, mergeIndex: 1, tx: t, prev0: prev, ...extra });
    const good = await viaFeed([ent(order)]);
    ok(good.senders && good.senders.length === 1 && good.senders[0] === victim.addr && good.notes.length === 0,
      'v' + v + ' previous transaction: an order whose feed sends the transaction that made its coin (no named coin, no mining proof) counts for the key that signed it, and needs no mining block');
    const stolen = await viaFeed([ent(resign(order, attacker))]);
    ok(stolen.lie && /re-signed copy/.test(stolen.why), 'v' + v + ' THE ATTACK, refused by the previous transaction alone: an order re-signed by another key (same id) does not match the coin the previous transaction made');
    const rs = resign(order, attacker), minedRs = mine([rs]);
    const minerHelps = await viaFeed([ent(rs, { entry0: attacker.entry, mined: proofOf(minedRs, 0) })]);
    ok(minerHelps.lie && /not the one its previous transaction made/.test(minerHelps.why), 'v' + v + ' ...even with a real block that mined the re-signed copy and the attacker\'s coin named: the previous transaction decides the coin');
    const minerHelps2 = await viaFeed([ent(rs, { mined: proofOf(minedRs, 0) })]);
    ok(minerHelps2.lie && /re-signed copy/.test(minerHelps2.why), 'v' + v + ' ...and with that mining proof but no named coin');
    const doctored = { ...prev, outputs: [prev.outputs[0], { value: '500000', scriptPublicKey: attacker.spk }] };
    const fake = await viaFeed([ent(rs, { prev0: doctored })]);
    ok(fake.lie && /does not hash to the id/.test(fake.why), 'v' + v + ' a previous transaction doctored to show the attacker\'s coin does not hash to the id the order names');
    const noOut = orderTx({ t: 'paint', x: 5, y: 5, c: 2 }, victim, { transactionId: pid, index: 5 });
    const r5 = await viaFeed([{ ...ent(noOut), transactionId: txIdOf(k, noOut) }]);
    ok(r5.lie && /no output 5/.test(r5.why), 'v' + v + ' an index the previous transaction has no output at is refused');
    const idx0 = orderTx({ t: 'paint', x: 5, y: 5, c: 2 }, victim, { transactionId: pid, index: 0 });   // signed as if it were the victim's coin
    const r0 = await viaFeed([{ ...ent(idx0), transactionId: txIdOf(k, idx0) }]);
    ok(r0.lie && /re-signed copy/.test(r0.why), 'v' + v + ' the coin is read at the input\'s own index: output 0 is not the victim\'s, so the victim\'s signature for it is refused');
    const wrongTx = await viaFeed([ent(order, { prev0: prevOf(v, [{ value: '500000', scriptPublicKey: victim.spk }]) })]);
    ok(wrongTx.lie && /does not hash to the id/.test(wrongTx.why), 'v' + v + ' another transaction (a different maker) is refused even when it pays the same coin');
    const mismatch = await viaFeed([ent(order, { entry0: { amount: '1', scriptPublicKey: victim.spk } })]);
    ok(mismatch.lie && /not the one its previous transaction made/.test(mismatch.why), 'v' + v + ' a named coin that differs from the previous transaction\'s (here its amount) is a lie');
    ok(coinFromPrev(k, prev, { transactionId: pid.toUpperCase(), index: 1 }).spk === victim.spk, 'v' + v + ' coinFromPrev reads the coin at the index (ids compared in lower case)');
  }
  // a renewal's second input (rules version 14): its coin from `prev1`. Without it, a named coin's signature is checked but not proven mined.
  const prev = prevOf(1, [{ value: '500000', scriptPublicKey: victim.spk }]), pid = txIdOf(k, prev);
  const renewal = { version: 1, lockTime: '0', subnetworkId: SUB, gas: '0', payload: hex(encodeOrder({ t: 'renew' })), storageMass: '1500',
    inputs: [{ previousOutpoint: { transactionId: '55'.repeat(32), index: 0 }, signatureScript: '00', sequence: '0', computeBudget: 11 },
      { previousOutpoint: { transactionId: pid, index: 0 }, signatureScript: '', sequence: '0', computeBudget: 11 }], outputs: [{ value: '100000', scriptPublicKey: victim.spk }] };
  const sign1 = (t, who) => { const u = { ...t, inputs: [t.inputs[0], { ...t.inputs[1] }] };
    u.inputs[1].signatureScript = '41' + hex(schnorr.sign(sighashAll({ ...u, inputs: [u.inputs[0], { ...u.inputs[1], verboseData: { utxoEntry: who.entry } }] }, 1), who.priv)) + '01'; return u; };
  const feedTxs = async entries => {
    const body = JSON.stringify({ blocks: [feedBlock(entries)] });
    const feed = createLaneFeedRpc({ kaspa: k, url: 'http://feed', subnetworkId: SUB, network: NET, targetOk: anyTarget, fetchImpl: async () => ({ ok: true, text: async () => body }) });
    try { return { txs: (await feed.getVirtualChainFromBlockV2({ startHash: 'ee'.repeat(32) })).chainBlockAcceptedTransactions[0].acceptedTransactions }; } catch (e) { return { lie: !!e.lie, why: e.message }; }
  };
  const renewer = r => { const v = r.txs && r.txs[0].inputs[1].verboseData; return v && v.utxoEntry.verboseData.scriptPublicKeyAddress; };
  const honestR = sign1(renewal, victim), forgedR = sign1(renewal, attacker), rid = txIdOf(k, honestR);
  // the first input of a renewal spends a script coin whose signature script this page cannot check: since 30 Nov 2026 its signatures must be proven
  // mined (the honest feed sends a proof for every transaction)
  const mR = mine([honestR]), mF = mine([forgedR]);
  const noProof = await feedTxs([{ transactionId: rid, mergeIndex: 1, tx: honestR, prev1: prev }]);
  ok(!noProof.lie && /no mining proof/.test(noProof.why || ''), 'a renewal (its first input a script coin) with no mining proof is not believed from the feed: the page reads its node');
  const r1 = await feedTxs([{ transactionId: rid, mergeIndex: 1, tx: honestR, prev1: prev, mined: proofOf(mR, 0) }]);
  ok(renewer(r1) === victim.addr, 'a renewal\'s second coin from its previous transaction: the renewer is the key that signed it');
  const before = await feedTxs([{ transactionId: rid, mergeIndex: 1, tx: forgedR, entry1: attacker.entry, mined: proofOf(mF, 0) }]);
  ok(renewer(before) === attacker.addr, 'CONTROL: without the previous transaction, a renewal re-signed for the attacker\'s named coin counts for the attacker (the gap)');
  const after = await feedTxs([{ transactionId: rid, mergeIndex: 1, tx: forgedR, prev1: prev, mined: proofOf(mF, 0) }]);
  ok(after.lie && /does not match|second coin whose key did not sign/.test(after.why), '...with the previous transaction it is refused');
}

// ---- THE ATTACK of the fifth review: a feed garbles the signature script of an order paid from a coin outside the lane, so that it no longer reads as
// a plain coin's signature, and names no coin. The id leaves signature scripts out, so the lane proofs all pass; before 30 Nov 2026 no proof was
// asked (only a NAMED coin needed one), and the order counted for nobody: the sender silently erased. Now every input whose signature this page did
// not check itself needs the mining proof (lanefeed.js, ported from KaspaVerse 95275fd).
{
  const garbled = { ...tx, inputs: [{ ...tx.inputs[0], signatureScript: tx.inputs[0].signatureScript.slice(0, -2) + '00' }] };   // hash type 0: not a valid push of a signature
  ok(txIdOf(k, garbled) === TXID, '(the garbled copy has the same id: ids leave signature scripts out)');
  const erased = await viaFeed([{ transactionId: TXID, mergeIndex: 1, tx: garbled }]);
  ok(!erased.senders && !erased.lie && /no mining proof/.test(erased.why || ''),
    'THE ATTACK: an order with a garbled signature script, no named coin and no proof is not believed from the feed (before: counted for nobody, every check passing); the page reads its node');
  const withProof = await viaFeed([{ transactionId: TXID, mergeIndex: 1, tx: garbled, mined: proofOf(minedBlock, 1) }]);
  ok(withProof.lie && /not the ones that block mined/.test(withProof.why), '...and with the honest block\'s mining proof attached, the garbled script is not the one that block mined: a lie');
  const fine = await viaFeed([{ transactionId: TXID, mergeIndex: 1, tx, entry0: victim.entry, mined: proofOf(minedBlock, 1) }]);
  ok(fine.senders && fine.senders[0] === victim.addr, '(control: the real order with its coin and proof counts for its sender)');
  // signatures pushed or hashed another way consensus accepts count for their sender (before: only SIGHASH_ALL pushed with 0x41 was read)
  const prevT = { version: 1, lockTime: '0', subnetworkId: '00'.repeat(20), gas: '0', payload: '', outputs: [{ value: '500000', scriptPublicKey: victim.spk }],
    inputs: [{ previousOutpoint: { transactionId: '66'.repeat(32), index: 0 }, signatureScript: '', sequence: '0', computeBudget: 11 }] };
  const pid = txIdOf(k, prevT);
  const signAs = (type, push1) => { const t = orderTx({ t: 'paint', x: 7, y: 7, c: 1 }, victim, { transactionId: pid, index: 0 });
    const sig = hex(schnorr.sign(sighashOf({ ...t, inputs: [{ ...t.inputs[0], verboseData: { utxoEntry: victim.entry } }] }, 0, type), victim.priv)) + type.toString(16).padStart(2, '0');
    t.inputs[0].signatureScript = (push1 ? '4c41' : '41') + sig; return t; };
  for (const [type, push1, name] of [[0x81, false, 'ALL|ANYONECANPAY'], [0x01, true, 'ALL pushed by OpPushData1'], [0x82, true, 'NONE|ANYONECANPAY by OpPushData1']]) {
    const t = signAs(type, push1);
    const r = await viaFeed([{ transactionId: txIdOf(k, t), mergeIndex: 1, tx: t, prev0: prevT }]);
    ok(r.senders && r.senders.length === 1 && r.senders[0] === victim.addr, 'an order signed ' + name + ' (valid on the chain) counts for its sender from a feed, with no mining proof needed');
  }
}

// ---- a node: it says which block mined each lane transaction; the browser fetches that block and checks it
async function viaNode(t, { blk = minedBlock, label = null, coin = victim.entry, acc = acceptOver([blk.hash]) } = {}) {
  const block = { chainBlockHeader: { ...acc.header, hash: acc.hash },
    acceptedTransactions: [{ ...t, inputs: [{ ...t.inputs[0], ...(coin ? { verboseData: { utxoEntry: { ...coin, verboseData: label ? { scriptPublicKeyAddress: label } : {} } } } : {}) }],
      verboseData: { transactionId: txIdOf(k, t), blockHash: blk.hash } }] };
  let once = true;
  const node = { getVirtualChainFromBlockV2: async () => (once ? (once = false, { chainBlockAcceptedTransactions: [block], removedChainBlockHashes: [] }) : empty),
    getBlock: async ({ hash }) => (hash === blk.hash ? { block: { header: blk.header, transactions: blk.transactions } } : hash === acc.hash ? { block: { header: acc.header, verboseData: { mergeSetBluesHashes: [blk.hash] } } }
      : { block: { header: { timestamp: '1700000000000', acceptedIdMerkleRoot: 'dd'.repeat(32) } } }) };
  const lies = [];
  const idx = createLaneReplay({ rpc: node, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, targetOk: anyTarget, onLie: w => lies.push(w) });
  await idx.catchUp();
  return { senders: idx.world.ev.map(e => e.a), proofs: idx.world.ev.map(e => e.p), lies };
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
  t1.outputs = [{ value: '10000000', scriptPublicKey: victim.spk }];                    // its coin carries the victim's script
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

// ---- a proven order's mining block must turn out published: known to a node other than its source (lanefeed.js createMinedCheck)
{
  ok(honest.notes && honest.notes.length === 1 && honest.notes[0][0] === minedBlock.hash.toLowerCase() && honest.notes[0][1] === 5005 && honest.notes[0][2] === 'feed',
    "a feed's proven order reports the block that mined it, with the DAA score of the block that accepted it (not the mined header's own)");
  const noRef = await viaFeed([entry(tx)], () => null);
  ok(noRef.why && !noRef.lie && /no difficulty/.test(noRef.why), "with no difficulty to judge against yet, a feed's proof is not called a lie (it is read again later)");
  const { createMinedCheck } = await import('../src/chain/lanefeed.js');
  const H = 'ab'.repeat(32), NOW = 10_000_000;
  const nodeOf = (has, now = NOW) => ({ getBlockDagInfo: async () => ({ virtualDaaScore: String(now) }),
    getBlock: async ({ hash }) => { if (has === 'down') throw new Error('timeout'); if (has.includes(hash)) return { block: { header: {} } }; throw new Error('RPC Server (remote error) -> cannot find header ' + hash); } });
  const run = async (who, daa, node, witness = null) => { const lies = []; const mc = createMinedCheck({ node, witness, onLie: (w, by) => lies.push([w, by]) }); mc.note(H, daa, who); await mc.check(); return { lies, st: { ...mc.stats } }; };
  let r = await run('feed', NOW - 5000, nodeOf([H]));
  ok(r.lies.length === 0 && r.st.confirmed === 1, 'a mining block the node knows is confirmed published');
  r = await run('feed', NOW - 5000, nodeOf([]));
  ok(r.lies.length === 1 && r.lies[0][1] === 'feed' && /never published/.test(r.lies[0][0]), "THE ATTACK: a recent mining block no node knows (a header with enough work, kept private) is caught as the feed's lie");
  r = await run('feed', NOW - 5000, nodeOf([]), nodeOf([H]));
  ok(r.lies.length === 1 && /unknown to the first node/.test(r.lies[0][0]), "THE ATTACK of the eighth review: a feed's private block that a dishonest second node vouches for is caught by the first node (each node must know a feed's block; before 1 Dec 2026 only the second node was asked)");
  r = await run('feed', NOW - 5000, nodeOf([H]), nodeOf([H]));
  ok(r.lies.length === 0 && r.st.confirmed === 1, "a feed's block both nodes know is published");
  r = await run('feed', NOW - 5000, nodeOf([H]), nodeOf([]));
  ok(r.lies.length === 1, "a first node vouching for a feed's private block does not help once a second node is there: it is the second node that is asked");
  r = await run('feed', NOW - 30 * 3600 * 10, nodeOf([]));
  ok(r.lies.length === 0 && r.st.old === 1, 'a block older than nodes keep is counted as too old to judge, not called a lie');
  r = await run('feed', NOW - 100, nodeOf([]));
  ok(r.lies.length === 0 && r.st.pending === 1, 'a block accepted moments ago is given time to reach the nodes');
  r = await run('feed', NOW - 2000, nodeOf('down'));
  ok(r.lies.length === 0 && r.st.pending === 1, 'a node that does not answer is asked again later (within the grace), not believed either way');
  r = await run('feed', NOW - 5000, nodeOf([H]), nodeOf('down'));
  ok(r.lies.length === 1 && /not vouched for in time by the second node/.test(r.lies[0][0]),
    "THE ATTACK: a second node that never answers no longer keeps a feed's private block pending for ever: past the grace, silence is no vouching (before: pending, its order shown)");
  r = await run('node', NOW - 5000, nodeOf([]), nodeOf('down'));
  ok(r.lies.length === 1 && r.lies[0][1] === 'node', '...and the same for a block the first node served');
  r = await run('node', NOW - 5000, nodeOf([]));
  ok(r.lies.length === 0 && r.st.pending === 1, "a block the node itself served is not checked against that same node: it waits for the second node");
  r = await run('node', NOW - 5000, nodeOf([H]), nodeOf([]));
  ok(r.lies.length === 1 && r.lies[0][1] === 'node', "a block the node served that the second node does not know is the node's lie");
}

// ---- LANE-INTRINSIC SENDERS (eighth review): two readers with different proof availability must compute the same state. `p` depends on the reader
// (a feed that still holds the previous transaction says 'prev', a node says 'node') and on time ('unproven' once nodes no longer keep a stretch); only
// `c` (the coin was made by an earlier lane transaction: replay.js) is decided by the lane itself, so state rules grant by ruleSender(e) alone.
{
  const { ruleSender, replayEvents } = await import('../src/browser/protocol.js');
  const { markUnproven } = await import('../src/browser/host.js');
  const prevT = { version: 1, lockTime: '0', subnetworkId: '00'.repeat(20), gas: '0', payload: '', outputs: [{ value: '500000', scriptPublicKey: victim.spk }],
    inputs: [{ previousOutpoint: { transactionId: '77'.repeat(32), index: 0 }, signatureScript: '', sequence: '0', computeBudget: 11 }] };
  const t1 = orderTx({ t: 'register', name: 'alpha' }, victim, { transactionId: txIdOf(k, prevT), index: 0 }), id1 = txIdOf(k, t1);   // paid from outside the lane
  const v1 = { ...victim, entry: { amount: '10000000', scriptPublicKey: victim.spk } };                // t1's change: a coin of the lane
  const t2 = orderTx({ t: 'register', name: 'beta' }, v1, { transactionId: id1, index: 0 }), id2 = txIdOf(k, t2);
  const m12 = mine([t1, t2]);
  // reader A: a feed that still holds t1's previous transaction ('prev')
  const body = JSON.stringify({ blocks: [feedBlock([{ transactionId: id1, mergeIndex: 1, tx: t1, prev0: prevT }, { transactionId: id2, mergeIndex: 2, tx: t2 }])] });
  const feed = createLaneFeedRpc({ kaspa: k, url: 'http://feed', subnetworkId: SUB, network: NET, targetOk: anyTarget, fetchImpl: async () => ({ ok: true, text: async () => body }) });
  let first = true;
  const A = createLaneReplay({ rpc: { getVirtualChainFromBlockV2: async a => (first ? (first = false, feed.getVirtualChainFromBlockV2(a)) : empty) }, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET });
  await A.catchUp();
  // reader B: a node (no previous transactions; it names each coin and the block that mined it)
  const acc = acceptOver([m12.hash]);
  const withCoin = (t, coin) => ({ ...t, inputs: [{ ...t.inputs[0], verboseData: { utxoEntry: coin } }], verboseData: { transactionId: txIdOf(k, t), blockHash: m12.hash } });
  let once = true;
  const nodeB = { getVirtualChainFromBlockV2: async () => (once ? (once = false, { chainBlockAcceptedTransactions: [{ chainBlockHeader: { ...acc.header, hash: acc.hash }, acceptedTransactions: [withCoin(t1, victim.entry), withCoin(t2, v1.entry)] }], removedChainBlockHashes: [] }) : empty),
    getBlock: async ({ hash }) => (hash === m12.hash ? { block: { header: m12.header, transactions: m12.transactions } } : hash === acc.hash ? { block: { header: acc.header, verboseData: { mergeSetBluesHashes: [m12.hash] } } }
      : { block: { header: { timestamp: '1700000000000', acceptedIdMerkleRoot: 'dd'.repeat(32) } } }) };
  const liesB = [];
  const B = createLaneReplay({ rpc: nodeB, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, targetOk: anyTarget, onLie: w => liesB.push(w) });
  await B.catchUp();
  // reader A a day and a half later: the stretch is older than nodes keep, so the host marks its orders 'unproven'
  const Alate = markUnproven(A.world.ev, [{ firstTick: 0 }], ['gone']);
  const pOf = r => r.map(e => e.p).join(',');
  ok(pOf(A.world.ev) === 'prev,chained' && pOf(B.world.ev) === 'node,chained' && pOf(Alate) === 'unproven,unproven' && !liesB.length,
    'the proof levels differ by reader and by time (' + pOf(A.world.ev) + ' / ' + pOf(B.world.ev) + ' / ' + pOf(Alate) + '); before this change a node said "node" for the chained order too');
  const REG = by => ({ createState: () => ({ names: {} }), advanceTick: s => { s.tick++; }, applyOrder: (s, addr, o, e) => { const who = by(e); if (o.t === 'register' && who && !s.names[o.name]) s.names[o.name] = who; } });
  const stateOf = (by, ev) => JSON.stringify(replayEvents(REG(by), 0, ev, 0).names);
  const intrinsic = [A.world.ev, B.world.ev, Alate].map(ev => stateOf(ruleSender, ev));
  ok(intrinsic.every(x => x === intrinsic[0]) && intrinsic[0] === JSON.stringify({ beta: victim.addr }),
    'THE FIX: a registry granting by ruleSender (lane-intrinsic: c) computes the same names from a feed, from a node, and a day later: ' + intrinsic[0]);
  const byP = e => (e.p === 'chained' || e.p === 'prev' ? e.a : null);                              // the draft's old rule (chained or prev)
  const old = [A.world.ev, B.world.ev, Alate].map(ev => stateOf(byP, ev));
  ok(old[0] !== old[1] && old[0] !== old[2], 'CONTROL: the old rule (a reveal counts at chained or prev) gives three different registries: ' + old.join(' / '));
  // a node that names another coin for an order spending a lane coin is caught, and the order counts for nobody
  const a2 = keyOf(), t2x = resign(t2, a2);
  let once2 = true;
  const nodeX = { ...nodeB, getVirtualChainFromBlockV2: async () => (once2 ? (once2 = false, { chainBlockAcceptedTransactions: [{ chainBlockHeader: { ...acc.header, hash: acc.hash }, acceptedTransactions: [withCoin(t1, victim.entry), withCoin(t2x, { amount: '10000000', scriptPublicKey: a2.spk })] }], removedChainBlockHashes: [] }) : empty) };
  const liesX = [];
  const X = createLaneReplay({ rpc: nodeX, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, targetOk: anyTarget, onLie: w => liesX.push(w) });
  await X.catchUp();
  ok(X.world.ev.length === 1 && liesX.length >= 1, 'a node that credits an order spending a lane coin to another key is caught; that order counts for nobody');

  // ---- SAME STRETCH (ninth review): a stretch older than nodes keep can be left out by a feed for free. Reader A is served it; reader B is not.
  // A recent order (in the next stretch, which both prove) spends a coin the old stretch made. Before this change A gave it c: 1 and B c: 0, so a
  // rule granting by ruleSender computed two registries; now c: 1 needs the coin to come from the SAME stretch, which one tip commits to.
  const { LANE_FINALITY_DEPTH } = await import('../src/chain/lanefeed.js');
  const blk = (hash, blue, daa, entries) => ({ ...feedBlock(entries), hash, blueScore: String(blue), daaScore: String(daa) });
  const oldB = blk('c1'.repeat(32), 5000, 5005, [{ transactionId: id1, mergeIndex: 1, tx: t1, prev0: prevT }]);
  const late = 5000 + LANE_FINALITY_DEPTH + 10;                        // after a quiet spell longer than the finality depth: a new stretch
  const newB = blk('c2'.repeat(32), late, late + 5, [{ transactionId: id2, mergeIndex: 1, tx: t2, prev0: t1 }]);
  const reader = async blocks => {
    const body = JSON.stringify({ blocks });
    const f = createLaneFeedRpc({ kaspa: k, url: 'http://feed', subnetworkId: SUB, network: NET, targetOk: anyTarget, fetchImpl: async () => ({ ok: true, text: async () => body }) });
    let one = true;
    const r = createLaneReplay({ rpc: { getVirtualChainFromBlockV2: async a => (one ? (one = false, f.getVirtualChainFromBlockV2(a)) : empty) }, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET });
    await r.catchUp();
    return r;
  };
  const RA = await reader([oldB, newB]), RB = await reader([newB]);
  const recent = r => r.world.ev.find(e => e.o.name === 'beta');
  ok(RA.stretches.length === 2 && RB.stretches.length === 1 && recent(RA) && recent(RB) && recent(RA).a === victim.addr && recent(RB).a === victim.addr,
    'two readers: A is served both stretches, B only the recent one (the old one dropped, as a feed may for free); both see the recent order as the victim\'s');
  const regA = stateOf(ruleSender, RA.world.ev), regB = stateOf(ruleSender, RB.world.ev);
  ok(regA === regB && !recent(RA).c && !recent(RB).c && recent(RA).p === 'chained' && recent(RB).p === 'prev',
    'THE FIX (fails on the old code: A gave c: 1, B c: 0): a coin made in an earlier stretch is not lane-intrinsic, so both compute the same registry: ' + regA + ' / ' + regB);

  // ---- READER RULES, VERSIONED (thirteenth review): the record pins the reader-rules version; this browser applies that version's c rule, or refuses
  const rrMod = await import('../src/lane/readerrules.js').catch(() => ({}));
  const pinned = async (blocks, readerRules) => {
    const body = JSON.stringify({ blocks });
    const f = createLaneFeedRpc({ kaspa: k, url: 'http://feed', subnetworkId: SUB, network: NET, targetOk: anyTarget, fetchImpl: async () => ({ ok: true, text: async () => body }) });
    let one = true;
    const r = createLaneReplay({ rpc: { getVirtualChainFromBlockV2: async a => (one ? (one = false, f.getVirtualChainFromBlockV2(a)) : empty) }, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, readerRules });
    await r.catchUp();
    return r;
  };
  const rr1 = await pinned([oldB, newB], 1), rr2 = await pinned([oldB, newB], 2);
  ok(recent(rr1) && recent(rr1).c === 1 && recent(rr2) && !recent(rr2).c,
    'THE FIX: a record pinning reader rules 1 gets the old c rule (a coin of any earlier lane transaction: c = 1), one pinning 2 the same-stretch rule (c = 0), from the same lane');
  const rof = rrMod.readerRulesOf || (() => ({}));
  const bad = rof({ readerRules: 99 }), two = rof({ readerRules: 2 });
  const noneOld = rof({ created: '2026-11-28T23:46:42.270Z' }), noneNew = rof({ created: '2026-12-02T10:00:00Z' }), noneUndated = rof({});
  ok(/reader rules version 99/.test(bad.refused || '') && two.pinned && two.version === 2, 'a record asking for reader rules this browser does not have is refused with a message; one pinning 2 gets 2');
  // NO SILENT VERSION 1 (seventeenth review): version 1 lets a feed forge lane-intrinsic senders, so an unpinned record, however old, is refused
  // (the sixteenth review read an old one under version 1, with a warning); the live canvas record pins 3 and still opens
  const names = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/names.json'), 'utf8')).names;
  const canvasRr = rof(names.canvas);
  ok(!!noneOld.refused && noneOld.version === undefined && /forge senders/.test(noneOld.refused) && !!noneNew.refused && !!noneUndated.refused && canvasRr.version === 3 && canvasRr.pinned && !canvasRr.refused,
    'THE FIX (no silent version 1): a record made before 1 Dec 2026 that pins no reader rules is refused (before: read under version 1, whose c rule lets a feed forge senders), as are newer and undated ones; the live canvas record (pins 3) opens');
  // ---- WHAT STATE RULES ARE HANDED (fifteenth review, protocol.js stateView): under reader rules 4 an order whose sender is not lane-intrinsic
  // (c = 0) reaches the app's state rules with sender null and no proof level; the sender as proven, and how, come apart as `seen`, for showing only
  {
    const P = await import('../src/browser/protocol.js');
    const r4 = rof({ readerRules: 4 }), r3 = rof({ readerRules: 3 });
    const ev = [{ t: 5, a: 'kaspatest:alice', o: { t: 'x' }, p: 'mined', c: 0 }, { t: 6, a: 'kaspatest:bob', o: { t: 'x' }, p: 'chained', c: 1 }];
    const view = (e, r) => (P.stateView && r && r.rules ? P.stateView(e, r.rules) : e);
    const v4 = view(ev, r4);
    ok(r4.version === 4 && !r4.refused && v4[0].a === null && !('p' in v4[0]) && v4[0].c === 0 && v4[0].seen.a === 'kaspatest:alice' && v4[0].seen.p === 'mined' && v4[1].a === 'kaspatest:bob' && v4[1].c === 1 && !('p' in v4[1]),
      'THE FIX (reader rules 4): an order whose sender is not lane-intrinsic reaches state rules with sender null and no proof level p; a lane-intrinsic one keeps its sender (the proven sender and p come apart as `seen`, for display)');
    // one lane, two sources naming different senders for the c = 0 order (a re-signed copy mined by someone, A5)
    const other = ev.map((e, i) => (i === 0 ? { ...e, a: 'kaspatest:mallory', p: 'linked' } : e));
    const state = x => JSON.stringify(x.map(({ seen: _shown, ...rest }) => rest));
    ok(state(view(ev, r4)) === state(view(other, r4)) && JSON.stringify(view(ev, r3)) !== JSON.stringify(view(other, r3)),
      '...so two sources that name different senders for an order paid from outside the lane hand state rules the same events under 4, and different ones under 3');
    ok(rof(names.canvas).version === 3 && rrMod.READER_RULES === 7, 'the published canvas record stays on reader rules 3 until its rebuilt app (cooldown for lane-intrinsic painters only) is published; 7 is the current version');
  }
  // ---- BOUNDED COIN SET (fourteenth review): reader rules 3 keep as lane coins only plain Schnorr keys of 0.1 KAS or more, the first four a
  // transaction, and only the current stretch's; 2 kept every plain output, Schnorr or ECDSA, of any value, for the whole replay
  const ecdsaSpk = '000021' + '02' + '11'.repeat(32) + 'ab';
  const f1 = orderTx({ t: 'paint', x: 5, y: 5, c: 5 }, attacker);
  f1.outputs = [{ value: '10000000', scriptPublicKey: ecdsaSpk }, { value: '9999999', scriptPublicKey: victim.spk }, ...[0, 1, 2, 3, 4].map(() => ({ value: '10000000', scriptPublicKey: victim.spk }))];
  const f1s = resign(f1, attacker), fm = mine([f1s]), fid = txIdOf(k, f1s);
  const spend = (i, amount, name) => orderTx({ t: 'register', name }, { ...victim, entry: { amount, scriptPublicKey: victim.spk } }, { transactionId: fid, index: i });
  const sDust = spend(1, '9999999', 'dust'), sFifth = spend(6, '10000000', 'fifth'), sFirst = spend(2, '10000000', 'first');
  const bounded = [feedBlock([{ transactionId: fid, mergeIndex: 1, tx: f1s, entry0: attacker.entry, mined: proofOf(fm, 0) }, ...[sDust, sFifth, sFirst].map((t, j) => ({ transactionId: txIdOf(k, t), mergeIndex: 2 + j, tx: t }))])];
  const b2 = await pinned(bounded, 2), b3 = await pinned(bounded, 3).catch(e => ({ err: e }));
  const cOf = (r, name) => { const e = r && r.world && r.world.ev.find(x => x.o.name === name); return e ? (e.c || 0) : null; };
  ok(cOf(b2, 'dust') === 1 && cOf(b2, 'fifth') === 1 && cOf(b2, 'first') === 1 && b2.stats.coinsMax >= 7, 'reader rules 2: a coin below 0.1 KAS and the fifth output of a transaction are lane coins (c = 1); every plain output joins, ECDSA too (' + b2.stats.coinsMax + ' at most)');
  ok(cOf(b3, 'dust') === 0 && cOf(b3, 'fifth') === 0 && cOf(b3, 'first') === 1 && b3.stats.coinsMax <= 7 && (rrMod.coinOutputs || (() => []))(rrMod.READER_RULE_SETS[3] || {}, f1s.outputs.map(o => ({ value: o.value, spk: o.scriptPublicKey }))).join() === '2,3,4,5',
    'THE FIX (bounded coin set): reader rules 3 count only plain Schnorr coins of 0.1 KAS or more, the first four a transaction: the dust coin, the fifth output and the ECDSA output are not lane coins (c = 0), the first is');
  // a new stretch empties the set under 3: an old stretch's unspent coin is not held while a later stretch is replayed
  const prevT2 = { ...prevT, inputs: [{ ...prevT.inputs[0], previousOutpoint: { transactionId: '78'.repeat(32), index: 0 } }] };
  const t3 = orderTx({ t: 'register', name: 'gamma' }, victim, { transactionId: txIdOf(k, prevT2), index: 0 });
  const newB3 = blk('c3'.repeat(32), late, late + 5, [{ transactionId: txIdOf(k, t3), mergeIndex: 1, tx: t3, prev0: prevT2 }]);
  const e2 = await pinned([oldB, newB3], 2), e3 = await pinned([oldB, newB3], 3).catch(e => ({ err: e }));
  ok(e2.stats.coins === 2 && e3.stats && e3.stats.coins === 1 && e3.world.ev.length === 2,
    'THE FIX (bounded coin set): under reader rules 3 a new stretch empties the coin set (the unspent coin of the old stretch is let go: 1 held, 2 under rules 2), with the same orders replayed');
  // ---- COINS EXPIRE (sixteenth review, reader rules 5): a lane kept alive is one stretch for ever, and under 3 and 4 a coin spent outside the lane
  // (which no lane reader sees) stayed in the set until its stretch ended: the set grew with every such coin. Under 5 a coin older than the finality
  // depth (blue score, between the lane blocks that made and spend it) leaves the set; a lane transaction spending one still removes it at once.
  {
    const midB = blk('c4'.repeat(32), 5000 + LANE_FINALITY_DEPTH / 2, 5005 + LANE_FINALITY_DEPTH / 2, [{ transactionId: txIdOf(k, t3), mergeIndex: 1, tx: t3, prev0: prevT2 }]);
    const lateB = blk('c5'.repeat(32), late, late + 5, [{ transactionId: id2, mergeIndex: 1, tx: t2, prev0: t1 }]);
    const x4 = await pinned([oldB, midB, lateB], 4), x5 = await pinned([oldB, midB, lateB], 5).catch(e => ({ err: e }));
    ok(x4.stretches.length === 1 && cOf(x4, 'beta') === 1 && x5.stats && x5.stretches.length === 1 && cOf(x5, 'beta') === 0 && x5.stats.expired >= 1,
      'THE FIX (coins expire, reader rules 5): in one stretch kept alive, a coin made more than the finality depth before the order spending it is not lane-intrinsic under 5 and is swept from the set (c = 1 under 4, where it stayed until spent); swept under 5: ' + (x5.stats && x5.stats.expired));
    const s3 = await pinned([oldB, newB], 3);
    ok(s3.stats.coinsMax >= 1 && s3.stats.coins <= s3.stats.coinsMax, 'every version removes a coin a lane transaction spends (the set held ' + s3.stats.coinsMax + ' at most)');
  }
  // ---- COIN CAP (eighteenth review, reader rules 6): at the first lane block of every 6,000 blue scores the set is swept, and a set over the cap
  // loses its oldest (blue score, then outpoint) down to three quarters of it. Under 5 nothing bounds it within the finality depth. Here the cap is
  // 4 (createLaneReplay coinCap, tests only): a filler transaction makes 4 coins at blue 5000, a second 4 at 5100; at blue 6100 (a new window)
  // the set of 8 keeps the newest 3, so an order spending a filler coin of the first is not lane-intrinsic under 6 (c = 1 under 5).
  {
    const capped = async (blocks, readerRules, coinCap) => {
      const body = JSON.stringify({ blocks });
      const f = createLaneFeedRpc({ kaspa: k, url: 'http://feed', subnetworkId: SUB, network: NET, targetOk: anyTarget, fetchImpl: async () => ({ ok: true, text: async () => body }) });
      let one = true;
      const r = createLaneReplay({ rpc: { getVirtualChainFromBlockV2: async a => (one ? (one = false, f.getVirtualChainFromBlockV2(a)) : empty) }, startHash: 'ee'.repeat(32), startDaa: '1000', lane: { subnetworkId: SUB, start: null, kaspa: k }, network: NET, readerRules, coinCap });
      await r.catchUp();
      return r;
    };
    const filler = (n, prev) => { const t = orderTx({ t: 'fill', n }, victim, prev); t.outputs = [0, 1, 2, 3].map(() => ({ value: '10000000', scriptPublicKey: victim.spk })); return resign(t, victim); };
    const pT = (n) => ({ ...prevT, inputs: [{ ...prevT.inputs[0], previousOutpoint: { transactionId: (n + '9').repeat(32).slice(0, 64), index: 0 } }] });
    const fa = filler(1, { transactionId: txIdOf(k, pT(1)), index: 0 }), fb = filler(2, { transactionId: txIdOf(k, pT(2)), index: 0 });
    const ida = txIdOf(k, fa), idb = txIdOf(k, fb);
    const coinA = { ...victim, entry: { amount: '10000000', scriptPublicKey: victim.spk } };
    const useA = orderTx({ t: 'register', name: 'oldcoin' }, coinA, { transactionId: ida, index: 1 }), useB = orderTx({ t: 'register', name: 'newcoin' }, coinA, { transactionId: idb, index: 3 });
    const bA = blk('d1'.repeat(32), 5000, 5005, [{ transactionId: ida, mergeIndex: 1, tx: fa, prev0: pT(1) }]);
    const bB = blk('d2'.repeat(32), 5100, 5105, [{ transactionId: idb, mergeIndex: 1, tx: fb, prev0: pT(2) }]);
    const bC = blk('d3'.repeat(32), 6100, 6105, [{ transactionId: txIdOf(k, useA), mergeIndex: 1, tx: useA, prev0: fa }, { transactionId: txIdOf(k, useB), mergeIndex: 2, tx: useB, prev0: fb }]);
    const c5 = await pinned([bA, bB, bC], 5), c6 = await capped([bA, bB, bC], 6, 4).catch(e => ({ err: e }));
    ok(cOf(c5, 'oldcoin') === 1 && cOf(c5, 'newcoin') === 1 && c5.stats.coinsMax >= 8 && c6.stats && c6.stats.evicted === 5 && cOf(c6, 'oldcoin') === 0 && cOf(c6, 'newcoin') === 1,
      'THE FIX (coin cap, reader rules 6): at the first lane block of a new 6,000-blue-score window a set over its cap (4 here, 8 held) loses its oldest coins (by blue score, then outpoint) down to 3, so an order spending an evicted coin is not lane-intrinsic (c = 1 under 5, which holds ' + c5.stats.coinsMax + '); evicted under 6: ' + (c6.stats && c6.stats.evicted));
    // RE-ENTRY (nineteenth review): the page holds the same set, so it sees its own coin evicted (hasCoin), and an empty lane transaction spending
    // that coin (no reader takes it as an order: no app sees it) makes the change the next order spends, lane-intrinsically
    const H19 = await import('../src/browser/host.js');
    const upToC = await capped([bA, bB, bC], 6, 4).catch(e => ({ err: e }));
    const has = k2 => (typeof upToC.hasCoin === 'function' ? upToC.hasCoin(k2) : true);
    const seenOut = !has(ida + ':2') && has(idb + ':2');
    const need = (H19.reentryNeed || (() => null))({ rules: rrMod.READER_RULE_SETS[6], coin: { key: ida + ':2', amount: '200000000' }, inSet: has });
    const enter = (() => { const t = orderTx({ t: 'x' }, coinA, { transactionId: ida, index: 2 }); t.payload = ''; return resign(t, coinA); })(), idE = txIdOf(k, enter);
    const after = orderTx({ t: 'register', name: 'reentered' }, coinA, { transactionId: idE, index: 0 }), direct = orderTx({ t: 'register', name: 'direct' }, coinA, { transactionId: ida, index: 3 });
    const bD = blk('d4'.repeat(32), 6200, 6205, [{ transactionId: idE, mergeIndex: 1, tx: enter, prev0: fa }, { transactionId: txIdOf(k, after), mergeIndex: 2, tx: after, prev0: enter }, { transactionId: txIdOf(k, direct), mergeIndex: 3, tx: direct, prev0: fa }]);
    const c6e = await capped([bA, bB, bC, bD], 6, 4).catch(e => ({ err: e }));
    ok(seenOut && !!need && cOf(c6e, 'reentered') === 1 && cOf(c6e, 'direct') === 0 && c6e.world && c6e.world.ev.every(e => e.o.t !== 'x'),
      'THE FIX (re-entry): under reader rules 6 the page sees its evicted coin is not in the set and says so; a re-entry (an empty lane transaction spending it, never handed to the app) makes a coin the next order spends lane-intrinsically (c = 1), while an order spending an evicted coin directly counts for nobody (c = 0)');
    const ev = (rrMod.capEvictions || (() => null));
    const ents = [['bb:0', { b: '7' }], ['aa:1', { b: '7' }], ['cc:0', { b: '5' }], ['dd:0', { b: '9' }], ['ee:0', { b: '8' }]];
    const one = ev(ents, 4, 3), two = ev([...ents].reverse(), 4, 3);
    ok(JSON.stringify(one) === '["cc:0","aa:1"]' && JSON.stringify(two) === JSON.stringify(one) && JSON.stringify(ev(ents, 5, 3)) === '[]' && rrMod.COIN_CAP === 50000 && rrMod.READER_RULE_SETS[5] && !rrMod.READER_RULE_SETS[5].cap,
      'the evictions depend on the coins only (blue score, then outpoint), not on the order the set holds them in (a reorganisation changes that); none at or under the cap; the cap is 50,000; version 5 stays selectable, uncapped');
  }
  ok(names.canvas.readerRules === 3, 'the canvas record pins reader rules 3 (its rules read t, a and o only, never c or p, and a is the same under 2 and 3, so its state is the same)');
}

// ---- the hashing against real blocks: every transaction's full hash and every block's merkle root, as a testnet-10 node gave them (recorded)
{
  const fs = await import('node:fs');
  const { txHash, merkleRoot, merklePath, merkleRootFromPath } = await import('../src/chain/txproof.js');
  const real = JSON.parse(fs.readFileSync(new URL('./fixtures/real-blocks.json', import.meta.url), 'utf8'));
  let txs = 0, txOk = 0, rootOk = 0, pathOk = 0;
  for (const b of real.blocks) {
    const hs = b.transactions.map(t => txHash(t));
    b.transactions.forEach((t, i) => { txs++; if (hs[i] === t.verboseData.hash) txOk++; });
    if (merkleRoot(hs) === b.header.hashMerkleRoot) rootOk++;
    if (hs.every((h, i) => merkleRootFromPath(h, i, merklePath(hs, i)) === b.header.hashMerkleRoot)) pathOk++;
  }
  const versions = new Set(real.blocks.flatMap(b => b.transactions.map(t => t.version)));
  ok(txs > 40 && txOk === txs && rootOk === real.blocks.length && pathOk === real.blocks.length && versions.size === 2,
    'real blocks: ' + txOk + ' of ' + txs + ' full hashes (versions ' + [...versions].join(', ') + ') and ' + rootOk + ' of ' + real.blocks.length + ' merkle roots come out as the node\'s');
  // the ids, as the previous-transaction check computes them (txIdOf): every real transaction, of both versions, coinbases included, hashes to the
  // id the node gave it; and read as a previous transaction it gives the coin at each index, while a changed value or script no longer hashes to it
  const { coinFromPrev } = await import('../src/chain/lanefeed.js');
  let idOk = 0, coinOk = 0, outs = 0, tamperOk = 0;
  const byVersion = {};
  for (const b of real.blocks) for (const t of b.transactions) {
    const id = t.verboseData.transactionId;
    if (txIdOf(k, t) === id) { idOk++; byVersion[t.version] = (byVersion[t.version] || 0) + 1; }
    t.outputs.forEach((o, i) => { outs++; const c = coinFromPrev(k, t, { transactionId: id, index: i }); if (c.spk === o.scriptPublicKey.toLowerCase() && c.amount === String(o.value)) coinOk++; });
    const bumped = { ...t, outputs: t.outputs.map((o, i) => (i ? o : { ...o, value: String(BigInt(o.value) + 1n) })) };
    try { coinFromPrev(k, bumped, { transactionId: id, index: 0 }); } catch (e) { if (/does not hash/.test(e.message)) tamperOk++; }
  }
  ok(idOk === txs && coinOk === outs && tamperOk === txs && Object.keys(byVersion).length === 2,
    'real blocks: ' + idOk + ' of ' + txs + ' ids recomputed (' + Object.entries(byVersion).map(([v, n]) => n + ' of version ' + v).join(', ') + '), ' + coinOk + ' of ' + outs + ' coins read from them, and every changed amount refused');
}

// ---- an app's order pays nobody: the one output is the change back to the wallet, so what leaves it is the fee (src/browser/grant.js counts it)
{
  const { createSender, FEE_MAX } = await import('../src/chain/sender.js');
  const KEY = '22'.repeat(32), me = new k.PrivateKey(KEY).toKeypair().toAddress(NET).toString(), spk = k.payToAddressScript(me);
  const IN = 300_000_000n, submitted = [];
  const rpc = { getFeeEstimate: async () => ({ estimate: { normalBuckets: [{ feerate: 1 }] } }),
    getUtxosByAddresses: async () => ({ entries: [{ address: me, outpoint: { transactionId: '33'.repeat(32), index: 0 }, amount: IN, scriptPublicKey: spk, blockDaaScore: 1n }] }),
    submitTransaction: async ({ transaction }) => { submitted.push(transaction); return { transactionId: String(transaction.id) }; } };
  const s = createSender({ kaspa: k, rpc, privateKeyHex: KEY, network: NET, lane: SUB });
  await s.refreshFeerate(); await s.refreshUtxos();
  const r = await s.sendOrder({ t: 'paint', x: 1, y: 2, c: 3 });
  const tx = submitted[0], outs = tx.outputs, out = outs[0];
  const toMe = outs.length === 1 && String(out.scriptPublicKey.script) === String(spk.script);
  ok(toMe && IN - BigInt(out.value) === r.fee && r.fee > 0n && r.fee <= FEE_MAX && tx.subnetworkId === SUB,
    'a signed order has one output, the change to the wallet itself: it costs only its fee (' + Number(r.fee) / 1e8 + ' KAS, at most ' + Number(FEE_MAX) / 1e8 + '), in the app\'s lane');
}

// ---- THE FEE RATE (2 Dec 2026): with ~10,000 transactions waiting on testnet the "normal" rate took ~60 s to be mined, so a paint sat "sent" for a
// minute. The rate is now read for a 3 s target off the node's buckets (log-log), refreshed before a send once 30 s old, and still clamped.
{
  const { feerateFor, createSender, FEERATE_MAX, FEERATE_MIN, FEE_MAX } = await import('../src/chain/sender.js');
  const est = { priorityBucket: { feerate: 3279, estimatedSeconds: 0.1 }, normalBuckets: [{ feerate: 388.3, estimatedSeconds: 60 }, { feerate: 141.4, estimatedSeconds: 1244.1 }], lowBuckets: [{ feerate: 115.5, estimatedSeconds: 2283.4 }] };
  const at3 = feerateFor(est, 3), at60 = feerateFor(est, 60), fast = feerateFor(est, 0.05), slow = feerateFor(est, 99999), mid = feerateFor(est, 600);
  const old = feerateFor({ normalBuckets: [{ feerate: 250 }] }), none = feerateFor({}), bad = feerateFor(null);
  ok(at3 > 1000 && at3 < 1100 && Math.abs(at60 - 388.3) < 1e-6 && fast === 3279 && slow === 115.5 && mid < 388.3 && mid > 141.4 && old === 250 && none === null && bad === null,
    'the fee rate for a 3 s target is read off the node buckets: ' + at3.toFixed(0) + ' a gram today (normal, 60 s: 388; priority, 0.1 s: 3279); buckets without times fall back to the first normal one');
  const KEY = '24'.repeat(32), me = new k.PrivateKey(KEY).toKeypair().toAddress(NET).toString(), spk = k.payToAddressScript(me);
  let asked = 0, rate = 3279;
  const rpc = { getFeeEstimate: async () => { asked++; return { estimate: { priorityBucket: { feerate: rate, estimatedSeconds: 0.1 }, normalBuckets: [{ feerate: rate / 8, estimatedSeconds: 60 }] } }; },
    getUtxosByAddresses: async () => ({ entries: [{ address: me, outpoint: { transactionId: '35'.repeat(32), index: 0 }, amount: 300_000_000n, scriptPublicKey: spk, blockDaaScore: 1n }] }),
    submitTransaction: async ({ transaction }) => ({ transactionId: String(transaction.id) }) };
  const s = createSender({ kaspa: k, rpc, privateKeyHex: KEY, network: NET, lane: SUB });
  await s.refreshUtxos();
  const r1 = await s.sendOrder({ t: 'paint', x: 1, y: 1, c: 2 });          // never asked before: asked now
  const r2 = await s.sendOrder({ t: 'paint', x: 1, y: 2, c: 2 });          // asked a moment ago: not again
  rate = 1e9;                                                                // a node asking a huge rate is clamped
  await s.refreshFeerate();
  const r3 = await s.sendOrder({ t: 'paint', x: 1, y: 3, c: 2 });
  ok(asked === 2 && r1.fee > 1_000_000n && r1.fee === r2.fee && r3.fee <= FEE_MAX && r3.fee > r1.fee && r3.capped === true && FEERATE_MAX === 1_000_000n && FEERATE_MIN === 100n,
    'a sender asks the fee rate before its first order and again once it is 30 s old (asked ' + asked + ' times for 3 orders); a paint pays ' + Number(r1.fee) / 1e8 + ' KAS at the 3 s rate of today, and a node asking a huge rate gets ' + Number(r3.fee) / 1e8 + ' KAS at most (FEE_MAX, capped)');
}

// ---- STUCK PAINTS (4 Dec 2026, the second time). Testnet filled up again: the node's estimate was priority 20,229 a gram (0.1 s), normal 2,396
// (60 s) and 771 (30 min), and the sender's fixed cap of 2,000 a gram (raised from 1,000 on 2 Dec, the first time) left the owner's paints
// "sent, waiting for the chain" for minutes, behind everyone paying more, with nothing raising them. Raising the cap again would only move the
// line. Now: (1) an order pays the rate for its target, limited only by what ONE transaction may cost (FEE_MAX), never by a rate a node cannot
// see change; (2) an order still in the node's waiting room after BUMP_AFTER_MS is sent again with a higher fee (replace-by-fee), the orders
// chained behind it rebuilt on its new change; (3) at the limit it says so (capped) instead of waiting silently.
{
  const { createSender, feerateFor, FEE_MAX, BUMP_AFTER_MS } = await import('../src/chain/sender.js');
  const TODAY = { priorityBucket: { feerate: 20229.2, estimatedSeconds: 0.1 }, normalBuckets: [{ feerate: 2395.84, estimatedSeconds: 60 }, { feerate: 771.05, estimatedSeconds: 1800 }], lowBuckets: [{ feerate: 611.98, estimatedSeconds: 3600 }] };
  // a node with a waiting room: what is submitted waits there until the test "mines" it into the confirmed coins
  function nodeOf(KEY, coinTx, amount = 100_000_000_000n) {
    const me = new k.PrivateKey(KEY).toKeypair().toAddress(NET).toString(), spk = k.payToAddressScript(me);
    const n = { me, est: TODAY, pool: new Map(), confirmed: [{ address: me, outpoint: { transactionId: coinTx, index: 0 }, amount, scriptPublicKey: spk, blockDaaScore: 1n }], subs: [], repl: [] };
    const spends = tx => tx.inputs.map(i => String(i.previousOutpoint.transactionId) + ':' + i.previousOutpoint.index);
    const drop = id => { n.pool.delete(id); for (const [cid, c] of [...n.pool]) if (spends(c).some(s => s.startsWith(id + ':'))) drop(cid); };   // and what spends it
    n.rpc = {
      getFeeEstimate: async () => ({ estimate: n.est }),
      getUtxosByAddresses: async () => ({ entries: n.confirmed.slice() }),
      submitTransaction: async ({ transaction }) => { const id = String(transaction.id); n.subs.push(transaction); n.pool.set(id, transaction); return { transactionId: id }; },
      submitTransactionReplacement: async ({ transaction }) => {
        const id = String(transaction.id), mine = spends(transaction), old = [...n.pool].find(([, t]) => spends(t).some(s => mine.includes(s)));
        if (!old) throw new Error('nothing to replace');
        const feeOf = t => BigInt(amountIn(t)) - t.outputs.reduce((a, o) => a + BigInt(o.value), 0n);
        if (feeOf(transaction) <= feeOf(old[1])) throw new Error('replacement must pay more');
        drop(old[0]); n.repl.push(transaction); n.pool.set(id, transaction); return { transactionId: id, replacedTransaction: old[1] };
      },
      getMempoolEntry: async ({ transactionId }) => { const t = n.pool.get(String(transactionId)); if (!t) throw new Error('transaction not found'); return { mempoolEntry: { transaction: t } }; },
    };
    // amounts in: the confirmed coin, or the change (last output) of a transaction in the pool or mined
    const known = new Map();
    const amountIn = t => t.inputs.reduce((a, i) => { const o = i.previousOutpoint, c = n.confirmed.find(e => e.outpoint.transactionId === String(o.transactionId) && e.outpoint.index === o.index);
      return a + (c ? c.amount : BigInt((n.pool.get(String(o.transactionId)) || known.get(String(o.transactionId))).outputs[o.index].value)); }, 0n);
    n.fee = t => amountIn(t) - t.outputs.reduce((a, o) => a + BigInt(o.value), 0n);
    n.mine = id => { const t = n.pool.get(id); known.set(id, t); n.pool.delete(id); const ins = spends(t);   // into a block: its coins spent, its change confirmed
      n.confirmed = n.confirmed.filter(e => !ins.includes(e.outpoint.transactionId + ':' + e.outpoint.index));
      const o = t.outputs.length - 1; n.confirmed.push({ address: me, outpoint: { transactionId: id, index: o }, amount: BigInt(t.outputs[o].value), scriptPublicKey: spk, blockDaaScore: 2n }); };
    n.evict = id => drop(id);
    return n;
  }
  const gramsOf = t => k.calculateTransactionMass(NET, t, 1);
  // (1) the market rate, within the one-transaction limit
  {
    const n = nodeOf('41'.repeat(32), '51'.repeat(32));
    const s = createSender({ kaspa: k, rpc: n.rpc, privateKeyHex: '41'.repeat(32), network: NET, lane: SUB });
    await s.refreshUtxos();
    const r = await s.sendOrder({ t: 'paint', x: 1, y: 1, c: 1 }), t = n.subs[0], want = feerateFor(TODAY, 3), paid = Number(n.fee(t) - 20000n) / Number(gramsOf(t));
    ok(r.fee <= FEE_MAX && (paid >= want * 0.99 || r.fee >= FEE_MAX - 1000n),
      'STUCK PAINTS: on the congested testnet of 4 Dec a paint pays ' + paid.toFixed(0) + ' a gram, the 3 s rate (' + want.toFixed(0) + '), not a fixed cap of 2,000: ' + Number(r.fee) / 1e8 + ' KAS, within the ' + Number(FEE_MAX) / 1e8 + ' one transaction may cost');
    s.stop && s.stop();
  }
  // (2) still waiting after BUMP_AFTER_MS: replaced with a higher fee, and the order chained behind it rebuilt on the new change
  {
    let clock = 1_000_000;
    const n = nodeOf('42'.repeat(32), '52'.repeat(32)), seen = [];
    n.est = { normalBuckets: [{ feerate: 150, estimatedSeconds: 60 }] };           // the rate when sent: cheap
    const s = createSender({ kaspa: k, rpc: n.rpc, privateKeyHex: '42'.repeat(32), network: NET, lane: SUB, now: () => clock, onReplaced: x => seen.push(x) });
    await s.refreshUtxos();
    const a = await s.sendOrder({ t: 'paint', x: 2, y: 1, c: 1 }), b = await s.sendOrder({ t: 'paint', x: 2, y: 2, c: 1 });
    n.est = TODAY;                                                                  // then the network fills up
    clock += BUMP_AFTER_MS / 2; await s.checkPending();
    const early = n.repl.length;
    clock += BUMP_AFTER_MS; await s.checkPending();
    const pool = [...n.pool.values()], head = n.repl[0], tail = pool.find(t => t !== head);
    const chained = !!(head && tail && String(tail.inputs[0].previousOutpoint.transactionId) === String(head.id));
    const payloads = pool.map(t => t.payload).sort().join() === [n.subs[0].payload, n.subs[1].payload].sort().join();
    ok(early === 0 && n.repl.length === 1 && pool.length === 2 && chained && payloads && n.fee(head) > a.fee && n.fee(head) <= FEE_MAX && n.fee(tail) <= FEE_MAX
      && seen.length === 2 && seen[0].oldTxId === a.txId && seen[1].oldTxId === b.txId && seen[0].newFee === n.fee(head),
      'a paint still waiting ' + BUMP_AFTER_MS / 1000 + ' s after it was sent is replaced with a higher fee (' + Number(a.fee) / 1e8 + ' -> ' + Number(n.fee(head)) / 1e8 + ' KAS) and the one chained behind it is rebuilt on the new change; the same two orders, nothing twice, each reported (onReplaced)');
    // once mined, nothing more happens
    n.mine(String(head.id)); n.mine(String(tail.id));
    clock += 5 * BUMP_AFTER_MS; await s.checkPending();
    ok(n.repl.length === 1 && s.pending.length === 0, 'once mined, a paint is no longer watched: no more replacements');
    // the next order spends the newest change
    const c = await s.sendOrder({ t: 'paint', x: 2, y: 3, c: 1 }), ct = n.pool.get(String(c.txId));
    ok(ct && String(ct.inputs[0].previousOutpoint.transactionId) === String(tail.id), '...and the next paint spends the rebuilt chain\'s change');
    s.stop && s.stop();
  }
  // (3) at the one-transaction limit: not raised again, and the sender says so
  {
    let clock = 0;
    const n = nodeOf('43'.repeat(32), '53'.repeat(32));
    n.est = { priorityBucket: { feerate: 1e7, estimatedSeconds: 0.1 }, normalBuckets: [{ feerate: 1e6, estimatedSeconds: 60 }] };   // beyond any limit
    const s = createSender({ kaspa: k, rpc: n.rpc, privateKeyHex: '43'.repeat(32), network: NET, lane: SUB, now: () => clock });
    await s.refreshUtxos();
    const a = await s.sendOrder({ t: 'paint', x: 3, y: 1, c: 1 });
    clock += 3 * BUMP_AFTER_MS; await s.checkPending();
    ok(a.fee <= FEE_MAX && a.fee >= FEE_MAX - 1000n && a.capped === true && n.repl.length === 0 && s.status.capped === true,
      'when the going rate is beyond what one transaction may cost, a paint pays the limit (' + Number(a.fee) / 1e8 + ' KAS), is not raised past it, and the sender reports it (capped), so the page can say why it waits');
    s.stop && s.stop();
  }
  // (4) dropped from the waiting room (evicted, or a node restarted): sent again
  {
    let clock = 0;
    const n = nodeOf('44'.repeat(32), '54'.repeat(32));
    const s = createSender({ kaspa: k, rpc: n.rpc, privateKeyHex: '44'.repeat(32), network: NET, lane: SUB, now: () => clock });
    await s.refreshUtxos();
    const a = await s.sendOrder({ t: 'paint', x: 4, y: 1, c: 1 });
    n.evict(String(a.txId));
    clock += BUMP_AFTER_MS + 1; await s.checkPending();
    const again = [...n.pool.values()];
    ok(again.length === 1 && again[0].payload === n.subs[0].payload && String(again[0].inputs[0].previousOutpoint.transactionId) === '54'.repeat(32),
      'a paint the node dropped (in no block, no longer waiting, its coin unspent) is sent again from the same coin');
    s.stop && s.stop();
  }
  // (5) an outside signer is never asked again behind the person's back: its orders are not replaced, only reported
  {
    let clock = 0;
    const n = nodeOf('45'.repeat(32), '55'.repeat(32)), priv = new k.PrivateKey('45'.repeat(32));
    let asked = 0;
    const sign = async tx => { asked++; return k.signTransaction(tx, [priv], true); };
    const s = createSender({ kaspa: k, rpc: n.rpc, network: NET, lane: SUB, address: n.me, sign, now: () => clock });
    await s.refreshUtxos();
    await s.sendOrder({ t: 'paint', x: 5, y: 1, c: 1 });
    n.est = TODAY; clock += 3 * BUMP_AFTER_MS; await s.checkPending();
    ok(asked === 1 && n.repl.length === 0 && s.status.waiting === 1, 'an order signed outside the page (signer window, wallet extension) is never re-signed to raise its fee: it is reported as waiting instead');
    s.stop && s.stop();
  }
}

// ---- THE ATTACK of the sixth review: an order older than the published-block check (a day) rested on the mining header's own work. A source re-signs
// a victim's old order, names its own coin, and mines ONE private header (at a quarter of the reference difficulty in real life) carrying the copy.
// Nothing tied that header to the chain. Now the mining block must be in the past of the chain block that accepted the order: a path of verified
// headers through parents, from the lane block the source named down to it (lanefeed.js parentPathProblem), sent by the source or asked of a node.
{
  const { fetchParentPath, parentPathProblem, MAX_LINK_HOPS } = await import('../src/chain/lanefeed.js');
  const rs = resign(tx, attacker), privateM = mine([rs]);                 // the attacker's private header carrying the re-signed copy
  const atk = { transactionId: TXID, mergeIndex: 1, tx: rs, entry0: attacker.entry, mined: proofOf(privateM, 0) };
  const bare = await viaFeed([{ ...atk, noLinks: true }]);
  ok(!bare.senders && !bare.lie && /no parent path/.test(bare.why || ''),
    'THE ATTACK: a re-signed old order in a private mining header, sent with no parent path (and no node keeps the blocks to give one), is not believed from the feed');
  const canvas = await viaFeed([{ ...atk, noLinks: true }], anyTarget, { workSenders: true });
  ok(canvas.senders && canvas.senders[0] === attacker.addr && canvas.proofs[0] === 'mined',
    '...an app whose record accepts senders proven by work alone (lane.senders "work"; the canvas record no longer says so, twentieth review) still takes it, marked p: "mined" (the old behaviour, now labelled)');
  // the real accepting chain block names the real mining block, not the private one: the path cannot be made from it
  const realAcc = acceptOver([minedBlock.hash]);
  const wrong = await viaFeed([{ ...atk, mined: { ...atk.mined, links: linkOf(realAcc) } }]);
  ok(wrong.lie && /not proven in the past/.test(wrong.why), '...and a path from a real chain block that does not lead to the private block is a lie');
  // to pass, the attacker must forge the accepting block too: one more header within the reference, with the lane block's own DAA and blue scores
  const forgedAcc = acceptOver([privateM.hash]);
  const forged = await viaFeed([{ ...atk, mined: { ...atk.mined, links: linkOf(forgedAcc) } }]);
  ok(forged.senders && forged.senders[0] === attacker.addr && forged.proofs[0] === 'linked',
    'the attack\'s price: with a forged accepting header (a second header within the reference, its hash the lane block\'s) the old order passes; one such header per lane block it re-signs');
  const offScores = acceptOver([privateM.hash], { daa: 7777n });
  const body = JSON.stringify({ blocks: [{ hash: forgedAcc.hash, blueScore: '5000', daaScore: '5005', parentTimestamp: '1', parentSeqCommit: 'dd'.repeat(32), txs: [{ ...atk, mined: { ...atk.mined, links: linkOf(offScores) } }] }] });
  const feed = createLaneFeedRpc({ kaspa: k, url: 'http://feed', subnetworkId: SUB, network: NET, targetOk: anyTarget, fetchImpl: async () => ({ ok: true, text: async () => body }) });
  let why = null; try { await feed.getVirtualChainFromBlockV2({ startHash: 'ee'.repeat(32) }); } catch (e) { why = e; }
  ok(why && why.lie && /does not start at the chain block|DAA or blue score/.test(why.message), 'a path whose first header is not the lane block the feed named is a lie');
  const hardM = mine([rs], 0x2000ffff), easyAcc = acceptOver([hardM.hash]);   // the mining header harder (target about 2^248), the accepting one the easiest
  const judge = t => (t === 0n ? true : t <= 2n ** 249n);
  const hardOnly = await viaFeed([{ ...atk, mined: { ...proofOf(hardM, 0), links: linkOf(easyAcc) } }], judge);
  ok(hardOnly.lie && /on the parent path has a target far easier/.test(hardOnly.why), 'a header on the path far easier than the chain is refused, though the mining header itself passes');
  // honest, with no path sent: the page asks a node for it while the node keeps the blocks
  const acc = acceptOver([minedBlock.hash]);
  const node = { getBlock: async ({ hash }) => { if (hash === acc.hash) return { block: { header: acc.header, verboseData: { mergeSetBluesHashes: [minedBlock.hash] } } }; throw new Error('cannot find header ' + hash); } };
  const asked = await (async () => {
    const b2 = JSON.stringify({ blocks: [{ hash: acc.hash, blueScore: '5000', daaScore: '5005', parentTimestamp: '1', parentSeqCommit: 'dd'.repeat(32), txs: [entry(tx)] }] });
    const f2 = createLaneFeedRpc({ kaspa: k, url: 'http://feed', subnetworkId: SUB, network: NET, targetOk: anyTarget, linkOf: (a, m) => fetchParentPath(node, a, m), fetchImpl: async () => ({ ok: true, text: async () => b2 }) });
    const r = await f2.getVirtualChainFromBlockV2({ startHash: 'ee'.repeat(32) });
    return { proof: r.chainBlockAcceptedTransactions[0].acceptedTransactions[0].senderProof, stats: f2.stats };
  })();
  ok(asked.proof === 'linked' && asked.stats.linkedByNode === 1, 'an honest feed that sends no path, for an order whose blocks a node still keeps: the node gives the path, and the sender is "linked"');
  // a path of several hops, found breadth first through the mergeset
  const mid1 = mine([], 0x207fffff, { parents: [minedBlock.hash], daa: 5003n }), mid2 = mine([], 0x207fffff, { parents: [ZERO, mid1.hash], daa: 5004n });
  const top = acceptOver([mid2.hash, ZERO]);
  const all = new Map([[top.hash, top], [mid1.hash, mid1], [mid2.hash, mid2]]);
  const node3 = { getBlock: async ({ hash }) => { const b = all.get(hash); if (!b) throw new Error('cannot find header'); return { block: { header: b.header, verboseData: hash === top.hash ? { mergeSetBluesHashes: [mid1.hash, mid2.hash, minedBlock.hash] } : {} } }; } };
  const path3 = await fetchParentPath(node3, top.hash, minedBlock.hash);
  ok(path3 && path3.map(l => l.hash).join() === [top.hash, mid2.hash, mid1.hash].join() && path3.every(l => l.header),
    'fetchParentPath walks parents breadth first, inside the accepting block\'s mergeset (here three hops down to the mining block)');
  const path3b = await fetchParentPath(node3, top.hash, mid1.hash);
  ok(path3b && parentPathProblem(k, { accepting: { hash: top.hash, daaScore: '5005', blueScore: '5000' }, minedHash: mid1.hash, links: path3b, targetOk: anyTarget }) === null, '...and the path it finds checks');
  ok(await fetchParentPath(node3, top.hash, 'ab'.repeat(32)) === null && MAX_LINK_HOPS >= 4, 'no path to a block outside the accepting block\'s past');
  // a node: the mining block must be in the past of the node's own chain block that accepted the order
  const nodeOff = await viaNode(tx, { acc: acceptOver([ZERO]) });
  ok(nodeOff.senders.length === 0 && nodeOff.lies.length === 1 && /not proven in the past|no path of parents/.test(nodeOff.lies[0]),
    'a node whose mining block is not in the past of the chain block that accepted the order is not believed, and the order counts for nobody');
}

// ---- proof levels: each event says how its sender was proven (README "proof levels"), so an app that grants rights can refuse the weaker ones
{
  const lv = await viaFeed([entry(tx)]);
  ok(lv.proofs && lv.proofs[0] === 'linked', 'a named coin whose signatures were mined in a block in the accepting block\'s past: p "linked"');
  const prevT = { version: 1, lockTime: '0', subnetworkId: '00'.repeat(20), gas: '0', payload: '', outputs: [{ value: '500000', scriptPublicKey: victim.spk }],
    inputs: [{ previousOutpoint: { transactionId: '77'.repeat(32), index: 0 }, signatureScript: '', sequence: '0', computeBudget: 11 }] };
  const o1 = orderTx({ t: 'paint', x: 3, y: 3, c: 3 }, victim, { transactionId: txIdOf(k, prevT), index: 0 }), id1 = txIdOf(k, o1);
  const o2 = orderTx({ t: 'paint', x: 4, y: 4, c: 4 }, { ...victim, entry: { amount: '10000000', scriptPublicKey: victim.spk } }, { transactionId: id1, index: 0 });   // o1's change
  const chain = await viaFeed([{ transactionId: id1, mergeIndex: 1, tx: o1, prev0: prevT }, { transactionId: txIdOf(k, o2), mergeIndex: 2, tx: o2 }]);
  ok(chain.proofs && chain.proofs.join() === 'prev,chained', 'a coin proven by the transaction that made it: "prev"; a coin an earlier lane transaction made: "chained"');
  const nd = await viaNode(tx);
  ok(nd.proofs.join() === 'node' && nd.lies.length === 0, 'an order read from a node: "node"');
  const { markUnproven } = await import('../src/browser/host.js');
  const ev = [{ t: 5, a: 'x', o: {}, p: 'prev' }, { t: 9, a: 'y', o: {}, p: 'chained' }, { t: 200, a: 'z', o: {}, p: 'linked' }];
  const m = markUnproven(ev, [{ firstTick: 1 }, { firstTick: 100 }], ['gone', 'proven']);
  ok(m.map(e => e.p).join() === 'unproven,unproven,linked' && markUnproven(ev, [{ firstTick: 1 }], ['proven']) === ev,
    'orders in a stretch no node could prove are marked "unproven", whatever their sender\'s proof (such a stretch could be made up whole)');
}

// ---- A MEMO OF CHECKED SIGNATURES (eleventh review): a reload need not verify again a signature it verified before, and the memo never changes an
// answer: another coin, another byte, or another signature misses it and is verified afresh
{
  const { checkInput, setSigMemo } = await import('../src/chain/sigcheck.js');
  const { openSigMemo } = await import('../src/browser/sigmemo.js');
  const hx = b => Buffer.from(b).toString('hex');
  const sk = schnorr.utils.randomPrivateKey(), sk2 = schnorr.utils.randomPrivateKey();
  const scriptOf = k => '20' + hx(schnorr.getPublicKey(k)) + 'ac';
  const make = (n, k = sk) => {
    const tx = { version: 1, lockTime: '0', gas: '0', subnetworkId: '1b2a3c4d00000000000000000000000000000000', payload: hx(new TextEncoder().encode('PMMO1{"t":"paint","x":' + n + '}')),
      inputs: [{ previousOutpoint: { transactionId: hx(sha256(Uint8Array.of(n & 255, n >> 8))), index: 0 }, signatureScript: '', sequence: '0', sigOpCount: 1, verboseData: { utxoEntry: { amount: '100000000', scriptPublicKey: '0000' + scriptOf(k) } } }],
      outputs: [{ value: '99990000', scriptPublicKey: '0000' + scriptOf(k) }] };
    tx.inputs[0].signatureScript = '41' + hx(schnorr.sign(sighashOf(tx, 0, 1), k)) + '01';
    return tx;
  };
  const txs = Array.from({ length: 300 }, (_, n) => make(n));
  const memo = await openSigMemo({ idb: null });                   // no IndexedDB in Node: the same memo, for this run only
  setSigMemo(memo);
  try {
    const t0 = process.hrtime.bigint(); const first = txs.map(t => checkInput(t, 0)); const t1 = process.hrtime.bigint(); const again = txs.map(t => checkInput(t, 0)); const t2 = process.hrtime.bigint();
    const ms1 = Number(t1 - t0) / 1e6 / txs.length, ms2 = Number(t2 - t1) / 1e6 / txs.length;
    ok(first.every(r => r === 'ok') && again.every(r => r === 'ok') && memo.size === txs.length && ms2 * 5 < ms1,
      'a second replay of ' + txs.length + ' orders reuses the checked signatures: ' + ms1.toFixed(2) + ' ms an order, then ' + ms2.toFixed(3) + ' ms');
    // the memo never changes an answer: the same signature claimed for another coin (another key, or another amount), or over another payload
    const otherCoin = JSON.parse(JSON.stringify(txs[0])); otherCoin.inputs[0].verboseData.utxoEntry.scriptPublicKey = '0000' + scriptOf(sk2);
    const otherAmount = JSON.parse(JSON.stringify(txs[1])); otherAmount.inputs[0].verboseData.utxoEntry.amount = '100000001';
    const otherPayload = JSON.parse(JSON.stringify(txs[2])); otherPayload.payload = otherPayload.payload.replace(/..$/, '20');
    const resigned = make(3, sk2); resigned.inputs[0].verboseData.utxoEntry.scriptPublicKey = txs[3].inputs[0].verboseData.utxoEntry.scriptPublicKey;
    ok([otherCoin, otherAmount, otherPayload, resigned].every(t => checkInput(t, 0) === 'bad'),
      '...but the same signature for another coin, another amount, another payload, or a re-signed copy misses the memo and fails, as without it');
  } finally { setSigMemo(null); }
}

console.log(fails ? fails + ' FAILED' : 'all sender checks passed');
process.exit(fails ? 1 : 0);
