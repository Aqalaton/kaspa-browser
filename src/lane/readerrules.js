// READER RULES, VERSIONED (thirteenth review, 1 Dec 2026). What every reader of a lane decides alike, before an app's own rules see anything: which
// lane transactions are orders at all (src/chain/sender.js decodeOrder: the payload's prefix, JSON, nesting, reserved keys; the size cap below; the
// engine's own kinds), and the lane-intrinsic flag c (src/lane/replay.js). These ship with each version of the browser, so two browser versions
// with different reader rules can hand one app different orders or different c, and compute different states from the same lane. S3 (the paper)
// therefore holds between browsers applying the SAME reader-rules version, and an app's record pins the one it expects (`readerRules: N`). This
// browser applies that version's rules, or refuses to open the app's lane with a message saying so.
//
// The versions so far. They differ only in the c rule; the order limits and refusals are the same in both:
//   1  c = 1 when the coin an order's first input spends was made by ANY earlier lane transaction (1d0733f, the eighth review)
//   2  c = 1 only when that transaction is in the SAME STRETCH (4370fcf, the ninth review): a dropped old stretch no longer changes c
// A record that names no version gets the current one, and no promise across browser versions (the bar says so).
// The blocklist (src/browser/blocklist.js) is not a reader rule for an app that declares shared state: such an app is handed every order.
import { decodeOrder } from '../chain/sender.js';

export const ORDER_CHARS = 2000;               // an app order (encoded, it is twice as many hex characters)
const BIG_KINDS = new Set(['back', 'save', 'snap', 'chunk', 'part', 'copy']);
export const orderCap = o => (BIG_KINDS.has(o.t) ? Infinity : o.t === 'batch' ? 2 * ORDER_CHARS : ORDER_CHARS);   // as the engine's indexer
export const ENGINE_KINDS = new Set(['ckpt', 'cv', 'want', 'copy', 'save', 'part', 'chunk', 'snap', 'challenge']);

/**
 * REFUSALS FIRST (thirteenth review). The order a lane transaction carries, or null when every reader refuses it: no payload of ours, not JSON,
 * nested too deep, a reserved key, too long, or one of the engine's own kinds. A refused transaction is never handed to an app, so who sent it
 * does not matter: readers skip its signature check (and its mining proof) altogether. Its outputs still count as lane coins: its id covers them.
 */
export function readerOrder(payload) {
  const o = decodeOrder(payload || '');
  if (!o) return null;
  if (String(payload || '').length > 2 * orderCap(o)) return null;     // an ordinary order padded with junk: ignored
  if (ENGINE_KINDS.has(o.t)) return null;                             // the engine's own kinds are not app orders
  return o;
}

export const READER_RULES = 2;                 // this browser's current version
export const READER_RULE_SETS = Object.freeze({
  1: Object.freeze({ cRule: 'lane', from: '1d0733f' }),
  2: Object.freeze({ cRule: 'stretch', from: '4370fcf' }),
});

/** The reader rules an app's record asks for: { version, rules, pinned } or { refused: why }. */
export function readerRulesOf(rec) {
  const want = rec && rec.readerRules;
  if (want === undefined || want === null) return { version: READER_RULES, rules: READER_RULE_SETS[READER_RULES], pinned: false };
  if (!Number.isInteger(want) || !READER_RULE_SETS[want]) {
    return { refused: 'this app\'s record asks for reader rules version ' + String(want).slice(0, 12) + ', which this browser does not have (it has '
      + Object.keys(READER_RULE_SETS).join(' and ') + '). Reading its lane by other rules could hand it other orders than other browsers do, so it is not opened: use a browser version that has them' };
  }
  return { version: want, rules: READER_RULE_SETS[want], pinned: true };
}
