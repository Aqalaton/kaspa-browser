// Binding a transaction's SIGNATURES to proof of work (white paper section 6).
//
// Kaspa's transaction id leaves out signature scripts (so signatures cannot be altered to change ids), and the lane tip covers ids only. So a feed
// or node could swap an order's signature and the coin it names. What does cover signatures is the transaction's full HASH (rusty-kaspa
// consensus/core/src/hashing/tx.rs `hash`: everything, signature scripts and the storage mass included), and every block header commits to the
// full hashes of the transactions it mined, as a merkle tree (consensus/core/src/merkle.rs calc_hash_merkle_root; crypto/merkle calc_merkle_root).
// So: the block that mined a transaction (its header, which must hash to the block and meet a real target) and the merkle path from the
// transaction's full hash to that header's hashMerkleRoot prove that exactly these signatures were mined.
//
// What it does not prove: that this copy was the one ACCEPTED. A merged block's transactions that fail validation are left out, not the block
// (consensus/src/pipeline/virtual_processor/utxo_validation.rs), so a miner who mines a real block with a re-signed copy could still mislead. A feed
// or node that does not mine cannot.
import { blake2b } from '@noble/hashes/blake2b';

const enc = new TextEncoder();
const KEY_TX = enc.encode('TransactionHash'), KEY_MERKLE = enc.encode('MerkleBranchHash');
const ZERO = new Uint8Array(32);
const unhex = h => { const s = String(h || ''); const b = new Uint8Array(s.length >> 1); for (let i = 0; i < b.length; i++) b[i] = parseInt(s.substr(i * 2, 2), 16); return b; };
const tohex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const big = v => BigInt(v === undefined || v === null || v === '' ? 0 : v);

function writer() {
  const parts = []; let len = 0;
  const w = {
    bytes(b) { parts.push(b); len += b.length; return w; },
    u8(v) { return w.bytes(Uint8Array.of(Number(v) & 255)); },
    u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, Number(v), true); return w.bytes(b); },
    u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(v), true); return w.bytes(b); },
    u64(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, big(v), true); return w.bytes(b); },
    varBytes(b) { return w.u64(b.length).bytes(b); },
    all() { const a = new Uint8Array(len); let o = 0; for (const p of parts) { a.set(p, o); o += p.length; } return a; },
  };
  return w;
}
const spkOf = s => (s && typeof s === 'object' ? { version: Number(s.version || 0), script: unhex(s.script || '') } : { version: parseInt(String(s || '').slice(0, 4) || '0', 16), script: unhex(String(s || '').slice(4)) });

/**
 * A transaction's full hash (hex), as Kaspa's block merkle tree uses it: as the node sends the transaction, with its `storageMass` (the mass the
 * miner committed to). Signature scripts are in it, unlike the id.
 */
export function txHash(t) {
  const version = Number(t.version || 0), w = writer();
  w.u16(version).u64(t.inputs.length);
  for (const i of t.inputs) {
    w.bytes(unhex(i.previousOutpoint.transactionId)).u32(i.previousOutpoint.index).varBytes(unhex(i.signatureScript || ''));
    if (version < 1) w.u8(i.sigOpCount || 0);
    w.u64(i.sequence || 0);
    if (version >= 1) w.u16(i.computeBudget || 0);
  }
  w.u64(t.outputs.length);
  for (const o of t.outputs) {
    const s = spkOf(o.scriptPublicKey);
    w.u64(o.value).u16(s.version).varBytes(s.script);
    if (version >= 1) { const c = o.covenant; w.u8(c ? 1 : 0); if (c) w.u16(c.authorizingInput).bytes(unhex(c.covenantId)); }
  }
  w.u64(t.lockTime || 0).bytes(unhex(t.subnetworkId)).u64(t.gas || 0).varBytes(unhex(t.payload || ''));
  const mass = big(t.storageMass ?? t.mass ?? 0);
  if (version >= 1 || mass > 0n) w.u64(mass);                   // version 1 always commits its mass; version 0 only when it is not zero
  return tohex(blake2b(w.all(), { dkLen: 32, key: KEY_TX }));
}

const branch = (l, r) => { const m = new Uint8Array(64); m.set(l); m.set(r, 32); return blake2b(m, { dkLen: 32, key: KEY_MERKLE }); };

/** The merkle root (hex) over a block's transaction hashes (hex), as Kaspa builds it: leaves padded to a power of two; a missing right is zero. */
export function merkleRoot(hashes) {
  if (!hashes.length) return tohex(ZERO);
  if (hashes.length === 1) return String(hashes[0]).toLowerCase();
  const pot = 1 << Math.ceil(Math.log2(hashes.length));
  let level = [...hashes.map(unhex), ...Array(pot - hashes.length).fill(null)];
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(level[i] === null ? null : branch(level[i], level[i + 1] === null ? ZERO : level[i + 1]));
    level = next;
  }
  return tohex(level[0]);
}

/** The merkle path (sibling hashes, hex, bottom up; '' for a missing right) of leaf `index` among `hashes`, for merkleRootFromPath. */
export function merklePath(hashes, index) {
  if (hashes.length < 2) return [];
  const pot = 1 << Math.ceil(Math.log2(hashes.length));
  let level = [...hashes.map(unhex), ...Array(pot - hashes.length).fill(null)], i = index;
  const path = [];
  while (level.length > 1) {
    const sib = level[i ^ 1];
    path.push(sib === null ? '' : tohex(sib));
    const next = [];
    for (let j = 0; j < level.length; j += 2) next.push(level[j] === null ? null : branch(level[j], level[j + 1] === null ? ZERO : level[j + 1]));
    level = next; i >>= 1;
  }
  return path;
}

/**
 * Were exactly this transaction's signatures mined? `mined` (from a feed): { block, header, index, path } (the block that mined it, its header as
 * a node gives it, the transaction's place in it and the merkle path); the transaction must carry its `storageMass`. The header must hash to
 * `block` and meet its own target (headers.js verifyHeader, passed in as `verify`), that target must not be far easier than the chain's
 * (`targetOk(target)`: false, or null while there is no reference yet, refuses), and the path from the transaction's full hash must reach the
 * header's hashMerkleRoot. Returns null if so, else why not.
 */
export function minedProblem({ t, mined, verify, targetOk }) {
  if (!mined || typeof mined !== 'object' || !mined.header || !/^[0-9a-f]{64}$/i.test(String(mined.block || ''))) return 'no proof of the block that mined it';
  const v = verify(mined.header, String(mined.block).toLowerCase());
  if (!v.ok) return 'the block said to have mined it failed: ' + v.why;
  const ok = targetOk(v.target);
  if (ok !== true) return ok === null ? 'no difficulty to judge the block that mined it against yet' : 'the block said to have mined it has a target far easier than the chain\'s';
  if (!Array.isArray(mined.path) || mined.path.some(x => !(x === '' || /^[0-9a-f]{64}$/i.test(String(x))))) return 'a malformed merkle path';
  const root = merkleRootFromPath(txHash(t), mined.index, mined.path);
  if (!root || root !== String(mined.header.hashMerkleRoot).toLowerCase()) return 'its signatures are not the ones that block mined';
  return null;
}

/** The root a leaf (hex) at `index` reaches through `path` (merklePath's shape). For one leaf the root is the leaf itself. */
export function merkleRootFromPath(leaf, index, path) {
  let h = unhex(leaf), i = Number(index);
  if (!Number.isInteger(i) || i < 0 || path.length > 32) return null;
  for (const sib of path) {
    const s = sib === '' ? null : unhex(sib);
    if (i & 1) { if (s === null) return null; h = branch(s, h); }              // a right child always has a left sibling
    else h = branch(h, s === null ? ZERO : s);
    i >>= 1;
  }
  return i === 0 ? tohex(h) : null;                                          // the index must fit the path's depth exactly
}
