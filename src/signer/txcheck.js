// What a signer outside the browser's page (the signer window on a site of its own, or a wallet extension: docs/signer.md) is asked to sign, and the
// checks both ends make. No DOM and no Kaspa SDK here, so it is tested in Node (test/signer.test.mjs).
//
// The browser's page builds the order's transaction (it has the node and the coins) and sends it, unsigned, as the Kaspa SDK's "safe JSON"
// (Transaction.serializeToSafeJSON: numbers as strings, each input with the coin it spends). The signer trusts nothing the page says about it:
//   - readLaneTx: the SIGNER reads the order out of the transaction itself (its payload) and shows that; it signs only a version-1 transaction in a
//     lane (never the native subnetwork), whose every input spends one of its own plain coins and whose one output is the change back to it, with a
//     fee no higher than the browser's own cap. A page that lied about a coin's amount gains nothing: each signature commits to the amount of the
//     coin its input spends (Kaspa's signature hash), and every input is the signer's, so a lie makes the signature invalid, never a bigger fee.
//   - takeSignatures: the PAGE takes back only the signature scripts, after checking that the signed transaction is the one it sent, field for
//     field: a signer (an extension) cannot change what goes out, only sign it.
import { decodeOrder, FEE_MAX } from '../chain/sender.js';
import { orderRefusal } from '../browser/protocol.js';

export const SIGNER_PROTOCOL = 1;            // `kbs` in every message between the browser's page and the signer window
export const MAX_INPUTS = 40;                // sender.js MAX_SPARE_INPUTS: a transaction never spends more of the wallet's coins
export const MAX_COMPUTE_BUDGET = 100;       // per input; the browser asks for 11 (sender.js LANE_BUDGET)
const NATIVE = '0'.repeat(40);
const HEX = /^(?:[0-9a-f]{2})*$/;
const DIGITS = /^[0-9]{1,20}$/;

/** The safe JSON of a transaction as a plain object, or throws. */
export function parseSafeTx(json) {
  if (typeof json !== 'string' || json.length > 200000) throw new Error('not a transaction');
  const t = JSON.parse(json);
  if (!t || typeof t !== 'object' || !Array.isArray(t.inputs) || !Array.isArray(t.outputs)) throw new Error('not a transaction');
  return t;
}
const big = (v, what) => { const s = String(v); if (!DIGITS.test(s)) throw new Error(what + ' is not a whole number of sompi'); return BigInt(s); };

/**
 * The signer's check of a transaction it is asked to sign. `spk`: the script of its own address (hex, as the SDK writes it: version + script);
 * `lane`: the lane the page says it is for (shown, and must match). Returns { order, fee, lane, inputs, payloadBytes } or throws, saying why.
 */
export function readLaneTx(json, { spk, lane = null }) {
  const t = parseSafeTx(json), own = String(spk).toLowerCase();
  if (Number(t.version) !== 1) throw new Error('only a version-1 transaction (a lane order) is signed here, not version ' + t.version);
  const sub = String(t.subnetworkId || '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(sub) || sub === NATIVE) throw new Error('it is not in an app\'s lane (subnetwork ' + sub + ')');
  if (lane !== null && sub !== String(lane).toLowerCase()) throw new Error('it is for lane ' + sub.slice(0, 8) + '..., not the lane ' + String(lane).slice(0, 8) + '... it was asked for');
  if (String(t.lockTime) !== '0' || String(t.gas) !== '0') throw new Error('it has a lock time or gas, which an order never has');
  if (!t.inputs.length || t.inputs.length > MAX_INPUTS) throw new Error('it spends ' + t.inputs.length + ' coins (1 to ' + MAX_INPUTS + ')');
  let paidIn = 0n;
  for (const [i, x] of t.inputs.entries()) {
    if (!x || !x.utxo) throw new Error('input ' + i + ' does not say which coin it spends');
    if (String(x.utxo.scriptPublicKey || '').toLowerCase() !== own) throw new Error('input ' + i + ' spends a coin that is not this wallet\'s');
    if (x.signatureScript) throw new Error('input ' + i + ' is already signed');
    if (!/^[0-9a-f]{64}$/i.test(String(x.transactionId)) || !(Number.isInteger(x.index) && x.index >= 0)) throw new Error('input ' + i + ' names no coin');
    if (Number(x.sigOpCount || 0) !== 0 || !(Number.isInteger(x.computeBudget) && x.computeBudget > 0 && x.computeBudget <= MAX_COMPUTE_BUDGET)) throw new Error('input ' + i + ' has an unusual compute budget');
    if (String(x.sequence) !== '0') throw new Error('input ' + i + ' has a sequence number, which an order never has');
    paidIn += big(x.utxo.amount, 'the coin of input ' + i);
  }
  if (t.outputs.length !== 1) throw new Error('it has ' + t.outputs.length + ' outputs: an order has one, the change back to this wallet');
  const out = t.outputs[0];
  if (String(out.scriptPublicKey || '').toLowerCase() !== own) throw new Error('its output pays someone else: an order pays nobody');
  if (out.covenant) throw new Error('its output carries a covenant');
  const fee = paidIn - big(out.value, 'the change');
  if (fee <= 0n) throw new Error('it pays no network fee');
  if (fee > FEE_MAX) throw new Error('its network fee is ' + Number(fee) / 1e8 + ' KAS, more than the ' + Number(FEE_MAX) / 1e8 + ' KAS allowed for one order');
  const payload = String(t.payload || '').toLowerCase();
  if (!HEX.test(payload)) throw new Error('its payload is not hex');
  const order = decodeOrder(payload);
  if (!order) throw new Error('its payload is not an app order');
  const why = orderRefusal(order);
  if (why) throw new Error(why);
  return { order, fee, lane: sub, inputs: t.inputs.length, payloadBytes: payload.length / 2 };
}

// the fields that make a transaction what it is (everything but the signature scripts), in one comparable shape
const shape = t => JSON.stringify({
  v: Number(t.version), s: String(t.subnetworkId).toLowerCase(), l: String(t.lockTime), g: String(t.gas), p: String(t.payload || '').toLowerCase(),
  i: t.inputs.map(x => [String(x.transactionId).toLowerCase(), Number(x.index), String(x.sequence), Number(x.sigOpCount || 0), Number(x.computeBudget || 0)]),
  o: t.outputs.map(o => [String(o.value), String(o.scriptPublicKey).toLowerCase(), o.covenant ? JSON.stringify(o.covenant) : null]),
});

/**
 * The page's check of what a signer sent back: the same transaction it asked to have signed (every field but the signature scripts), each input
 * now signed. Returns the signature scripts (hex), one per input, to be put into the page's own transaction; throws otherwise.
 */
export function takeSignatures(unsignedJson, signedJson) {
  const a = parseSafeTx(unsignedJson), b = parseSafeTx(typeof signedJson === 'string' ? signedJson : JSON.stringify(signedJson));
  if (shape(a) !== shape(b)) throw new Error('the signer sent back a different transaction');
  return b.inputs.map((x, i) => {
    const s = String(x.signatureScript || '').toLowerCase();
    if (!s || !HEX.test(s)) throw new Error('the signer did not sign input ' + i);
    return s;
  });
}

/** A safe-JSON transaction in the shape the node sends (src/chain/sigcheck.js checkInput reads that), so the page can check each signature. */
export const nodeShape = t => ({
  version: Number(t.version), subnetworkId: t.subnetworkId, lockTime: String(t.lockTime), gas: String(t.gas), payload: t.payload || '',
  inputs: t.inputs.map(x => ({ previousOutpoint: { transactionId: x.transactionId, index: x.index }, signatureScript: x.signatureScript || '', sequence: String(x.sequence), sigOpCount: Number(x.sigOpCount || 0),
    verboseData: { utxoEntry: { amount: String(x.utxo.amount), scriptPublicKey: x.utxo.scriptPublicKey } } })),
  outputs: t.outputs.map(o => ({ value: String(o.value), scriptPublicKey: o.scriptPublicKey, covenant: o.covenant || null })),
});
