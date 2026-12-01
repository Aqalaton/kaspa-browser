// Checking the chain itself, not only the node passing it on . No rule change.
//
// A page now and then takes one of the chain blocks it has just played, at random, asks its node for that block's full header, and checks it:
//   - the header's hash, recomputed from its fields, is the block's hash (so the fields are the ones the block was mined with);
//   - its proof of work meets the target its `bits` name (Kaspa's kHeavyHash, through the SDK's PoW);
//   - it names the previous chain block the page played as a parent (the blocks link up);
//   - its target is not far easier than the others seen (a fake branch mined at an easy target of its own stands out).
// A node that invents blocks is caught within seconds. What a header alone does NOT check: that the LIST of an app's orders a node or feed hands over
// is the list the block commits to. That commitment is KIP-21's sequencing hash over lanes (the header's seqCommit), and the lane check checks the
// list against it with a lane proof at a later header verified here (src/chain/lanefeed.js createLaneCheck), plus the second node's view of the
// chain (src/browser/host.js). Cost: one header (about 7 KB) every SAMPLE_MS.
export const SAMPLE_MS = 5000;
export const EASY_FACTOR = 4n;                 // a target more than this many times easier than the median seen is refused

const num = v => (typeof v === 'bigint' ? v : BigInt(v));

/** Check one header as the node gave it ({hash, version, parentsByLevel, ...}) against the hash it should have. Resolves to { ok, why?, target }. */
export function verifyHeader(kaspa, hd, expectHash, prevHash = null) {
  try {
    const f = { version: hd.version, parentsByLevel: hd.parentsByLevel, hashMerkleRoot: hd.hashMerkleRoot, acceptedIdMerkleRoot: hd.acceptedIdMerkleRoot, utxoCommitment: hd.utxoCommitment,
      timestamp: num(hd.timestamp), bits: hd.bits, nonce: num(hd.nonce), daaScore: num(hd.daaScore), blueWork: hd.blueWork, blueScore: num(hd.blueScore), pruningPoint: hd.pruningPoint };
    const H = new kaspa.Header(f), re = H.finalize();
    if (re !== expectHash) return { ok: false, why: 'its header does not hash to the block\'s hash' };
    const pow = new kaspa.PoW(H), [work] = pow.checkWork(f.nonce);
    if (!work) return { ok: false, why: 'its proof of work does not meet its own target' };
    if (prevHash && !(hd.parentsByLevel && hd.parentsByLevel[0] || []).includes(prevHash)) return { ok: false, why: 'it does not name the previous chain block as a parent' };
    return { ok: true, target: pow.target };
  } catch (e) { return { ok: false, why: 'its header could not be read (' + String((e && e.message) || e).slice(0, 60) + ')' }; }
}

/**
 * The sampler. `recent()` returns the chain blocks the page played lately, oldest first ([{hash}]). `onLie(why)` is called when a header fails.
 * stats: { checked, bad, last }.
 */
export function createHeaderCheck({ rpc, kaspa, recent, onLie = () => {}, every = SAMPLE_MS }) {
  const stats = { checked: 0, bad: 0, last: null };
  const targets = [];
  let timer = null, busy = false;
  async function sample() {
    if (busy) return; busy = true;
    try {
      const list = recent();
      if (list.length < 4) return;
      const i = 1 + Math.floor(Math.random() * (list.length - 3));            // not the newest two: those may still be reorganised away
      const b = await rpc.getBlock({ hash: list[i].hash, includeTransactions: false });
      const r = verifyHeader(kaspa, b.block.header, list[i].hash, list[i - 1].hash);
      if (r.ok && targets.length >= 5) {
        const med = [...targets].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))[targets.length >> 1];
        if (r.target > med * EASY_FACTOR) { r.ok = false; r.why = 'its target is far easier than the chain\'s'; }
      }
      stats.checked++;
      if (r.ok) { targets.push(r.target); if (targets.length > 50) targets.shift(); stats.last = { hash: list[i].hash, ok: true }; }
      else { stats.bad++; stats.last = { hash: list[i].hash, ok: false, why: r.why }; onLie('a chain block (' + list[i].hash.slice(0, 12) + ') failed its header check: ' + r.why); }
    } catch (e) { /* the node did not answer: that says nothing about the block (a stall shows elsewhere) */ }
    finally { busy = false; }
  }
  return { stats, start() { if (!timer) timer = setInterval(sample, every); }, stop() { clearInterval(timer); timer = null; }, sample };
}
