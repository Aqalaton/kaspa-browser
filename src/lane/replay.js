// A lane replayer: the part of the engine an app on Kaspa needs to READ its lane (README.md). Given a source of chain blocks (a node,
// or a lane feed: src/chain/lanefeed.js createLaneSource), it keeps every order sent in the lane, with the tick it lands on, the lane tip (so
// createLaneCheck can hold it against Kaspa's lane proofs), and undoes a reorganisation of the chain's tip.
//
// It applies no rules: an app replays the orders with its own (advance its state to e.t, then apply e.o as e.a). It plays a block exactly as the
// engine it comes from does (checked against it order for order, ticks and lane tip included, through reorganisations):
//   1. only the lane's transactions (version 1 or later, in the lane's subnetwork), decoded, no bigger than ORDER_CHARS (twice, as encoded),
//      sent by the plain pay-to-public-key coin their first input spends;
//   2. time moves to the block's tick (DAA score / DAA_PER_TICK), never back;
//   3. the lane tip moves by the block's lane context;
//   4. the orders land on that tick, in the block's order. The engine's own kinds (votes, checkpoints, snapshots, saves...) are not app orders.
import { checkInput } from '../chain/sigcheck.js';
import { verifyHeader } from '../chain/headers.js';
import { txHash, merkleRoot } from '../chain/txproof.js';
import { isLaneTx, laneSenderOf, laneCtxOfFull, laneNext, hdrOf, laneKeyOf, laneExpired, addressOfSpk, signedLikePlain, txIdOf, fetchParentPath, parentPathProblem, LANE_FINALITY_DEPTH } from '../chain/lanefeed.js';

export const DAA_PER_TICK = 6;                 // testnet-10 makes about 10 blocks a second: 6 DAA scores is about 600 ms
export const tickOfDaa = daa => Math.floor(Number(daa) / DAA_PER_TICK);
// the order limits and refusals every reader applies, and the versions of the reader rules (src/lane/readerrules.js)
import { ORDER_CHARS, ENGINE_KINDS, readerOrder, READER_RULE_SETS, READER_RULES, coinOutputs, capEvictions, CAP_SWEEP_BLUE } from './readerrules.js';
export { ORDER_CHARS, ENGINE_KINDS };
export const HISTORY_KEEP = 4000;              // blocks remembered to undo a reorganisation (deeper: onDeep, below)
export const EXPIRE_SWEEP = 256;               // reader rules 5: expired coins are swept from the set every this many blocks (or when it has doubled)

/**
 * createLaneReplay({ rpc, startHash, startDaa, lane: { subnetworkId, start, kaspa } })
 *   poll() -> { blocks }   read and play whatever new chain blocks exist (a reorganisation is undone first)
 *   catchUp(onProgress)    poll until level with the chain
 *   world                  { tick, lane, ev: [{ t, a, o, p, c? }] } (p: how the sender was proven, README "proof levels": 'chained', 'prev',
 *                          'linked' or 'mined' from a feed or archive, 'node' from a node; c: 1 when the sender is LANE-INTRINSIC, below)
 *   laneAt(back)           { hash, lane } of the block `back` before the newest (for createLaneCheck)
 *   laneOf(hash)           the lane state right after that block, while the replay holds it (for lanefeed.js feedConflict)
 *   stretches              the lane's history between quiet spells: [{ firstTick, first: { hash, daa, blue }, from, prev: { hash, daa, lane }, last: { hash,
 *                          daa, lane } }] (`from`: how the quiet spell before it is accounted for, below; `prev`: the block the lane last moved at before it, or
 *                          the start). After a quiet spell longer than
 *                          the finality depth Kaspa restarts the lane's tip, so a proof at a stretch's last block vouches for that stretch only
 *                          (createLaneCheck.checkStretches proves each one)
 */
// `onMined(blockHash, daa, who)`: each block said to have mined an order paid from outside the lane, with the DAA score of the chain block that
// accepted it and who sent it ('feed' or 'node'), for the check that it was published (lanefeed.js createMinedCheck).
// `onDeep(why)`: a reorganisation reached further back than the HISTORY_KEEP blocks remembered (about seven minutes at ten blocks a second; Kaspa's
// finality window is twelve hours, and the real chains have not reorganised that deep). Undoing it means replaying from the start block, which a node no
// longer keeps once it is pruned (about thirty hours), and the source that claims it may be lying (one node can name blocks as removed). With `onDeep`
// the replay stops there and says why (the browser halts the app: a reload reads the lane again from its feeds and archives, then the node); without
// it, the replay starts again from the start block through the same source.
// LANE-INTRINSIC SENDERS (eighth review, 1 Dec 2026). `p` depends on the reader and on time: 'prev' exists only while a source still holds the
// transaction that made the coin, a node gives 'node', a stretch nodes no longer keep turns 'unproven'. Rules that let `p` decide state would make two
// browsers replaying the same lane disagree, and one browser change its mind after a day. So the replay decides one fact from the lane alone: the
// coin an order's first input spends was made by an EARLIER LANE TRANSACTION (its id, and so its outputs, are covered by the lane tip). Every reader
// that replays the lane from its start knows the same lane outputs, so it decides this the same way, from a feed, an archive or a node, today or in a
// year. Such an order gets p: 'chained', and its sender is that output's address (a source naming any other coin for it lied). State rules
// may grant by sender only when c is 1 (protocol.js ruleSender); `p` is for showing people how an order was proven.
// SAME STRETCH (ninth review, 1 Dec 2026). c: 1 needs the coin to come from an earlier lane transaction OF THE SAME STRETCH (stretches, below).
// A stretch older than nodes keep is tied to nothing: a feed can leave it out, or add one, for free, and every coin it made is then missing (or
// spent) in that reader's set. Counting coins across stretches, a recent, fully proven order spending such a coin got c: 1 in one browser and c: 0
// in another. Within one stretch every lane transaction, and so every coin it made and spent, is committed to by the stretch's own tip, which the
// lane check proves: so c is the same in every browser that proves that stretch, whatever it was served before it. (An order whose coin an
// earlier stretch made keeps p: 'chained', for display, with c: 0.)
// `readerRules` (src/lane/readerrules.js): the version of the reader rules to apply, as the app's record pins it (default: this browser's current).
// Version 1 counted a coin of ANY earlier lane transaction as lane-intrinsic; version 2, the same stretch only.
// `coins`: the size of the set of lane coins this reader holds now (stats.coins, stats.coinsMax: its largest), for the paper's memory bound.
// `coinCap` (tests only): a smaller cap for reader rules 6, so a test need not make 50,000 coins.
export function createLaneReplay({ rpc, startHash, startDaa, lane, network = 'testnet-10', targetOk = () => null, onLie = () => {}, onMined = () => {}, onDeep = null, log = () => {}, readerRules = READER_RULES, coinCap = null }) {
  const rules = READER_RULE_SETS[readerRules];
  const cap = rules && rules.cap ? (coinCap || rules.cap) : 0;
  if (!rules) throw new Error('reader rules version ' + readerRules + ' is not known to this browser');
  const sub = String(lane.subnetworkId).toLowerCase(), laneKey = laneKeyOf(lane.kaspa, sub);
  let world, history, prevHdr, lastHash, lastDaa, stretches;
  let outs;                                    // 'txid:index' -> { s: script (hex), n: stretch number, b: blue score of the lane block that made it } of the plain coins lane transactions made and no lane transaction spent yet
  // QUIET SPELLS READ FROM A NODE (sixteenth review): true while every chain block played since the lane last moved (or since the start) came from a
  // node's full data, asked from that block on: the node then listed every chain block of the quiet spell, so no stretch can hide in it
  let quietByNode;
  const stats = { blocks: 0, orders: 0, reorgs: 0, coins: 0, coinsMax: 0, expired: 0, sweptAt: 1, evicted: 0 };
  const reset = () => { world = { tick: tickOfDaa(startDaa), lane: lane.start || null, ev: [] }; history = []; stretches = []; prevHdr = null; lastHash = startHash; lastDaa = Number(startDaa); outs = new Map(); quietByNode = true; };
  const spkHex = s => (typeof s === 'string' ? s.toLowerCase() : (Number(s.version || 0).toString(16).padStart(4, '0') + String(s.script || '')).toLowerCase());
  const keyOf = op => String(op.transactionId).toLowerCase() + ':' + Number(op.index);
  reset();

  function processBlock(cb) {
    const hdr = cb.chainBlockHeader, hash = hdr.hash, daa = Number(hdr.daaScore);
    let laneCtx, hdrNow = null;
    if ('laneCtx' in cb) laneCtx = cb.laneCtx;                       // a lane feed hands it
    else { laneCtx = laneCtxOfFull(cb, sub, prevHdr); hdrNow = hdrOf(hdr); }
    // chain blocks come in order: each one's DAA score is above the one before (the start's, for the first), and a lane block's blue score above the
    // lane's last. A source that sends one out of order (to slip in a block dated before the real ones, or a stretch of its own) lied: the block is not played.
    if (!(daa > lastDaa) || (laneCtx && world.lane && !(BigInt(laneCtx.blueScore) > BigInt(world.lane.blue)))) {
      onLie('the source sent a block (' + String(hash).slice(0, 12) + ') that is not newer than the one before it (DAA score ' + daa + ' after ' + lastDaa
        + (laneCtx && world.lane ? '; lane blue score ' + laneCtx.blueScore + ' after ' + world.lane.blue : '') + ')');
      return;
    }
    // the stretch this block's lane transactions belong to (SAME STRETCH, above): a new one when the lane's tip restarts here, as below
    const sn = laneCtx && (!world.lane || laneExpired(world.lane.blue, laneCtx.blueScore) || !stretches.length) ? stretches.length : stretches.length - 1;
    const list = [], undo = { added: [], spent: [] };
    // BOUNDED COIN SET (version 3): a new stretch empties the set (a coin counts only in its own stretch), so a reader holds coins of one stretch only
    if (rules.coins === 'bounded' && sn === stretches.length && outs.size) { for (const [kk, v] of outs) undo.spent.push([kk, v]); outs.clear(); }
    // COINS EXPIRE (version 5): a coin made more than the finality depth (in blue score, the lane's own clock) before this lane block leaves the set,
    // spent or not. Swept every EXPIRE_SWEEP lane blocks (a coin past its age never counts in between: `live` below)
    const blueNow = laneCtx ? BigInt(laneCtx.blueScore) : null;
    const live = v => !rules.expire || blueNow === null || v.b === undefined || !laneExpired(v.b, blueNow);
    if (rules.expire && blueNow !== null && outs.size && (stats.blocks % EXPIRE_SWEEP === 0 || outs.size >= stats.sweptAt * 2)) {
      for (const [kk, v] of outs) if (!live(v)) { undo.spent.push([kk, v]); outs.delete(kk); stats.expired++; }
      stats.sweptAt = Math.max(1, outs.size);
    }
    // COIN CAP (version 6, readerrules.js): at the first lane block of every CAP_SWEEP_BLUE blue scores (the lane's own clock, so the same block
    // for every reader), expired coins leave, then the oldest beyond the cap. What the set holds then is the same in every reader of the stretch.
    if (cap && blueNow !== null && outs.size && sn !== stretches.length) {
      const prevBlue = world.lane && world.lane.blue !== undefined ? BigInt(world.lane.blue) : null, W = BigInt(CAP_SWEEP_BLUE);
      if (prevBlue === null || blueNow / W !== prevBlue / W) {
        for (const [kk, v] of outs) if (!live(v)) { undo.spent.push([kk, v]); outs.delete(kk); stats.expired++; }
        for (const kk of capEvictions(outs, cap)) { undo.spent.push([kk, outs.get(kk)]); outs.delete(kk); stats.evicted++; }
      }
    }
    for (const t of cb.acceptedTransactions) {
      if (!isLaneTx(t, sub)) continue;
      // a node's transaction: its contents must hash to the id the node gives it (the lane tip, and so every proof, covers ids only). A node that
      // changed or emptied an order's payload under its real id lied: the transaction is not played. (A feed's were checked as they came.)
      let id;
      if (!t.fromFeed) {
        let real = null; try { real = txIdOf(lane.kaspa, t); } catch { /* unreadable */ }
        const said = t.verboseData && t.verboseData.transactionId;
        if (!real || real !== said) { onLie('the node gave a lane transaction whose contents do not hash to its id (' + String(said || '').slice(0, 12) + ')'); continue; }
        id = real;
      } else id = String(t.verboseData && t.verboseData.transactionId || '').toLowerCase();
      // the lane's own coins (LANE-INTRINSIC SENDERS, above): which one the first input spends; then this transaction's spends and plain outputs,
      // for every lane transaction whose id is known, whether or not it carries a valid order (so every reader keeps the same set)
      const in0 = t.inputs && t.inputs[0], coinOut = in0 && in0.previousOutpoint ? outs.get(keyOf(in0.previousOutpoint)) : undefined;
      const laneCoin = coinOut ? coinOut.s : undefined, sameStretch = !!coinOut && (rules.cRule === 'lane' || coinOut.n === sn) && live(coinOut);
      for (const x of t.inputs || []) { if (!x.previousOutpoint) continue; const kk = keyOf(x.previousOutpoint); if (outs.has(kk)) { undo.spent.push([kk, outs.get(kk)]); outs.delete(kk); } }
      // which outputs join the set: every plain one (versions 1 and 2), or plain Schnorr keys of 0.1 KAS or more, four a transaction (version 3:
      // readerrules.js coinOutputs, BOUNDED COIN SET)
      const spks = (t.outputs || []).map(x => ({ value: x.value, spk: spkHex(x.scriptPublicKey) }));
      for (const i of coinOutputs(rules, spks)) { const kk = id + ':' + i; outs.set(kk, blueNow === null ? { s: spks[i].spk, n: sn } : { s: spks[i].spk, n: sn, b: String(blueNow) }); undo.added.push(kk); }
      // what every reader refuses (readerrules.js readerOrder: not an order, too long, the engine's own kinds) is skipped BEFORE its sender is
      // looked at: no signature check, no mining proof (REFUSALS FIRST)
      const o = readerOrder(t.payload, rules);
      if (!o) continue;
      // the sender. A feed's transactions were checked as they came (lanefeed.js checkTx). A node's are checked here: the signature of the first input
      // must match the coin the node says it spends (Kaspa's signature hash commits to that coin), and the address is worked out from that coin's
      // script, never taken from the node's label. A node that fails this lied (onLie); an order from a coin that is not a plain one counts for nobody.
      let a = null, p = null;
      if (t.fromFeed) { a = laneSenderOf(t); p = t.senderProof || null; }
      else {
        const r = checkInput(t, 0), txid = String(t.verboseData && t.verboseData.transactionId || '').slice(0, 12);
        if (t.minedOk !== true) onLie('the node gave an order whose signatures are not the ones a real block mined (' + txid + '): ' + (t.minedWhy || 'no proof'));
        else if (r === 'bad') onLie('the node gave an order whose signature does not match the coin it says it spends (' + txid + ')');
        else if (r === 'ok') { a = addressOfSpk(lane.kaspa, t.inputs[0].verboseData.utxoEntry.scriptPublicKey, network); p = 'node'; }
        // signed as a plain coin is spent, but the node names no plain coin: the order would silently count for nobody (as with a feed, lanefeed.js)
        else if (signedLikePlain(t.inputs[0] && t.inputs[0].signatureScript)) onLie('the node did not give the plain coin an order spends (' + txid + '): it would have dropped that order');
      }
      // a coin of an earlier lane transaction: the sender is that coin's address, decided by the lane. The source's signature check was made against
      // the coin it named (a feed: its own, or the previous transaction's; a node: the one it gave), so that coin must be this one, or it lied.
      // Lane-intrinsic (c: 1) only if that transaction is in this block's stretch (SAME STRETCH, above).
      let c = 0;
      if (a && laneCoin !== undefined) {
        const named = t.fromFeed ? null : spkHex(t.inputs[0].verboseData.utxoEntry.scriptPublicKey), own = addressOfSpk(lane.kaspa, laneCoin, network);
        if ((named !== null && named !== laneCoin) || a !== own) {
          onLie('the ' + (t.fromFeed ? 'feed' : 'node') + ' credited an order (' + id.slice(0, 12) + ') to a coin other than the lane output it spends', t.fromFeed ? 'feed' : 'node');
          continue;
        }
        p = 'chained'; c = sameStretch ? 1 : 0;
      }
      if (a && t.minedBy && !c) onMined(t.minedBy, daa, t.fromFeed ? 'feed' : 'node');
      if (!a) continue;
      list.push({ o, a, p, c });
    }
    const st = stretches.length ? { ...stretches[stretches.length - 1], last: { ...stretches[stretches.length - 1].last } } : null;
    history.push({ hash, daa, undo, before: { tick: world.tick, lane: world.lane, n: world.ev.length, prevHdr, sn: stretches.length, st, quietByNode } });
    if (history.length > HISTORY_KEEP) history.shift();
    world.tick = Math.max(world.tick, tickOfDaa(daa));
    const fromNode = !('laneCtx' in cb);
    if (laneCtx) {
      const fresh = !world.lane || laneExpired(world.lane.blue, laneCtx.blueScore);   // a new stretch: the tip restarts (as laneNext does)
      const before = world.lane;
      world.lane = laneNext(lane.kaspa, laneKey, world.lane, laneCtx);
      if (fresh || !stretches.length) {
        // EVERY STRETCH ACCOUNTED FOR (sixteenth review): how the quiet spell BEFORE this stretch is known to hide no other stretch
        //   'start'  it continues the start's own lane state, or begins within the finality depth of the start (in DAA score, which grows at least
        //            as fast as blue score): a stretch hidden in between would have chained into this one's tip, which its own end proof covers
        //   'node'   every chain block since the lane last moved came from a node's full data (quietByNode)
        //   null     only the source's word: the lane check proves it from a node while nodes keep the blocks (lanefeed.js checkStretches), or not at all
        const prevEnd = stretches.length ? stretches[stretches.length - 1].last : { hash: startHash, daa: String(startDaa), lane: lane.start || null };
        const from = !stretches.length && (!fresh || daa - Number(startDaa) <= LANE_FINALITY_DEPTH) ? 'start' : fromNode && quietByNode ? 'node' : null;
        stretches.push({ firstTick: world.tick, first: { hash, daa: String(daa), blue: String(laneCtx.blueScore) }, from, prev: { hash: prevEnd.hash, daa: prevEnd.daa, lane: prevEnd.lane || before || null }, last: { hash, daa: String(daa), lane: world.lane } });
      } else stretches[stretches.length - 1].last = { hash, daa: String(daa), lane: world.lane };
    }
    // after a lane block the next quiet spell starts (a node asked from here lists all of it); a quiet block a source other than a node sent breaks it
    quietByNode = laneCtx ? true : quietByNode && fromNode;
    for (const { o, a, p, c } of list) { world.ev.push(c ? { t: world.tick, a, o, p, c } : { t: world.tick, a, o, p }); stats.orders++; }
    stats.coins = outs.size; if (outs.size > stats.coinsMax) stats.coinsMax = outs.size;
    history[history.length - 1].laneAfter = world.lane;
    prevHdr = hdrNow; lastHash = hash; lastDaa = daa; stats.blocks++;
  }

  // returns false when the reorganisation is deeper than the history kept and onDeep stopped the replay
  function rollback(removed) {
    const gone = new Set(removed), i = history.findIndex(h => gone.has(h.hash));
    stats.reorgs++;
    // every removed block is one this replay played (a source removes only chain blocks it sent), so one missing from the history kept is older than it
    const remembered = history.reduce((n, h) => n + (gone.has(h.hash) ? 1 : 0), 0);
    if (i < 0 || remembered < gone.size) {
      stats.deep = (stats.deep || 0) + 1;
      const why = 'the source removed ' + gone.size + ' chain blocks, further back than the ' + HISTORY_KEEP + ' this page remembers: a reorganisation that deep needs the lane replayed from its start';
      if (onDeep) { onDeep(why); return false; }
      log('deep reorganisation: replaying from the start block'); reset(); return true;
    }
    for (let j = history.length - 1; j >= i; j--) {                  // the lane's coins as they were: newest block first
      const u = history[j].undo;
      for (let x = u.added.length - 1; x >= 0; x--) outs.delete(u.added[x]);
      for (let x = u.spent.length - 1; x >= 0; x--) outs.set(u.spent[x][0], u.spent[x][1]);
    }
    const b = history[i].before;
    world.tick = b.tick; world.lane = b.lane; world.ev.length = b.n; prevHdr = b.prevHdr; quietByNode = b.quietByNode !== false;
    stretches.length = b.sn; if (b.st) stretches[b.sn - 1] = b.st;
    lastHash = i > 0 ? history[i - 1].hash : startHash; lastDaa = i > 0 ? history[i - 1].daa : Number(startDaa);
    history.length = i;
    return true;
  }

  // Node data: the node gives each transaction's signatures, which its id does not cover (txproof.js). So each lane transaction must be in the block
  // the node says mined it: that block's header must hash to it, meet a real target (targetOk), and its merkle root must cover exactly the
  // transactions the node gives for it, this one included. Each block is fetched once. (A feed's transactions carry their proof: lanefeed.js.)
  // A feed can do better: it sends the previous transaction that made the coin, whose id proves the coin (lanefeed.js coinFromPrev), and a re-signed
  // copy fails even if a miner mined it. A node cannot be asked for that: it keeps no index of transactions by id (getBlock needs the hash of the
  // block holding it), so reading from a node the mining proof stays, with its limit (a miner's block holding a re-signed copy).
  const mined = new Map();                                             // block hash -> { hashes: Set, why } (kept for the last MINED_KEEP blocks)
  async function minedBlock(hash) {
    if (mined.has(hash)) return mined.get(hash);
    let m;
    try {
      const b = (await rpc.getBlock({ hash, includeTransactions: true })).block;
      const v = verifyHeader(lane.kaspa, b.header, hash), ok = v.ok ? targetOk(v.target) : false;
      const hashes = b.transactions.map(t => txHash(t));
      m = !v.ok ? { why: 'its header failed: ' + v.why } : ok !== true ? { why: ok === null ? 'no difficulty to judge it against yet' : 'its target is far easier than the chain\'s' }
        : merkleRoot(hashes) !== String(b.header.hashMerkleRoot).toLowerCase() ? { why: 'its transactions do not hash to its merkle root' } : { hashes: new Set(hashes) };
    } catch (e) { m = { why: 'the node did not give the block that mined it' }; }
    mined.set(hash, m); if (mined.size > 2000) mined.delete(mined.keys().next().value);
    return m;
  }
  // ... and that block must be in the past of the chain block that accepted the transaction: a path of verified headers through parents from one to
  // the other (lanefeed.js parentPathProblem), asked of the node, once per pair. A node that cannot give it is not believed on that order.
  const linked = new Map();
  async function linkedTo(cb, bh) {
    const hd = cb.chainBlockHeader, A = String(hd.hash).toLowerCase(), key = A + bh;
    if (!linked.has(key)) {
      const links = await fetchParentPath(rpc, A, bh);
      const why = !links ? 'the node gave no path of parents from the chain block that accepted it to that block'
        : parentPathProblem(lane.kaspa, { accepting: { hash: A, daaScore: String(hd.daaScore), blueScore: String(hd.blueScore) }, minedHash: bh, links, targetOk });
      linked.set(key, why); if (linked.size > 2000) linked.delete(linked.keys().next().value);
    }
    return linked.get(key);
  }
  async function proveMined(blocks) {
    for (const cb of blocks) for (const t of cb.acceptedTransactions || []) {
      if (!isLaneTx(t, sub) || t.fromFeed) continue;
      if (!readerOrder(t.payload, rules)) continue;                          // refused by every reader: its signatures decide nothing (REFUSALS FIRST)
      const bh = t.verboseData && t.verboseData.blockHash;
      const m = bh ? await minedBlock(String(bh).toLowerCase()) : { why: 'the node did not say which block mined it' };
      const path = m.hashes && m.hashes.has(txHash(t)) ? await linkedTo(cb, String(bh).toLowerCase()) : undefined;
      if (path === null) { t.minedOk = true; t.minedBy = String(bh).toLowerCase(); }
      else { t.minedOk = false; t.minedWhy = path ? 'that block is not proven in the past of the chain block that accepted it: ' + path : m.why || 'that block did not mine these signatures'; }
    }
  }

  let deep = false;
  async function poll() {
    if (deep) return { blocks: 0, deep: true };
    const r = await rpc.getVirtualChainFromBlockV2({ startHash: lastHash, dataVerbosityLevel: 'Full', minConfirmationCount: 0 });
    await proveMined(r.chainBlockAcceptedTransactions || []);
    if (r.removedChainBlockHashes && r.removedChainBlockHashes.length && !rollback(r.removedChainBlockHashes)) { deep = true; return { blocks: 0, deep: true }; }
    const blocks = r.chainBlockAcceptedTransactions || [];
    if (blocks.length && !('laneCtx' in blocks[0]) && !prevHdr) prevHdr = hdrOf((await rpc.getBlock({ hash: lastHash, includeTransactions: false })).block.header);
    for (const cb of blocks) processBlock(cb);
    return { blocks: blocks.length };
  }

  return {
    poll,
    async catchUp(onProgress) { for (;;) { const r = await poll(); if (onProgress) onProgress(stats.blocks); if (!r.blocks) return; } },
    laneAt: (back = 2) => { const h = history[history.length - 1 - back]; return h && h.laneAfter !== undefined ? { hash: h.hash, daa: String(h.daa), lane: h.laneAfter } : null; },
    // the lane right after block `hash`, if the replay still holds it (undefined if not): a feed's own evidence is checked against it (lanefeed.js feedConflict)
    laneOf: hash => { for (let i = history.length - 1; i >= 0; i--) if (history[i].hash === hash) return history[i].laneAfter; return undefined; },
    // RE-ENTRY (nineteenth review): is the coin 'txid:index' in this reader's set of lane coins, and not yet past its age (reader rules 5)? The page
    // asks before a transaction of its own, whose sender is lane-intrinsic only if its first input spends such a coin (host.js reentryNeed)
    // `nowBlue` (optional): the chain's blue score now; a lane quiet for more than the finality depth starts a new stretch, whose set is empty
    hasCoin: (key, nowBlue = null) => {
      const v = outs.get(String(key).toLowerCase());
      if (!v) return false;
      if (nowBlue !== null && nowBlue !== undefined && world.lane && laneExpired(world.lane.blue, nowBlue)) return false;
      return !rules.expire || v.b === undefined || !world.lane || !laneExpired(v.b, nowBlue ?? world.lane.blue);
    },
    get world() { return world; },
    get stretches() { return stretches; },
    get lastDaa() { return lastDaa; },
    stats,
  };
}
