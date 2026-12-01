// The browser's side of the signer window, in a real browser (tools/signer-e2e.mjs bundles this with esbuild and serves it from one site, the
// signer from another). It holds no key: it opens the signer window, gets the address, builds lane orders for that address from a made-up coin
// (nothing is sent anywhere), and has the signer sign them. Buttons, so each step is a real click (a pop-up opens only from one).
import { loadKaspa } from '../src/chain/sdk.js';
import { signerWindow } from '../src/browser/popsigner.js';
import { signWith } from '../src/browser/outside.js';
import { encodeOrder } from '../src/chain/sender.js';
import { parseSafeTx } from '../src/signer/txcheck.js';

const LANE = '73fac52e00000000000000000000000000000000';
const params = new URLSearchParams(location.search);
const w = signerWindow({ url: params.get('signer'), network: 'testnet-10', features: params.get('noopener') ? 'popup,noopener' : 'popup,width=460,height=720' });
const out = document.getElementById('out');
const log = (k, v) => { window.__e2e = { ...(window.__e2e || {}), [k]: v }; out.textContent = JSON.stringify(window.__e2e, null, 1); };
let kaspa = null, n = 0, last = null;   // last: the address logged in last (orders are still built for it after the window closes)

document.getElementById('connect').onclick = async () => {
  try { last = await w.connect(); log('address', last); } catch (e) { log('address', 'ERROR ' + e.message); }
};
// an order for the signer to sign; `kind`: 'paint' (fine), 'steal' (its output pays someone else), 'cancel' (the test clicks Cancel)
async function order(kind) {
  if (!kaspa) kaspa = await loadKaspa();
  const me = w.address || last;
  const coin = { address: me, outpoint: { transactionId: (++n).toString(16).padStart(2, '0').repeat(32), index: 0 }, amount: 100000000n, scriptPublicKey: kaspa.payToAddressScript(me), blockDaaScore: 5n, isCoinbase: false };
  const to = kind === 'steal' ? new kaspa.PrivateKey('33'.repeat(32)).toKeypair().toAddress('testnet-10').toString() : me;
  const tx = kaspa.createTransaction([coin], [{ address: to, amount: 99990000n }], 0n, encodeOrder({ t: 'paint', x: n, y: 2, c: 3 }), kaspa.ComputeCommit.fromComputeBudget(11), 1);
  tx.subnetworkId = LANE;
  try {
    const signed = await signWith(kaspa, w, { app: 'canvas', lane: LANE })(tx, { fee: 10000n });
    const t = parseSafeTx(signed.serializeToSafeJSON());
    log(kind, { ok: true, id: signed.id, sameId: signed.id === tx.id, lane: t.subnetworkId, sig: t.inputs[0].signatureScript.length });
  } catch (e) { log(kind, { ok: false, error: e.message }); }
}
for (const k of ['paint', 'steal', 'cancel']) document.getElementById(k).onclick = () => order(k);
log('page', location.origin);
