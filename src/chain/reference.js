// A difficulty reference shipped with each build (public/reference-header.json, written by tools/reference-header.mjs from a node).
//
// The page judges headers by their target (difficulty): a block whose target is far easier than the chain's (EASY_FACTOR, headers.js) is a branch
// anybody could mine. Its idea of the chain's target is THE REFERENCE, one rule everywhere (referenceTarget below; host.js for mining blocks,
// lanefeed.js createLaneCheck for lane proofs): the EASIER of the two nodes' latest verified chain tips that BOTH nodes know (crossKnown), never
// easier than this build's floor. Both nodes come from one public resolver list, so an attacker may supply both, and two nodes showing the same
// branch, mined at an easy target, would set an easy reference together. The shipped header bounds that: its hash and proof of work are checked
// here (so it is a real header, not a typo), and its target, made generous, is a FLOOR on the reference, ALWAYS: from one node alone and from both.
//
// CROSS-KNOWN TIPS (30 Nov 2026, from an outside review). Until then the reference was the HARDER of the two tips, each counted on its own node's
// word. One dishonest node could then mine a single header at an inflated (harder) target on top of the real tip and show it as its tip: its proof
// of work checks, the reference became that target, the honest chain looked more than EASY_FACTOR times easier, and the app halted; stored as the
// basis (below), it locked the page out for up to 60 days. Now, with a second node present, a tip counts only once the OTHER node has its header
// (an inflated target breaks consensus's difficulty rule, so an honest node never holds it), and of the tips that count the easier is taken: one
// node can no longer raise the reference. A single node with no second one still counts alone (it could stop the app anyway by not answering),
// and nothing is stored from it.
//
// Generous, because difficulty moves honestly: Kaspa's difficulty adjustment follows the hash rate within minutes, and a build (or a version on
// Arweave) may be opened weeks later. So the floor is the header's target times a margin that grows with its age by the page's own clock (FLOOR_STEPS,
// eighteenth review: x2 under a day, x4 under a week, x8 under 30 days, x16 in the next 30 days); on top of that EASY_FACTOR (4) applies as
// everywhere. So a branch must be mined at no less than 1/8 of the build's difficulty on its first day, 1/16 in its first week, 1/32 in its first
// month and 1/64 in its second. The floor stops decaying there: a header older than
// FLOOR_MAX_AGE_MS (60 days) is refused ("this version is too old to verify difficulty"), and that version reads no lanes until a newer build ships a
// newer header. (Before 30 Nov 2026 the floor doubled every month without end: 1/4096 after six months.) An honest chain is refused only if its
// difficulty fell more than 8 times within a day of the basis, 16 within a week, 32 within a month, or 64 within two (MARGINS FROM DATA, below).
//
// WEAK SUBJECTIVITY (30 Nov 2026, from an outside review: a 60-day expiry on an immutable version is a dead-man's switch). A page that has verified the
// chain's tips keeps, per network, the newest basis it has seen (browser storage: { target, at }), and judges by THAT from then on instead of the
// shipped header whenever it is newer. So the 60 days run from the person's last visit, not from the build, and an old version keeps working for
// anyone who opens it now and then. The basis follows the chain's difficulty up at once and down slowly: a tip's target is taken as the new basis no
// easier than the old basis grown by its age (at most double per 30 days, nextBasis), so nodes that show easy tips on every visit cannot walk the floor
// down faster than an ageing build would. It is saved only from tips both nodes know (host.js, crossKnown). It follows difficulty UP no faster than
// double per day of its age (HARDEN_MS), however often it is updated (basisStep), so even two colluding nodes that mine headers at an inflated
// target cannot ratchet it up in one sitting: a basis 64 times too hard, which locks the page out, takes them six days, with the person's page
// meeting them at least once a day (fewer visits: longer). A basis that lags an honest rise in difficulty only
// makes the floor more generous for a while. What remains: a FIRST visit, or one after 60 days away, with an old build trusts the shipped header
// (and is refused past 60 days); and storage the person clears starts over from it.
import { verifyHeader, EASY_FACTOR } from './headers.js';
import { ANCHOR_KEY, ANCHOR_REACH_MS } from './lightclient.js';

export const FLOOR_DRIFT = 8n;                  // the floor's margin for a basis one to four weeks old (FLOOR_STEPS)
/**
 * THE MARGIN SHRINKS FOR A RECENT BASIS (fifteenth review, 1 Dec 2026). The floor's margin is there for honest falls in difficulty since the basis was
 * taken, so it should be no larger than the time since then allows. It was x16 whatever the basis's age, so a person who visits daily (a basis
 * hours old) let two nodes of one attacker show headers 64 times easier than the chain, as a build a month old did. Now the margin grows with the
 * basis's age by this page's clock: x4 under a day, x8 under a week, x16 under 30 days, x32 up to 60 (then refused, TOO_OLD). A daily visitor's
 * page accepts headers at most 16 times easier than the chain (x4, and EASY_FACTOR on top), so a branch costs it four times what it did. The
 * price: an honest fall of more than 16-fold within a day of the basis (unverified by the light client, which moves the basis at once) halts lanes
 * until the basis loosens or a reset, citing the easy tips as evidence, forgets it; and two colluding nodes now lock a daily visitor's page out by
 * raising the basis 16-fold (four days, headers up to 16 W) instead of 64-fold.
 */
/*
 * MARGINS FROM DATA (eighteenth review, 1 Dec 2026). The largest fall in difficulty, as the public explorers' history gives it (api.kaspa.org and
 * api-tn10.kaspa.org, /info/hashrate/history, 15-minute and hourly samples, read on 1 Dec 2026), from any sample to any later one within the window:
 *   mainnet, June 2022 to 4 May 2025 and 7 May 2025 to 1 Dec 2026 (the launch months, and Crescendo's tenfold block rate of 5 May 2025, which cut
 *   each block's difficulty tenfold by a rule change, left out): 2.94-fold within a day, a week, 30 or 60 days (15-minute samples, one spike on
 *   15-16 Dec 2023; hourly samples: 2.10); since Crescendo alone 1.70 / 1.78 / 2.04 / 2.14 within a day / week / 30 / 60 days;
 *   testnet-10, 22 Nov to 1 Dec 2026 (all the history its explorer keeps): 1.67 within a day, 1.71 within the nine days.
 * The rise over 36 hours, which EASY_FACTOR must cover for a block proven that long after the reference, reached 4.35 in June 2022 (1.66 since
 * Crescendo), so EASY_FACTOR stays 4. The margins were x4 / x8 / x16 / x32 (an honest chain refused past a 16 / 32 / 64 / 128-fold fall); they are
 * now x2 / x4 / x8 / x16 (refused past 8 / 16 / 32 / 64), at least 2.7 times the worst fall seen. A branch costs a daily visitor's page twice what it
 * did (1/8 of the chain's difficulty, not 1/16); two colluding nodes now lock that page out by raising its basis 8-fold, not 16-fold (three days
 * of headers at 2, 4 and 8 W, 14 W in all, instead of 30 W over four), which a reset citing the easy tips undoes.
 */
export const FLOOR_STEPS = Object.freeze([[24 * 3600 * 1000, 2n], [7 * 24 * 3600 * 1000, 4n], [30 * 24 * 3600 * 1000, 8n]]);
export const FLOOR_DOUBLING_MS = 30 * 24 * 3600 * 1000;
export const FLOOR_MAX_AGE_MS = 2 * FLOOR_DOUBLING_MS;
export const HARDEN_MS = 24 * 3600 * 1000;      // the basis may grow at most twice as hard per this much of its age, however often it is updated (nextBasis)
export const TOO_OLD = 'this version is too old to verify difficulty: its reference header, and the newest chain tip this page has verified, are more than 60 days old, so open a newer version of the browser';

/**
 * The easiest target the page takes as the reference: the basis's `target` (the shipped header's, or the newest this page verified), made generous for
 * its age (`headerMs` to `nowMs`, FLOOR_STEPS): x2 under a day, x4 under a week, x8 under 30 days, x16 up to 60 days. Older: throws TOO_OLD (the floor
 * does not keep decaying). A clock before the header counts as no age.
 */
export const floorDrift = age => { for (const [ms, d] of FLOOR_STEPS) if (age < ms) return d; return FLOOR_DRIFT * 2n; };
export function floorTarget(target, headerMs, nowMs) {
  const age = Math.max(0, Number(nowMs) - Number(headerMs));
  if (age > FLOOR_MAX_AGE_MS) throw new Error(TOO_OLD);
  return BigInt(target) * floorDrift(age);
}

/**
 * THE REFERENCE: from the nodes' latest verified tips THAT COUNT (`node`, `witness`: targets, or null; with a second node, only tips the other node
 * knows count: crossKnown) and the shipped floor (`floor`, or null): the EASIER of the tips given, never easier than the floor. Null while no tip
 * counts (the lane check then judges by the floor alone; host.js waits for a tip).
 */
export function referenceTarget({ node = null, witness = null, floor = null }) {
  const tips = [node, witness].filter(t => t !== null);
  if (!tips.length) return null;
  const easiest = tips.reduce((a, b) => (b > a ? b : a));
  return floor !== null && floor < easiest ? floor : easiest;
}

/**
 * Which tips count toward the reference: `node`, `witness` ({ hash, target } of each node's verified tip, or null), `nodeKnown`: the second node has
 * the first node's tip header with that target; `witnessKnown`: the first node has the second's. `paired`: a second node is there. Paired, a tip
 * counts only if the other node knows it; alone, the first node's tip counts (nothing to cross it with). Returns { node, witness } targets (null:
 * does not count) and `cross`: some tip counts because both nodes know it (only then may the page's stored basis move: host.js onTips).
 */
export function crossKnown({ node = null, witness = null, nodeKnown = false, witnessKnown = false, paired = false }) {
  if (!paired) return { node: node ? node.target : null, witness: null, cross: false };
  const n = node && nodeKnown ? node.target : null, w = witness && witnessKnown ? witness.target : null;
  return { node: n, witness: w, cross: n !== null || w !== null };
}

/**
 * Asks the nodes for the tips that count (crossKnown): each node's tip, verified (hash and proof of work), and whether the other node has that header
 * with the same target. A tip seconds old may not have reached the other node yet, so a tip not yet known is asked about once more after `settleMs`.
 * `witness`: the second node, or null. Resolves to crossKnown's answer plus `reference` (referenceTarget of the tips that count, with `floor`).
 */
export async function tipsReference({ kaspa, rpc, witness = null, floor = null, settleMs = 1500, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const tipOf = async n => { try { const h = (await n.getSink()).sink, v = verifyHeader(kaspa, (await n.getBlock({ hash: h, includeTransactions: false })).block.header, h); return v.ok ? { hash: h, target: v.target } : null; } catch { return null; } };
  const knows = async (n, t) => { try { const v = verifyHeader(kaspa, (await n.getBlock({ hash: t.hash, includeTransactions: false })).block.header, t.hash); return v.ok && v.target === t.target; } catch { return false; } };
  const node = await tipOf(rpc), wtip = witness ? await tipOf(witness) : null;
  let nodeKnown = false, witnessKnown = false;
  if (witness) {
    for (let round = 0; round < 2; round++) {
      if (node && !nodeKnown) nodeKnown = await knows(witness, node);
      if (wtip && !witnessKnown) witnessKnown = await knows(rpc, wtip);
      if ((!node || nodeKnown) && (!wtip || witnessKnown)) break;
      if (round === 0) await sleep(settleMs);
    }
  }
  const c = crossKnown({ node, witness: wtip, nodeKnown, witnessKnown, paired: !!witness });
  return { ...c, reference: referenceTarget({ node: c.node, witness: c.witness, floor }) };
}

/**
 * How far the basis may move after `age` ms, per `unit` (HARDEN_MS harder, FLOOR_DOUBLING_MS easier): 2^(age/unit) up to one unit, then 1 + age/unit.
 * The first part compounds exactly (2^a x 2^b = 2^(a+b)), so however often the basis is updated it moves at most double per unit; the second keeps a
 * single step after a long absence small (7-fold after 6 units, not 64). Until 1 Dec 2026 it was 1 + age/unit at every step, which compounds to e
 * (2.7-fold) per unit at one update a minute: the "at most double a day" the paper claimed did not hold (ninth review). Returns a factor in 1e12ths.
 */
const STEP_ONE = 1_000_000_000_000n;
export function basisStep(age, unit) {
  const x = Math.max(0, Number(age)) / Number(unit);
  return x <= 1 ? BigInt(Math.round(Math.pow(2, x) * 1e12)) : STEP_ONE + (STEP_ONE * BigInt(Math.floor(Number(age)))) / BigInt(unit);
}
/**
 * The next basis after verified tips at target `tip` (a bigint, the reference given by tips both nodes know), from the basis in effect `prev`
 * ({ target, at }): the tip's target, but never easier than `prev.target` x basisStep(age, FLOOR_DOUBLING_MS), and never harder than `prev.target`
 * / basisStep(age, HARDEN_MS), its age by this page's clock. So at most double as hard per day and double as easy per 30 days, whatever the number of
 * updates; raising it 64-fold takes at least six days, with an update at least once a day. Returns { target, at: nowMs }.
 */
// `verified` (tenth review, 1 Dec 2026): the tip's target comes from the light client, with a work proof from its anchor (src/chain/lightclient.js), so
// the basis may follow it DOWN at once: a fall in difficulty it verified is the network's. Without it, an honest fall of more than 64-fold (a large
// miner leaving testnet) left the floor refusing the honest chain for months, with no attacker. Up stays bounded (at most double a day) either way.
export function nextBasis(prev, tip, nowMs, { verified = false } = {}) {
  const age = Math.max(0, Math.floor(Number(nowMs) - Number(prev.at)));
  const easiest = verified ? BigInt(tip) : (prev.target * basisStep(age, FLOOR_DOUBLING_MS)) / STEP_ONE;
  const st = basisStep(age, HARDEN_MS), hardest = (prev.target * STEP_ONE + st - 1n) / st;   // rounded up: never harder than the bound
  const t = BigInt(tip);
  return { target: t > easiest ? easiest : t < hardest ? hardest : t, at: Number(nowMs) };
}
/**
 * RESET CHAIN CHECKS (tenth review, 1 Dec 2026). What the page keeps to judge the chain (the basis, the light client's anchor, feeds it skips) sits
 * under keys of its own, apart from the wallet (`kb.vault`), pinned nodes and apps' data. A page locked out by a basis two nodes raised used to be
 * undone only by clearing the site's storage, which deletes a saved wallet too; resetChainChecks removes only these keys (the browser's "reset chain
 * checks" control), and the next check starts from this version's shipped header, as a first visit does. Returns the keys removed.
 */
export const isChainCheckKey = k => typeof k === 'string' && (k.startsWith('kb.basis.') || (k.startsWith('kb.lc.') && k !== 'kb.lc.follow') || k === 'kb.badfeeds' || k.startsWith('kb.lockout.'));
export function resetChainChecks(storage) {
  const gone = [];
  try {
    const keys = []; for (let i = 0; i < storage.length; i++) keys.push(storage.key(i));
    for (const k of keys) if (isChainCheckKey(k)) { storage.removeItem(k); gone.push(k); }
  } catch { /* storage off: nothing kept, nothing to reset */ }
  return gone;
}
/** The browser-storage key of a network's basis. */
export const basisKey = network => 'kb.basis.' + network;
/** The basis this page saved for `network` ({ target: bigint, at: ms }), or null (none, unreadable, or storage refused). */
export function loadBasis(storage, network) {
  try {
    const j = JSON.parse(storage.getItem(basisKey(network)) || 'null');
    if (!j || !/^[0-9]{1,80}$/.test(String(j.target)) || !Number.isFinite(Number(j.at)) || BigInt(j.target) <= 0n) return null;
    return { target: BigInt(j.target), at: Number(j.at) };
  } catch { return null; }
}
/** Saves a basis for `network`. False when storage refused it (the page still works: from the shipped header next time). */
export function saveBasis(storage, network, basis) {
  try { storage.setItem(basisKey(network), JSON.stringify({ target: String(basis.target), at: Number(basis.at) })); return true; } catch { return false; }
}

/**
 * Checks a shipped reference ({ network, hash, header }): the header must hash to `hash` and meet its own proof of work, on the app's `network`.
 * `seen` (optional): the basis this page saved from tips it verified ({ target, at }, loadBasis); when newer than the shipped header it is the basis.
 * Returns { hash, target, timestamp, daaScore, basis, basisFrom ('seen' or 'shipped'), floor } (floor: floorTarget of the basis at `nowMs`), or throws
 * why not (TOO_OLD when the basis is more than 60 days old).
 */
export function checkReference(kaspa, ref, network, nowMs = Date.now(), seen = null) {
  if (!ref || typeof ref !== 'object' || !ref.header || !/^[0-9a-f]{64}$/.test(String(ref.hash || ''))) throw new Error('this build\'s reference header is malformed');
  if (ref.network !== network) throw new Error('this build\'s reference header is for ' + ref.network + ', not ' + network);
  const v = verifyHeader(kaspa, ref.header, ref.hash);
  if (!v.ok) throw new Error('this build\'s reference header failed: ' + v.why);
  const timestamp = Number(ref.header.timestamp);
  const useSeen = !!(seen && seen.target > 0n && Number(seen.at) > timestamp);
  const basis = useSeen ? { target: seen.target, at: Number(seen.at) } : { target: v.target, at: timestamp };
  return { hash: ref.hash, header: ref.header, target: v.target, timestamp, daaScore: String(ref.header.daaScore), basis, basisFrom: useSeen ? 'seen' : 'shipped', floor: floorTarget(basis.target, basis.at, nowMs) };
}

/** Fetches and checks the reference served with the page (`reference-header.json`). Throws when it is missing or does not check out. */
// `storage`: where the page keeps its basis (localStorage), or null.
export async function loadReference(kaspa, network, { fetchImpl = (...a) => fetch(...a), url = 'reference-header.json', nowMs = Date.now(), storage = null } = {}) {
  let ref;
  try { ref = await (await fetchImpl(url, { cache: 'no-store' })).json(); } catch { throw new Error('this build\'s reference header could not be read'); }
  return checkReference(kaspa, ref, network, nowMs, storage ? loadBasis(storage, network) : null);
}

/**
 * A RESET IS WHAT AN ATTACKER WANTS (fourteenth review, 1 Dec 2026). Resetting chain checks makes a page judge the chain by weaker checks: without its
 * basis, by its build's floor; without its saved anchor, without the work check unless the build's header is under a day old. Two nodes of one
 * attacker can stop a page for free (silence, a lie, a halt) and the page itself offered the reset button on every halt, so "reset to get going
 * again" was an attack path costing nothing but persuasion. Now a reset needs EVIDENCE the page can check and an attacker cannot make cheaply, and
 * clears only what that evidence implicates; without evidence it is only scheduled, and takes effect after RESET_COOLDOWN_MS:
 *   'away'   the anchor this device saved is older than ANCHOR_REACH_MS by the page's own clock, so honest nodes may no longer keep the blocks to
 *            verify from (the device was away; nodes cannot make an anchor old). Clears the anchor only: the basis stays.
 *   'basis'  within the last LOCKOUT_FRESH_MS, chain tips BOTH nodes know were more than EASY_FACTOR times easier than the floor (host.js onLockout:
 *            a raised basis, or an honest fall of more than 64-fold). Two nodes of one attacker can show this cheaply (a header at an easy target),
 *            so it clears the basis only, never the anchor: the work check stays required where it was.
 * A reset done is recorded (RESET_KEY, not a chain-check key) and shown by the bar. After any reset the page is where a first visit is: it signs
 * only after a clean check under the floor of its build's header and, while that header is under a day old (nodes keep its blocks), only after
 * the work check verified from it (lightclient.js required; host.js chainHoldsSigning): the stricter of the two that can run.
 */
export const RESET_COOLDOWN_MS = 24 * 3600 * 1000;
export const LOCKOUT_FRESH_MS = 3600 * 1000;
export const RESET_KEY = 'kb.reset';
export const lockoutKey = network => 'kb.lockout.' + network;
/** Notes that tips both nodes know were too easy for the floor (host.js onLockout): `tip`, `floor` targets (bigints). */
export function noteLockout(storage, network, { tip, floor }, nowMs = Date.now()) {
  try { storage.setItem(lockoutKey(network), JSON.stringify({ at: Number(nowMs), tip: String(tip), floor: String(floor) })); return true; } catch { return false; }
}
const hoursAgo = (ms, nowMs) => Math.round((Number(nowMs) - Number(ms)) / 360000) / 10;
/**
 * The evidence that this page is locked out for a reason an attacker cannot cheaply make (above): [{ kind: 'away' | 'basis', text, clears: [keys] }].
 * Empty when there is none: then a reset is only scheduled (scheduleReset).
 */
export function lockoutEvidence(storage, network, nowMs = Date.now()) {
  const ev = [];
  try {
    const a = JSON.parse(storage.getItem(ANCHOR_KEY(network)) || 'null'), ts = a && a.header ? Number(a.header.timestamp) : NaN;
    if (Number.isFinite(ts) && Number(nowMs) - ts >= ANCHOR_REACH_MS) {
      ev.push({ kind: 'away', clears: [ANCHOR_KEY(network)],
        text: 'this device last verified the chain from a block of ' + new Date(ts).toISOString().slice(0, 16).replace('T', ' ') + ' UTC, ' + hoursAgo(ts, nowMs) + ' hours ago by this device\'s clock; nodes keep about thirty hours of blocks, so the work check may have nothing left to start from' });
    }
  } catch { /* unreadable: no evidence */ }
  try {
    const l = JSON.parse(storage.getItem(lockoutKey(network)) || 'null');
    if (l && Number(nowMs) - Number(l.at) <= LOCKOUT_FRESH_MS && Number(nowMs) >= Number(l.at) && BigInt(l.tip) > BigInt(l.floor) * EASY_FACTOR) {
      const times = BigInt(l.tip) / BigInt(l.floor);
      ev.push({ kind: 'basis', clears: [basisKey(network), lockoutKey(network)],
        text: 'at ' + new Date(Number(l.at)).toISOString().slice(11, 16) + ' UTC both nodes showed chain tips ' + times + ' times easier than this page\'s floor: the difficulty basis it saved may have been raised by nodes, or the network\'s difficulty fell more than 64-fold' });
    }
  } catch { /* unreadable: no evidence */ }
  return ev;
}
/** Resets only what `evidence` implicates (and the feeds skipped), and records it. Returns the keys removed. */
export function resetForEvidence(storage, evidence, nowMs = Date.now()) {
  const gone = [];
  const keys = new Set(['kb.badfeeds']); for (const e of evidence || []) for (const k of e.clears || []) keys.add(k);
  try { for (const k of keys) if (storage.getItem(k) !== null) { storage.removeItem(k); gone.push(k); } } catch { /* storage off */ }
  try { storage.setItem(RESET_KEY, JSON.stringify({ done: Number(nowMs), why: (evidence || []).map(e => e.kind), removed: gone })); } catch { /* as above */ }
  return gone;
}
/** Schedules a full reset for RESET_COOLDOWN_MS from now (no evidence of a lockout). Returns when it takes effect. */
export function scheduleReset(storage, nowMs = Date.now()) {
  const after = Number(nowMs) + RESET_COOLDOWN_MS;
  try { storage.setItem(RESET_KEY, JSON.stringify({ after })); } catch { /* storage off: nothing to reset either */ }
  return after;
}
/** { after } while a reset is scheduled, { done, why, removed } after one, or null. */
export function resetState(storage) {
  try { const j = JSON.parse(storage.getItem(RESET_KEY) || 'null'); return j && (Number.isFinite(j.after) || Number.isFinite(j.done)) ? j : null; } catch { return null; }
}
export function cancelReset(storage) { try { const j = resetState(storage); if (j && Number.isFinite(j.after)) storage.removeItem(RESET_KEY); } catch { /* storage off */ } }
/** On each load: a scheduled reset whose cooldown has passed is done now (every chain-check key). Returns the keys removed, or null if none was due. */
export function applyDueReset(storage, nowMs = Date.now()) {
  const j = resetState(storage);
  if (!j || !Number.isFinite(j.after) || Number(nowMs) < j.after) return null;
  const gone = resetChainChecks(storage);
  try { storage.setItem(RESET_KEY, JSON.stringify({ done: Number(nowMs), why: ['scheduled'], removed: gone })); } catch { /* storage off */ }
  return gone;
}
