// Signature checks: the page verifies, itself, that each app order was signed by the key the node says sent it.
//
// The page learns who sent an order from its node (the coin the transaction's first input spends, and that coin's script). Kaspa itself refuses a
// transaction whose signatures do not match, so on the real chain nobody can send an order as somebody else; but a dishonest NODE could tell the page
// that an order was sent by somebody who never sent it. So for every app order the page checks the Schnorr signature of the first input against the
// public key in the script of the coin it spends, over Kaspa's own signature hash. A node can then no longer put words in a sender's mouth: it would need
// that sender's private key. (It can still hide orders or invent ones signed by its own keys: the lane proof and the second node catch those,
// src/chain/lanefeed.js createLaneCheck.)
//
// Nothing about an app's state depends on this check: an honest node's transactions always pass it. A failure means the node or feed lied, and the page treats it
// like any other failed lane check (src/chain/lanefeed.js: the lane halts, and nothing is signed for it).
//
// The signature hash is Kaspa's (rusty-kaspa consensus/core/src/hashing/sighash.rs, calc_schnorr_signature_hash), for every hash type: BLAKE2b-256 keyed with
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

/** The hash types consensus allows (rusty-kaspa consensus/core/src/hashing/sighash_type.rs): ALL, NONE, SINGLE, each alone or with ANYONECANPAY. */
export const SIGHASH_TYPES = [0x01, 0x02, 0x04, 0x81, 0x82, 0x84];
const isNone = t => (t & 7) === 2, isSingle = t => (t & 7) === 4, anyone = t => (t & 0x80) !== 0;

/**
 * Kaspa's Schnorr signature hash for input `i` of a transaction as the node sends it at the "Full" data level, for hash type `type` (default SIGHASH_ALL).
 * rusty-kaspa consensus/core/src/hashing/sighash.rs calc_schnorr_signature_hash: ANYONECANPAY leaves out the other inputs' outpoints (and counts); NONE,
 * SINGLE and ANYONECANPAY leave out the sequences; NONE leaves out the outputs, SINGLE keeps only the output at the input's own index (none past the end).
 * (Ported from KaspaVerse's src/chain/sigcheck.js, 30 Nov 2026.)
 */
export function sighashOf(tx, i, type = SIGHASH_ALL) {
  const version = Number(tx.version || 0), inputs = tx.inputs || [], outputs = tx.outputs || [];
  const outHash = list => { const outs = hasher(); for (const o of list) { const s = spk(o.scriptPublicKey); outs.u64(o.value).u16(s.version).varBytes(s.script); if (version >= 1) { const c = o.covenant; outs.u8(c ? 1 : 0); if (c) outs.u16(c.authorizingInput).bytes(unhex(c.covenantId)); } } return outs.done(); };
  const prevH = anyone(type) ? ZERO : (() => { const prev = hasher(); for (const x of inputs) prev.bytes(unhex(x.previousOutpoint.transactionId)).u32(x.previousOutpoint.index); return prev.done(); })();
  const seqH = isSingle(type) || anyone(type) || isNone(type) ? ZERO : (() => { const seqs = hasher(); for (const x of inputs) seqs.u64(x.sequence); return seqs.done(); })();
  const outsH = isNone(type) ? ZERO : isSingle(type) ? (i < outputs.length ? outHash([outputs[i]]) : ZERO) : outHash(outputs);
  const payload = unhex(tx.payload), native = /^0+$/.test(tx.subnetworkId || '0');
  const payloadHash = native && !payload.length ? ZERO : hasher().varBytes(payload).done();
  const input = inputs[i], entry = input.verboseData && input.verboseData.utxoEntry, s = spk(entry && entry.scriptPublicKey);
  const h = hasher().u16(version).bytes(prevH).bytes(seqH);
  if (version < 1) { const opsH = anyone(type) ? ZERO : (() => { const ops = hasher(); for (const x of inputs) ops.u8(x.sigOpCount || 0); return ops.done(); })(); h.bytes(opsH); }
  h.bytes(unhex(input.previousOutpoint.transactionId)).u32(input.previousOutpoint.index);
  h.u16(s.version).varBytes(s.script).u64(entry ? entry.amount : 0).u64(input.sequence);
  if (version < 1) h.u8(input.sigOpCount || 0);
  return h.bytes(outsH).u64(tx.lockTime).bytes(unhex(tx.subnetworkId)).u64(tx.gas).bytes(payloadHash).u8(type).done();
}
/** Kaspa's Schnorr signature hash (SIGHASH_ALL) for input `i`: sighashOf with the hash type every wallet uses. */
export const sighashAll = (tx, i) => sighashOf(tx, i, SIGHASH_ALL);

/**
 * The data pushes of a signature script (hex), as Kaspa's script engine reads them: [hex of each item], or null if it is not push-only or is malformed.
 * Kaspa does not require minimal pushes (rusty-kaspa crypto/txscript: OpPushData1/2/4 are taken as they come), so a valid spend may push a signature in
 * more than one way; OpFalse pushes the empty item, Op1Negate and Op1..Op16 push the numbers -1 and 1..16 (as Kaspa encodes them).
 */
export function pushesOf(sigScript) {
  const sc = String(sigScript || '').toLowerCase();
  if (!/^(?:[0-9a-f]{2})*$/.test(sc)) return null;
  const out = [];
  for (let i = 0; i < sc.length;) {
    const op = parseInt(sc.slice(i, i + 2), 16); i += 2;
    let len;
    if (op === 0x00) { out.push(''); continue; }
    if (op === 0x4f) { out.push('81'); continue; }
    if (op >= 0x51 && op <= 0x60) { out.push((op - 0x50).toString(16).padStart(2, '0')); continue; }
    if (op >= 0x01 && op <= 0x4b) len = op;
    else if (op === 0x4c) { if (i + 2 > sc.length) return null; len = parseInt(sc.slice(i, i + 2), 16); i += 2; }
    else if (op === 0x4d) { if (i + 4 > sc.length) return null; len = parseInt(sc.slice(i + 2, i + 4) + sc.slice(i, i + 2), 16); i += 4; }
    else if (op === 0x4e) { if (i + 8 > sc.length) return null; len = parseInt(sc.slice(i + 6, i + 8) + sc.slice(i + 4, i + 6) + sc.slice(i + 2, i + 4) + sc.slice(i, i + 2), 16); i += 8; }
    else return null;                                              // not a push: a signature script must be push-only
    if (i + 2 * len > sc.length) return null;
    out.push(sc.slice(i, i + 2 * len)); i += 2 * len;
  }
  return out;
}
/**
 * A signature script that spends a plain single-key coin (Schnorr or ECDSA): exactly one push of a 64-byte signature and an allowed hash type, however
 * pushed. Returns { sig (128 hex), type } or null.
 */
export function plainSigOf(sigScript) {
  const p = pushesOf(sigScript);
  if (!p || p.length !== 1 || p[0].length !== 130) return null;
  const type = parseInt(p[0].slice(128), 16);
  return SIGHASH_TYPES.includes(type) ? { sig: p[0].slice(0, 128), type } : null;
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
 * Was input `i` signed by the key of the coin it spends? 'ok' or 'bad'; 'other' for what this does not check (not a plain single-key coin, or a
 * signature script that is not one signature push). Every hash type consensus allows is checked, however the signature is pushed: until 30 Nov 2026 only
 * SIGHASH_ALL pushed the usual way was, and an order signed otherwise (valid on the chain) was 'other' here.
 */
export function checkInput(tx, i = 0, memo = sigMemo) {
  try {
    const input = tx.inputs && tx.inputs[i], entry = input && input.verboseData && input.verboseData.utxoEntry;
    if (!entry) return 'other';
    const s = spk(entry.scriptPublicKey), g = plainSigOf(input.signatureScript);
    if (!g || s.version !== 0) return 'other';
    const schnorrCoin = s.script.length === 34 && s.script[0] === 0x20 && s.script[33] === 0xac;
    const ecdsaCoin = s.script.length === 35 && s.script[0] === 0x21 && s.script[34] === 0xab;
    if (!schnorrCoin && !ecdsaCoin) return 'other';
    const h = sighashOf(tx, i, g.type), sig = unhex(g.sig), key = memo ? memoKey(h, s.script, sig) : null;
    if (key && memo.has(key)) return 'ok';                          // this very signature, over this very message, by this very key: checked before
    // a plain Schnorr coin: <32-byte key> OpCheckSig; a plain ECDSA coin: <33-byte key> OpCheckSigECDSA (a compact signature, low S, as Kaspa's node checks it)
    const good = schnorrCoin ? schnorr.verify(sig, h, s.script.slice(1, 33)) : secp256k1.verify(sig, ecdsaHash(h), s.script.slice(1, 34));
    if (good && key) memo.add(key);
    return good ? 'ok' : 'bad';
  } catch { return 'bad'; }
}

/**
 * A MEMO OF CHECKED SIGNATURES (eleventh review, 1 Dec 2026). Every page load replays a lane from its start, and each order's sender check (a Schnorr
 * verify in JavaScript, about 7 to 10 ms) was nearly all of the time: one order a second adds about 14 minutes a day to every later load. A
 * signature's validity is a pure function of three things: the message (the signature hash, which commits to the whole transaction and to the
 * script and amount of the coin spent), the coin's script (its key) and the signature. So a valid result may be remembered under
 * SHA-256(tag | message | script | signature) and reused when exactly those recur: a feed or node that names another coin, changes any byte of the
 * transaction, or re-signs it gives another key, which is verified afresh. Only 'ok' is remembered. The memo (`setSigMemo`: { has(key), add(key) },
 * src/browser/sigmemo.js keeps one in the web browser's IndexedDB for the page's origin, which an app's opaque-origin box cannot reach) changes
 * how fast a load is, never what it decides. It does not help a first load on a new device, and it does not skip fetching, identifiers, tips or
 * mining proofs.
 */
const MEMO_TAG = new TextEncoder().encode('kb-sig-memo-1');
let sigMemo = null;
export function setSigMemo(m) { sigMemo = m && typeof m.has === 'function' && typeof m.add === 'function' ? m : null; }
export function memoKey(msg, script, sig) {
  const all = new Uint8Array(MEMO_TAG.length + msg.length + script.length + sig.length);
  let o = 0; for (const p of [MEMO_TAG, msg, script, sig]) { all.set(p, o); o += p.length; }
  return Array.from(sha256(all), b => b.toString(16).padStart(2, '0')).join('');
}
