// A difficulty reference shipped with each build (public/reference-header.json, written by tools/reference-header.mjs from a node).
//
// The page judges headers by their target (difficulty): a block whose target is far easier than the chain's (EASY_FACTOR, headers.js) is a branch
// anybody could mine. Its idea of the chain's target comes from the tips of its two nodes. Until the second node's tip is known, it has only the first
// node's word, and a first node showing a branch of its own, mined at an easy target, would set an easy reference. The shipped header bounds that: its
// hash and proof of work are checked here (so it is a real header, not a typo), and its target, made generous, is a FLOOR on the difficulty the page
// accepts from one node alone.
//
// Generous, because difficulty moves honestly: Kaspa's difficulty adjustment follows the hash rate within minutes, and a build (or a version on
// Arweave) may be opened months later. So the floor is the header's target times FLOOR_DRIFT (16), doubled for every FLOOR_DOUBLING_MS (30 days) of the
// header's age by the page's own clock, and on top of that EASY_FACTOR (4) applies as everywhere. An honest chain is refused only if its difficulty fell
// more than 64 times within a month of the build (128 times within two, ...), far beyond what testnet-10 or mainnet have done. A node showing an easy
// branch must still mine it at no less than about 1/64 of the build's difficulty: that bounds the cheap branch, it does not remove it. With both nodes'
// tips known, the floor is not used (the harder of the two tips is the reference, as before), so a lasting honest fall in difficulty never blocks the
// page once a second node answers.
import { verifyHeader } from './headers.js';

export const FLOOR_DRIFT = 16n;
export const FLOOR_DOUBLING_MS = 30 * 24 * 3600 * 1000;

/** The easiest target the page takes from one node alone: the shipped header's `target`, made generous for its age (`headerMs` to `nowMs`). */
export function floorTarget(target, headerMs, nowMs) {
  const age = Math.max(0, Number(nowMs) - Number(headerMs));
  const doublings = BigInt(Math.min(40, Math.floor(age / FLOOR_DOUBLING_MS)));
  return BigInt(target) * FLOOR_DRIFT * (1n << doublings);
}

/**
 * The page's reference target from the nodes' verified tips (`node`, `witness`: targets, or null when unknown) and the shipped floor (`floor`, or
 * null): the harder of both tips once the second node's is known; before that, the first node's, but never easier than the floor.
 */
export function referenceTarget({ node = null, witness = null, floor = null }) {
  if (witness !== null) return node !== null && node < witness ? node : witness;
  if (node === null) return null;
  return floor !== null && floor < node ? floor : node;
}

/**
 * Checks a shipped reference ({ network, hash, header }): the header must hash to `hash` and meet its own proof of work, on the app's `network`.
 * Returns { hash, target, timestamp, daaScore, floor } (floor: floorTarget at `nowMs`), or throws why not.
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
