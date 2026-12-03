// A header light client for Kaspa: the chain a node shows is checked under Kaspa's own consensus rules, so a node that lies must out-mine the network
// instead of mining a few cheap headers. Design, numbers and what remains: docs/light-client.md. Plain JS; header hashing and kHeavyHash through the SDK.
//
// Two proofs, both from a trusted ANCHOR (the build's reference header, or a chain block this page verified on an earlier visit):
//
//  1. THE WORK PROOF (sparse, anchor -> tip). Every header names its nearest ancestors at every proof-of-work LEVEL (parentsByLevel; a block's level is
//     maxBlockLevel - bitlen(pow), so a level-L block is one whose kHeavyHash came out below 2^(maxBlockLevel-L): about one hash in 2^(256-maxBlockLevel+L)
//     does). Walking level-mu parents back from the tip to the anchor, and counting the level-mu blocks met, measures the hashes spent between them
//     (each one stands for 2^256 / min(target+1, 2^(maxBlockLevel-mu)) hashes) with about a hundred headers whatever the gap. The walk must reach the
//     anchor by hash (the tip descends from it), and the hashes counted must be at least 1/WORK_SLACK of what the network at the anchor's difficulty
//     makes in the time since the anchor (by this page's clock). This is the light-client half of Kaspa's pruning proof (consensus/src/processes/
//     pruning_proof), which compares the same per-level counts between two chains.
//
//  2. THE TIP STRETCH (dense, the last STRETCH_MS of the selected chain, every chain block): each header hashes to its block, meets its proof of work, names
//     the previous one as its selected parent and is consistent with it the way consensus makes them (DAA score, blue score and blue work grow by its
//     merge set; Kaspa's difficulty rule; timestamp after the past median time and not after this page's clock + 132 s); and the stretch carries at
//     least 1/WORK_SLACK of the chain work the anchor-era network puts on the selected chain in that time. Then it is followed live, block by block
//     (opt-in), or both proofs are made again every 10 minutes from the last pass (createLightClient says what that places).
//
// THE DIFFICULTY RULE, chain-only (difficulty.rs calculate_difficulty_bits, window.rs sampled_mergeset_iterator). Since Crescendo a block's `bits` come
// from a SAMPLED window: of the blocks its merge set adds in consensus order (the selected parent first), the one at DAA position p is a sample when
// p % 40 == 0 (10 BPS); the window is the 661 samples of most blue work in its selected-parent chain's merge sets; the new target is the window's average
// target (less its earliest-timestamp sample) x (latest - earliest timestamp) / 2,640 s. Two consequences a light client can check exactly or bound
// from chain blocks alone (the full window needs every merge set of the last 44 minutes: about 56 MB, see the doc):
//   - EXACT: a chain block whose DAA positions (selected parent's DAA score, its own] hold no multiple of 40 adds no sample, so its window IS its
//     selected parent's window and its bits MUST EQUAL its selected parent's bits (about 19 chain blocks in 20 on testnet-10).
//   - BOUND: when j samples enter, the average moves by at most j/660 of the targets' spread, and the duration grows only as far as the newest sample's
//     timestamp, which consensus keeps within 132 s of real time. So from a base block B, target(C) <= target(B) x (1 + j*SAMPLE_SPREAD/660) x
//     (1 + (latest chain timestamp up to C + 132 s - (timestamp(B) - 10 s)) / (E/2)): difficulty cannot fall faster than (claimed) time passes, and
//     claimed time cannot outrun this page's clock. (E/2: the bound assumes B's window lasted at least half the expected 2,640 s, i.e. blocks came at
//     most twice as fast as intended before B: true of any honest window.)
//
// WHAT THE NODE STILL SAYS UNCHECKED: the merge set's colouring (blues/reds: needs GHOSTDAG over the whole DAG), so blue score/work are checked as bounds;
// off-chain samples' own bits; the exact past median time (estimated from the chain blocks covering its sample positions).

export const NETS = {
  'testnet-10': { bps: 10, maxBlockLevel: 250 },
  mainnet: { bps: 10, maxBlockLevel: 225 },
};
export const DIFF_SAMPLE_RATE = 40;          // DIFFICULTY_WINDOW_SAMPLE_INTERVAL (4 s) x 10 BPS
export const DIFF_WINDOW = 661;              // DIFFICULTY_SAMPLED_WINDOW_SIZE = ceil(2641 / 4)
export const PMT_SAMPLE_RATE = 100;          // PAST_MEDIAN_TIME_SAMPLE_INTERVAL (10 s) x 10 BPS
export const PMT_WINDOW = 27;                // MEDIAN_TIME_SAMPLED_WINDOW_SIZE = ceil((2*132 - 1) / 10)
export const TS_TOLERANCE_MS = 132000;       // TIMESTAMP_DEVIATION_TOLERANCE: no header may be later than the clock + 132 s
export const MERGESET_LIMIT = 248;           // mergeset_size_limit at 10 BPS (2k, k = 124)
export const EXPECTED_WINDOW_MS = 100n * 40n * 660n;   // target_time_per_block x sample rate x (window - 1): E in calculate_difficulty_bits
export const SAMPLE_SPREAD = 0.2;            // how far an entering sample's target may stand from the window's (honest: < 1%)
export const WORK_SLACK = 4n;                // honest hash rate may fall to a quarter of the anchor's before the light client refuses the chain
export const CHAIN_SHARE = 0.5;              // share of the DAA blocks that are selected-chain blocks (testnet-10, measured 30 Nov 2026: 0.52)
export const STRETCH_MS = 60000;             // the dense stretch below the tip: about 330 chain blocks on testnet-10
export const FRESH_MS = 180000;              // the tip must be this recent by the page's clock
// THE TIP STILL MOVES (3 Dec 2026): the newest blocks of a verified run were the tip when verified, and testnet-10 reorganises its tip every few
// seconds. A block within this many DAA of the run's newest that the run does not list may have replaced one of them on an honest chain: onChain
// says 'unknown' there (judged by the verified target, as between passes), not 'no', which halted apps. A minute: as deep as save()'s anchor.
export const TIP_UNSETTLED_DAA = 600n;
export const LEVEL_COUNT = 40;               // the work proof counts between this and twice this many level-mu blocks (Poisson: an honest chain falls
                                             // below a quarter of its expected count about once in 10^9)
export const MIN_COUNT = 24;                 // fewer than this counted is too noisy to judge (the walk drops a level)
export const WALK_MARGIN = 4n;               // the level walk keeps this many of a level's blocks above the anchor before dropping a level
export const SP_WALK_BLOCKS = 16n;           // below a level this frequent (one block in 16), the walk follows selected parents
export const SHORT_GAP_MS = 300000;          // a work proof over a gap this short counts the selected chain's work, block by block (proveWork)
export const KEEP_MS = 300000;               // chain blocks kept (compactly) behind the verified tip: the past median time needs ~270 s

// ---------------------------------------------------------------- numbers
const TWO256 = 1n << 256n;
export const bitlen = x => (x <= 0n ? 0 : x.toString(2).length);
/** Uint256::from_compact_target_bits (math/src/lib.rs). */
export function targetOfBits(bits) {
  bits = Number(bits) >>> 0;
  const e = bits >>> 24;
  let m = bits & 0xffffff, sh = 0;
  if (e <= 3) m = m >>> (8 * (3 - e)); else sh = 8 * (e - 3);
  return m > 0x7fffff ? 0n : BigInt(m) << BigInt(sh);
}
/** Uint256::compact_target_bits (math/src/lib.rs). */
export function bitsOfTarget(t) {
  t = BigInt(t);
  let size = Math.ceil(bitlen(t) / 8);
  let c = size <= 3 ? Number((t << BigInt(8 * (3 - size))) & 0xffffffffn) : Number((t >> BigInt(8 * (size - 3))) & 0xffffffffn);
  if (c & 0x00800000) { c >>>= 8; size += 1; }
  return (c | (size << 24)) >>> 0;
}
/** calc_work (difficulty.rs): 2^256 / (target + 1), as consensus computes it. */
export const workOfTarget = t => ((TWO256 - 1n - BigInt(t)) / (BigInt(t) + 1n)) + 1n;
export const workOfBits = bits => workOfTarget(targetOfBits(bits));
/** calc_level_from_pow (consensus/pow/src/lib.rs). */
export const levelOf = (pow, maxBlockLevel) => Math.max(0, maxBlockLevel - bitlen(BigInt(pow)));
/** Expected hashes behind one block of level >= mu mined at `target`. */
export const levelWork = (mu, target, maxBlockLevel) => {
  const lim = 1n << BigInt(Math.max(0, maxBlockLevel - mu));
  const t1 = BigInt(target) + 1n;
  return TWO256 / (t1 < lim ? t1 : lim);
};
/** Sample positions (multiples of `rate`) in the DAA range (lo, hi]. */
export const samplesIn = (lo, hi, rate) => (BigInt(hi) / BigInt(rate)) - (BigInt(lo) / BigInt(rate));
const big = v => (typeof v === 'bigint' ? v : BigInt(v));
const hexWork = v => {
  if (typeof v === 'bigint') return v;
  const w = String(v ?? '').replace(/^0x/i, '');
  if (!/^[0-9a-f]+$/i.test(w)) throw new Error('blue work unreadable');
  return BigInt('0x' + w);
};
const lc = h => String(h || '').toLowerCase();

// ---------------------------------------------------------------- headers
/** A node's header ({ hash?, version, parentsByLevel, ... }) in the light client's terms. Throws when unreadable. */
export function norm(hd, hash = hd && hd.hash) {
  if (!hd || !Array.isArray(hd.parentsByLevel)) throw new Error('header unreadable');
  return {
    hash: lc(hash), parents: hd.parentsByLevel.map(l => l.map(lc)), ts: Number(hd.timestamp), bits: Number(hd.bits) >>> 0,
    daa: big(hd.daaScore), blue: big(hd.blueScore), bw: hexWork(hd.blueWork), target: targetOfBits(hd.bits), raw: hd,
  };
}
/** Hash and proof of work of a header, through the SDK: { ok, why?, pow, level }. Frees what it makes. */
export function checkPow(kaspa, h, maxBlockLevel) {
  let H = null, P = null;
  try {
    const hd = h.raw;
    const f = { version: hd.version, parentsByLevel: hd.parentsByLevel, hashMerkleRoot: hd.hashMerkleRoot, acceptedIdMerkleRoot: hd.acceptedIdMerkleRoot, utxoCommitment: hd.utxoCommitment,
      timestamp: big(hd.timestamp), bits: hd.bits, nonce: big(hd.nonce), daaScore: big(hd.daaScore), blueWork: hd.blueWork, blueScore: big(hd.blueScore), pruningPoint: hd.pruningPoint };
    H = new kaspa.Header(f);
    if (lc(H.finalize()) !== h.hash) return { ok: false, why: 'its header does not hash to the block\'s hash' };
    P = new kaspa.PoW(H);
    const [ok, pow] = P.checkWork(f.nonce);
    if (!ok) return { ok: false, why: 'its proof of work does not meet its own target' };
    return { ok: true, pow: big(pow), level: levelOf(pow, maxBlockLevel) };
  } catch (e) { return { ok: false, why: 'its header could not be read (' + String((e && e.message) || e).slice(0, 60) + ')' }; }
  finally { try { P && P.free(); } catch { /* freed */ } try { H && H.free(); } catch { /* freed */ } }
}

// ---------------------------------------------------------------- one chain step
/**
 * Is `c` a valid selected-chain child of `p`, by what consensus requires and a light client can see? `v`: c's merge set as the node states it
 * ({ sp, blues, reds }) or null. `nowMs`: this page's clock. Returns null or why not. (The difficulty BOUND and the past median time need the run:
 * createChainRun.)
 */
export function stepProblem(p, c, v, nowMs) {
  if (!(c.parents[0] || []).includes(p.hash)) return 'it does not name the previous chain block as a parent';
  if (v && lc(v.sp) !== p.hash) return 'its selected parent is not the previous chain block';
  if (c.ts > nowMs + TS_TOLERANCE_MS) return 'its timestamp is more than 132 s ahead of this page\'s clock';
  const dDaa = c.daa - p.daa, dBlue = c.blue - p.blue, dBw = c.bw - p.bw;
  const merged = v ? BigInt(v.blues.length + v.reds.length) : BigInt(MERGESET_LIMIT);
  if (dDaa < 1n || dDaa > merged || dDaa > BigInt(MERGESET_LIMIT)) return 'its DAA score does not follow its parent\'s by its merge set (' + dDaa + ')';
  if (dBlue < 1n || dBlue > merged) return 'its blue score does not follow its parent\'s (' + dBlue + ')';
  if (v && dBlue !== BigInt(v.blues.length)) return 'its blue score does not grow by its merge set\'s blues';
  // blue work grows by the work of each blue in the merge set: at least the selected parent's own; the others mined at about the same target
  const w = workOfTarget(p.target);
  if (dBw < w + ((dBlue - 1n) * w * 4n) / 5n) return 'its blue work grows by less than its blues\' work';
  if (dBw > (dBlue * w * 5n) / 4n + 1n) return 'its blue work grows by more than its blues\' work';
  // Kaspa's difficulty rule, exact part: no new sample, same window, same bits
  if (samplesIn(p.daa, c.daa, DIFF_SAMPLE_RATE) === 0n && c.bits !== p.bits) return 'its difficulty changed although its window did not (Kaspa\'s DAA rule)';
  return null;
}

/** The past median time of `c` estimated from chain blocks `kept` (sorted by DAA score, each { daa, ts, spDaa }): null while too few are known. */
export function pastMedianEstimate(kept, cDaa) {
  const ts = [];
  for (let p = (cDaa / BigInt(PMT_SAMPLE_RATE)) * BigInt(PMT_SAMPLE_RATE); ts.length < PMT_WINDOW; p -= BigInt(PMT_SAMPLE_RATE)) {
    if (p <= 0n) return null;
    // the chain block whose merge set holds DAA position p: spDaa < p <= daa
    let lo = 0, hi = kept.length - 1, at = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (kept[m].daa >= p) { at = m; hi = m - 1; } else lo = m + 1; }
    if (at < 0 || !(kept[at].spDaa < p)) return null;
    ts.push(kept[at].ts);
  }
  ts.sort((a, b) => a - b);
  const frame = Math.min(ts.length, 11), end = Math.ceil((ts.length + frame) / 2);
  let sum = 0; for (let i = end - frame; i < end; i++) sum += ts[i];
  return Math.floor((sum + Math.floor(frame / 2)) / frame);
}
export const PMT_SLACK_MS = 10000;   // merged blocks' timestamps vs the chain block that merged them

/**
 * A run of verified chain blocks: add(c, v) checks c against the last block and the run's history, then keeps it. `base`: the run's first block
 * (trusted: the anchor, or a block below the tip the work proof verified). Keeps compact entries for KEEP_MS behind the newest, and the hashes of
 * all (up to MAX_HASHES) to answer "is this block on the verified chain?".
 */
export const MAX_HASHES = 500000;            // about a day of chain blocks: 32 MB at most
export function createChainRun(base, { nowFn = () => Date.now() } = {}) {
  const entry = (c, spDaa) => ({ hash: c.hash, daa: c.daa, spDaa, ts: c.ts, bits: c.bits, target: c.target, bw: c.bw, blue: c.blue, raw: c.raw });
  let kept = [entry(base, base.daa - 1n)];
  let last = base, maxTs = base.ts;
  let bound = kept[0];                              // the difficulty bound's base block
  const hashes = new Map([[base.hash, base.daa]]); // every verified chain block: hash -> DAA score
  let firstDaa = base.daa;                          // the oldest DAA score whose chain block is still among `hashes`
  function add(c, v) {
    const why = stepProblem(last, c, v, nowFn());
    if (why) return why;
    const pmt = pastMedianEstimate(kept, c.daa);
    if (pmt !== null && c.ts <= pmt - PMT_SLACK_MS) return 'its timestamp is not after the past median time';
    // the difficulty bound from its base (rebased once a whole window has passed since it: the bound is then about the window, not the base)
    let j = samplesIn(bound.daa, c.daa, DIFF_SAMPLE_RATE);
    if (j > BigInt(DIFF_WINDOW)) { bound = kept[kept.length - 1]; j = samplesIn(bound.daa, c.daa, DIFF_SAMPLE_RATE); }
    const newest = Math.max(maxTs, c.ts);
    const growMs = BigInt(Math.max(0, newest + TS_TOLERANCE_MS - (bound.ts - 10000)));
    // target <= base x (1 + j*SPREAD/660) x (1 + grow / (E/2)), in integers (x 10^6 each)
    const avgPart = 1000000n + (j * BigInt(Math.round(SAMPLE_SPREAD * 1e6))) / 660n;
    const durPart = 1000000n + (growMs * 1000000n) / (EXPECTED_WINDOW_MS / 2n);
    if (c.target * 1000000n * 1000000n > bound.target * avgPart * durPart) return 'its target is easier than Kaspa\'s difficulty rule allows since ' + bound.hash.slice(0, 12) + ' (a branch easing its difficulty faster than time passes)';
    kept.push(entry(c, last.daa));
    hashes.set(c.hash, c.daa);
    last = c; maxTs = newest;
    // forget entries older than KEEP_MS (never the bound's base); their hashes stay known
    let drop = 0;
    while (drop < kept.length - 1 && kept[drop].ts < c.ts - KEEP_MS && kept[drop] !== bound) drop++;
    if (drop > 256) kept = kept.slice(drop);
    if (hashes.size > MAX_HASHES) {
      // forget the oldest 1000; "covers" then starts after them (a block there may be a chain block this run no longer lists)
      const it = hashes.entries(); let gone = firstDaa;
      for (let i = 0; i < 1000; i++) { const [h, daa] = it.next().value; hashes.delete(h); if (daa > gone) gone = daa; }
      firstDaa = gone + 1n;
    }
    return null;
  }
  /** Cut the run back to `hash` (a reorganisation: blocks after it left the chain). False when `hash` is not among the kept blocks. */
  function rewind(hash) {
    const i = kept.findIndex(e => e.hash === lc(hash));
    if (i < 0) return false;
    for (const e of kept.splice(i + 1)) hashes.delete(e.hash);
    const e = kept[i];
    last = { hash: e.hash, daa: e.daa, ts: e.ts, bits: e.bits, target: e.target, bw: e.bw, blue: e.blue, parents: [], raw: e.raw };
    maxTs = Math.max(...kept.map(x => x.ts));
    if (!kept.includes(bound)) bound = kept[0];
    return true;
  }
  /** Chain work of the kept blocks after the last one at or before timestamp `fromTs`, and the time they span. */
  function workSince(fromTs) {
    let s = 0n, i = kept.length - 1;
    for (; i > 0 && kept[i - 1].ts >= fromTs; i--) s += workOfTarget(kept[i].target);
    if (i > 0) s += workOfTarget(kept[i].target), i--;
    return { work: s, spanMs: kept[kept.length - 1].ts - kept[i].ts, blocks: kept.length - 1 - i };
  }
  return {
    add, rewind, workSince,
    has: h => hashes.has(lc(h)),
    /** a DAA score inside the verified range: a chain block there must be in the run */
    covers: daa => BigInt(daa) >= firstDaa && BigInt(daa) <= last.daa,
    get last() { return last; }, get kept() { return kept; }, get size() { return hashes.size; },
    /** every verified chain block still listed: hash -> DAA score (read only) */
    get hashes() { return hashes; }, get firstDaa() { return firstDaa; },
  };
}

// ---------------------------------------------------------------- sources
/** A block source over the SDK's RpcClient: block(hash) -> { header, verbose }, chainFrom(hash) -> { added, removed }, sink() -> hash. */
export function rpcSource(rpc) {
  return {
    url: rpc.url || null,                                              // which node: the tip's `from` (host.js pinAnswer)
    async block(hash) {
      const b = (await rpc.getBlock({ hash, includeTransactions: false })).block;
      const v = b.verboseData;
      return { header: b.header, verbose: v ? { sp: v.selectedParentHash, blues: v.mergeSetBluesHashes || [], reds: v.mergeSetRedsHashes || [], chain: !!v.isChainBlock } : null };
    },
    async chainFrom(hash) {
      const r = await rpc.getVirtualChainFromBlock({ startHash: hash, includeAcceptedTransactionIds: false });
      return { added: r.addedChainBlockHashes || [], removed: r.removedChainBlockHashes || [] };
    },
    async sink() { return (await rpc.getSink()).sink; },
  };
}

// ---------------------------------------------------------------- the work proof
/**
 * Walks from `tipHash` back to the anchor by level parents, verifying every header met; counts the level-mu blocks. Returns { ok, why?, work (hashes
 * counted), need (hashes required), mu, counted, headers, connected, tip } . `anchor`: a normalised header (trusted), with `level`.
 */
export async function proveWork({ kaspa, source, anchor, tipHash, nowMs = Date.now(), network = 'testnet-10', slack = WORK_SLACK, count = LEVEL_COUNT, mu: muAt = null }) {
  const L = (NETS[network] || NETS['testnet-10']).maxBlockLevel;
  const cache = new Map();
  let fetched = 0;
  const get = async hash => {
    hash = lc(hash);
    if (cache.has(hash)) return cache.get(hash);
    const b = await source.block(hash); fetched++;
    const h = norm(b.header, hash), pw = checkPow(kaspa, h, L);
    if (!pw.ok) throw ruleError('header ' + hash.slice(0, 12) + ': ' + pw.why);
    h.level = pw.level; h.verbose = b.verbose;
    cache.set(hash, h); return h;
  };
  const tip = await get(tipHash);
  const gapMs = Math.max(0, nowMs - anchor.ts);
  // what the network at the anchor's difficulty does in the gap: 10 blocks a second of work(anchor) each
  const bps = BigInt((NETS[network] || NETS['testnet-10']).bps);
  const need = (workOfTarget(anchor.target) * bps * BigInt(gapMs)) / 1000n / slack;
  // the counting level: about `count` level-mu blocks expected in the gap (never below the level every block has)
  const expected = (workOfTarget(anchor.target) * bps * BigInt(Math.max(gapMs, 1000))) / 1000n;
  let mu = 0;
  while (mu < L && expected / levelWork(mu + 1, anchor.target, L) >= BigInt(count)) mu++;
  if (muAt !== null) mu = muAt;                                         // tests: the level to count at
  // A level-mu parent of the block we are at: the one of most blue work (fetching all of them: there are seldom more than two).
  const best = async (h, lvl) => {
    const list = h.parents[lvl] || [];
    if (!list.length) return null;
    const hs = await Promise.all(list.map(get));
    return hs.reduce((a, b) => (b.bw > a.bw || (b.bw === a.bw && b.hash > a.hash) ? b : a));
  };
  const namesAnchor = h => h.parents.some(l => l.includes(anchor.hash));
  const fail = why => ({ ok: false, why, work, need, mu, counted, headers: fetched, connected: false, tip, walk });
  // ASKED AHEAD, ONE LEVEL DOWN (3 Dec 2026): the walk asks for one header at a time, and a level drop (the next level-lvl parent too close to the
  // anchor) cost one more round trip for the level below. Through a shared source (memoSource) the level below is asked for at the same time once
  // the walk is near a drop. Only the node's answer is fetched ahead: the walk checks every header it uses (get: hash, proof of work) when it uses
  // it, and a header asked ahead but never used is never judged (so asking ahead cannot refuse a chain the walk would have taken).
  const ahead = (h, l) => { if (!source.shared || l < 0) return; for (const p of h.parents[l] || []) if (!cache.has(lc(p))) source.block(p).catch(() => null); };
  const walk = { steps: 0, drops: 0, sp: 0 };
  // ... and the node's list of chain blocks from the anchor up (nodes give about the first 2,500), asked for at once: the selected-parent walk near the
  // anchor (below) is about 60 round trips, one header at a time, after a gap of an hour or more. Also only a shortcut, checked as above.
  const fromAnchor = source.shared && typeof source.chainFrom === 'function' ? source.chainFrom(anchor.hash).then(r => (r.added || []).map(lc), () => []) : null;
  let cur = tip, lvl = mu, counted = 0, work = 0n, steps = 0;
  if (cur.hash === anchor.hash) return { ok: gapMs < FRESH_MS, why: gapMs < FRESH_MS ? undefined : 'the tip is the anchor itself, and old', work: 0n, need, mu, counted: 0, headers: fetched, connected: true, tip, walk };
  // Level by level, staying WALK_MARGIN of that level's blocks above the anchor (a block that close may be beside it rather than after it), down to the
  // level where blocks come every SP_WALK_BLOCKS blocks; from there selected parents (the selected chain, which runs through the anchor when the anchor
  // was a chain block), and a small search of direct parents if it was not.
  const unit = workOfTarget(anchor.target);
  // (A header naming the anchor among its parents at any level proves the descent, but the walk goes on counting down to the anchor.)
  let connected = namesAnchor(cur);
  for (;;) {
    if (++steps > 20000) return fail('the walk to the anchor did not end');
    if (cur.bw <= anchor.bw) return fail('the chain does not descend from the anchor (the walk passed below it)');
    const lw = levelWork(lvl, anchor.target, L);
    if (lw <= unit * SP_WALK_BLOCKS) break;                              // close enough: the selected chain from here
    if (cur.bw < anchor.bw + lw * (WALK_MARGIN + 2n)) ahead(cur, lvl - 1);   // a drop is near: the level below, asked for at once (ASKED AHEAD)
    const next = await best(cur, lvl);
    if (next && next.level < lvl) return fail('header ' + next.hash.slice(0, 12) + ' is named a level-' + lvl + ' parent but its work is level ' + next.level);
    if (!next || next.bw < anchor.bw + lw * WALK_MARGIN) { lvl--; walk.drops++; continue; }
    if (lvl === mu) { counted++; work += levelWork(mu, next.target, L); }
    cur = next; walk.steps++; connected = connected || namesAnchor(cur);
  }
  // the selected chain down to the anchor. A SHORT gap (under about two minutes: a reload soon after the last visit, a re-check soon after a pass) has
  // no level sparse enough to count, so the walk is at the tip still: it then follows selected parents all the way to the anchor and counts the
  // chain work it meets instead (until 1 Dec 2026 it counted nothing there, and refused an honest node for "0.00%" of the work)
  const fromTip = cur === tip && counted === 0 && gapMs <= SHORT_GAP_MS;
  if (fromTip) connected = false;
  // ASKED AHEAD (2 Dec 2026): that walk asks for one selected parent at a time, up to 3,000 of them after a reload five minutes on (one round trip
  // each). Through a shared source (memoSource) the node's list of chain blocks since the anchor is asked for at once, and their headers in batches
  // from the tip down, ahead of the walk. Only a shortcut: the walk still checks every header it meets, and asks for any the list left out.
  let walking = true;
  if (fromTip && fromAnchor) (async () => {
    const l = await fromAnchor;                                         // (no list: the walk asks as it goes)
    for (let i = l.length; i > 0 && walking; i -= 64) await Promise.all(l.slice(Math.max(0, i - 64), i).map(h => source.block(h).catch(() => null)));
  })();
  // after the level walk: the chain blocks between the anchor and where it stopped (about half its DAA blocks are chain blocks), all at once
  else if (!connected && fromAnchor) fromAnchor.then(l => { const n = Math.min(l.length, Math.round(Number(cur.daa - anchor.daa) * 0.75) + 32); l.slice(0, n).forEach(h => { if (walking && !cache.has(h)) source.block(h).catch(() => null); }); });
  let chainWork = 0n;
  const above = [];
  try {
  while (!connected) {
    if (++steps > 20000) return fail('the walk to the anchor did not end');
    chainWork += workOfTarget(cur.target);
    const sp = cur.verbose && lc(cur.verbose.sp);
    if (!sp || !cur.parents[0].includes(sp)) return fail('the node gave no selected parent for ' + cur.hash.slice(0, 12));
    const p = await get(sp); walk.sp++;
    if (p.hash === anchor.hash || (fromTip ? (p.parents[0] || []).includes(anchor.hash) : namesAnchor(p))) { connected = true; if (p.hash !== anchor.hash) chainWork += workOfTarget(p.target); break; }
    if (p.bw <= anchor.bw) break;
    above.push(cur); cur = p;
  }
  } finally { walking = false; }
  // the anchor left the selected chain (a sink later merged rather than built on): search direct parents above it, a little
  if (!connected) {
    const seen = new Set(), queue = [...above.slice(-8), cur];
    while (queue.length && seen.size < 300 && !connected) {
      const h = queue.shift();
      if (seen.has(h.hash)) continue; seen.add(h.hash);
      if ((h.parents[0] || []).includes(anchor.hash)) { connected = true; break; }
      for (const ph of h.parents[0] || []) { let p = null; try { p = await get(ph); } catch (e) { if (e && e.rule) throw e; } if (p && p.bw > anchor.bw) queue.push(p); }
    }
    if (!connected) return fail('the chain does not descend from the anchor (no path of parents reaches it)');
  }
  const res = { work, need, mu, counted, headers: fetched, connected: true, tip, walk };
  if (fromTip) {
    // the short gap: every chain block in it was met; their work against what the anchor-era network puts on the selected chain (as the tip stretch)
    const needC = stretchNeed(anchor.target, gapMs, network, slack);
    if (chainWork < needC) return { ...res, ok: false, short: true, work: chainWork, need: needC, why: 'the chain since the anchor carries ' + ratio(chainWork, needC * slack) + ' of the chain work the network puts on the selected chain in that time (needs 1/' + slack + ')' };
    return { ...res, ok: true, work: chainWork, need: needC };
  }
  if (counted < MIN_COUNT && gapMs > 10 * 60000 && mu > 0) {
    // too few blocks counted to judge (bad luck, or a chain with little work): ask for a lower level (the walk caches what it met)
    if (count < 1000 && work < need) return proveWork({ kaspa, source: { block: async h => { const c = cache.get(lc(h)); return c ? { header: c.raw, verbose: c.verbose } : source.block(h); } }, anchor, tipHash, nowMs, network, slack, count: count * 2 })
      .then(r => ({ ...r, headers: r.headers + fetched }));
  }
  if (work < need) return { ...res, ok: false, short: true, why: 'the chain since the anchor carries ' + ratio(work, need * slack) + ' of the work the network made in that time (needs 1/' + slack + ')' };
  return { ...res, ok: true };
}
/** A rule the chain broke (as against a node that did not answer): the light client REFUSES the chain. */
export const ruleError = why => Object.assign(new Error(why), { rule: true });
/**
 * TOO LITTLE WORK IS NOT A BROKEN RULE (tenth review, 1 Dec 2026). A chain carrying less than 1/WORK_SLACK of the work the anchor-era network makes is
 * what a cheap branch looks like, but also what the honest chain looks like after the network's hash rate fell (a large miner leaving testnet): no
 * rule tells the two apart. It was 'refused', which halted every lane app for good (the anchor never moved) with no attacker at all. Now it makes the
 * client 'unavailable', saying both readings: the page then reads the lane under section 6.4's reference and signs nothing while the light client is
 * `required`, as when a node stays silent. That gives an attacker nothing: one who supplies both nodes can make the client unavailable anyway, by not
 * answering.
 */
export const SHORT_NOTE = " (the network's hash rate fell, or the nodes show a branch)";
export const shortError = why => Object.assign(new Error(why + SHORT_NOTE), { short: true });
const ratio = (a, b) => (b > 0n ? (Number((a * 10000n) / b) / 100).toFixed(2) + '%' : '-');

// ---------------------------------------------------------------- the tip stretch
/**
 * Fetches and verifies the selected chain below `tip` (a normalised, PoW-checked header) back STRETCH_MS, walking selected parents; returns
 * { run, headers } or throws why not. The stretch's first block becomes the run's base.
 */
export async function verifyStretch({ kaspa, source, tip, nowMs = Date.now(), nowFn = () => nowMs, network = 'testnet-10', anchor = null, stretchMs = STRETCH_MS, slack = WORK_SLACK, parallel = 64 }) {
  const L = (NETS[network] || NETS['testnet-10']).maxBlockLevel;
  let fetched = 0;
  const load = async hash => {
    const b = await source.block(hash); fetched++;
    const p = norm(b.header, hash), pw = checkPow(kaspa, p, L);
    if (!pw.ok) throw ruleError('chain block ' + p.hash.slice(0, 12) + ': ' + pw.why);
    p.level = pw.level; p.verbose = b.verbose;
    return p;
  };
  // Which blocks: the node's list of chain blocks from a block about `stretchMs` below the tip (one of the tip's level parents), fetched in parallel;
  // every link is then checked header by header below, so the list is only a shortcut. Without it, walk selected parents one by one.
  let chain = null;
  try {
    let from = null;
    // (3 Dec 2026) through a shared source the candidates are asked for at once, not one round trip per level; each is still checked as it is used
    if (source.shared) [...new Set(tip.parents.slice(1).map(l => l && l[0]).filter(Boolean))].slice(0, 16).forEach(h => source.block(h).catch(() => null));
    for (let lvl = 1; lvl < tip.parents.length && !from; lvl++) {     // each level up is about twice as far back
      const ph = (tip.parents[lvl] || [])[0];
      if (!ph) continue;
      let p; try { p = await load(ph); } catch { break; }
      if (anchor && p.bw <= anchor.bw) break;
      if (tip.ts - p.ts >= stretchMs) from = p;
    }
    if (from) {
      const r = await source.chainFrom(from.hash);
      const list = r.added.map(lc);
      // the tip may have left the chain since (the newest block or two often do): its selected parents down to the list
      let tail = [tip], at = list.indexOf(tip.hash);
      for (let i = 0; at < 0 && i < 30; i++) {
        const sp = tail[0].verbose && lc(tail[0].verbose.sp);
        if (!sp) break;
        at = list.indexOf(sp);
        if (at < 0) tail = [await load(sp), ...tail]; else at++;          // the list up to and including sp, then the tail
      }
      if (at >= 0) {
        // fetch from the tip down, a batch at a time, until a block at least stretchMs below the tip (the base)
        const hs = list.slice(0, at);
        let got = tail, end = hs.length;
        while (end > 0 && got[0].ts > tip.ts - stretchMs) {
          const start = Math.max(0, end - parallel);
          got = [...await Promise.all(hs.slice(start, end).map(load)), ...got];
          end = start;
        }
        let k = 0; while (k < got.length - 1 && got[k + 1].ts <= tip.ts - stretchMs) k++;
        chain = got[k].ts <= tip.ts - stretchMs ? got.slice(k) : [await load(lc(got[0].verbose && got[0].verbose.sp)), ...got];
      }
    }
  } catch { chain = null; }
  if (!chain) {
    chain = [tip];
    let h = tip;
    while (h.ts > tip.ts - stretchMs) {
      const sp = h.verbose ? lc(h.verbose.sp) : null;
      if (!sp) throw new Error('the node gave no selected parent for ' + h.hash.slice(0, 12));
      if (anchor && sp === anchor.hash) { chain.push(anchor); break; }
      h = await load(sp); chain.push(h);
    }
    chain.reverse();
  }
  const run = createChainRun(chain[0], { nowFn });
  for (let i = 1; i < chain.length; i++) {
    const why = run.add(chain[i], chain[i].verbose);
    if (why) throw ruleError('chain block ' + chain[i].hash.slice(0, 12) + ': ' + why);
  }
  if (nowMs - tip.ts > FRESH_MS) throw ruleError('the node\'s chain tip is ' + Math.round((nowMs - tip.ts) / 1000) + ' s old');
  if (anchor) {
    const ws = run.workSince(chain[0].ts);
    const need = stretchNeed(anchor.target, ws.spanMs, network, slack);
    if (ws.work < need) throw shortError('the last ' + Math.round(ws.spanMs / 1000) + ' s of the chain carry ' + ratio(ws.work, need * slack) + ' of the chain work the network makes in that time (needs 1/' + slack + ')');
  }
  return { run, headers: fetched, blocks: chain.length };
}
/** Chain work the anchor-era network puts on the selected chain in `spanMs`, divided by `slack`. */
export function stretchNeed(anchorTarget, spanMs, network = 'testnet-10', slack = WORK_SLACK) {
  const bps = (NETS[network] || NETS['testnet-10']).bps;
  const perSec = BigInt(Math.round(bps * CHAIN_SHARE * 1000));             // chain blocks per second x 1000
  return (workOfTarget(anchorTarget) * perSec * BigInt(Math.max(0, spanMs))) / 1000000n / slack;
}

// ---------------------------------------------------------------- the light client
/**
 * ONE FETCH PER BLOCK (2 Dec 2026): a pass's work proof and tip stretch asked the node for the same headers twice (after a reload, the work proof walks
 * the selected chain from the tip, through every block of the stretch). Within a pass, a block is now asked for once and its answer shared; each use
 * still hashes the header and checks its proof of work itself (norm, checkPow), so a shared answer is checked exactly as a fresh one. A failed
 * request is not kept (asked again next time).
 */
// close(): the pass is over (its proof failed): what is still running stops asking the node
export function memoSource(src) {
  const got = new Map();
  let closed = false;
  return { ...src, url: src.url, shared: true, close() { closed = true; }, block(hash) {
    if (closed) return Promise.reject(new Error('this pass is over'));
    const k = lc(hash);
    if (!got.has(k)) { const p = Promise.resolve().then(() => src.block(hash)); got.set(k, p); p.catch(() => got.delete(k)); }
    return got.get(k);
  } };
}

export const ANCHOR_KEY = network => 'kb.lc.' + network;
/** The anchor this page saved for `network` ({ hash, header }) or null. */
export function loadAnchor(storage, network) {
  try { const j = JSON.parse(storage.getItem(ANCHOR_KEY(network)) || 'null'); return j && /^[0-9a-f]{64}$/.test(j.hash) && j.header ? j : null; } catch { return null; }
}
export function saveAnchor(storage, network, a) {
  try { storage.setItem(ANCHOR_KEY(network), JSON.stringify(a, (k, v) => (typeof v === 'bigint' ? String(v) : v))); return true; } catch { return false; }
}

/**
 * The light client. `anchors`: candidate anchors, trusted ([{ hash, header, from }]: the page's saved one, the build's reference header); the newest
 * that verifies is used. status(): { state, why?, anchorFrom, proof, stretch, tip, target, passes, placed, retries, nextCheckMs, ... } where state is
 *   'starting';
 *   'verified'    the chain from an anchor to the node's tip checked out, and is being followed or re-checked;
 *   'refused'     the node's chain BROKE a rule (proof of work, Kaspa's difficulty rule, links): the node lies. Final:
 *                 nothing is tried again (a reload picks other nodes);
 *   'unavailable' it could not be checked (the node did not answer, no longer keeps the anchor's blocks, its tip stands still, or its chain carries
 *                 too little work since the anchor, which an honest drop in hash rate also does: shortError): nothing is known
 *                 meanwhile. It is tried again after RETRY_MS, doubling up to `reverifyMs` (30 s, 1, 2, 4, 8, then every 10 min), from the last block it
 *                 verified, and is 'verified' again once a check passes.
 * onChain(hash, daa?): 'yes' (a verified chain block), 'no' (its DAA score is inside a densely verified range, more than TIP_UNSETTLED_DAA below the
 *                 run's newest block, and it is not on it), 'unknown'.
 *
 * THE SECOND NODE (ninth review, 1 Dec 2026). A first node that stays silent made the client 'unavailable', and the page fell back to the weaker two-node
 * reference: so a dishonest first node could switch the light client off by not answering. `fallback()` gives another block source (the page's second
 * node): when every anchor is unavailable through `source`, the same check is made through it, and the client follows the node that verified. A broken
 * rule from either node is 'refused' as before. `required`: the light client CAN verify the chain here (it has on this page, or an anchor is younger than
 * ANCHOR_REACH_MS, so honest nodes still keep its blocks); the page then holds signing while it is not verified (src/browser/host.js chainHoldsSigning).
 * `retry()`: try again now (not at the back-off's next step), for a request to sign that waits.
 *
 * WHAT IS PLACED. Every chain block of every dense stretch this page verified (each pass's last minute, and every followed block), as long as the
 * next pass's work proof starts from inside it: the stretch up to that pass's anchor stays placed for HISTORY_MS (its blocks newer than the anchor
 * are let go: they were the newest when verified, and the newest may still have been reorganised). Between two passes (about 9 of every 10 minutes
 * in the default mode) only the work proof's sparse headers are seen, so a block there is 'unknown' and judged by the verified target alone.
 */
// `follow`: follow every chain block live (about 60-110 MB an hour on testnet-10: opt-in). Without it the client re-verifies every `reverifyMs` from the
// newest block it verified (a work proof over the minutes since, plus the last 60 s of chain: about 2 MB, so about 12 MB an hour at 10 minutes).
export const REVERIFY_MS = 600000;
export const RETRY_MS = 30000;               // the first retry after a check that could not be made; it doubles up to reverifyMs
export const RECHECK_DEPTH_MS = 20000;       // a re-check's work proof starts from the last pass's chain block this far below its tip (then 60 s below)
export const HISTORY_MS = 24 * 3600 * 1000;  // earlier passes' verified chain blocks are kept (placed) this long
export const ANCHOR_REACH_MS = 24 * 3600 * 1000;   // an anchor younger than this can be verified from (nodes keep about thirty hours of headers)
// EVER VERIFIED (eleventh review, 1 Dec 2026): `everVerified` (the loader passes it when this device saved an anchor, which it does only after a pass
// verified) keeps the client `required` however old its anchor is. Before, an anchor older than ANCHOR_REACH_MS made it optional: two nodes of one
// attacker could serve too little work, make it 'unavailable', and the two-node reference judged signing again, so the light client protected only
// people seen within the last day. Now such a device signs nothing until the client verifies; where it cannot (its anchors are older than nodes
// keep: `outOfReach`), the person is told, and Reset chain checks (reference.js resetChainChecks, which removes the anchor) is the deliberate way
// back to the two-node reference. A first visit with no saved anchor and a build header older than a day still gets that reference.
export function createLightClient({ kaspa, source, anchors, network = 'testnet-10', storage = null, nowFn = () => Date.now(), every = 10000, follow: following = false, reverifyMs = REVERIFY_MS, retryMs = RETRY_MS, fallback = () => null, everVerified = false,
  timers = { set: (f, ms) => setTimeout(f, ms), clear: t => clearTimeout(t) }, onRefuse = () => {}, log = () => {} }) {
  const L = (NETS[network] || NETS['testnet-10']).maxBlockLevel;
  const st = { state: 'starting', why: null, anchorFrom: null, proof: null, stretch: null, tip: null, target: null, followed: 0, headers: 0, ms: 0, passes: 0, placed: 0, retries: 0, nextCheckMs: null };
  let run = null, held = null, timer = null, busy = false, latest = null, stopped = false, failures = 0;   // latest: the newest verified anchor { hash, header, from }
  let active = source, verifiedOnce = false;                           // active: the node whose chain was verified (`source`, or `fallback()`'s)
  // earlier passes, still placed: { hashes (hash -> DAA score), lo, hi (the DAA range every chain block of which is in hashes), ts (of hi) }
  const passes = [];
  const stopAs = (state, why) => {
    st.state = state; st.why = why;
    if (run) held = run;                                               // the last verified pass: a re-check starts from it, and keeps it placed
    run = null;
    if (state === 'refused') {
      held = null; passes.length = 0; timers.clear(timer); timer = null; st.nextCheckMs = null;
      log('light client: REFUSED the node\'s chain: ' + why); onRefuse(why);
    }
  };
  const errText = e => String((e && e.message) || e);
  /** Keeps pass `r` placed up to `upTo` (the anchor the next pass's work proof started from: it links the two), and forgets passes past HISTORY_MS. */
  function keepPass(r, upTo) {
    const lo = r.firstDaa, hi = upTo.daa;
    if (hi >= lo) {
      const hashes = new Map();
      for (const [h, daa] of r.hashes) if (daa <= hi) hashes.set(h, daa);
      passes.push({ hashes, lo, hi, ts: upTo.ts });
    }
    let total = passes.reduce((s, p) => s + p.hashes.size, 0);
    while (passes.length && (passes[0].ts < nowFn() - HISTORY_MS || total > MAX_HASHES)) total -= passes.shift().hashes.size;
  }
  async function start() {
    const t0 = Date.now();
    const refused = [], unavailable = [];
    const prev = run || held;                                          // the last pass this page verified (a re-check starts from it)
    let list;
    try {
      if (latest) {
        // a RE-CHECK: the node's chain must descend from what this page verified. From the last pass's chain block RECHECK_DEPTH_MS below its tip (so
        // that pass stays placed up to there), then from the saved anchor a minute below it. The build's header is not tried again: a chain that does
        // not descend from blocks this page verified is not taken because it descends from an older one.
        list = [];
        const e = prev && [...prev.kept].reverse().find(x => x.ts <= prev.last.ts - RECHECK_DEPTH_MS);
        if (e && e.raw && e.hash !== latest.hash) list.push({ hash: e.hash, header: e.raw, from: latest.from });
        list.push(latest);
        list = list.map(a => ({ ...a, n: norm(a.header, a.hash) }));
      // THE NEWER ANCHOR (3 Dec 2026, made explicit and tested): the device's saved anchor and the build's shipped header are trusted alike (one
      // came with the page, the other was verified here), so the walk starts from the NEWER (a shorter gap: fewer headers to walk), and from the
      // other only if that one cannot be verified from. `required` (everVerified) does not depend on which.
      } else list = [...anchors].filter(Boolean).map(a => ({ ...a, n: norm(a.header, a.hash) })).sort((a, b) => b.n.ts - a.n.ts);
    } catch (e) { return stopAs('unavailable', 'an anchor could not be read: ' + errText(e)); }
    if (!list.length) return stopAs('unavailable', 'no anchor to start from');
    let got = null, from = null, via = null;
    const tryWith = async (src, who) => { for (const a of list) {
      const pw = checkPow(kaspa, a.n, L);
      if (!pw.ok) { unavailable.push(a.from + ': ' + pw.why); continue; }   // a broken anchor is ours to fix, not the node's lie
      a.n.level = pw.level;
      let source = null;
      try {
        source = memoSource(src);
        const tipHash = lc(await source.sink());
        const tp = Date.now(), nowP = nowFn();
        // BOTH PROOFS AT ONCE (3 Dec 2026): the tip stretch needs only the tip, so it is fetched and checked while the work proof walks back to the
        // anchor (it took about 2 s after it, one after the other). Both must pass, as before: the stretch's result is read only once the work proof
        // passed, and a work proof that fails is judged alone, as if the stretch had never run (what it found then is dropped with it).
        let stretchEnd = 0;
        const stretchP = (async () => {
          const b = await source.block(tipHash), tip = norm(b.header, tipHash), pw = checkPow(kaspa, tip, L);
          if (!pw.ok) throw ruleError('header ' + tipHash.slice(0, 12) + ': ' + pw.why);
          tip.level = pw.level; tip.verbose = b.verbose;
          try { return await verifyStretch({ kaspa, source, tip, nowMs: nowFn(), nowFn, network, anchor: a.n }); } finally { stretchEnd = Date.now(); }
        })();
        stretchP.catch(() => {});                                      // (read below only if the work proof passes)
        const proof = await proveWork({ kaspa, source, anchor: a.n, tipHash, nowMs: nowP, network });
        st.headers += proof.headers; st.proofMs = Date.now() - tp;
        if (!proof.ok) { source.close(); (proof.short ? unavailable : refused).push((who ? who + ', ' : '') + a.from + ': ' + proof.why + (proof.short ? SHORT_NOTE : '')); continue; }   // too little work: not a broken rule (shortError)
        const s = await stretchP;
        st.headers += s.headers; st.stretchMs = stretchEnd - tp;
        got = s.run; from = a;
        st.anchorFrom = a.from; st.proof = { mu: proof.mu, counted: proof.counted, headers: proof.headers, share: ratio(proof.work, proof.need * WORK_SLACK), walk: proof.walk };
        st.stretch = { blocks: s.blocks, headers: s.headers };
        st.anchorTarget = a.n.target;
        via = { src, who };
        break;
      } catch (e) { if (source) source.close(); (e && e.rule ? refused : unavailable).push((who ? who + ', ' : '') + a.from + ': ' + errText(e)); }
    } };
    await tryWith(active, active === source ? '' : 'second node');
    // nothing verified and no rule broken: the other node, so that one node's silence cannot switch the light client off (THE SECOND NODE, above)
    if (!got && !refused.length) {
      let other = null; try { other = active === source ? fallback() : source; } catch { other = null; }
      if (other && other !== active) await tryWith(other, other === source ? 'first node' : 'second node');
    }
    const say = l => [...new Set(l)].join('; ');                       // the two re-check anchors share a name (and often a reason)
    if (!got) return refused.length ? stopAs('refused', say(refused)) : stopAs('unavailable', say(unavailable) || 'no anchor verified');
    if (prev && latest) keepPass(prev, from.n);                       // the work proof linked the last pass to this one: its blocks stay placed
    run = got; held = null; active = via.src; verifiedOnce = true; st.via = via.src === source ? 'first node' : 'second node';
    setTip();
    st.state = 'verified'; st.why = null; st.ms = Date.now() - t0;
    save();
    log('light client: verified from ' + st.anchorFrom + ' (' + st.headers + ' headers, ' + st.ms + ' ms)');
  }
  const setTip = () => { const l = run.last; st.tip = { hash: l.hash, daa: l.daa, ts: l.ts, from: (active && active.url) || null }; st.target = l.target; st.passes = passes.length; st.placed = run.size + passes.reduce((s, p) => s + p.hashes.size, 0); };
  // the anchor for next time: a block a minute below the tip (a reorganisation that deep does not happen on an honest chain)
  function save() {
    if (!run) return;
    const k = run.kept, e = [...k].reverse().find(x => x.ts <= run.last.ts - 60000) || k[0];
    if (e && e.raw) { latest = { hash: e.hash, header: e.raw, from: 'the last verified chain' }; if (storage) saveAnchor(storage, network, latest); }
  }
  /** Follows the chain from the verified tip to the node's newest (a reorganisation within the kept blocks is followed back). */
  async function follow() {
    if (busy || !run) return; busy = true;
    try {
      const source = active;
      const r = await source.chainFrom(run.last.hash);
      if (r.removed.length) {
        // the chain left the verified tip: the first added block's selected parent must be a kept block
        if (!r.added.length) return;
        const b0 = await source.block(r.added[0]); st.headers++;
        const sp = b0.verbose && lc(b0.verbose.sp);
        if (!sp || !run.rewind(sp)) return stopAs('unavailable', 'the node\'s chain left the verified chain deeper than this page keeps');
      }
      const added = r.added.map(lc).filter(h => !run.has(h));
      for (let i = 0; i < added.length; i += 64) {
        const bs = await Promise.all(added.slice(i, i + 64).map(h => source.block(h)));
        st.headers += bs.length;
        for (let k = 0; k < bs.length; k++) {
          const c = norm(bs[k].header, added[i + k]), pw = checkPow(kaspa, c, L);
          if (!pw.ok) return stopAs('refused', 'chain block ' + c.hash.slice(0, 12) + ': ' + pw.why);
          const why = run.add(c, bs[k].verbose);
          if (why) return stopAs('refused', 'chain block ' + c.hash.slice(0, 12) + ': ' + why);
          st.followed++;
        }
      }
      // the last STRETCH_MS must keep carrying the chain work the anchor-era network makes
      const ws = run.workSince(run.last.ts - STRETCH_MS), need = stretchNeed(st.anchorTarget, ws.spanMs, network);
      if (ws.spanMs >= STRETCH_MS / 2 && ws.work < need) return stopAs('unavailable', 'the last ' + Math.round(ws.spanMs / 1000) + ' s of the chain carry too little work: ' + ratio(ws.work, need * WORK_SLACK) + SHORT_NOTE);   // not a broken rule (shortError)
      if (nowFn() - run.last.ts > FRESH_MS) return stopAs('unavailable', 'the verified chain has not grown for ' + Math.round((nowFn() - run.last.ts) / 1000) + ' s');
      setTip(); save();
    } catch (e) { /* the node did not answer: a stall shows as an old tip */ }
    finally { busy = false; }
  }
  function onChain(hash, daa = null) {
    if (!run) return 'unknown';
    if (run.has(hash)) return 'yes';
    const h = lc(hash);
    if (passes.some(p => p.hashes.has(h))) return 'yes';
    if (daa === null) return 'unknown';
    const d = BigInt(daa);
    return (run.covers(d) && d <= run.last.daa - TIP_UNSETTLED_DAA) || passes.some(p => d >= p.lo && d <= p.hi) ? 'no' : 'unknown';   // (THE TIP STILL MOVES)
  }
  /** The next step: follow (live, verified), re-check (default, verified), or try again with back-off (unavailable, or never verified). */
  function schedule() {
    timers.clear(timer); timer = null;
    if (stopped || st.state === 'refused') { st.nextCheckMs = null; return; }
    let ms;
    if (st.state === 'verified') { failures = 0; ms = following ? every : reverifyMs; }
    else { ms = Math.min(reverifyMs, retryMs * 2 ** failures); failures++; }
    st.retries = failures; st.nextCheckMs = ms;
    timer = timers.set(tick, ms);
  }
  async function tick() {
    timer = null;
    if (stopped || st.state === 'refused') return;
    if (!busy) {
      if (st.state === 'verified' && following) await follow();
      else { busy = true; try { await start(); } finally { busy = false; } }
    }
    schedule();
  }
  return {
    status: () => ({ ...st }), start, follow, onChain,
    get ready() { return st.state === 'verified'; },
    get required() {
      if (verifiedOnce || everVerified) return true;
      try { return [...anchors].filter(Boolean).some(a => nowFn() - norm(a.header, a.hash).ts < ANCHOR_REACH_MS); } catch { return false; }
    },
    /** no anchor is younger than ANCHOR_REACH_MS: honest nodes may no longer keep the blocks to verify from */
    get outOfReach() {
      try { return ![...anchors].filter(Boolean).some(a => nowFn() - norm(a.header, a.hash).ts < ANCHOR_REACH_MS); } catch { return true; }
    },
    retry() { if (stopped || busy || st.state === 'refused' || st.state === 'verified') return; timers.clear(timer); timer = null; tick(); },
    get state() { return st.state; },
    get target() { return st.state === 'verified' ? st.target : null; },
    get run() { return run; },
    get following() { return following; },
    /** earlier passes still placed: [{ lo, hi, size }] */
    get passes() { return passes.map(p => ({ lo: p.lo, hi: p.hi, size: p.hashes.size })); },
    begin() { stopped = false; busy = true; return start().finally(() => { busy = false; schedule(); }); },
    stop() { stopped = true; timers.clear(timer); timer = null; },
  };
}
