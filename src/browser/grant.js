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
//     encoding. So the budget bounds how much can leave unseen per look: 512 bytes is about fifteen canvas paints ({"t":"paint",...}, 34 bytes), so a
//     game of small moves asks again now and then, while a stream of typed text meets the dialog within a few lines. It bounds volume, not a short
//     secret: a private key is 32 bytes. The person may tick again, and each tick allows GRANT_BYTES more, each after seeing an order;
//   - the payee: an order is signed only into the app's own lane and pays nobody: its one output is the change back to the wallet (sender.js
//     sendOrder), so the fee is all it can cost.
// When a limit is reached the next order is shown, saying which limit. No DOM here, so it is tested in Node.
import { FEE_MAX } from '../chain/sender.js';

export const GRANT_MS = 30 * 60000;
export const GRANT_FEE_SOMPI = 50_000_000n;          // 0.5 test KAS of fees, for all the orders of one grant together
export const GRANT_PER_MIN = 10, GRANT_PER_TAB = 200;
export const GRANT_BYTES = 512;                      // bytes of order text (JSON) for all the orders of one grant together
const kas = s => String(Number(s) / 1e8);

/** An order's text as signed, in bytes (UTF-8 of its JSON): what the byte budget counts. */
export const orderBytes = o => new TextEncoder().encode(JSON.stringify(o)).length;

/** The limits in plain words, for the checkbox. */
export const grantText = () => 'for ' + GRANT_MS / 60000 + ' minutes, up to ' + GRANT_BYTES + ' bytes of order text and ' + kas(GRANT_FEE_SOMPI) + ' test KAS of network fees, '
  + GRANT_PER_MIN + ' orders a minute and ' + GRANT_PER_TAB + ' in all (closing the tab ends it sooner)';

/** A new grant for one order kind of an app, from `now` (ms). */
export const newGrant = (kind, now) => ({ kinds: new Set([kind]), until: now + GRANT_MS, spent: 0n, held: 0n, times: [], count: 0, bytes: 0 });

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
