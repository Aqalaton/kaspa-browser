// "Don't ask again", as a grant with limits (the idea is Warda Protocol's: an allowance with a total budget, a rate, allowed payees and an
// expiry, enforced so that a spend outside it cannot happen). Ticking "don't ask again" for an app's order kind used to let up to 10 orders a
// minute and 200 a tab be signed unseen until the tab closed; each pays a network fee of at most 0.05 KAS, so up to 10 KAS could go unseen.
// Now the tick makes a GRANT for that app, and an order is signed unseen only while every limit holds:
//   - its time: GRANT_MS after the tick (then the next order is shown again);
//   - its fee budget: the fees the orders signed unseen actually paid, plus the most each order still on its way could pay, never above
//     GRANT_FEE_SOMPI. An order is let through only if even the highest fee it could pay (sender.js FEE_MAX) still fits;
//   - the counts: GRANT_PER_MIN a minute and GRANT_PER_TAB in all;
//   - the text: GRANT_BYTES of order text (JSON, as signed) for all the orders of one grant together. An app can write into an order whatever it
//     has seen, including what the person typed into an imitation of the wallet drawn inside its box, and a secret detector is defeated by any
//     encoding. So the budget bounds how much can leave unseen per look: 512 bytes of value text is about a hundred canvas paints (ONLY WHAT CHANGES COUNTS, below), so a
//     game of small moves asks again now and then, while a stream of typed text meets the dialog within a few lines. It bounds volume, not a short
//     secret: a private key is 32 bytes. The person may tick again, and each tick allows GRANT_BYTES more, each after seeing an order;
//   - the payee: an order is signed only into the app's own lane and pays nobody: its one output is the change back to the wallet (sender.js
//     sendOrder), so the fee is all it can cost.
// When a limit is reached the next order is shown, saying which limit. No DOM here, so it is tested in Node.
import { FEE_MAX } from '../chain/sender.js';

export const GRANT_MS = 30 * 60000;
// Ten orders at the most one transaction may cost (sender.js FEE_MAX): 0.5 test KAS when that was 0.05; 2.5 since 4 Dec 2026, when FEE_MAX became
// 0.25 (fees follow the market now, STUCK PAINTS in sender.js). Tied to FEE_MAX so the two cannot drift apart.
export const GRANT_FEE_SOMPI = 10n * FEE_MAX;        // test KAS of fees, for all the orders of one grant together
export const GRANT_PER_MIN = 10, GRANT_PER_TAB = 200;
export const GRANT_BYTES = 512;                      // bytes of order text (JSON) for all the orders of one grant together
const kas = s => String(Number(s) / 1e8);

/** An order's text as signed, in bytes (UTF-8 of its JSON): what the byte budget counts. */
export const orderBytes = o => new TextEncoder().encode(JSON.stringify(o)).length;

// ONLY WHAT CHANGES COUNTS (3 Dec 2026). Counting each order's whole text, a grant lasted about fifteen canvas paints: most of a paint's 34 bytes
// are its keys and braces ({"t":"paint","x":..,"y":..,"c":..}), the same in every paint, and the person had to tick again every minute and a
// half. The grant now keeps the SHAPE of the order the person saw when ticking (its keys in order, and each value's type): a later order of that
// kind with the same shape counts only its values' text ("30", "7", "3": 4 bytes), since keys and structure that match what was seen can carry
// nothing new. Any other shape (another key, another type, nested values count whole) counts its whole text, as before. The budget still bounds
// what can leave unseen per look: GRANT_BYTES of value text, about a hundred paints.
const typeOf = v => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
/** An order's shape: its keys in order and each value's type. */
export const orderShape = o => Object.keys(o).map(k => JSON.stringify(k) + ':' + typeOf(o[k])).join(',');
/** What an order counts against grant `g`'s byte budget: its values' text if its shape is the one seen for its kind, else its whole text. */
export function grantBytes(g, o) {
  if (!(g && g.shapes && g.shapes.get(o.t) === orderShape(o))) return orderBytes(o);
  const enc = new TextEncoder();
  return Object.keys(o).reduce((n, k) => n + (k === 't' ? 0 : enc.encode(JSON.stringify(o[k])).length), 0);
}

/** The limits in plain words, for the checkbox. */
export const grantText = () => 'for ' + GRANT_MS / 60000 + ' minutes, up to ' + GRANT_BYTES + ' bytes of order text and ' + kas(GRANT_FEE_SOMPI) + ' test KAS of network fees, '
  + GRANT_PER_MIN + ' orders a minute and ' + GRANT_PER_TAB + ' in all (closing the tab ends it sooner)';

/** A new grant for one order kind of an app, from `now` (ms). */
export const newGrant = (kind, now, seen = null) => ({ kinds: new Set([kind]), shapes: new Map(seen ? [[kind, orderShape(seen)]] : []), until: now + GRANT_MS, spent: 0n, held: 0n, times: [], count: 0, bytes: 0 });

/**
 * The person ticked "don't ask again" on order `seen`: its kind (and shape) joins grant `g` while `g` still holds, or a fresh grant replaces it
 * (one that could not take another order like this one is replaced, or ticking again after its byte budget ran out would change nothing).
 * Returns the grant to keep.
 */
export function grantAllow(g, seen, now, worstFee = FEE_MAX) {
  if (g && !grantRefusal(g, now, worstFee, grantBytes(g, seen))) { g.kinds.add(seen.t); g.shapes.set(seen.t, orderShape(seen)); return g; }
  return newGrant(seen.t, now, seen);
}

/** Does this grant cover this kind of order at all (whether or not a limit is reached)? */
export const grantCovers = (g, kind) => !!g && g.kinds.has(kind);

/** Why the next order may NOT be signed unseen under this grant, or null. `worstFee`: the most one order could pay; `bytes`: its text (orderBytes). */
export function grantRefusal(g, now, worstFee = FEE_MAX, bytes = 0) {
  if (now >= g.until) return 'the ' + GRANT_MS / 60000 + ' minutes you allowed are over';
  if (g.bytes + bytes > GRANT_BYTES) return 'the order text signed without asking (' + g.bytes + ' bytes) would pass the ' + GRANT_BYTES + ' bytes you allowed';
  if (g.count >= GRANT_PER_TAB) return 'it has had the ' + GRANT_PER_TAB + ' orders you allowed without asking';
  if (g.times.filter(t => now - t < 60000).length >= GRANT_PER_MIN) return 'it asked for more than ' + GRANT_PER_MIN + ' orders in a minute';
  if (g.spent + g.held + worstFee > GRANT_FEE_SOMPI) return 'the network fees signed without asking (' + kas(g.spent) + ' test KAS) are near the ' + kas(GRANT_FEE_SOMPI) + ' you allowed';
  return null;
}

/** Count one order signed unseen (`bytes`: its text): it holds `worstFee` of the budget until its real fee is known (grantSettle). Returns the hold. */
export function grantTake(g, now, worstFee = FEE_MAX, bytes = 0) {
  g.times = g.times.filter(t => now - t < 60000); g.times.push(now);
  g.count++; g.held += worstFee; g.bytes += bytes;                   // text is never given back, even if the send fails
  return { held: worstFee };
}

/**
 * The order's real fee is known: release its hold and count what it paid. `fee`: the fee the sender reports (sender.js sendOnce), or null if
 * the send failed. A send that may have reached the network without a fee to show (a lost reply the sender found mined, which it reports with
 * fee 0, or an error carrying the id of a transaction it submitted) counts as the most it could have paid: the budget is never under-counted.
 */
export function grantSettle(g, hold, fee, { submitted = false } = {}) {
  g.held -= hold.held;
  if (typeof fee === 'bigint' && fee > 0n) g.spent += fee;
  else if (fee !== null || submitted) g.spent += hold.held;
}

// ALL GRANTS TOGETHER (eleventh review, 1 Dec 2026). Each grant is bounded, but nothing bounded them together: a page could hold grants for several
// apps (the signer window: for several lanes), each with its own budget, so orders signed unseen across them added up. The tab (and the signer
// window) now also keeps one TOTAL over every grant, never reset while it is open: UNSEEN_PER_MIN orders a minute, UNSEEN_TOTAL orders and
// UNSEEN_FEE_SOMPI of fees in all. Past it, every order is shown again, saying so. The signer window keeps its own total, so a page that is not
// as published (A1), which can tell the signer any app name and lane, still gets no more unseen than this per window.
export const UNSEEN_PER_MIN = GRANT_PER_MIN, UNSEEN_TOTAL = GRANT_PER_TAB;
export const UNSEEN_FEE_SOMPI = 2n * GRANT_FEE_SOMPI;  // 1 test KAS of fees signed unseen per tab or window, over all its grants
export const newTotal = () => ({ times: [], count: 0, spent: 0n, held: 0n });
/** Why the next order may not be signed unseen under the tab's (or window's) total, or null. */
export function totalRefusal(t, now, worstFee = FEE_MAX) {
  if (t.count >= UNSEEN_TOTAL) return UNSEEN_TOTAL + ' orders have been signed here without asking, over all apps together';
  if (t.times.filter(x => now - x < 60000).length >= UNSEEN_PER_MIN) return 'more than ' + UNSEEN_PER_MIN + ' orders a minute were to be signed without asking, over all apps together';
  if (t.spent + t.held + worstFee > UNSEEN_FEE_SOMPI) return 'the network fees signed here without asking, over all apps together (' + kas(t.spent) + ' test KAS), are near the ' + kas(UNSEEN_FEE_SOMPI) + ' allowed';
  return null;
}
/** Why not unseen, under the grant and the total together, or null. */
export const unseenRefusal = (g, t, now, worstFee = FEE_MAX, bytes = 0) => grantRefusal(g, now, worstFee, bytes) || totalRefusal(t, now, worstFee);
/** Count one order signed unseen against the grant AND the total; returns the hold for grantSettle / totalSettle. */
export function unseenTake(g, t, now, worstFee = FEE_MAX, bytes = 0) {
  const hold = grantTake(g, now, worstFee, bytes);
  t.times = t.times.filter(x => now - x < 60000); t.times.push(now); t.count++; t.held += worstFee;
  return hold;
}
/** Settle an unseen order's fee against the grant and the total (as grantSettle). */
export function unseenSettle(g, t, hold, fee, opts = {}) {
  grantSettle(g, hold, fee, opts);
  t.held -= hold.held;
  if (typeof fee === 'bigint' && fee > 0n) t.spent += fee;
  else if (fee !== null || opts.submitted) t.spent += hold.held;
}
