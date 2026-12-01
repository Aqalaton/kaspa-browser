// How long one order's sender check takes (src/chain/sigcheck.js checkInput: Kaspa's signature hash, then a Schnorr or ECDSA verify through
// @noble/curves, in plain JavaScript), and the transaction-id recomputation each order also gets (src/chain/lanefeed.js txIdOf, through the Kaspa SDK).
// The paper's flood figures rest on this number (Table 1: "a signature check each").
//   node tools/sigcheck-bench.mjs [--n 2000]
// Builds lane-shaped version-1 transactions (one input, one output, a short order as payload, in a lane's subnetwork), signs them here with a fresh
// key, and times checkInput over them after a warm-up; then the same for ECDSA. Reads nothing from the network, signs nothing that is sent.
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { checkInput, sighashOf } from '../src/chain/sigcheck.js';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i < 0 ? def : Number(process.argv[i + 1]); };
const N = arg('n', 2000);
const hex = b => Buffer.from(b).toString('hex');
const rnd = n => crypto.getRandomValues(new Uint8Array(n));

function laneTx(keyScript, sign) {
  const payload = hex(new TextEncoder().encode('PMMO1' + JSON.stringify({ t: 'paint', x: 12, y: 34, c: 5 })));
  const tx = {
    version: 1, lockTime: '0', gas: '0', subnetworkId: '1b2a3c4d00000000000000000000000000000000', payload,
    inputs: [{ previousOutpoint: { transactionId: hex(rnd(32)), index: 0 }, signatureScript: '', sequence: '0', sigOpCount: 1,
      verboseData: { utxoEntry: { amount: '100000000', scriptPublicKey: '0000' + keyScript } } }],
    outputs: [{ value: '99990000', scriptPublicKey: '0000' + keyScript }],
  };
  const sig = sign(sighashOf(tx, 0, 1));
  tx.inputs[0].signatureScript = '41' + hex(sig) + '01';            // one push of 65 bytes: the signature and SIGHASH_ALL
  return tx;
}
function time(label, txs, f) {
  for (let i = 0; i < Math.min(200, txs.length); i++) f(txs[i]);      // warm-up
  const t0 = process.hrtime.bigint();
  let okCount = 0;
  for (const t of txs) if (f(t) === 'ok') okCount++;
  const us = Number(process.hrtime.bigint() - t0) / 1000 / txs.length;
  console.log(label.padEnd(50) + (us / 1000).toFixed(3) + ' ms each (' + txs.length + ' runs' + (okCount ? ', ' + okCount + ' verified' : '') + ')');
  return us;
}

const sk = schnorr.utils.randomPrivateKey(), xonly = schnorr.getPublicKey(sk);
const sTxs = Array.from({ length: N }, () => laneTx('20' + hex(xonly) + 'ac', h => schnorr.sign(h, sk)));
const ek = secp256k1.utils.randomPrivateKey(), comp = secp256k1.getPublicKey(ek, true);
const DOMAIN = sha256(new TextEncoder().encode('TransactionSigningHashECDSA'));
const eTxs = Array.from({ length: Math.max(1, N >> 2) }, () => laneTx('21' + hex(comp) + 'ab', h => { const m = new Uint8Array(64); m.set(DOMAIN); m.set(h, 32); return secp256k1.sign(sha256(m), ek, { lowS: true }).toCompactRawBytes(); }));

console.log('node ' + process.version + ', ' + process.platform + ' ' + process.arch);
const sh = time('signature hash alone (BLAKE2b)', sTxs, t => (sighashOf(t, 0, 1), null));
const s = time('checkInput, Schnorr (hash + verify)', sTxs, t => checkInput(t, 0));
time('checkInput, ECDSA (hash + verify)', eTxs, t => checkInput(t, 0));
// the id each order's identifier is recomputed with, through the Kaspa SDK (WebAssembly)
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const { txIdOf } = await import('../src/chain/lanefeed.js');
let idOk = 0; try { txIdOf(k, sTxs[0]); idOk = 1; } catch (e) { console.log('txIdOf could not run on these synthetic transactions: ' + String(e.message || e).slice(0, 120)); }
const id = idOk ? time('transaction id (txIdOf, Kaspa SDK)', sTxs.slice(0, Math.min(N, 1000)), t => (txIdOf(k, t), null)) : 0;
const perOrder = (s + id) / 1000;
console.log('per order, signature and id: about ' + perOrder.toFixed(2) + ' ms; 200,000 orders: about ' + (perOrder * 200000 / 1000 / 60).toFixed(1) + ' minutes on this machine');

// THE SDK'S OWN SCHNORR, IN WEBASSEMBLY (thirteenth review). The Kaspa SDK verifies Schnorr signatures in Rust (secp256k1) compiled to WebAssembly,
// but exposes no verify over a raw 32-byte message: only verifyMessage, which first hashes the message under Kaspa's "PersonalMessageSigningHash"
// key. A transaction's signature is over the TransactionSigningHash, so verifyMessage cannot check it. It still measures what the WebAssembly
// verifier would cost (one keyed BLAKE2b of a short message plus one Schnorr verify), against @noble/curves' verify alone on the same machine.
const pkHex = hex(rnd(32));
const pk = new k.PrivateKey(pkHex), pub = pk.toPublicKey().toString();
const msgs = Array.from({ length: Math.min(N, 1000) }, (_, i) => 'lane order ' + i);
const sigs = msgs.map(m => k.signMessage({ message: m, privateKey: pk }));
const items = msgs.map((m, i) => ({ m, s: sigs[i] }));
const wasm = time('SDK verifyMessage (WebAssembly, hash + verify)', items, x => (k.verifyMessage({ message: x.m, signature: x.s, publicKey: pub }) ? 'ok' : 'bad'));
const pre = sTxs.slice(0, msgs.length).map(t => ({ h: sighashOf(t, 0, 1), sig: Buffer.from(t.inputs[0].signatureScript.slice(2, 130), 'hex') }));
const noble = time('@noble/curves schnorr.verify alone (JavaScript)', pre, x => (schnorr.verify(x.sig, x.h, xonly) ? 'ok' : 'bad'));
console.log('WebAssembly verify is about ' + (noble / wasm).toFixed(1) + ' times faster than the JavaScript one here; usable for transactions only with a raw-message verify in the SDK');
