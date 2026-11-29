// The browser's `kasia` ability (README.md, Kasia): for an app whose record lists it, and after the person allows it, the browser follows the chain
// for Kasia messages (src/browser/kasia-scan.js), opens the ones sealed for the person's key (the key never leaves this page), and streams them to
// the app; and it seals and sends the app's handshakes and messages after showing the person what goes to whom.
import { createKasiaScan, readScanned } from './kasia-scan.js';
import { seal, open, fromHex, xOnlyOfAddress, handshakePayload, commPayload, handshakeJson, ALIAS } from './kasia.js';

export const RESUME_MAX_MS = 20 * 60 * 1000;    // a page closed longer than this starts at the chain's tip again (older blocks are too much to read)
export const HANDSHAKE_SOMPI = 20_000_000n;     // 0.2 KAS paid to the recipient with a handshake, as Kasia does (its minimum)
export const TEXT_MAX = 16000;                  // characters in one message (Kasia's payload limit is 17.7 KB)

/** Why the browser refuses to send this Kasia request for an app, or null. `r`: { kind, to, alias, theirAlias?, text? } */
export function kasiaRefusal(r) {
  if (!r || (r.kind !== 'handshake' && r.kind !== 'comm')) return 'only handshakes and messages can be sent';
  try { xOnlyOfAddress(r.to); } catch (e) { return 'the recipient: ' + e.message; }
  if (!ALIAS.test(String(r.alias))) return 'an alias is 12 hex characters';
  if (r.kind === 'handshake' && r.theirAlias != null && !ALIAS.test(String(r.theirAlias))) return 'their alias is 12 hex characters';
  if (r.kind === 'comm' && (typeof r.text !== 'string' || !r.text.length || r.text.length > TEXT_MAX)) return 'a message is 1 to ' + TEXT_MAX + ' characters';
  return null;
}

/** The payload bytes and payments for an allowed request. */
export function kasiaPayload(r) {
  const x = xOnlyOfAddress(r.to);
  if (r.kind === 'handshake') return { payload: handshakePayload(seal(x, handshakeJson({ alias: r.alias.toLowerCase(), theirAlias: r.theirAlias ? r.theirAlias.toLowerCase() : null }))), payments: [{ address: r.to, amount: HANDSHAKE_SOMPI }] };
  return { payload: commPayload(r.alias.toLowerCase(), seal(x, r.text)), payments: [] };
}

/**
 * Follow the chain for one person's Kasia messages. `store`: { get(), set(v) } for where it read to (resumes if recent). Posts to the app:
 *   { type: 'kasia.msg', msg: { txId, time, kind, from|to, text?, alias?, mine|sent } }   and   { type: 'kasia.gone', txIds }
 */
export async function hostKasia({ rpc, me, privateKeyHex, post, store, onStatus = () => {}, log = () => {} }) {
  const secret = fromHex(privateKeyHex), seen = new Set();
  let start = null, resumed = false;
  try { const s = store.get(); if (s && typeof s.hash === 'string' && Date.now() - s.at < RESUME_MAX_MS) { start = s.hash; resumed = true; } } catch { /* start fresh */ }
  if (!start) start = (await rpc.getSink()).sink;
  const scan = createKasiaScan({ rpc, startHash: start,
    onMessage: m => {
      if (seen.has(m.txId)) return;                                   // a transaction seen again (the chain reordered): once is enough
      const r = readScanned(m, me, s => open(secret, s));
      if (!r) return;
      seen.add(m.txId);
      post({ kb: 1, type: 'kasia.msg', msg: { txId: m.txId, time: m.time, ...r } });
    },
    onGone: ids => { for (const id of ids) seen.delete(id); post({ kb: 1, type: 'kasia.gone', txIds: ids }); } });
  let stopped = false, polls = 0;
  onStatus({ phase: resumed ? 'reading Kasia messages since you were last here' : 'reading new Kasia messages from now on' });
  (async () => {
    while (!stopped) {
      try { await scan.poll(); polls++; store.set({ hash: scan.lastHash, at: Date.now() }); onStatus({ phase: 'live', polls, resumed }); }
      catch (e) { log('kasia scan: ' + (e.message || e)); }
      await new Promise(r => setTimeout(r, 1000));
    }
  })();
  return { stop() { stopped = true; } };
}
