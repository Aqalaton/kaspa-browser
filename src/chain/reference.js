// A difficulty reference shipped with each build (public/reference-header.json, written by tools/reference-header.mjs from a node).
//
// The page judges headers by their target (difficulty): a block whose target is far easier than the chain's (EASY_FACTOR, headers.js) is a branch
// anybody could mine. Its idea of the chain's target is THE REFERENCE, one rule everywhere (referenceTarget below; host.js for mining blocks,
// lanefeed.js createLaneCheck for lane proofs): the harder of the two nodes' latest verified chain tips, never easier than this build's floor. Both
// nodes come from one public resolver list, so an attacker may supply both, and two nodes showing the same branch, mined at an easy target, would set
// an easy reference together (one alone could before the second answered). The shipped header bounds that: its hash and proof of work are checked
// here (so it is a real header, not a typo), and its target, made generous, is a FLOOR on the reference, ALWAYS: from one node alone and from both.
//
// Generous, because difficulty moves honestly: Kaspa's difficulty adjustment follows the hash rate within minutes, and a build (or a version on
// Arweave) may be opened weeks later. So the floor is the header's target times FLOOR_DRIFT (16) in the header's first FLOOR_DOUBLING_MS (30 days) by
// the page's own clock, and twice that (32) in the next 30 days; on top of that EASY_FACTOR (4) applies as everywhere. So a branch must be mined at no
// less than 1/64 of the build's difficulty in its first month and 1/128 in its second. The floor stops decaying there: a header older than
// FLOOR_MAX_AGE_MS (60 days) is refused ("this version is too old to verify difficulty"), and that version reads no lanes until a newer build ships a
// newer header. (Before 30 Nov 2026 the floor doubled every month without end: 1/4096 after six months.) An honest chain is refused only if its
// difficulty fell more than 64 times within a month of the build, or 128 times within two.
//
// WEAK SUBJECTIVITY (30 Nov 2026, from an outside review: a 60-day expiry on an immutable version is a dead-man's switch). A page that has verified the
// chain's tips keeps, per network, the newest basis it has seen (browser storage: { target, at }), and judges by THAT from then on instead of the
// shipped header whenever it is newer. So the 60 days run from the person's last visit, not from the build, and an old version keeps working for
// anyone who opens it now and then. The basis follows the chain's difficulty up at once and down slowly: a tip's target is taken as the new basis no
// easier than the old basis grown by its age (about double per 30 days, nextBasis), so nodes that show easy tips on every visit cannot walk the floor
// down faster than an ageing build would. It is saved only from tips of two nodes that both verified (host.js). What remains: a FIRST visit, or one
// after 60 days away, with an old build trusts the shipped header (and is refused past 60 days); and storage the person clears starts over from it.
import { verifyHeader } from './headers.js';

export const FLOOR_DRIFT = 16n;
export const FLOOR_DOUBLING_MS = 30 * 24 * 3600 * 1000;
export const FLOOR_MAX_AGE_MS = 2 * FLOOR_DOUBLING_MS;
export const TOO_OLD = 'this version is too old to verify difficulty: its reference header, and the newest chain tip this page has verified, are more than 60 days old, so open a newer version of the browser';

/**
 * The easiest target the page takes as the reference: the shipped header's `target`, made generous for its age (`headerMs` to `nowMs`): x16 in its
 * first 30 days, x32 up to 60 days. Older: throws TOO_OLD (the floor does not keep decaying). A clock before the header counts as no age.
 */
export function floorTarget(target, headerMs, nowMs) {
  const age = Math.max(0, Number(nowMs) - Number(headerMs));
  if (age > FLOOR_MAX_AGE_MS) throw new Error(TOO_OLD);
  const doublings = BigInt(Math.floor(age / FLOOR_DOUBLING_MS));
  return BigInt(target) * FLOOR_DRIFT * (1n << (doublings > 1n ? 1n : doublings));
}

/**
 * THE REFERENCE: from the nodes' latest verified tips (`node`, `witness`: targets, or null when unknown) and the shipped floor (`floor`, or null):
 * the harder of the tips known, never easier than the floor, whichever node or nodes answered. Null while no tip is known (the lane check then
 * judges by the floor alone; host.js waits for a tip).
 */
export function referenceTarget({ node = null, witness = null, floor = null }) {
  const tips = [node, witness].filter(t => t !== null);
  if (!tips.length) return null;
  const hardest = tips.reduce((a, b) => (b < a ? b : a));
  return floor !== null && floor < hardest ? floor : hardest;
}

/**
 * The next basis after verified tips at target `tip` (a bigint, the reference the tips gave), from the basis in effect `prev` ({ target, at }): the
 * tip's target, but never easier than `prev.target` grown by (1 + its age / FLOOR_DOUBLING_MS), its age by this page's clock. Harder is taken at once.
 * Returns { target, at: nowMs }.
 */
export function nextBasis(prev, tip, nowMs) {
  const age = BigInt(Math.max(0, Math.floor(Number(nowMs) - Number(prev.at))));
  const cap = prev.target + (prev.target * age) / BigInt(FLOOR_DOUBLING_MS);
  const t = BigInt(tip);
  return { target: t < cap ? t : cap, at: Number(nowMs) };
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
