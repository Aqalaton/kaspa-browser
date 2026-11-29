// Signature checks: the page verifies, itself, that each game order was signed by the player the node says sent it.
//
// The page learns who sent an order from its node (the coin the transaction's first input spends, and that coin's script). Kaspa itself refuses a
// transaction whose signatures do not match, so on the real chain nobody can send an order as somebody else; but a dishonest NODE could tell the page
// that an order was sent by somebody who never sent it. So for every game order the page checks the Schnorr signature of the first input against the
// public key in the script of the coin it spends, over Kaspa's own signature hash. A node can then no longer put words in a player's mouth: it would need
// that player's private key. (It can still hide orders or invent ones signed by its own keys: the witness, src/chain/witness.js, catches those.)
//
// Nothing about the world depends on this check: an honest node's transactions always pass it. A failure means the node lied, and the page treats it
// like any other disagreement (src/online.js distrust: start again through another node).
//
// The signature hash is Kaspa's (rusty-kaspa consensus/core/src/hashing/sighash.rs, calc_schnorr_signature_hash), for SIGHASH_ALL: BLAKE2b-256 keyed with
// "TransactionSigningHash" over the version, the hashes of all outpoints, sequences (and, before version 1, signature-operation counts), the input's own
// outpoint, the script and amount of the coin it spends, its sequence (and count), the hash of the outputs (from version 1 with a covenant flag each),
// lock time, subnetwork, gas and the payload's hash, and the hash type. Checked against signatures the Kaspa SDK makes and real testnet-10 transactions
// (tools/test-sigcheck.mjs).
import { blake2b } from '@noble/hashes/blake2b';
import { sha256 } from '@noble/hashes/sha256';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';

const KEY = new TextEncoder().encode('TransactionSigningHash');
// Kaspa's ECDSA signature hash: SHA-256, prefixed with the SHA-256 of 'TransactionSigningHashECDSA', over the Schnorr signature hash (rusty-kaspa
// consensus/core/src/hashing/sighash.rs calc_ecdsa_signature_hash; crypto/hashes TransactionSigningHashECDSA, checked against its test vectors)
const ECDSA_DOMAIN = sha256(new TextEncoder().encode('TransactionSigningHashECDSA'));
const ecdsaHash = h => { const m = new Uint8Array(64); m.set(ECDSA_DOMAIN); m.set(h, 32); return sha256(m); };
const SIGHASH_ALL = 1;
const ZERO = new Uint8Array(32);

const unhex = h => { const s = String(h || ''); const b = new Uint8Array(s.length >> 1); for (let i = 0; i < b.length; i++) b[i] = parseInt(s.substr(i * 2, 2), 16); return b; };
const big = v => BigInt(v === undefined || v === null ? 0 : v);

/** A tiny little-endian writer feeding a keyed BLAKE2b. */
function hasher() {
  const parts = [];
  let len = 0;
  const w = {
    bytes(b) { parts.push(b); len += b.length; return w; },
    u8(v) { return w.bytes(Uint8Array.of(Number(v) & 255)); },
    u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, Number(v), true); return w.bytes(b); },
    u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(v), true); return w.bytes(b); },
    u64(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, big(v), true); return w.bytes(b); },
    varBytes(b) { return w.u64(b.length).bytes(b); },
    done() { const all = new Uint8Array(len); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; } return blake2b(all, { dkLen: 32, key: KEY }); },
  };
  return w;
}

/** A script public key as the node sends it ("vvvv" + script hex) -> { version, script }. */
function spk(s) {
  if (s && typeof s === 'object') return { version: Number(s.version || 0), script: unhex(s.script || s.scriptPublicKey || '') };
  const h = String(s || '');
  return { version: parseInt(h.slice(0, 4) || '0', 16), script: unhex(h.slice(4)) };
}

/** Kaspa's Schnorr signature hash (SIGHASH_ALL) for input `i` of a transaction as the node sends it at the "Full" data level. */
export function sighashAll(tx, i) {
  const version = Number(tx.version || 0), inputs = tx.inputs || [], outputs = tx.outputs || [];
  const prev = hasher(); for (const x of inputs) prev.bytes(unhex(x.previousOutpoint.transactionId)).u32(x.previousOutpoint.index);
  const seqs = hasher(); for (const x of inputs) seqs.u64(x.sequence);
  const outs = hasher();
  for (const o of outputs) {
    const s = spk(o.scriptPublicKey);
    outs.u64(o.value).u16(s.version).varBytes(s.script);
    if (version >= 1) { const c = o.covenant; outs.u8(c ? 1 : 0); if (c) outs.u16(c.authorizingInput).bytes(unhex(c.covenantId)); }
  }
  const payload = unhex(tx.payload), native = /^0+$/.test(tx.subnetworkId || '0');
  const payloadHash = native && !payload.length ? ZERO : hasher().varBytes(payload).done();
  const input = inputs[i], entry = input.verboseData && input.verboseData.utxoEntry, s = spk(entry && entry.scriptPublicKey);
  const h = hasher().u16(version).bytes(prev.done()).bytes(seqs.done());
  if (version < 1) { const ops = hasher(); for (const x of inputs) ops.u8(x.sigOpCount || 0); h.bytes(ops.done()); }
  h.bytes(unhex(input.previousOutpoint.transactionId)).u32(input.previousOutpoint.index);
  h.u16(s.version).varBytes(s.script).u64(entry ? entry.amount : 0).u64(input.sequence);
  if (version < 1) h.u8(input.sigOpCount || 0);
  return h.bytes(outs.done()).u64(tx.lockTime).bytes(unhex(tx.subnetworkId)).u64(tx.gas).bytes(payloadHash).u8(SIGHASH_ALL).done();
}

/**
 * A transaction as a REST indexer gives it (`?inputs=true&outputs=true&resolve_previous_outpoints=full`) in the shape the node uses, so it can be
 * checked the same way. The indexer leaves out each input's sequence, the lock time and the gas: they are taken as 0, which is what the game's own
 * transactions (anchors included) always have; a transaction that differs then fails the check, and is not believed (the safe side).
 */
export function fromRest(j) {
  const spkOf = s => '0000' + String(s || '');
  return {
    version: Number(j.version || 0), lockTime: '0', gas: '0', subnetworkId: j.subnetwork_id || '0000000000000000000000000000000000000000', payload: j.payload || '',
    inputs: (j.inputs || []).slice().sort((a, b) => a.index - b.index).map(i => ({
      previousOutpoint: { transactionId: i.previous_outpoint_hash, index: Number(i.previous_outpoint_index) },
      signatureScript: i.signature_script || '', sequence: '0', sigOpCount: Number(i.sig_op_count || 0),
      verboseData: { utxoEntry: { amount: String((i.previous_outpoint_resolved && i.previous_outpoint_resolved.amount) ?? i.previous_outpoint_amount ?? 0), scriptPublicKey: spkOf(i.previous_outpoint_resolved && i.previous_outpoint_resolved.script_public_key), address: i.previous_outpoint_address || (i.previous_outpoint_resolved && i.previous_outpoint_resolved.script_public_key_address) } },
    })),
    outputs: (j.outputs || []).slice().sort((a, b) => a.index - b.index).map(o => ({ value: String(o.amount), scriptPublicKey: spkOf(o.script_public_key), address: o.script_public_key_address })),
  };
}

/**
 * Was input `i` signed by the key of the coin it spends? 'ok' or 'bad'; 'other' for what this does not check (not a plain pay-to-public-key coin, or
 * not a single SIGHASH_ALL signature: the game's own wallets always make those, so a sender that is not one cannot be a player's address).
 */
export function checkInput(tx, i = 0) {
  try {
    const input = tx.inputs && tx.inputs[i], entry = input && input.verboseData && input.verboseData.utxoEntry;
    if (!entry) return 'other';
    const s = spk(entry.scriptPublicKey), sig = String(input.signatureScript || '');
    if (sig.length !== 132 || !sig.startsWith('41') || !sig.endsWith('01')) return 'other';
    if (s.version !== 0) return 'other';
    // a plain Schnorr coin: <32-byte key> OpCheckSig
    if (s.script.length === 34 && s.script[0] === 0x20 && s.script[33] === 0xac) return schnorr.verify(unhex(sig.slice(2, 130)), sighashAll(tx, i), s.script.slice(1, 33)) ? 'ok' : 'bad';
    // a plain ECDSA coin: <33-byte key> OpCheckSigECDSA (a compact signature, low S, as Kaspa's node checks it)
    if (s.script.length === 35 && s.script[0] === 0x21 && s.script[34] === 0xab) return secp256k1.verify(unhex(sig.slice(2, 130)), ecdsaHash(sighashAll(tx, i)), s.script.slice(1, 34)) ? 'ok' : 'bad';
    return 'other';
  } catch { return 'bad'; }
}
