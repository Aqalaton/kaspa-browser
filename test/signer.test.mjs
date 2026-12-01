// The key outside the page (docs/signer.md): what the signer window checks before it signs (src/signer/txcheck.js), what the browser's page checks in
// what comes back (src/browser/outside.js), the sender signing through an outside wallet (src/chain/sender.js `sign`), the wallet extensions'
// adapters against mock providers shaped like Kastle's and KasWare's (src/browser/extsigner.js), and the signer window's message checks from the
// page's side (src/browser/popsigner.js). Real Kaspa SDK, real signatures, a throwaway key. Run: npm test
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const { readLaneTx, takeSignatures, parseSafeTx } = await import('../src/signer/txcheck.js');
const { withSignatures, signWith } = await import('../src/browser/outside.js');
const { findExtensions, extensionWallet } = await import('../src/browser/extsigner.js');
const { createSender, encodeOrder, FEE_MAX } = await import('../src/chain/sender.js');
const { signerWindow } = await import('../src/browser/popsigner.js');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const throws = (f, re, m) => { try { f(); ok(false, m + ' (did not throw)'); } catch (e) { ok(re.test(e.message), m + ' (' + e.message + ')'); } };
const rejects = async (p, re, m) => { try { await p; ok(false, m + ' (did not throw)'); } catch (e) { ok(re.test(e.message), m + ' (' + e.message + ')'); } };
const NET = 'testnet-10', LANE = '73fac52e00000000000000000000000000000000', OTHER_LANE = '11112222000000000000000000000000000000ff';
const KEY = new k.PrivateKey('22'.repeat(32)), ME = KEY.toKeypair().toAddress(NET).toString();
const THEM = new k.PrivateKey('33'.repeat(32)).toKeypair().toAddress(NET).toString();
const spkOf = a => { const s = k.payToAddressScript(a); return Number(s.version).toString(16).padStart(4, '0') + String(s.script).toLowerCase(); };   // as signer/main.js
const MY_SPK = spkOf(ME);
const coin = (a, amount, n = 0) => ({ address: a, outpoint: { transactionId: (n + 10).toString(16).padStart(2, '0').repeat(32), index: 0 }, amount, scriptPublicKey: k.payToAddressScript(a), blockDaaScore: 5n, isCoinbase: false });
// a transaction as the browser's sender builds it (sender.js makeTx), with knobs to make it wrong
function laneTx({ inputs = [coin(ME, 100000000n)], outs = [{ address: ME, amount: 99990000n }], order = { t: 'paint', x: 1, y: 2, c: 3 }, payload = encodeOrder(order), version = 1, lane = LANE } = {}) {
  const tx = version === 1 ? k.createTransaction(inputs, outs, 0n, payload, k.ComputeCommit.fromComputeBudget(11), 1) : k.createTransaction(inputs, outs, 0n, payload, k.ComputeCommit.fromSigOpCount(1));
  if (lane) tx.subnetworkId = lane;
  return tx;
}
// what the signer window does (signer/main.js sign), without its dialog
const signerSigns = json => { readLaneTx(json, { spk: MY_SPK, lane: LANE }); return k.signTransaction(k.Transaction.deserializeFromSafeJSON(json), [KEY], true).serializeToSafeJSON(); };

// ---- 1. the signer's check: only a lane order of its own coins that pays nobody, its order read from the transaction itself
{
  const j = laneTx().serializeToSafeJSON();
  ok(JSON.parse(j).inputs[0].utxo.scriptPublicKey === MY_SPK, 'the signer\'s own script, as it works it out, is how the SDK writes a coin\'s script');
  const r = readLaneTx(j, { spk: MY_SPK, lane: LANE });
  ok(r.order.t === 'paint' && r.order.c === 3 && r.fee === 10000n && r.lane === LANE, 'a lane order is read out of the transaction: its order, its lane, its exact fee (' + r.fee + ' sompi)');
  throws(() => readLaneTx(laneTx({ version: 0, lane: null }).serializeToSafeJSON(), { spk: MY_SPK }), /version-1/, 'a version-0 (native) transaction is refused');
  throws(() => readLaneTx(laneTx({ lane: null }).serializeToSafeJSON(), { spk: MY_SPK }), /not in an app's lane/, 'a version-1 transaction in the native subnetwork is refused');
  throws(() => readLaneTx(j, { spk: MY_SPK, lane: OTHER_LANE }), /not the lane/, 'a transaction for another lane than the one asked for is refused');
  throws(() => readLaneTx(laneTx({ outs: [{ address: THEM, amount: 50000000n }, { address: ME, amount: 49990000n }] }).serializeToSafeJSON(), { spk: MY_SPK }), /outputs/, 'an order that pays someone (two outputs) is refused');
  throws(() => readLaneTx(laneTx({ outs: [{ address: THEM, amount: 99990000n }] }).serializeToSafeJSON(), { spk: MY_SPK }), /pays someone else/, 'an order whose one output is someone else\'s is refused');
  throws(() => readLaneTx(laneTx({ inputs: [coin(ME, 100000000n), coin(THEM, 5000n, 1)], outs: [{ address: ME, amount: 99995000n }] }).serializeToSafeJSON(), { spk: MY_SPK }), /not this wallet's/, 'a transaction spending someone else\'s coin too is refused');
  throws(() => readLaneTx(laneTx({ outs: [{ address: ME, amount: 100000000n - FEE_MAX - 1n }] }).serializeToSafeJSON(), { spk: MY_SPK }), /more than/, 'a fee above the browser\'s cap (0.05 KAS) is refused');
  throws(() => readLaneTx(laneTx({ outs: [{ address: ME, amount: 100000000n }] }).serializeToSafeJSON(), { spk: MY_SPK }), /no network fee/, 'a transaction that pays no fee is refused');
  throws(() => readLaneTx(laneTx({ payload: new TextEncoder().encode('hello') }).serializeToSafeJSON(), { spk: MY_SPK }), /not an app order/, 'a payload that is not an app order is refused');
  throws(() => readLaneTx(laneTx({ order: { t: 'snap', d: 1 } }).serializeToSafeJSON(), { spk: MY_SPK }), /engine/, 'an engine order (as the browser refuses apps) is refused here too');
  const signed = signerSigns(j);
  throws(() => readLaneTx(signed, { spk: MY_SPK }), /already signed/, 'a transaction already signed is refused');
  throws(() => readLaneTx('{"inputs":5}', { spk: MY_SPK }), /not a transaction/, 'something that is not a transaction is refused');
  // a page that lies about a coin's amount, to hide a big fee: the coin holds 1 KAS, the page says 0.01 and keeps 0.0099 as change (a "fee" of
  // 0.0001 to the signer's eyes, 0.99 KAS in truth). The signer signs what it is shown; on the real coin the signature does not check.
  const fake = JSON.parse(j); fake.inputs[0].utxo.amount = '1000000'; fake.outputs[0].value = '990000';
  const fakeJson = JSON.stringify(fake), lie = signerSigns(fakeJson);
  const real = JSON.parse(fakeJson); real.inputs[0].utxo.amount = '100000000';
  throws(() => withSignatures(JSON.stringify(real), takeSignatures(fakeJson, lie)), /does not check/, 'a signature made over a lied-about coin amount does not check against the real coin (each signature commits to its coin\'s amount)');
}

// ---- 2. the page's check of what comes back: the same transaction, every input signed, SIGHASH_ALL, each signature checked
{
  const j = laneTx().serializeToSafeJSON(), s = signerSigns(j);
  const sigs = takeSignatures(j, s);
  ok(sigs.length === 1 && sigs[0].length === 132, 'the signature script is taken back (one Schnorr signature push)');
  const out = parseSafeTx(withSignatures(j, sigs));
  ok(out.inputs[0].signatureScript === sigs[0] && k.Transaction.deserializeFromSafeJSON(JSON.stringify(out)).id === laneTx().id, 'the signatures go into the page\'s own transaction; its id is unchanged');
  const changed = JSON.parse(s); changed.outputs[0].value = '1';
  throws(() => takeSignatures(j, JSON.stringify(changed)), /different transaction/, 'a signed transaction whose output was changed is refused');
  const other = JSON.parse(s); other.payload = encodeOrder({ t: 'paint', x: 9 }).reduce((a, b) => a + b.toString(16).padStart(2, '0'), '');
  throws(() => takeSignatures(j, JSON.stringify(other)), /different transaction/, 'a signed transaction with another order in it is refused');
  const unsigned = JSON.parse(s); unsigned.inputs[0].signatureScript = '';
  throws(() => takeSignatures(j, JSON.stringify(unsigned)), /did not sign/, 'an input left unsigned is refused');
  const wrongSig = k.createInputSignature(k.Transaction.deserializeFromSafeJSON(j), 0, new k.PrivateKey('44'.repeat(32)));
  throws(() => withSignatures(j, [wrongSig]), /does not check/, 'a signature by another key is refused before it is sent');
  const none = sigs[0].slice(0, -2) + '02';                            // the same signature bytes, typed SIGHASH_NONE: outputs left open
  throws(() => withSignatures(j, [none]), /SIGHASH_ALL/, 'a signature that does not cover the outputs (SIGHASH_NONE) is refused');
}

// ---- 3. the sender, signing through an outside wallet: the person cancelling is not retried; a signed order goes out once, checked
{
  const submitted = [];
  const rpc = {
    getFeeEstimate: async () => ({ estimate: { normalBuckets: [{ feerate: 100 }] } }),
    getUtxosByAddresses: async ([a]) => ({ entries: a === ME ? [{ address: ME, outpoint: { transactionId: 'cd'.repeat(32), index: 1 }, amount: 200000000n, scriptPublicKey: k.payToAddressScript(ME), blockDaaScore: 7n }] : [] }),
    submitTransaction: async ({ transaction }) => { submitted.push(transaction.serializeToSafeJSON()); return { transactionId: transaction.id }; },
  };
  let asked = 0, answer = 'sign';
  const wallet = { signTx: async (json, meta) => { asked++; if (meta.app !== 'canvas' || meta.lane !== LANE || !/^\d+$/.test(meta.fee)) throw new Error('meta'); if (answer === 'no') throw new Error('you cancelled it'); return signerSigns(json); } };
  const s = createSender({ kaspa: k, rpc, network: NET, lane: LANE, address: ME, sign: signWith(k, wallet, { app: 'canvas', lane: LANE }) });
  await s.refreshFeerate(); await s.refreshUtxos();
  const r = await s.sendOrder({ t: 'paint', x: 4, y: 5, c: 6 });
  const t = parseSafeTx(submitted[0]);
  ok(submitted.length === 1 && asked === 1 && r.txId && t.subnetworkId === LANE && t.version === 1 && t.inputs[0].signatureScript.length === 132,
    'an order signed by the outside wallet is sent once, in the lane, signed (fee ' + r.fee + ' sompi)');
  ok(readLaneTx(JSON.stringify({ ...t, inputs: t.inputs.map(x => ({ ...x, signatureScript: '' })) }), { spk: MY_SPK, lane: LANE }).order.x === 4, '  and it is the order asked for');
  answer = 'no';
  await rejects(s.sendOrder({ t: 'paint', x: 7 }), /cancelled/, 'the person cancelling in the signer: nothing is sent');
  ok(asked === 2 && submitted.length === 1, '  and the sender does not ask again by itself (asked ' + asked + ' times in all)');
  answer = 'sign';
  const r2 = await s.sendOrder({ t: 'paint', x: 8 });
  ok(submitted.length === 2 && parseSafeTx(submitted[1]).inputs[0].transactionId === r.txId, 'the next order spends the change of the last one sent');
  await rejects(s.spend(() => ({})), /only orders/, 'an outside wallet\'s sender spends nothing else');
  ok(!!r2.txId, '  (sent ' + r2.txId.slice(0, 8) + '...)');
}

// ---- 4. wallet extensions, through mock providers shaped like Kastle's and KasWare's (their sources of 30 Nov 2026)
{
  const calls = [];
  let kastleNet = 'mainnet', kaswareNet = 'kaspa_mainnet';
  const kastle = { connect: async () => true, getNetwork: async () => kastleNet, switchNetwork: async n => { calls.push('kastle switch ' + n); kastleNet = n; return n; },
    getAccount: async () => ({ address: ME, publicKey: '' }), signTx: async (net, json) => { calls.push('kastle sign ' + net); return signerSigns(json); } };
  const kasware = { requestAccounts: async () => [ME], getAccounts: async () => [ME], getNetwork: async () => kaswareNet, switchNetwork: async n => { calls.push('kasware switch ' + n); kaswareNet = n; },
    signPskt: async ({ txJsonString }) => { calls.push('kasware sign'); return signerSigns(txJsonString); } };
  const found = findExtensions({ kastle, kasware, unrelated: {} });
  ok(found.map(f => f.kind).join() === 'kastle,kasware', 'both extensions are found by what their objects can do');
  ok(findExtensions({ kastle: { signTx: 1 } }).length === 0, 'an object that only looks like one by name is not');
  for (const f of found) {
    const w = extensionWallet(f.kind, f.provider, NET);
    await rejects(w.signTx('{}'), /not connected/, f.label + ': nothing is signed before it is connected');
    ok(await w.connect() === ME, f.label + ': connects and gives its address');
    const s = createSender({ kaspa: k, rpc: { getFeeEstimate: async () => ({}), getUtxosByAddresses: async () => ({ entries: [{ address: ME, outpoint: { transactionId: 'ef'.repeat(32), index: 0 }, amount: 100000000n, scriptPublicKey: k.payToAddressScript(ME), blockDaaScore: 7n }] }), submitTransaction: async ({ transaction }) => ({ transactionId: transaction.id }) },
      network: NET, lane: LANE, address: ME, sign: signWith(k, w, { app: 'canvas', lane: LANE }) });
    ok(!!(await s.sendOrder({ t: 'paint', x: 1 })).txId, f.label + ': an order is signed by the extension and checked by the page');
  }
  ok(calls.join('|') === 'kastle switch testnet-10|kastle sign testnet-10|kasware switch kaspa_testnet_10|kasware sign', 'each was moved to testnet-10 by its own name for it, and asked once (' + calls.join(', ') + ')');
  const thief = { ...kastle, getNetwork: async () => 'testnet-10', signTx: async (net, json) => { const t = JSON.parse(signerSigns(json)); t.outputs[0].scriptPublicKey = spkOf(THEM); return JSON.stringify(t); } };
  const tw = extensionWallet('kastle', thief, NET); await tw.connect();
  const tx = laneTx();
  await rejects(signWith(k, tw, {})(tx, { fee: 1n }), /different transaction/, 'an extension that changes the output while signing is caught: nothing is sent');
  const mainnet = { ...kastle, getNetwork: async () => 'mainnet', switchNetwork: async () => 'mainnet' };
  await rejects(extensionWallet('kastle', mainnet, NET).connect(), /on mainnet/, 'an extension that stays on mainnet is not used');
  const wrongAddr = { ...kastle, getNetwork: async () => 'testnet-10', getAccount: async () => ({ address: 'kaspa:qxyz' }) };
  await rejects(extensionWallet('kastle', wrongAddr, NET).connect(), /not on testnet-10/, 'an address that is not a testnet address is not used');
}

// ---- 5. the signer window, from the page's side: only the window it opened, at the signer's origin; posts only to that origin
{
  const listeners = [], posted = [];
  const pop = { closed: false, focus() {}, close() { this.closed = true; }, postMessage: (m, o) => posted.push({ m, o }) };
  const win = { location: { origin: 'https://kb.example' }, addEventListener: (t, f, cap) => listeners.push({ t, f, cap }), open: (u, n) => { pop.url = u; pop.name = n; return pop; } };
  throws(() => signerWindow({ url: 'https://kb.example/signer/', win }), /another site/, 'a signer at the page\'s own origin is refused');
  throws(() => signerWindow({ url: 'http://signer.example/', win }), /https/, 'a signer over plain http (not this machine) is refused');
  // another SITE, not only another origin (until 1 Dec 2026 only the page's own origin was refused)
  const winAt = origin => ({ ...win, location: { origin } });
  throws(() => signerWindow({ url: 'https://signer.kb.example/', win }), /another site/, 'a signer on a subdomain of the page\'s site is refused');
  throws(() => signerWindow({ url: 'https://signer.ar.io/', win: winAt('https://kaspa.ar.io') }), /another site/, 'a signer at another <name>.ar.io while the browser is on ar.io is refused (ar.io is not a public suffix: one site)');
  throws(() => signerWindow({ url: 'https://abcd.turbo-gateway.com/', win: winAt('https://efgh.turbo-gateway.com') }), /another site/, '...and so is another sandbox subdomain of the same gateway');
  throws(() => signerWindow({ url: 'https://b.co.uk/', win: winAt('https://a.co.uk') }), /another site/, 'a suffix the bundled list lacks (co.uk) counts as the same site: if unsure, refused');
  ok(!!signerWindow({ url: 'https://signer.arweave.net/', win: winAt('https://kaspa.ar.io') }) && !!signerWindow({ url: 'https://signer-kb.pages.dev/', win: winAt('https://aqalaton.github.io') })
    && !!signerWindow({ url: 'https://other.github.io/', win: winAt('https://aqalaton.github.io') }) && !!signerWindow({ url: 'http://127.0.0.1:5196/', win: winAt('http://localhost:5173') }),
    'other sites are taken: arweave.net for a browser on ar.io; <project>.pages.dev and another <account>.github.io (public suffixes); 127.0.0.1 for localhost');
  {
    const { siteOf } = await import('../src/browser/site.js');
    ok(siteOf('Kaspa.AR.io.') === 'ar.io' && siteOf('a.b.arweave.net') === 'arweave.net' && siteOf('aqalaton.github.io') === 'aqalaton.github.io' && siteOf('x.y.pages.dev') === 'y.pages.dev' && siteOf('[::1]') === '[::1]' && siteOf('localhost') === 'localhost',
      'siteOf: the registrable domain by the bundled suffixes, else the last label (ar.io, arweave.net; github.io and pages.dev are suffixes; addresses are their own site)');
  }
  const w = signerWindow({ url: 'https://signer.example/s/', win });
  const fire = (data, source = pop, origin = 'https://signer.example') => { for (const l of listeners) if (l.t === 'message') l.f({ data, source, origin }); };
  const p = w.connect();
  ok(pop.url === 'https://signer.example/s/#from=' + encodeURIComponent('https://kb.example') && pop.name === 'kb-signer', 'the signer window is opened at its address, told which origin opened it');
  fire({ kbs: 1, type: 'ready' }, pop, 'https://evil.example');
  await new Promise(r => setTimeout(r, 20));
  ok(posted.length === 0, '"ready" from another origin is ignored');
  fire({ kbs: 1, type: 'ready' }, { other: true });
  await new Promise(r => setTimeout(r, 20));
  ok(posted.length === 0, '"ready" from another window is ignored');
  fire({ kbs: 1, type: 'ready' });
  await new Promise(r => setTimeout(r, 20));
  ok(posted.length === 1 && posted[0].o === 'https://signer.example' && posted[0].m.type === 'hello', 'once the signer is ready, the page says hello, to the signer\'s origin only');
  fire({ kbs: 1, type: 'hello', id: posted[0].m.id, address: THEM }, pop, 'https://evil.example');
  fire({ kbs: 1, type: 'hello', id: posted[0].m.id, address: ME });
  ok(await p === ME && w.address === ME, 'the address comes from the signer window (an answer from another origin was ignored)');
  const sp = w.signTx('{"tx":1}', { app: 'canvas', lane: LANE });
  await new Promise(r => setTimeout(r, 20));
  ok(posted[1].m.type === 'sign' && posted[1].m.tx === '{"tx":1}' && posted[1].m.lane === LANE && posted[1].o === 'https://signer.example', 'an order goes to the signer\'s origin only');
  fire({ kbs: 1, type: 'signed', id: posted[1].m.id, error: 'you cancelled it' });
  await rejects(sp, /cancelled/, 'the person cancelling in the signer window reaches the page as a refusal');
  pop.closed = true;
  await new Promise(r => setTimeout(r, 600));
  await rejects(w.signTx('{}'), /not open/, 'with the signer window closed, nothing is asked: the page must get a click to open it again');
  ok(!w.isOpen(), '  and the wallet says it is not open');
}

// ---- 6. where the signer window has a process of its own (engine.js signerWindowWarning): desktop Chromium and desktop Firefox; not WebKit
{
  const { signerWindowWarning } = await import('../src/browser/engine.js');
  ok(signerWindowWarning({ engine: 'chromium', version: 140 }) === null && signerWindowWarning({ engine: 'gecko' }, 'Mozilla/5.0 (Windows NT 10.0) Gecko/20100101 Firefox/161.0') === null, 'desktop Chromium and desktop Firefox: no warning on the signer window');
  ok(/Safari/.test(signerWindowWarning({ engine: 'webkit' }, '')) && /Firefox for Android/.test(signerWindowWarning({ engine: 'gecko' }, 'Mozilla/5.0 (Android 14; Mobile) Firefox/140.0')) && !!signerWindowWarning({ engine: 'chromium-android', version: 140 }), 'WebKit, Firefox for Android and Chrome on Android: warned');
}

if (fails) { console.log(fails + ' FAILED'); process.exit(1); }
console.log('all signer tests passed');
process.exit(0);
