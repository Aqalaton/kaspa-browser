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
import { verifyHeader } from './headers.js';

export const FLOOR_DRIFT = 16n;
export const FLOOR_DOUBLING_MS = 30 * 24 * 3600 * 1000;
export const FLOOR_MAX_AGE_MS = 2 * FLOOR_DOUBLING_MS;
export const TOO_OLD = 'this version is too old to verify difficulty: its reference header is more than 60 days old, so open a newer version of the browser';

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
 * Checks a shipped reference ({ network, hash, header }): the header must hash to `hash` and meet its own proof of work, on the app's `network`.
 * Returns { hash, target, timestamp, daaScore, floor } (floor: floorTarget at `nowMs`), or throws why not (TOO_OLD past 60 days).
 */
export function checkReference(kaspa, ref, network, nowMs = Date.now()) {
  if (!ref || typeof ref !== 'object' || !ref.header || !/^[0-9a-f]{64}$/.test(String(ref.hash || ''))) throw new Error('this build\'s reference header is malformed');
  if (ref.network !== network) throw new Error('this build\'s reference header is for ' + ref.network + ', not ' + network);
  const v = verifyHeader(kaspa, ref.header, ref.hash);
  if (!v.ok) throw new Error('this build\'s reference header failed: ' + v.why);
  const timestamp = Number(ref.header.timestamp);
  return { hash: ref.hash, target: v.target, timestamp, daaScore: String(ref.header.daaScore), floor: floorTarget(v.target, timestamp, nowMs) };
}

/** Fetches and checks the reference served with the page (`reference-header.json`). Throws when it is missing or does not check out. */
export async function loadReference(kaspa, network, { fetchImpl = (...a) => fetch(...a), url = 'reference-header.json', nowMs = Date.now() } = {}) {
  let ref;
  try { ref = await (await fetchImpl(url, { cache: 'no-store' })).json(); } catch { throw new Error('this build\'s reference header could not be read'); }
  return checkReference(kaspa, ref, network, nowMs);
}
