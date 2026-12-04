// Signs and sends orders as Kaspa transactions. TESTNET ONLY.
// The Kaspa SDK is passed in, so the same code runs in Node (the cjs build) and in the browser (the web build).
//
// Each transaction spends the change of the one before it, straight from memory, so a burst of clicks is
// a chain of unconfirmed transactions and nobody waits for a block between orders.

import { sigOps } from './compat.js';
import { blake3 } from '@noble/hashes/blake3';

export const MAGIC = 'PMMO1'; // marks our payloads among everything else on the chain
/** Fees. An order pays the rate a node estimates for it to be mined within FEE_TARGET_S, never less than Kaspa's minimum (FEERATE_MIN, Toccata: 100
 * sompi a gram) and never more than ONE transaction may cost (FEE_MAX), whatever a node asks: a node reporting a huge rate costs the wallet FEE_MAX
 * at most, and the answer says `capped`. FEERATE_MAX only bounds what a node may report.
 * STUCK PAINTS, TWICE. 2 Dec 2026: with ~10,000 transactions waiting on testnet a cap of 1,000 a gram left paints "sent" for a minute; the cap was
 * raised to 2,000. 4 Dec 2026: testnet filled up further (3 s rate ~6,500 a gram, priority ~20,000) and paints waited minutes behind everyone
 * paying more, with nothing raising them. A cap on the RATE only moves the line each time the network fills up. So: the limit is on what one
 * transaction costs, and an order still waiting after BUMP_AFTER_MS is sent again with a higher fee (replace-by-fee: checkPending below).
 * TESTNET: FEE_MAX is 0.25 test KAS (a paint at the 3 s rate of 4 Dec cost ~0.115); before value it becomes the person's own setting. */
export const FEERATE_MIN = 100n, FEERATE_MAX = 1_000_000n, FEE_MAX = 25_000_000n;
/** An order still in the node's waiting room this long after it was (last) sent is sent again with a higher fee; looked at every CHECK_MS. */
export const BUMP_AFTER_MS = 20000, CHECK_MS = 10000;

/** How soon a person's order should be mined (seconds): the fee rate is picked for it from the node's estimate (feerateFor). */
export const FEE_TARGET_S = 3;
/**
 * The fee rate (sompi a gram, a Number) for an order mined within `targetS` seconds, from a node's getFeeEstimate().estimate: its buckets are points
 * (feerate, estimatedSeconds), and between two of them the rate is read off the straight line through them on a log-log scale (the node's own
 * estimate is a power law: measured 2 Dec 2026, priority 3279 a gram in 0.1 s, normal 388 in 60 s and 141 in 1244 s, all on one line of slope
 * about -1/3). Sooner than the fastest bucket: its rate; later than the slowest: the slowest's. Buckets without a time: the first normal one, as
 * before. Null when the estimate has no usable bucket. Clamping to FEERATE_MIN..FEERATE_MAX is the caller's.
 */
export function feerateFor(est, targetS = FEE_TARGET_S) {
  if (!est || typeof est !== 'object') return null;
  const all = [est.priorityBucket, ...(est.normalBuckets || []), ...(est.lowBuckets || [])].filter(b => b && Number(b.feerate) > 0);
  const pts = all.filter(b => Number(b.estimatedSeconds) > 0).map(b => ({ f: Number(b.feerate), s: Number(b.estimatedSeconds) })).sort((a, b) => a.s - b.s);
  if (!pts.length) { const b = (est.normalBuckets || []).find(x => x && Number(x.feerate) > 0) || all[0]; return b ? Number(b.feerate) : null; }
  if (targetS <= pts[0].s) return pts[0].f;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    if (targetS <= b.s) { if (b.s === a.s) return a.f; const k = Math.log(targetS / a.s) / Math.log(b.s / a.s); return Math.exp(Math.log(a.f) + k * (Math.log(b.f) - Math.log(a.f))); }
  }
  return pts[pts.length - 1].f;
}

// ---- which world an order is for (rules version 13)
// Snapshots, checkpoints, votes and challenges name their world (`game`: game.created), but plain orders (walk, gather, say, ...) did not: an order counted
// in every world that reads the same chain, a fork's included. Now a page's orders carry `w`, a short id of its world, and the rules ignore an order whose
// `w` names another world (src/chain/indexer.js). An order without `w` still counts (old pages, bots and tools that do not set it).
// The id is the first 8 hex characters of BLAKE3 over game.created (the world's ISO creation time): 15 bytes more an order (`,"w":"1a2b3c4d"`), where the
// whole 24-character `created` would be 31. 32 bits is plenty, because nothing rests on two ids never colliding: two worlds whose ids happened to collide
// (about 1 in 4 billion for a pair) would only count each other's orders, as every world did before; and somebody who MADE a fork collide on purpose
// gains nothing he could not get by sending his orders to this world directly, which anybody may. The id separates honest worlds; it is not a password.
export const WORLD_ID_CHARS = 8;
export function worldIdOf(created) {
  const b = blake3(new TextEncoder().encode(String(created)));
  let h = ''; for (let i = 0; i < WORLD_ID_CHARS / 2; i++) h += b[i].toString(16).padStart(2, '0');
  return h;
}
/** For createSender's `world`: the id of the world created at `created` once the world (`getWorld()`) runs rules 13 or later, null before. */
export const worldTag = (created, getWorld) => {
  const wid = worldIdOf(created);
  return () => { const w = getWorld(); return w && Number.isInteger(w.sv) && w.sv >= 13 ? wid : null; };
};
/** Does this order count in the world with id `wid`? Yes unless it names another world. (`wid` null: a reader that does not know its world counts everything.) */
export const orderForWorld = (o, wid) => !wid || !o || o.w === undefined || o.w === wid;

export const encodeOrder = obj => new TextEncoder().encode(MAGIC + JSON.stringify(obj));
const HEXV = new Uint8Array(128); for (let i = 0; i < 16; i++) { HEXV['0123456789abcdef'.charCodeAt(i)] = i; HEXV['0123456789ABCDEF'.charCodeAt(i)] = i; }
const MAGIC_HEX = [...MAGIC].map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
// (rules version 10) Crafted payloads. Everything the rules do with an order must come out the same in every browser engine, so a payload is refused,
// in every engine alike, before anything engine-dependent can happen to it:
//   - nesting deeper than MAX_DEPTH: a `save` nested 5,000 deep (10 KB) overflowed the stack in the rules' recursive hashing, on every page at once (the
//     world stopped), and stack limits differ by engine, so a depth between them would have split one engine's world from another's. Honest orders nest
//     at most 6 deep. The depth is counted on the text, before JSON.parse (whose own limits differ by engine too).
//   - a key named like anything a plain object inherits, anywhere: keyed state is plain objects, and __proto__ reaching one changes what it inherits, while
//     toString, valueOf or hasOwnProperty shadow its methods. (rules version 11: version 10 banned only __proto__, constructor and prototype.) The list is
//     fixed here, not read from Object.prototype, so every engine refuses exactly the same keys. Keys are checked on the PARSED object, so an escaped
//     spelling ("__proto__") is caught too.
export const MAX_DEPTH = 16;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__',
  'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', 'toString', 'valueOf']);
export function payloadDepth(s) {
  let d = 0, max = 0, inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (inStr) { if (c === 92) i++; else if (c === 34) inStr = false; continue; }   // \ skips the next character; " ends the string
    if (c === 34) inStr = true;
    else if (c === 91 || c === 123) { if (++d > max) max = d; }                     // [ {
    else if (c === 93 || c === 125) d--;
  }
  return max;
}
export function hasBadKey(v) {
  const stack = [v];
  while (stack.length) {
    const x = stack.pop();
    if (x === null || typeof x !== 'object') continue;
    if (Array.isArray(x)) { for (const y of x) stack.push(y); continue; }
    for (const k of Object.keys(x)) { if (BAD_KEYS.has(k)) return true; stack.push(x[k]); }
  }
  return false;
}
/** JSON.parse with the same refusals as an order's payload (too deep, or a bad key): throws, as JSON.parse does on bad text. For snapshot pieces and saves. */
export function safeParse(text) {
  if (payloadDepth(text) > MAX_DEPTH) throw new Error('nested too deep');
  const v = JSON.parse(text);
  if (hasBadKey(v)) throw new Error('a forbidden key');
  return v;
}
export function decodeOrder(hex) {
  if (typeof hex !== 'string' || hex.slice(0, MAGIC_HEX.length).toLowerCase() !== MAGIC_HEX) return null;   // not ours: nothing decoded (every page sees all of Kaspa's payloads)
  const n = hex.length >> 1, bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = (HEXV[hex.charCodeAt(2 * i)] << 4) | HEXV[hex.charCodeAt(2 * i + 1)];
  const s = new TextDecoder().decode(bytes);
  if (!s.startsWith(MAGIC)) return null;
  const body = s.slice(MAGIC.length);
  if (payloadDepth(body) > MAX_DEPTH) return null;
  let o; try { o = JSON.parse(body); } catch { return null; }
  if (o === null || typeof o !== 'object' || Array.isArray(o) || hasBadKey(o)) return null;
  return o;
}

const plain = (e, amount, outpoint) => ({
  address: e.address, outpoint, amount, scriptPublicKey: e.scriptPublicKey,
  blockDaaScore: e.blockDaaScore, isCoinbase: false,
});

// `lane` (a lane world, src/chain/lanefeed.js): the world's subnetwork id. Its orders go out as version-1 transactions in that lane, each input with a compute
// budget of LANE_BUDGET instead of a signature-operation count (Kaspa refuses a version-0 transaction outside the native lane).
// `world` (worldIdOf(game.created)): every order this sender sends names that world (`w`, unless it names one already), so no other world counts it.
// `world` may be a function giving that id or null: a world still on rules 12 (before its switch tick) is sent orders without `w`, as
// rules 12 pages send them (rules 12 takes an order as it is, `w` and all, so an order sent then is the same order to every page).
// `sign` (with `address`, and no key): a signer outside this page (src/signer/: a signer window on a site of its own, or a wallet extension). It
// gets each transaction unsigned and gives it back signed: sign(tx, { fee }) -> Promise<tx>. Such a sender never sends again by itself (that would
// ask the person again), and cannot spend coins of other keys (`extra`, `spend`).
// `now` (tests): the clock. `onReplaced({ oldTxId, newTxId, oldFee, newFee, capped })`: an order was sent again with a higher fee (its id changed).
// `allowRaise({ oldTxId, oldFee, newFee })`: asked before a fee is raised; false keeps the order waiting at its fee (a "don't ask again" budget).
export function createSender({ kaspa, rpc, privateKeyHex, network, lane = null, world = null, address: signerAddress = null, sign = null,
  now = () => Date.now(), onReplaced = null, allowRaise = null }) {
  const tag = o => { const wid = typeof world === 'function' ? world() : world; return wid && o && typeof o === 'object' && !(o instanceof Uint8Array) && !Array.isArray(o) && o.w === undefined ? { ...o, w: wid } : o; };
  const LANE_BUDGET = 11, LANE_MARGIN = 20000n;        // (lanefeed.js LANE_BUDGET; not imported, so the sender stays free of the lane code)
  const makeTx = (inputs, outs, payload) => {
    if (!lane) return kaspa.createTransaction(inputs, outs, 0n, payload, sigOps(kaspa, 1));
    const tx = kaspa.createTransaction(inputs, outs, 0n, payload, kaspa.ComputeCommit.fromComputeBudget(LANE_BUDGET), 1);
    tx.subnetworkId = lane;
    return tx;
  };
  const privateKey = sign ? null : new kaspa.PrivateKey(privateKeyHex);
  const address = sign ? String(signerAddress) : privateKey.toKeypair().toAddress(network).toString();
  let feerate = FEERATE_MIN;   // sompi per gram of transaction mass; refreshed from the node, never above FEERATE_MAX (a node cannot set the fee)
  let feerateAt = null;        // when it was last asked (null: never): asked again before a send once it is FEERATE_STALE_MS old (it was asked only at login,
  const FEERATE_STALE_MS = 30000;  // so a page open an hour paid the rate of an hour before)
  let cur = null;         // the entry the next transaction spends
  let queue = Promise.resolve();

  async function refreshFeerate() {
    try {
      feerateAt = now();
      const est = await rpc.getFeeEstimate({});
      const r = feerateFor(est && est.estimate);                 // the rate for an order mined within FEE_TARGET_S (above)
      if (r !== null && Number.isFinite(r)) { const f = BigInt(Math.ceil(r)); feerate = f < FEERATE_MIN ? FEERATE_MIN : f > FEERATE_MAX ? FEERATE_MAX : f; }
    } catch { /* keep the last value */ }
  }

  let spare = [];         // our other coins, biggest first: added to a transaction only when `cur` alone cannot pay it
  const MAX_SPARE_INPUTS = 40, SPARE_MARGIN = 10000000n;     // (40 inputs stay well under the standard mass; 0.1 KAS covers the fee of a big post)

  async function refreshUtxos() {
    const { entries } = await rpc.getUtxosByAddresses([address]);
    if (!entries.length) { cur = null; spare = []; return; }
    entries.sort((a, b) => (a.amount < b.amount ? 1 : -1));
    const [e, ...rest] = entries.map(x => plain(x, x.amount, { transactionId: x.outpoint.transactionId, index: x.outpoint.index }));
    cur = e; spare = rest;
  }

  // outputs: [{address, amount}] to pay; the rest comes back to us as the last output
  // extra: coins that belong to other keys we are given (the relay address's published key): [{ entry, privateKeyHex }]. They are spent too, and come back as change.
  // When the biggest coin cannot pay (a wallet worn down to many small coins), the next biggest are spent with it, so posting never stalls on dust.
  async function build(payments, payload, extra = [], selfOnly = false) {
    const paid = payments.reduce((a, p) => a + p.amount, 0n);
    const own = [cur];
    let have = cur.amount + extra.reduce((a, x) => a + x.entry.amount, 0n);
    while (have < paid + SPARE_MARGIN && spare.length && own.length < MAX_SPARE_INPUTS) { const s = spare.shift(); own.push(s); have += s.amount; }
    if (have <= paid + 1000n) throw new Error('not enough funds');
    return { own, ...(await assemble(own, extra, payments, payload, selfOnly, feerate)) };
  }

  // A transaction from exactly these coins at this rate: its fee is the rate times its mass (plus a margin), but never more than FEE_MAX: past
  // it the rate is lowered to fit and the answer says `capped`. Only a transaction too big to pay even Kaspa's minimum within FEE_MAX is refused.
  async function assemble(own, extra, payments, payload, selfOnly, rate) {
    const paid = payments.reduce((a, p) => a + p.amount, 0n);
    const have = own.reduce((a, c) => a + c.amount, 0n) + extra.reduce((a, x) => a + x.entry.amount, 0n);
    if (have <= paid + 1000n) throw new Error('not enough funds');
    const inputs = [...own, ...extra.map(x => x.entry)];
    const probeOut = [...payments, { address, amount: have - paid - 1000n }];
    const probe = makeTx(inputs, probeOut, payload);
    const mass = BigInt(kaspa.calculateTransactionMass(network, probe, 1)), margin = lane ? LANE_MARGIN : 2000n;
    let fee = mass * rate + margin, capped = false;
    if (fee > FEE_MAX) {
      const fit = (FEE_MAX - margin) / mass;
      if (fit < FEERATE_MIN) throw new Error('the network fee would be ' + (Number(mass * FEERATE_MIN + margin) / 1e8).toFixed(4) + ' KAS, more than the ' + Number(FEE_MAX) / 1e8 + ' KAS this browser allows for one transaction');
      rate = fit; fee = mass * rate + margin; capped = true;
    }
    const change = have - paid - fee;
    if (change < 0n) throw new Error('not enough funds');
    const outs = [...payments, { address, amount: change }];
    // an app's order pays nobody: its only output is the change back to this wallet, so the network fee is all it can cost (the browser signs
    // such orders without showing them when the person allows it: src/browser/grant.js)
    if (selfOnly && (outs.length !== 1 || outs[0].address !== address)) throw new Error('refused: an order must pay nobody but this wallet');
    const tx = makeTx(inputs, outs, payload);
    if (sign) { if (extra.length) throw new Error('an outside signer signs only this wallet\'s own coins'); return { signed: await sign(tx, { fee }), outs, fee, rate, capped }; }
    return { signed: kaspa.signTransaction(tx, [privateKey, ...extra.map(x => new kaspa.PrivateKey(x.privateKeyHex))], true), outs, fee, rate, capped };
  }

  async function sendOnce(payments, payload, extra = [], selfOnly = false) {
    const tb = performance.now();
    if (!cur) await refreshUtxos();
    if (!cur) throw new Error('no funds at ' + address);
    if (feerateAt === null || now() - feerateAt > FEERATE_STALE_MS) await Promise.race([refreshFeerate(), new Promise(r => setTimeout(r, 3000))]);   // (a slow node never holds an order more than 3 s)
    const { own, signed, outs, fee, rate, capped } = await build(payments, payload, extra, selfOnly);
    const t0 = performance.now(), buildMs = t0 - tb;
    let transactionId;
    try { ({ transactionId } = await rpc.submitTransaction({ transaction: signed })); }
    catch (e) { e.txId = String(signed.id); throw e; }      // so a retry can tell whether this one got through after all
    const ms = performance.now() - t0;
    cur = plain(cur, outs[outs.length - 1].amount, { transactionId, index: outs.length - 1 });
    watch({ txId: String(transactionId), own, extra, payments, payload, selfOnly, fee, rate, capped, change: outs.length - 1, rebuild: !sign });
    return { txId: transactionId, ms, fee, buildMs, capped };
  }

  // ---- WAITING ORDERS (replace-by-fee). Every order sent is watched until it is in a block. Every CHECK_MS the oldest one is looked up:
  //   - still in the node's waiting room BUMP_AFTER_MS after it was sent: it is built again from the same coins at the going rate (at least twice
  //     its rate, never past FEE_MAX) and sent as a replacement; the orders chained behind it are rebuilt on its new change and sent after it.
  //     Same orders, new ids (onReplaced). Not when it already pays FEE_MAX (capped), when allowRaise says no, or when an order in the chain
  //     cannot be rebuilt here (an outside signer's: it would ask the person again; a `spend`). Those wait, and `status` says so;
  //   - gone from the waiting room: if its change (or a later one's) is among the confirmed coins, it is in a block; if the coin it spends is
  //     still unspent, the node dropped it (evicted, or restarted) and it is sent again.
  const pending = [];
  let timer = null, lastProblem = null;
  const canWatch = typeof rpc.getMempoolEntry === 'function';
  const lc = x => String(x).toLowerCase();
  function watch(rec) {
    if (!canWatch) return;
    pending.push({ ...rec, sentAt: now(), firstAt: now(), bumps: 0 });
    if (!timer) { timer = setInterval(() => { checkPending().catch(() => {}); }, CHECK_MS); if (timer && timer.unref) timer.unref(); }
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  async function resend(replace, rate) {
    // build the whole chain first, from the first order's own coins; nothing is sent unless every one of them builds
    const built = [];
    let prev = null;
    for (const p of pending) {
      const own = prev ? [prev, ...p.own.slice(1)] : p.own;
      const r = await assemble(own, p.extra, p.payments, p.payload, p.selfOnly, rate > p.rate ? rate : p.rate);
      built.push({ p, own, r });
      prev = plain(own[0], r.outs[r.outs.length - 1].amount, { transactionId: String(r.signed.id), index: r.outs.length - 1 });
    }
    if (replace) {
      if (!(built[0].r.fee > built[0].p.fee)) return 'capped';
      if (typeof rpc.submitTransactionReplacement !== 'function') return 'no replacement here';
      if (allowRaise) for (const b of built) if (b.r.fee > b.p.fee && !allowRaise({ oldTxId: b.p.txId, oldFee: b.p.fee, newFee: b.r.fee })) return 'not allowed';
    }
    for (let i = 0; i < built.length; i++) {
      const { p, own, r } = built[i];
      const send = i === 0 && replace ? rpc.submitTransactionReplacement : rpc.submitTransaction;
      const { transactionId } = await send.call(rpc, { transaction: r.signed });
      const old = { txId: p.txId, fee: p.fee };
      Object.assign(p, { txId: String(transactionId), own, fee: r.fee, rate: r.rate, capped: r.capped, sentAt: now(), bumps: p.bumps + 1 });
      cur = plain(own[0], r.outs[r.outs.length - 1].amount, { transactionId: String(transactionId), index: r.outs.length - 1 });
      if (onReplaced) { try { onReplaced({ oldTxId: old.txId, newTxId: p.txId, oldFee: old.fee, newFee: p.fee, capped: p.capped }); } catch { /* the page's own trouble */ } }
    }
    return null;
  }

  function checkPending() {
    if (!pending.length) { stop(); return Promise.resolve(); }
    return enqueue(async () => {
      while (pending.length) {
        const head = pending[0];
        let waiting = true;
        try { await rpc.getMempoolEntry({ transactionId: head.txId, includeOrphanPool: true, filterTransactionPool: false }); } catch { waiting = false; }
        if (!waiting) {
          let entries; try { ({ entries } = await rpc.getUtxosByAddresses([address])); } catch { return; }
          const coins = new Set(entries.map(e => lc(e.outpoint.transactionId) + ':' + Number(e.outpoint.index)));
          let last = -1;
          for (let i = 0; i < pending.length; i++) if (coins.has(lc(pending[i].txId) + ':' + pending[i].change)) last = i;
          if (last >= 0) { pending.splice(0, last + 1); lastProblem = null; continue; }      // in a block, with everything before it
          const first = head.own[0];
          if (head.rebuild && pending.every(p => p.rebuild) && coins.has(lc(first.outpoint.transactionId) + ':' + Number(first.outpoint.index)) && now() - head.sentAt >= BUMP_AFTER_MS) {
            try { lastProblem = await resend(false, feerate); } catch (e) { lastProblem = String((e && e.message) || e); }
          }
          return;
        }
        if (now() - head.sentAt < BUMP_AFTER_MS) return;
        if (!pending.every(p => p.rebuild)) { lastProblem = 'signed outside this page'; return; }
        if (head.capped) { lastProblem = 'capped'; return; }
        await refreshFeerate();
        const rate = feerate > head.rate * 2n ? feerate : head.rate * 2n;
        try { lastProblem = await resend(true, rate); } catch (e) { lastProblem = String((e && e.message) || e); }
        return;
      }
      stop();
    });
  }

  // An outside signer's order that failed is not sent again (that would ask the person again). One refused before it was submitted (the person
  // cancelled, the signer refused it) leaves the coins as they were. One that failed at the node: the coins are read again, and if the node took it
  // although its reply was lost (the change it left is the coin we now hold), it went through.
  async function landedOrThrow(e, waitMs) {
    if (!(e && e.txId)) throw e;
    try { await refreshUtxos(); } catch { /* keep the error below */ }
    if (e && e.txId && cur && cur.outpoint.transactionId === e.txId) return { txId: e.txId, ms: 0, fee: 0n, waitMs };
    throw e;
  }

  function enqueue(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }

  /** Send one order, in line behind the ones before it. Retries once from the confirmed state. */
  // (the answer also says where the time went, for the ?demo panel: waitMs behind earlier sends, buildMs, ms at the node, and `retried` with the first
  // attempt's error when it failed and was sent again)
  function sendOrder(order) {
    const tq = performance.now();
    return enqueue(async () => {
      const waitMs = performance.now() - tq;
      const payload = encodeOrder(tag(order));
      try { return { ...(await sendOnce([], payload, [], true)), waitMs }; }
      catch (e) {
        if (sign) return await landedOrThrow(e, waitMs);
        const retried = String((e && e.message) || e).slice(0, 140);
        await new Promise(r => setTimeout(r, 1200));
        await refreshUtxos();
        // The node may have taken it although the reply was lost (a timeout): if the change it left is the coin we
        // now hold, it is on its way, and sending the order again would make it twice.
        if (e.txId && cur && cur.outpoint.transactionId === e.txId) return { txId: e.txId, ms: 0, fee: 0n, waitMs, retried };
        return { ...(await sendOnce([], payload, [], true)), waitMs, retried };
      }
    });
  }

  /**
   * Send exact payload bytes (another protocol's, e.g. Kasia's), with optional payments ([{ address, amount }], before the change output, so the
   * first output is the first payment), in line behind earlier sends. Retries once from the confirmed state, as sendOrder.
   */
  function sendPayload(bytes, payments = []) {
    if (!(bytes instanceof Uint8Array)) return Promise.reject(new Error('a payload is bytes'));
    return enqueue(async () => {
      try { return await sendOnce(payments, bytes); }
      catch (e) {
        await new Promise(r => setTimeout(r, 1200));
        await refreshUtxos();
        if (e.txId && cur && cur.outpoint.transactionId === e.txId) return { txId: e.txId, ms: 0, fee: 0n };
        return await sendOnce(payments, bytes);
      }
    });
  }

  /** Pay someone (the test faucet) and, optionally, carry a payload: an order (an object) or the exact bytes (a Uint8Array, as a keep-alive coin's save needs). */
  function pay(toAddress, amount, payloadObj, extra = []) {
    return enqueue(async () => {
      const payload = !payloadObj ? null : payloadObj instanceof Uint8Array ? payloadObj : encodeOrder(tag(payloadObj));
      try { return await sendOnce([{ address: toAddress, amount }], payload, extra); }
      catch (e) {
        await new Promise(r => setTimeout(r, 1200));
        await refreshUtxos();
        return await sendOnce([{ address: toAddress, amount }], payload, extra);
      }
    });
  }

  /** Pay several addresses in one transaction ([{address, amount}]): the crowd's funding (tools/bot/crowd.mjs). Keep it to a few outputs: Kaspa's storage
   *  mass makes many small outputs in one transaction too heavy to be standard. */
  function payMany(outputs) {
    return enqueue(async () => {
      try { return await sendOnce(outputs, null); }
      catch (e) { await new Promise(r => setTimeout(r, 1200)); await refreshUtxos(); if (e.txId && cur && cur.outpoint.transactionId === e.txId) return { txId: e.txId, ms: 0, fee: 0n }; return await sendOnce(outputs, null); }
    });
  }

  /**
   * Send a transaction that is built from our current coin, in line behind our orders: build({ entry, privateKey, address }) returns
   * { tx, changeIndex, changeAmount, meta }, and the change becomes the coin the next order spends. (A keeper's renewal of somebody's keep-alive
   * coin is one: it takes our coin as its second input.) If the node refuses it, the current coin is untouched.
   */
  function spend(build) {
    return enqueue(async () => {
      if (sign) throw new Error('an outside signer signs only orders and payments');
      if (!cur) await refreshUtxos();
      if (!cur) throw new Error('no funds at ' + address);
      const { tx, changeIndex, changeAmount, meta } = build({ entry: cur, privateKey, address });
      const own0 = cur;
      const { transactionId } = await rpc.submitTransaction({ transaction: tx });
      cur = plain(cur, changeAmount, { transactionId, index: changeIndex });
      watch({ txId: String(transactionId), own: [own0], extra: [], payments: [], payload: null, selfOnly: false, fee: 0n, rate: 0n, capped: false, change: changeIndex, rebuild: false });
      return { txId: transactionId, meta };
    });
  }

  /**
   * RE-ENTRY (src/browser/host.js reentryNeed): a lane transaction with an empty payload, paying nobody, whose change becomes the coin the next
   * order spends. Every reader refuses it as an order, so no app sees it, but its change joins the readers' set of lane coins. In line behind
   * earlier sends. Not with an outside signer, which signs only orders (it would ask the person for a transaction they never asked for).
   */
  function reenter() {
    if (sign) return Promise.reject(new Error('an outside signer signs only orders'));
    if (!lane) return Promise.reject(new Error('a re-entry is a lane transaction'));
    return enqueue(async () => { if (!cur) await refreshUtxos(); if (!cur) throw new Error('no funds at ' + address); return await sendOnce([], new Uint8Array(0)); });
  }

  /** Make a coin of ours out of an entry listed by the node (for `extra` above). */
  const entryOf = e => plain(e, e.amount, { transactionId: e.outpoint.transactionId, index: e.outpoint.index });

  return { address, sendOrder, sendPayload, pay, payMany, spend, entryOf, refreshFeerate, refreshUtxos, reenter, checkPending, stop, get balance() { return cur ? cur.amount : 0n; },
    /** orders sent and not yet seen in a block: [{ txId, fee, capped, bumps, waitedMs }] */
    get pending() { return pending.map(p => ({ txId: p.txId, fee: p.fee, capped: p.capped, bumps: p.bumps, waitedMs: now() - p.firstAt })); },
    /** { waiting: how many, capped: one pays FEE_MAX and still waits, problem: why the oldest is not being raised, or null } */
    get status() { return { waiting: pending.length, capped: pending.some(p => p.capped), problem: lastProblem }; },
    /** the coin the next transaction spends first: { key: 'txid:index', amount }, or null (RE-ENTRY) */
    get coin() { return cur ? { key: String(cur.outpoint.transactionId).toLowerCase() + ':' + Number(cur.outpoint.index), amount: cur.amount } : null; } };
}
