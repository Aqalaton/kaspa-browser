// Signing with a key that is not in this page (docs/signer.md): the signer window on a site of its own (popsigner.js) or a wallet extension
// (extsigner.js). Both are "outside wallets": { kind, label, address, connect(), signTx(safeJson, meta) -> signed safe JSON, isOpen(), close() }.
// This page builds the order's transaction (sender.js with `sign`), hands it over unsigned, and takes back only the signatures, after checking that
// the signed transaction is the one it handed over (src/signer/txcheck.js takeSignatures) and that every signature checks against the coin it
// spends, signing everything (SIGHASH_ALL: a signature that left the outputs open could have them changed after it).
import { takeSignatures, parseSafeTx, nodeShape } from '../signer/txcheck.js';
import { checkInput, plainSigOf } from '../chain/sigcheck.js';

/** Put signature scripts (from takeSignatures) into a parsed unsigned transaction, checking each; returns the signed safe JSON. Throws on a bad one. */
export function withSignatures(unsignedJson, sigs) {
  const t = parseSafeTx(unsignedJson);
  sigs.forEach((s, i) => { t.inputs[i].signatureScript = s; });
  const n = nodeShape(t);
  for (let i = 0; i < t.inputs.length; i++) {
    const g = plainSigOf(sigs[i]);
    if (!g || g.type !== 0x01) throw new Error('the signer signed input ' + i + ' without covering the whole transaction (SIGHASH_ALL), so it is not sent');
    if (checkInput(n, i) !== 'ok') throw new Error('the signer\'s signature for input ' + i + ' does not check against the coin it spends, so it is not sent');
  }
  return JSON.stringify(t);
}

/**
 * The `sign` function a sender (sender.js createSender) takes, for an outside wallet: `meta` (app name, lane) goes with each request, for the signer
 * to show. The signed transaction is this page's own, with the signer's signatures put in.
 */
export const signWith = (kaspa, wallet, meta) => async (tx, { fee }) => {
  const json = tx.serializeToSafeJSON();
  const signed = await wallet.signTx(json, { ...meta, fee: String(fee) });
  return kaspa.Transaction.deserializeFromSafeJSON(withSignatures(json, takeSignatures(json, signed)));
};

/**
 * Messages from other windows (an app's frame, the signer window) reach only this page's own handlers. Some wallet extensions' content scripts
 * relay every message posted to the page's window to the wallet, without asking which window posted it (Kastle's, 30 Nov 2026), so an app's frame
 * could post a wallet request "as" this page. A listener in the capture phase on the window runs before them (capture listeners at the target run
 * first) and stops the event once this page's handlers have had it. Messages the page posts to itself (an extension's own provider and content
 * script talk that way) are left alone.
 */
const handlers = new Set();
let installed = false;
export function onOtherWindowMessage(fn, win = window) {
  handlers.add(fn);
  if (!installed) {
    installed = true;
    win.addEventListener('message', e => {
      if (e.source === win) return;
      e.stopImmediatePropagation();
      for (const h of handlers) { try { h(e); } catch (err) { console.error(err); } }
    }, true);
  }
  return () => handlers.delete(fn);
}
