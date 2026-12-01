// Recorded testnet-10 answers for the light client's tests, stored compactly: every hash once, headers' parents as indexes into that list.
// encodeFixture: tools/lightclient-bench.mjs --record. fixtureSource: a block source (src/chain/lightclient.js rpcSource's shape) replaying it.
const lc = h => String(h).toLowerCase();
const plain = v => (typeof v === 'bigint' ? String(v) : v);

export function encodeFixture({ startedAt, recordedAt, sinks, chains, blocks, reference }) {
  const hashes = [], at = new Map();
  const id = h => { h = lc(h); if (!at.has(h)) { at.set(h, hashes.length); hashes.push(h); } return at.get(h); };
  const out = [];
  for (const [hash, b] of blocks) {
    const hd = b.header, v = b.verbose;
    out.push([id(hash), hd.version, hd.parentsByLevel.map(l => l.map(id)), hd.hashMerkleRoot, hd.acceptedIdMerkleRoot, hd.utxoCommitment, plain(hd.timestamp), hd.bits,
      plain(hd.nonce), plain(hd.daaScore), typeof hd.blueWork === 'bigint' ? hd.blueWork.toString(16) : String(hd.blueWork), plain(hd.blueScore), id(hd.pruningPoint),
      v ? [id(v.sp), v.blues.map(id), v.reds.map(id), v.chain ? 1 : 0] : null]);
  }
  return { v: 1, network: 'testnet-10', startedAt, recordedAt, sinks: sinks.map(id), chains: chains.map(c => [id(c.from), c.added.map(id), c.removed.map(id)]), reference, hashes, blocks: out };
}

export function decodeFixture(fx) {
  const H = i => fx.hashes[i];
  const blocks = new Map();
  for (const r of fx.blocks) {
    const [h, version, pbl, hmr, aimr, uc, ts, bits, nonce, daa, bw, blue, pp, v] = r;
    blocks.set(H(h), {
      header: { hash: H(h), version, parentsByLevel: pbl.map(l => l.map(H)), hashMerkleRoot: hmr, acceptedIdMerkleRoot: aimr, utxoCommitment: uc, timestamp: ts, bits, nonce, daaScore: daa, blueWork: bw, blueScore: blue, pruningPoint: H(pp) },
      verbose: v ? { sp: H(v[0]), blues: v[1].map(H), reds: v[2].map(H), chain: !!v[3] } : null,
    });
  }
  return { startedAt: fx.startedAt, recordedAt: fx.recordedAt, reference: fx.reference, sinks: fx.sinks.map(H), chains: fx.chains.map(([f, a, r]) => ({ from: H(f), added: a.map(H), removed: r.map(H) })), blocks };
}

/** A block source over a decoded fixture; `edit(hash, header, verbose)` may change what it serves (attacks). Unknown blocks throw, like a node. */
export function fixtureSource(d, { blocks = d.blocks, sink = d.sinks[0], chains = d.chains } = {}) {
  const served = { headers: 0, maxTs: 0 };   // maxTs: the newest timestamp served (a replay's clock follows it)
  return {
    served,
    async block(h) {
      const b = blocks.get(lc(h));
      if (!b) throw new Error('cannot find header ' + lc(h).slice(0, 12));
      served.headers++; served.maxTs = Math.max(served.maxTs, Number(b.header.timestamp));
      return { header: { ...b.header, parentsByLevel: b.header.parentsByLevel.map(l => [...l]) }, verbose: b.verbose && { ...b.verbose } };
    },
    async chainFrom(h) {
      const c = chains.find(x => x.from === lc(h));
      if (!c) throw new Error('no chain answer recorded from ' + lc(h).slice(0, 12));
      return { added: [...c.added], removed: [...c.removed] };
    },
    async sink() { return sink; },
  };
}
