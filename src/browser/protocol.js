// The Kaspa browser's protocol with its apps (README.md): what an app is told when its lane's orders change, how an app replays them, and which
// orders an app may ask the browser to sign. The browser reads the lane with src/lane/replay.js, which keeps every order of the lane with the tick it
// landed on; replaying those events (advance to e.t, apply e.o as e.a) gives the state the app's rules give.
import { encodeOrder, payloadDepth, hasBadKey, MAX_DEPTH } from '../chain/sender.js';

const sameEvent = (x, y) => x === y || (x.t === y.t && x.a === y.a && JSON.stringify(x.o) === JSON.stringify(y.o));
export const DIFF_WINDOW = 2000;     // events compared from the end of what was sent (a reorganisation is never deeper than that many orders here)

/**
 * What the app must be told, given what it was sent (`sent`, an array kept by the caller) and the indexer's events now (`ev`):
 *   { kind: 'none' }                          nothing new
 *   { kind: 'append', from, events }          events[from..] are new; nothing it has changed
 *   { kind: 'reset', events }                 a reorganisation changed what it has: replace everything
 */
export function diffEvents(sent, ev) {
  let k = Math.max(0, sent.length - DIFF_WINDOW);
  while (k < sent.length && k < ev.length && sameEvent(sent[k], ev[k])) k++;
  if (k < sent.length) return { kind: 'reset', events: ev.slice() };
  if (ev.length > sent.length) return { kind: 'append', from: sent.length, events: ev.slice(sent.length) };
  return { kind: 'none' };
}

/**
 * Replay events into an app's state, the way the app does inside its box: `rules` = { createState, applyOrder(s, addr, o), advanceTick(s) }.
 * `startTick`: the tick the lane's replay starts at; `tick`: the tick it has reached.
 */
export function replayEvents(rules, startTick, events, tick) {
  const s = rules.createState(); s.tick = startTick;
  for (const e of events) { while (s.tick < e.t) rules.advanceTick(s); rules.applyOrder(s, e.a, e.o); }
  while (s.tick < tick) rules.advanceTick(s);
  return s;
}

// ---- the messages between the loader and an app (both directions carry kb: 1)
export const KB = 1;
/** Order kinds an app may never send: the engine's own (snapshots, votes, checkpoints, saves...). */
export const ENGINE_KINDS = new Set(['ckpt', 'cv', 'want', 'copy', 'part', 'chunk', 'snap', 'challenge', 'save', 'back', 'batch', 'world', 'genesis', 'upgrade', 'fork', 'pause']);
export const ORDER_MAX_CHARS = 2000;
/**
 * Why the loader refuses to sign this order for an app, or null. The same limits every reader applies (src/chain/sender.js decodeOrder, src/lane/
 * replay.js), so an order the browser agrees to sign is never one that readers then ignore after its fee is paid: its size as sent (UTF-8 bytes, the
 * payload's prefix included), how deep it nests, and keys named like anything a plain object inherits.
 */
export function orderRefusal(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'an order is a plain object';
  if (typeof o.t !== 'string' || !/^[a-z][a-z0-9_-]{0,23}$/.test(o.t)) return 'an order needs a short lower-case kind `t`';
  if (ENGINE_KINDS.has(o.t)) return 'apps may not send the engine\'s own orders (' + o.t + ')';
  let text; try { text = JSON.stringify(o); } catch { return 'the order cannot be written down'; }
  const bytes = encodeOrder(o).length;
  if (bytes > ORDER_MAX_CHARS) return 'the order is too long (' + bytes + ' bytes as sent, at most ' + ORDER_MAX_CHARS + ')';
  if (payloadDepth(text) > MAX_DEPTH) return 'the order is nested too deep (at most ' + MAX_DEPTH + ' levels)';
  if (hasBadKey(o)) return 'the order uses a reserved key';
  return null;
}
