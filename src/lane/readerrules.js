// READER RULES, VERSIONED (thirteenth review, 1 Dec 2026). What every reader of a lane decides alike, before an app's own rules see anything: which
// lane transactions are orders at all (src/chain/sender.js decodeOrder: the payload's prefix, JSON, nesting, reserved keys; the size cap below; the
// engine's own kinds), and the lane-intrinsic flag c (src/lane/replay.js). These ship with each version of the browser, so two browser versions
// with different reader rules can hand one app different orders or different c, and compute different states from the same lane. S3 (the paper)
// therefore holds between browsers applying the SAME reader-rules version, and an app's record pins the one it expects (`readerRules: N`). This
// browser applies that version's rules, or refuses to open the app's lane with a message saying so.
//
// The versions so far. The order limits and refusals are the same in all; they differ in the c rule, the coin set and what state rules are handed:
//   1  c = 1 when the coin an order's first input spends was made by ANY earlier lane transaction (1d0733f, the eighth review)
//   2  c = 1 only when that transaction is in the SAME STRETCH (4370fcf, the ninth review): a dropped old stretch no longer changes c
//   3  as 2, with a BOUNDED COIN SET (fourteenth review): an output joins the set of lane coins only if it is a plain Schnorr key (script version 0,
//      a 32-byte key, OpCheckSig), worth at least COIN_MIN_SOMPI (0.1 KAS), and among the first COINS_PER_TX that qualify in its transaction; and
//      the set empties when a new stretch begins (a coin counts only in its own stretch under rule 2 anyway). Under 1 and 2 every plain output
//      of every lane transaction, Schnorr or ECDSA, of any value, joined and stayed for the whole replay, so a lane's readers held a set that
//      only grew: about 250 coins per transaction at most (a transaction's compute mass, about 400 grams an output), never forgotten, even
//      after the coins were spent outside the lane. Under 3 a reader holds at most COINS_PER_TX coins for each lane transaction of the CURRENT
//      stretch, a constant factor on what it holds for those transactions anyway (their orders). The rule is KaspaVerse's (rules 18), whose
//      coin set this browser's rule was first adapted into.
//   4  as 3, and what an app's STATE RULES are handed is only what the lane fixes (fifteenth review): an order whose sender is not lane-intrinsic
//      (c = 0) reaches the app with sender null, and no proof level p; the sender as this browser proved it and how come apart, as `seen`, for
//      showing people only (src/browser/protocol.js stateView). An app reading `a` of every order to decide its state (the canvas's cooldown does)
//      must stay on 3, where S3 holds for it only under A5 (no re-signed copy of an order paid from outside the lane was mined).
//   5  as 4, and COINS EXPIRE (sixteenth review): a coin leaves the set when a lane transaction spends it (every version does that) or once it is
//      older than the finality depth, LANE_FINALITY_DEPTH blue scores (about 12 hours), measured between the lane block that made it and the one
//      spending it, both covered by the lane's tips. Under 3 and 4 a coin spent OUTSIDE the lane (no lane reader sees that) stayed until its
//      stretch ended, and a stretch kept alive never ends: the set grew with every coin ever made and spent elsewhere. Under 5 a reader holds at
//      most COINS_PER_TX coins per lane transaction of the last finality depth, whatever the stretch's length. The cost: an order spending a coin
//      made more than 12 hours of blue score earlier is not lane-intrinsic (c = 0), as after a quiet spell; a wallet that waits longer than that
//      between orders starts again from an outside coin.
//   6  as 5, and the set is CAPPED (eighteenth review): at the first lane block of every CAP_SWEEP_BLUE blue scores (ten minutes) the set is swept
//      (expired coins leave) and then, if it holds more than COIN_CAP coins, the oldest leave (by the blue score of the lane block that made
//      them, then by outpoint) until COIN_KEEP (0.75 COIN_CAP) remain. Under 5 a lane busy for twelve hours could make a reader hold every
//      coin made in that time: four a lane transaction, about 300 to 420 bytes each (tools: measured in Node 18, 1 Dec 2026: 4.2 MB for 10,000
//      coins, 15 MB for 50,000, 36 MB for 200,000), so an attacker paying lane fees could fill a phone's memory. Under 6 a reader holds at most
//      COIN_CAP coins plus what ten minutes of the lane add. COIN_CAP = 50,000: about 15 MB, and one eviction (sorting the set, 12,500 coins
//      deleted) took 32 to 43 ms in that measurement (200,000: 215 to 311 ms, too long to stall a page on a phone). The rule is KaspaVerse's
//      (10,000 coins down to 7,500, swept every 6,000 blue scores), with a larger cap. The price: a coin evicted is an honest wallet's lane
//      coin as often as an attacker's. Whoever makes 50,000 coins within the finality depth evicts the oldest 12,500, and each wallet whose
//      coin goes has c = 0 on its next order (as after a quiet spell). Coins of 0.1 KAS can be recycled outside the lane (spent there, which
//      no reader sees), so the cost is fees, not capital (nineteenth review, checked against rusty-kaspa v2.1.0, 01b532e8): a lane transaction
//      making four coins from one input has a compute mass of 3,374 grams (0.0034 KAS at the minimum 100 sompi a gram, which counts compute
//      and transient mass only: mining/src/mempool/check_transaction_standard.rs) and spending the four outside the lane in one transaction
//      4,978 (0.0050 KAS): 0.0021 KAS a coin. But its KIP-9 storage mass is about 400,000 grams (10^12 / 10^7 for each 0.1 KAS output:
//      consensus/core/src/mass/mod.rs calc_storage_mass), four-fifths of a block's storage limit of 500,000 (consensus/core/src/config/
//      params.rs), the only per-transaction limit nodes apply (mining/src/mempool/check_transaction_limits.rs; the SDK's own generator at that
//      tag refused above 100,000, wallet/core/src/tx/mass.rs): at most one a block, ten a second, and last in line, as its fee rate counts the
//      storage mass. Four inputs to four outputs of like value avoid the storage mass (6,622 + 6,214 grams: 0.0032 KAS a coin), with no such
//      bound. By the first route (0.0021 KAS a coin, one transaction a block: 40 coins a second, so about 21 minutes for 50,000, well inside the
//      finality depth) filling the set from empty costs some 105 KAS and each later wave of 12,500 coins some 26 KAS; by the second (0.0032 KAS
//      a coin, unbounded) some 160 and 40 KAS (twenty-fifth review: one route per figure). Since the set is the
//      same in every reader, the page sees when its own coin has gone and re-enters (src/browser/host.js RE-ENTRY). 5 stays selectable.
//   7  as 6, and an app is handed ONLY ORDERS THIS PAGE WOULD SIGN (twenty-first review, 1 Dec 2026): every kind at most ORDER_CHARS bytes as
//      sent, a kind `t` of the page's form (a lower-case letter, then up to 23 of a-z 0-9 _ -), none of the kinds the page refuses to sign for an
//      app (APP_REFUSED_KINDS, src/browser/protocol.js orderRefusal). Under 1 to 6 the reader followed the engine's indexer: `back` orders had no
//      size cap at all (up to what a transaction's payload holds) and `batch` 4,000 bytes, though the page signs neither kind for an app and no
//      order over 2,000 bytes; only a sender other than this page could make them, and every reader still decoded, checked and handed them over.
//      So under 7 what a flood costs a reader, and what an app must replay, is bounded by the same 2,000 bytes an order as the page's own sends.
//      6 stays selectable.
// MANDATORY PINNING (sixteenth review). A record that names no version was read under the browser's current version, so the same record read
// differently in each browser version. From the sixteenth review one created before PIN_REQUIRED_FROM got version 1, a fixed meaning, with a
// warning; one created on or after it was refused.
// NO SILENT VERSION 1 (seventeenth review, 1 Dec 2026). Version 1 has a known hole: c = 1 for a coin made in ANY earlier stretch, which a feed can
// drop or add for free, so state rules granting by sender could be handed forged lane-intrinsic senders. Reading every unpinned old record under it
// kept that hole open for records whose authors never chose it. Now a lane record that pins no version is refused, however old: the safest choice,
// and it breaks nothing live (canvas.kaspa pins 3; kasia.kaspa has no lane). A record may still pin 1 or 2 on purpose; the bar then names the version.
// The blocklist (src/browser/blocklist.js) is not a reader rule for an app that declares shared state: such an app is handed every order.
import { decodeOrder } from '../chain/sender.js';

export const ORDER_CHARS = 2000;               // an app order (encoded, it is twice as many hex characters)
const BIG_KINDS = new Set(['back', 'save', 'snap', 'chunk', 'part', 'copy']);
export const orderCap = o => (BIG_KINDS.has(o.t) ? Infinity : o.t === 'batch' ? 2 * ORDER_CHARS : ORDER_CHARS);   // as the engine's indexer
export const ENGINE_KINDS = new Set(['ckpt', 'cv', 'want', 'copy', 'save', 'part', 'chunk', 'snap', 'challenge']);
// the kinds the page never signs for an app (src/browser/protocol.js orderRefusal), and the form of a kind it signs: under reader rules 7
// (`orders: 'page'`) an app is handed nothing else
export const APP_REFUSED_KINDS = new Set(['ckpt', 'cv', 'want', 'copy', 'part', 'chunk', 'snap', 'challenge', 'save', 'back', 'batch', 'world', 'genesis', 'upgrade', 'fork', 'pause']);
export const APP_KIND = /^[a-z][a-z0-9_-]{0,23}$/;

/**
 * REFUSALS FIRST (thirteenth review). The order a lane transaction carries, or null when every reader refuses it: no payload of ours, not JSON,
 * nested too deep, a reserved key, too long, or one of the engine's own kinds. A refused transaction is never handed to an app, so who sent it
 * does not matter: readers skip its signature check (and its mining proof) altogether. Its outputs still count as lane coins: its id covers them.
 */
// `rules` (a READER_RULE_SETS entry): under 7 (`orders: 'page'`) the page's own limits (ONLY ORDERS THIS PAGE WOULD SIGN); without, 1 to 6's.
// A caller that only decides whether to check a sender (lanefeed.js checkTx) may pass none: it then checks a superset, which costs, never changes.
export function readerOrder(payload, rules = null) {
  const o = decodeOrder(payload || '');
  if (!o) return null;
  if (rules && rules.orders === 'page') {
    if (String(payload || '').length > 2 * ORDER_CHARS) return null;   // the page's limit, for every kind
    if (typeof o.t !== 'string' || !APP_KIND.test(o.t) || APP_REFUSED_KINDS.has(o.t)) return null;
    return o;
  }
  if (String(payload || '').length > 2 * orderCap(o)) return null;     // an ordinary order padded with junk: ignored
  if (ENGINE_KINDS.has(o.t)) return null;                             // the engine's own kinds are not app orders
  return o;
}

export const READER_RULES = 7;                 // this browser's current version
export const PIN_REQUIRED_FROM = '2026-12-01T00:00:00Z';   // when pinning became mandatory (for the refusal's wording: every lane record must pin, readerRulesOf)
export const COIN_MIN_SOMPI = 10_000_000n;     // 0.1 KAS: the least value of an output that joins the coin set under version 3
export const COINS_PER_TX = 4;                 // the most outputs of one transaction that join it under version 3 (the first that qualify)
export const COIN_CAP = 50_000;                // version 6: the most coins the set holds after a sweep (above it, the oldest leave)
export const COIN_KEEP = COIN_CAP * 3 / 4;     // ...down to this many
export const CAP_SWEEP_BLUE = 6000;            // version 6: the set is swept at the first lane block of every this many blue scores (ten minutes)
export const READER_RULE_SETS = Object.freeze({
  1: Object.freeze({ cRule: 'lane', coins: 'all', from: '1d0733f' }),
  2: Object.freeze({ cRule: 'stretch', coins: 'all', from: '4370fcf' }),
  3: Object.freeze({ cRule: 'stretch', coins: 'bounded', from: 'review14' }),
  4: Object.freeze({ cRule: 'stretch', coins: 'bounded', senders: 'intrinsic', from: 'review15' }),
  5: Object.freeze({ cRule: 'stretch', coins: 'bounded', senders: 'intrinsic', expire: true, from: 'review16' }),
  6: Object.freeze({ cRule: 'stretch', coins: 'bounded', senders: 'intrinsic', expire: true, cap: COIN_CAP, from: 'review18' }),
  7: Object.freeze({ cRule: 'stretch', coins: 'bounded', senders: 'intrinsic', expire: true, cap: COIN_CAP, orders: 'page', from: 'review21' }),
});

/**
 * COIN CAP (version 6): the keys ('txid:index') that leave a set of `entries` ([key, { b: blue score }] pairs, in any order) holding more than
 * `cap` coins: the oldest by blue score, then by key, until `keep` remain. Empty when the set holds `cap` or fewer. The order is the coins' own,
 * never the set's insertion order (which a reorganisation changes), so every reader evicts the same coins.
 */
export function capEvictions(entries, cap = COIN_CAP, keep = Math.floor(cap * 3 / 4)) {
  const all = [...entries];
  if (all.length <= cap) return [];
  const old = all.map(([key, v]) => [v && v.b !== undefined ? Number(v.b) : -1, key]);
  old.sort((x, y) => (x[0] - y[0]) || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
  return old.slice(0, all.length - keep).map(x => x[1]);
}
const SCHNORR_COIN = /^0000(20[0-9a-f]{64}ac)$/;
const P2PK_ANY = /^0000(20[0-9a-f]{64}ac|21[0-9a-f]{66}ab)$/;
/**
 * Which outputs of a lane transaction join the set of lane coins under `rules` (a READER_RULE_SETS entry): [index] in output order. `outputs`:
 * [{ value, scriptPublicKey (hex "vvvv" + script) }]. Versions 1 and 2: every plain output (Schnorr or ECDSA key), any value. Version 3: plain
 * Schnorr keys of at least COIN_MIN_SOMPI, the first COINS_PER_TX of them.
 */
export function coinOutputs(rules, outputs) {
  const out = [];
  (outputs || []).forEach((o, i) => {
    const s = String(o.spk || '').toLowerCase();
    if (rules.coins !== 'bounded') { if (P2PK_ANY.test(s)) out.push(i); return; }
    let v; try { v = BigInt(o.value); } catch { return; }
    if (out.length < COINS_PER_TX && SCHNORR_COIN.test(s) && v >= COIN_MIN_SOMPI) out.push(i);
  });
  return out;
}

/** The reader rules an app's record asks for: { version, rules, pinned, warn? } or { refused: why } (MANDATORY PINNING, above). */
export function readerRulesOf(rec) {
  const want = rec && rec.readerRules;
  if (want === undefined || want === null) {
    // NO SILENT VERSION 1 (above): refused, whenever the record was made
    const made = Date.parse(rec && rec.created), cut = Date.parse(PIN_REQUIRED_FROM);
    return { refused: "this app's record names no reader-rules version" + (made < cut ? ' (it predates ' + PIN_REQUIRED_FROM.slice(0, 10) + ', when versions became mandatory)' : '')
      + ': a version decides which orders an app is handed and which senders count, and the oldest one lets a feed forge senders, so its lane is not read. Its author must publish a record that pins one' };
  }
  if (!Number.isInteger(want) || !READER_RULE_SETS[want]) {
    return { refused: 'this app\'s record asks for reader rules version ' + String(want).slice(0, 12) + ', which this browser does not have (it has '
      + Object.keys(READER_RULE_SETS).join(' and ') + '). Reading its lane by other rules could hand it other orders than other browsers do, so it is not opened: use a browser version that has them' };
  }
  return { version: want, rules: READER_RULE_SETS[want], pinned: true, ...(oldRulesWarning(want) ? { old: oldRulesWarning(want) } : {}) };
}

/**
 * OLDER READER RULES ARE SAID ON THE BAR (twentieth review, 1 Dec 2026). A record may still pin 1, 2 or 3 on purpose, and the bar named only the
 * number, so a person could not tell that what the app shows rests on weaker rules. Under 1 and 2 a feed can drop or add a stretch and so forge
 * lane-intrinsic senders, and every reader keeps every coin the lane ever made; under 3 an app's state rules are handed the sender of every order,
 * lane-intrinsic or not, so a re-signed copy of an order paid from outside the lane can name another sender (at the linked, node or mined proof
 * levels), and its coin set has no expiry and no cap. S3 (every browser computes the same state from the same lane) holds for an app's own rules
 * only from version 4. Returns the warning for `version`, or null from 4 on.
 */
export function oldRulesWarning(version) {
  if (!Number.isInteger(version) || version >= 4) return null;
  const what = version <= 2 ? 'a feed can forge senders (by leaving out or adding a stretch of history) and readers\' memory is unbounded (every coin the lane ever made is kept)'
    : 'senders may be forged (a re-signed copy of an order paid from outside the lane can name someone who did not sign it, and this app\'s rules are handed that name) and readers\' memory is unbounded within a stretch (coins never expire and are not capped)';
  return 'this app uses reader rules ' + version + ': ' + what + '. The same state in every browser (S3) needs reader rules 4 or later';
}
