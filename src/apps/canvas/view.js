// What became of the person's own paints, for the canvas app's page (app.js). UI only: no DOM, so a test runs it as it is.
//
// THE STATE IS THE RULES' ALONE. createReplay replays the lane's events exactly as the app always did (advance to e.t with tickCanvas, then
// paint(s, e.a, e.o, e)), so the canvas is the same for every reader. Beside it, it writes down what the page needs to explain a paint:
//   - why the rules refused an order: refusal() from core.js, called on the very state paint() just refused it on (a refused paint changes
//     nothing), so the reason is the rules' own and can never disagree with what the state did;
//   - which accepted paint last wrote each cell (a paint since painted over), and which accepted paints changed nothing (the cell had that colour).
// The rest is pure helpers: whose an event is (shown, never used by the rules), matching an order the person sent to its event in the lane, the
// rows of "Your paints", and when the rules will take the person's next paint.
import { COLOURS, COOLDOWN_TICKS, cellKey, createCanvas, refusal, paint, tickCanvas, painterOf } from './core.js';

export const TICK_MS = 600;                    // testnet-10: 6 DAA scores a tick (src/lane/replay.js DAA_PER_TICK), about 600 ms
export const LOST_MS = 90000;                  // a sent paint not seen in the lane after this long is shown as maybe dropped (it may still come)

/** A number of ticks as seconds, for people: 10 -> "6 s", 7 -> "4.2 s". */
export const secs = ticks => (Math.round(ticks * TICK_MS / 100) / 10) + ' s';

/** Who sent an event, as this browser proved it: for SHOWING only (reader rules 4 hand it in `seen.a`; before that it is `e.a`). */
export const senderOf = e => (e && e.seen && e.seen.a !== undefined ? e.seen.a : e ? e.a : null);

const isPaint = o => !!o && typeof o === 'object' && o.t === 'paint';

/** The rules' reason for refusing paint `o` by `addr` on state `s` (null if they take it), in plain words: { why (the rules' text), text, early? }. */
export function explain(s, addr, o, e = null) {
  const why = refusal(s, addr, o, e);
  if (!why) return null;
  if (why === 'off the canvas') return { why, text: 'outside the canvas' };
  if (why === 'no such colour') return { why, text: 'not one of the canvas\'s ' + COLOURS + ' colours' };
  if (why === 'not a paint order') return { why, text: 'not a paint order (the canvas ignores other kinds)' };
  if (why === 'x, y and c must be whole numbers') return { why, text: 'the cell or colour is not a whole number' };
  const who = painterOf(addr, e);
  if (who && s.last[who] !== undefined && s.tick - s.last[who] < COOLDOWN_TICKS) {
    const early = COOLDOWN_TICKS - (s.tick - s.last[who]);
    return { why, early, text: 'one paint every ' + secs(COOLDOWN_TICKS) + ': it reached the chain ' + secs(early) + ' too soon after your last one' };
  }
  return { why, text: why };
}

/**
 * The canvas, replayed from its events with the rules, plus what the page explains paints with (above).
 *   reset(events, startTick, tick)   append(from, events, tick) (rebuilds if out of step)   advance(tick)
 *   .state (the rules' state), .events, .refused: Map n -> explain(), .same: Set of n (accepted, changed nothing), .lastWrite: Map cell -> n
 *   .version: bumped whenever the events change
 */
export function createReplay() {
  const r = { events: [], startTick: 0, state: null, refused: new Map(), same: new Set(), lastWrite: new Map(), version: 0 };
  const one = (n, e) => {
    const s = r.state;
    while (s.tick < e.t) tickCanvas(s);
    const o = e.o, k = isPaint(o) ? cellKey(o.x, o.y) : null, had = k === null ? undefined : s.cells[k];
    if (paint(s, e.a, e.o, e)) { r.lastWrite.set(k, n); if ((had === undefined ? 0 : had) === o.c) r.same.add(n); }
    else r.refused.set(n, explain(s, e.a, e.o, e));
  };
  r.advance = tick => { if (!r.state) return; while (r.state.tick < tick) tickCanvas(r.state); };
  const rebuild = tick => {
    r.state = createCanvas(); r.state.tick = r.startTick; r.refused = new Map(); r.same = new Set(); r.lastWrite = new Map();
    r.events.forEach((e, n) => one(n, e));
    r.advance(tick); r.version++;
  };
  r.reset = (evs, startTick, tick) => { r.events = evs.slice(); r.startTick = startTick; rebuild(tick); };
  r.append = (from, evs, tick) => {
    if (from !== r.events.length || !r.state) { r.events = r.events.slice(0, from).concat(evs); rebuild(tick); return false; }
    for (const e of evs) { r.events.push(e); one(r.events.length - 1, e); }
    r.advance(tick); r.version++;
    return true;
  };
  return r;
}

/** The first index of `events` (sorted by tick) at tick `t` or later. */
const firstAt = (events, t) => { let lo = 0, hi = events.length; while (lo < hi) { const m = (lo + hi) >> 1; if (events[m].t < t) lo = m + 1; else hi = m; } return lo; };
const sameCell = (o, p) => isPaint(o) && o.x === p.x && o.y === p.y && o.c === p.c;

/**
 * Which event in the lane is each paint the person sent. The events carry no transaction id, so a sent paint `{ id, x, y, c, tick0, phase }` is
 * the first event at tick `tick0` (the app's tick when it was clicked) or later that the person sent (`me`) with the same cell and colour, not
 * already taken by a paint sent before it (`sent` is in the order they were sent). Paints not sent (queued, or refused by the browser) match
 * nothing. Returns Map id -> event index.
 */
export function matchSent(events, me, sent) {
  const got = new Map(), taken = new Set();
  if (!me) return got;
  for (const p of sent) {
    if (p.phase !== 'signing' && p.phase !== 'sent') continue;
    for (let n = firstAt(events, p.tick0); n < events.length; n++) {
      const e = events[n];
      if (!taken.has(n) && senderOf(e) === me && sameCell(e.o, p)) { taken.add(n); got.set(p.id, n); break; }
    }
  }
  return got;
}

/** How many ticks until the rules take the person's next paint: their last accepted paint was at `lastOk` (null: none). */
export const cooldownLeft = (tick, lastOk) => (lastOk == null ? 0 : Math.max(0, COOLDOWN_TICKS - (tick - lastOk)));

/**
 * The person's paints, newest first, at most `limit`: their events in the lane (found by sender, so they are there after a reload too) and the
 * paints sent from this page not seen in the lane yet. A row: { key, x, y, c, status, text, t?, n?, txId?, at? } with status one of
 *   'queued' | 'signing' | 'sent' | 'lost' (sent, not in the lane after LOST_MS) | 'error' (the browser did not send it) | 'ok' | 'no' (the rules refused it)
 * Also { lastOk }: the tick of their newest accepted paint (the cooldown counts from it), and { matches } (matchSent).
 */
export function myPaints(r, me, sent, { now = Date.now(), limit = 10 } = {}) {
  const ev = r.events, matches = matchSent(ev, me, sent), byEvent = new Map();
  for (const p of sent) if (matches.has(p.id)) byEvent.set(matches.get(p.id), p);
  const rows = [];
  let lastOk = null;
  if (me) {
    for (let n = ev.length - 1; n >= 0 && (rows.length < limit || lastOk === null); n--) {
      const e = ev[n];
      if (senderOf(e) !== me) continue;
      const no = r.refused.get(n), p = byEvent.get(n), o = e.o || {};
      if (!no && lastOk === null) lastOk = e.t;
      if (rows.length >= limit) continue;
      let text;
      if (no) text = 'not taken: ' + no.text;
      else {
        text = 'on the chain, tick ' + e.t;
        if (r.same.has(n)) text += ' (the cell already had this colour)';
        const w = r.lastWrite.get(cellKey(o.x, o.y));
        if (w !== undefined && w !== n) text += '; since painted over' + (senderOf(ev[w]) === me ? ' by you' : '') + ' at tick ' + ev[w].t;
      }
      rows.push({ key: p ? p.id : 'e' + n, x: o.x, y: o.y, c: o.c, status: no ? 'no' : 'ok', text, t: e.t, n, txId: p ? p.txId || null : null, at: p ? p.at : null });
    }
  }
  const waiting = [];
  for (const p of sent) {
    if (matches.has(p.id)) continue;
    let status = p.phase, text;
    if (status === 'queued') text = 'waiting for the cooldown, then sent';
    else if (status === 'signing') text = 'signing (confirm it in the browser)';
    else if (status === 'error') text = 'not sent: ' + p.error;
    else if (now - p.sentAt > LOST_MS) { status = 'lost'; text = 'sent, but not in the lane after ' + Math.round(LOST_MS / 1000) + ' s: it may have been dropped'; }
    else text = 'sent, waiting for the chain';
    waiting.push({ key: p.id, x: p.x, y: p.y, c: p.c, status, text, t: null, n: null, txId: p.txId || null, at: p.at });
  }
  waiting.sort((a, b) => b.at - a.at);
  return { rows: waiting.concat(rows).slice(0, limit), lastOk, matches };
}
