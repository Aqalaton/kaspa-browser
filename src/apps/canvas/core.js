// The canvas's rules, pure: no imports, so they run anywhere: in the sandboxed app the Kaspa browser loads from Arweave (src/apps/canvas/app.js),
// in a test, or in any other reader of the canvas's lane. A grid of SIZE x SIZE cells in COLOURS colours; one order `{t:'paint', x, y, c}` paints one cell;
// a lane-intrinsic painter may paint once every COOLDOWN_TICKS (6 s at 600 ms a tick). Integers only, plain objects: deterministic.
//
// CANVAS RULES 2 (sixteenth review, 1 Dec 2026): THE COOLDOWN READS ONLY WHAT THE LANE FIXES. Rules 1 kept a cooldown per sender `a` for every paint.
// For a paint whose sender is not lane-intrinsic (its first input spends a coin from outside the lane: c = 0) the sender is the browser's proof, not
// the lane's: a re-signed copy mined by someone (the paper's A5) names another sender, and two browsers would then disagree on whose cooldown a paint
// started, and so on which later paints count. Under rules 2:
//   - a paint with c = 1 (its sender fixed by the lane) is refused within COOLDOWN_TICKS of that sender's last counted c = 1 paint, as before;
//   - a paint with c = 0 always counts (if it is on the canvas, in a colour) and starts no cooldown: its sender is not read at all.
// So the canvas's state depends only on ticks, contents and lane-intrinsic senders, and S3 holds for it under reader rules 3, 4 or 5 alike. What
// is given up: the cooldown never bound a painter paying from fresh outside coins anyway (each paint from a new coin is a new sender, at a fee);
// now it binds only painters who chain their own change, which is what an honest painter's wallet does after the first paint.
export const SIZE = 64;
export const COLOURS = 16;
export const COOLDOWN_TICKS = 10;
export const CANVAS_RULES = 2;

/** The key of cell (x, y) in `cells`. */
export const cellKey = (x, y) => x + ',' + y;

/** A blank canvas (the engine sets its tick from the start block). players/away/builds stay empty: the engine's snapshot packing reads them. */
export const createCanvas = () => ({ tick: 0, seed: 0, players: {}, away: {}, builds: {}, cells: {}, last: {} });

/** The painter whose cooldown a paint counts against: its sender when the lane fixes it (`e.c === 1`), else null (CANVAS RULES 2). */
export const painterOf = (addr, e) => (e && e.c === 1 && typeof addr === 'string' && addr ? addr : null);

/** Why this paint order would be refused now, or null if it counts. `e`: the whole event ({ c }), for whether its sender is lane-intrinsic. */
export function refusal(s, addr, o, e = null) {
  if (!o || o.t !== 'paint') return 'not a paint order';
  if (![o.x, o.y, o.c].every(Number.isInteger)) return 'x, y and c must be whole numbers';
  if (o.x < 0 || o.y < 0 || o.x >= SIZE || o.y >= SIZE) return 'off the canvas';
  if (o.c < 0 || o.c >= COLOURS) return 'no such colour';
  const who = painterOf(addr, e);
  if (who && s.last[who] !== undefined && s.tick - s.last[who] < COOLDOWN_TICKS) return 'too soon: one cell every ' + COOLDOWN_TICKS + ' ticks';
  return null;
}

/** Apply one order; true if it counted. */
export function paint(s, addr, o, e = null) {
  if (refusal(s, addr, o, e)) return false;
  const k = cellKey(o.x, o.y);
  if (o.c === 0) delete s.cells[k]; else s.cells[k] = o.c;   // colour 0 is blank: a blank canvas stores nothing
  const who = painterOf(addr, e);
  if (who) s.last[who] = s.tick;
  return true;
}

/** One tick: time moves, and painters whose cooldown has passed are forgotten (the state stays as small as the activity). */
export function tickCanvas(s) {
  s.tick += 1;
  for (const a of Object.keys(s.last)) if (s.tick - s.last[a] >= COOLDOWN_TICKS) delete s.last[a];
}
