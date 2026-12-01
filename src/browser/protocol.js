// The Kaspa browser's protocol with its apps (README.md): what an app is told when its lane's orders change, how an app replays them, and which
// orders an app may ask the browser to sign. The browser reads the lane with src/lane/replay.js, which keeps every order of the lane with the tick it
// landed on; replaying those events (advance to e.t, apply e.o as e.a) gives the state the app's rules give.
import { encodeOrder, payloadDepth, hasBadKey, MAX_DEPTH } from '../chain/sender.js';
import { APP_REFUSED_KINDS, APP_KIND } from '../lane/readerrules.js';
import { WORDS } from './bip39-english.js';

// an event: { t, a, o, p, c? } (p: how its sender was proven, README "proof levels"; c: 1 when the lane itself proves the sender, below); h: 1 when
// the blocklist marks it hidden
const sameEvent = (x, y) => x === y || (x.t === y.t && x.a === y.a && x.p === y.p && x.c === y.c && x.h === y.h && JSON.stringify(x.o) === JSON.stringify(y.o)
  && JSON.stringify(x.seen) === JSON.stringify(y.seen));

/**
 * WHAT STATE RULES ARE HANDED (fifteenth review, 1 Dec 2026). S3 (the paper) says every honest browser that proves a stretch hands an app the same
 * ticks, orders and lane-intrinsic senders. Until reader rules 4 the event also carried `a` for an order whose sender is NOT lane-intrinsic (c = 0),
 * and `p`: both depend on the source (a re-signed copy mined by someone, A5; what a source still holds; the time), so an app whose state reads them
 * (the canvas's cooldown reads `a` of every paint) was outside S3. Under reader rules 4 (`rules.senders === 'intrinsic'`) an event is
 * { t, a, o, c, h?, seen }: `a` is the sender only when c = 1 and null otherwise, there is no `p`, and `seen: { a, p }` carries the sender as this
 * browser proved it and how, for SHOWING people only (state rules that read it leave S3 again). Under versions 1 to 3 the events are as before.
 */
export function stateView(ev, rules) {
  if (!rules || rules.senders !== 'intrinsic') return ev;
  return ev.map(e => { const v = { t: e.t, a: e.c === 1 ? e.a : null, o: e.o, c: e.c === 1 ? 1 : 0, seen: { a: e.a === undefined ? null : e.a, p: e.p === undefined ? null : e.p } }; if (e.h) v.h = e.h; return v; });
}

/**
 * The sender a STATE RULE may grant anything by (a name, an item, a vote): `e.a` when the lane itself proves it (`e.c === 1`: the coin the order spends
 * was made by an earlier lane transaction of the same stretch, src/lane/replay.js LANE-INTRINSIC SENDERS, SAME STRETCH), else null. `e.p` is for showing people: it depends on what the
 * reader's sources still hold ('prev' only while a source keeps the transaction that made the coin, 'node' from a node) and on time ('unproven' once
 * nodes no longer keep a stretch), so two readers, or one reader a day later, would compute different states from it. A rule that wants a weaker
 * proof must freeze it first (a checked snapshot that records each order's level once; none is built), never read `p` live.
 */
export const ruleSender = e => (e && e.c === 1 ? e.a : null);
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
 * Replay events into an app's state, the way the app does inside its box: `rules` = { createState, applyOrder(s, addr, o, e), advanceTick(s) }.
 * `e` is the whole event: a rule that grants anything by sender takes it from ruleSender(e), never from `addr` with `e.p` (above).
 * `startTick`: the tick the lane's replay starts at; `tick`: the tick it has reached.
 */
export function replayEvents(rules, startTick, events, tick) {
  const s = rules.createState(); s.tick = startTick;
  for (const e of events) { while (s.tick < e.t) rules.advanceTick(s); rules.applyOrder(s, e.a, e.o, e); }
  while (s.tick < tick) rules.advanceTick(s);
  return s;
}

// ---- the messages between the loader and an app (both directions carry kb: 1)
export const KB = 1;
/** Order kinds an app may never send: the engine's own (snapshots, votes, checkpoints, saves...). */
export const ENGINE_KINDS = APP_REFUSED_KINDS;   // kept in src/lane/readerrules.js: reader rules 7 hand an app only what this page would sign
export const ORDER_MAX_CHARS = 2000;
/**
 * Why the loader refuses to sign this order for an app, or null. The same limits every reader applies (src/chain/sender.js decodeOrder, src/lane/
 * replay.js), so an order the browser agrees to sign is never one that readers then ignore after its fee is paid: its size as sent (UTF-8 bytes, the
 * payload's prefix included), how deep it nests, and keys named like anything a plain object inherits.
 */
export function orderRefusal(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'an order is a plain object';
  if (typeof o.t !== 'string' || !APP_KIND.test(o.t)) return 'an order needs a short lower-case kind `t`';
  if (ENGINE_KINDS.has(o.t)) return 'apps may not send the engine\'s own orders (' + o.t + ')';
  let text; try { text = JSON.stringify(o); } catch { return 'the order cannot be written down'; }
  const bytes = encodeOrder(o).length;
  if (bytes > ORDER_MAX_CHARS) return 'the order is too long (' + bytes + ' bytes as sent, at most ' + ORDER_MAX_CHARS + ')';
  if (payloadDepth(text) > MAX_DEPTH) return 'the order is nested too deep (at most ' + MAX_DEPTH + ' levels)';
  if (hasBadKey(o)) return 'the order uses a reserved key';
  return null;
}

// ---- orders signed without being shown ("don't ask again")
// An app can draw an imitation of the wallet inside its box, and anything the person types there can leave only inside an order. Orders the
// person said not to be asked about are therefore still shown when they carry what looks like a secret: six or more secret-phrase words in a row
// across its text fields (numbers, punctuation and words under 3 letters between them ignored), a 64-character hex string (a private key), or any unbroken run of 43 or more letters, digits
// and + / _ - (a key, or a phrase written in base64 or the like; a Kaspa address is such a run, so an order naming an address is shown too). 43: a
// 32-byte key in base64 is 43 characters and a padding "=", which the run does not count, and in base64url 43 with no padding (until 30 Nov 2026 the
// run was 44, and both passed); in base58 it is 43 or 44.
// This catches a secret copied as it is. An app built to smuggle one out in pieces or in a code of its own can still do it: the paper says so.
const SEED_WORDS = new Set(WORDS);
export const SECRET_RUN_WORDS = 6, SECRET_RUN_CHARS = 43;
/** Why this order must be shown even if the person said not to ask again for its kind, or null. */
export function secretInOrder(o) {
  let text; try { text = JSON.stringify(o); } catch { return 'it cannot be written down'; }
  if (/[0-9a-f]{64}/i.test(text)) return 'it contains a 64-character hex string, which is what a private key looks like';
  if (new RegExp('[A-Za-z0-9+/_-]{' + SECRET_RUN_CHARS + ',}').test(text)) return 'it contains a long unbroken string, which could be a key or an encoded secret phrase';
  const values = [], walk = v => { if (typeof v === 'string') values.push(v); else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k]); };
  walk(o);                                                           // the values only, in order: field names are the app's, not typed text
  let run = 0;
  for (const w of values.join(' ').toLowerCase().split(/[^a-z]+/)) {
    if (w.length < 3) continue;                                      // every seed word has 3 letters or more: "a", "b" and numbers do not break a run
    run = SEED_WORDS.has(w) ? run + 1 : 0;
    if (run >= SECRET_RUN_WORDS) return 'it contains ' + SECRET_RUN_WORDS + ' or more secret-phrase words in a row';
  }
  return null;
}

/** Text as the person must see it: characters that reorder or hide text (direction overrides, zero-width marks) shown as \u codes, so an order
 * cannot look like something it is not. The order signed is the one built from the app's object, not from this text. (The browser's dialogs,
 * loader.js, and the signer window's, signer/main.js.) */
export const visible = t => String(t).replace(/[\p{Cf}\p{Co}\p{Cn}\p{Cs}\u2028\u2029\u0000-\u0008\u000b-\u001f\u007f-\u009f\u115f\u1160\u3164\uffa0]/gu,
  c => { const n = c.codePointAt(0); return n > 0xffff ? '\\u{' + n.toString(16) + '}' : '\\u' + n.toString(16).padStart(4, '0'); });

// ---- the markup the browser page writes (loader.js, through its Trusted Types policy "kb-page")
// Only markup is judged (inside a tag), never text, so an escaped node message that happens to read "on=" or "javascript:" passes. Markup that
// could make a frame, a script, a handler or a link to script is written as escaped text instead, so it shows and runs nothing.
export const UNSAFE_HTML = /<\s*\/?\s*(iframe|frame|script|object|embed|base|meta|link|form|style|svg|math|template)\b|<[^>]*(\son[a-z]+\s*=|javascript:|srcdoc)/i;
const escText = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const pageMarkup = s => (UNSAFE_HTML.test(String(s)) ? escText(s) : String(s));
/**
 * THE SAME FILTER IN EVERY ENGINE (seventeenth review, 1 Dec 2026). The page writes markup through Trusted Types where the engine enforces them
 * (Chromium 83 and later, Safari 26 and later, Firefox 148 and later: tested in Chromium 159, WebKit 27.2 and Firefox 161 on 1 December 2026). Where
 * it does not (Firefox before 148, ESR 140 included; Safari before 26), the page wrote its strings as they were, so escaping alone guarded it, and
 * with 'unsafe-inline' in the page's policy one escaping slip could make a srcdoc frame of the page's origin that runs script beside the key. Now
 * the writer is pageMarkup in every engine: through the policy where there is one, called directly where there is none.
 */
export const pageWriter = policy => (policy ? s => policy.createHTML(s) : s => pageMarkup(s));

/**
 * Why nothing may be signed for an app yet, while its data rests on ONE node's word (README "single-node mode"), or null when it is cross-checked:
 * a second node has confirmed the first node's chain. `witness`: the second node, null while it is being looked for, false when none was found;
 * `crossChecked`: has it confirmed the chain (src/browser/host.js). With one node only, a node showing a chain of its own could show the person a false
 * state of the app and get them to sign into it, so the browser fails closed: no order, Kasia message or other signature until then.
 */
export function crossCheckRefusal({ witness, crossChecked }) {
  if (witness && crossChecked) return null;
  const now = witness ? 'A second node was found and is confirming the first node\'s chain (this takes 10 to 20 seconds).'
    : witness === false ? 'No second node was found.' : 'The second node is still being looked for.';
  return now + ' Until a second node confirms it, this app\'s data rests on one node\'s word, and a node showing a chain of its own could show you a false state of the app. So nothing is signed for it: it will be possible once a second node confirms the chain.';
}
