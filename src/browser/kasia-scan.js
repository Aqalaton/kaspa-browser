// Kasia messages straight from the chain, with no indexer (README.md, Kasia). Like Kasia's own live path, it follows the chain's accepted
// transactions and keeps those whose payload starts with `ciph_msg:`. The sender is the address of the coin the first input spends; the
// recipients are the outputs' addresses. Then `tryOpen` (src/browser/kasia.js open, with the user's key, in the browser's page) decides which
// are the user's: a message opens only with the key it was sealed for.
// No history beyond what the node still holds and this page reads: an indexer is what keeps older messages, and none is needed to read live.
import { parsePayload, fromHex } from './kasia.js';

const PREFIX_HEX = '636970685f6d73673a';                // "ciph_msg:"

/**
 * createKasiaScan({ rpc, startHash, onMessage(m), onGone(txIds) })  m = { txId, block, time, sender, outputs: [address], parsed }
 *   poll() -> { blocks }       read new chain blocks (a reorganisation first withdraws the messages of the blocks that went away)
 *   lastHash                   where it has read to (keep it to resume later)
 */
export function createKasiaScan({ rpc, startHash, onMessage = () => {}, onGone = () => {} }) {
  let lastHash = startHash;
  const byBlock = new Map();                           // block hash -> [txId]: what to withdraw if the block leaves the chain
  const order = [];                                    // block hashes read, oldest first (a bounded memory for withdrawals)
  async function poll() {
    const r = await rpc.getVirtualChainFromBlockV2({ startHash: lastHash, dataVerbosityLevel: 'Full', minConfirmationCount: 0 });
    const removed = r.removedChainBlockHashes || [];
    if (removed.length) { const gone = []; for (const h of removed) { gone.push(...(byBlock.get(h) || [])); byBlock.delete(h); } if (gone.length) onGone(gone); }
    const blocks = r.chainBlockAcceptedTransactions || [];
    for (const cb of blocks) {
      const hdr = cb.chainBlockHeader, ids = [];
      for (const t of cb.acceptedTransactions || []) {
        const p = String(t.payload || '').toLowerCase();
        if (!p.startsWith(PREFIX_HEX)) continue;
        let parsed; try { parsed = parsePayload(fromHex(p)); } catch { continue; }
        if (!parsed) continue;
        const e = t.inputs && t.inputs[0] && t.inputs[0].verboseData && t.inputs[0].verboseData.utxoEntry;
        const sender = (e && e.verboseData && e.verboseData.scriptPublicKeyAddress) || null;
        const outputs = (t.outputs || []).map(o => (o.verboseData && o.verboseData.scriptPublicKeyAddress) || null).filter(Boolean);
        const txId = t.verboseData && t.verboseData.transactionId;
        if (!txId || !sender) continue;
        ids.push(txId);
        onMessage({ txId, block: hdr.hash, time: Number(hdr.timestamp), sender, outputs, parsed });
      }
      if (ids.length) byBlock.set(hdr.hash, ids);
      order.push(hdr.hash); if (order.length > 20000) byBlock.delete(order.shift());
      lastHash = hdr.hash;
    }
    return { blocks: blocks.length };
  }
  return { poll, get lastHash() { return lastHash; } };
}

/**
 * What a scanned Kasia message means to the holder of `me` with `open(sealed) -> text` (throws if not for them):
 *   { mine: true, kind, from, to, text, alias? }   sealed for me: a handshake (text is its JSON), a message (comm), a payment (JSON)
 *   { sent: true, kind, to, alias? }               sent by me (sealed for the other side: I cannot open it, the app knows what it said)
 *   null                                           not mine
 * `to` for a handshake or payment is the first output that is not the sender, as Kasia reads it.
 */
export function readScanned(m, me, open) {
  const { parsed } = m, kind = parsed.kind;
  if (!['handshake', 'comm', 'payment', 'legacy'].includes(kind)) return null;
  const to = m.outputs.find(a => a !== m.sender) || null;
  if (m.sender === me) return { sent: true, kind, to, ...(parsed.alias ? { alias: parsed.alias } : {}) };
  if ((kind === 'handshake' || kind === 'payment') && to !== me) return null;      // Kasia: received only if I am the recipient
  let text; try { text = open(parsed.sealed); } catch { return null; }
  return { mine: true, kind: kind === 'legacy' ? 'handshake' : kind, from: m.sender, to: me, text, ...(parsed.alias ? { alias: parsed.alias } : {}) };
}
