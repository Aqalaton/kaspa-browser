// The canvas's rules, pure: no imports, so they run anywhere: in the sandboxed app the Kaspa browser loads from Arweave (src/apps/canvas/app.js),
// in a test, or in any other reader of the canvas's lane. A grid of SIZE x SIZE cells in COLOURS colours; one order `{t:'paint', x, y, c}` paints one cell;
// each painter may paint once every COOLDOWN_TICKS (6 s at 600 ms a tick). Integers only, plain objects: deterministic.
export const SIZE = 64;
export const COLOURS = 16;
export const COOLDOWN_TICKS = 10;

/** The key of cell (x, y) in `cells`. */
export const cellKey = (x, y) => x + ',' + y;

/** A blank canvas (the engine sets its tick from the start block). players/away/builds stay empty: the engine's snapshot packing reads them. */
export const createCanvas = () => ({ tick: 0, seed: 0, players: {}, away: {}, builds: {}, cells: {}, last: {} });

/** Why this paint order would be refused now, or null if it counts. */
export function refusal(s, addr, o) {
  if (!o || o.t !== 'paint') return 'not a paint order';
  if (![o.x, o.y, o.c].every(Number.isInteger)) return 'x, y and c must be whole numbers';
  if (o.x < 0 || o.y < 0 || o.x >= SIZE || o.y >= SIZE) return 'off the canvas';
  if (o.c < 0 || o.c >= COLOURS) return 'no such colour';
  if (typeof addr !== 'string' || !addr) return 'no painter';
  if (s.last[addr] !== undefined && s.tick - s.last[addr] < COOLDOWN_TICKS) return 'too soon: one cell every ' + COOLDOWN_TICKS + ' ticks';
  return null;
}

/** Apply one order; true if it counted. */
export function paint(s, addr, o) {
  if (refusal(s, addr, o)) return false;
  const k = cellKey(o.x, o.y);
  if (o.c === 0) delete s.cells[k]; else s.cells[k] = o.c;   // colour 0 is blank: a blank canvas stores nothing
  s.last[addr] = s.tick;
  return true;
}

/** One tick: time moves, and painters whose cooldown has passed are forgotten (the state stays as small as the activity). */
export function tickCanvas(s) {
  s.tick += 1;
  for (const a of Object.keys(s.last)) if (s.tick - s.last[a] >= COOLDOWN_TICKS) delete s.last[a];
}
