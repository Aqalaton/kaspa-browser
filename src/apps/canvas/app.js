// The canvas as an app for the Kaspa browser (README.md): bundled into one HTML file (tools/browser/build-app.mjs), stored on
// Arweave, and run in the browser's sandbox with no network and no key. It replays its lane's orders (handed to it by the browser, which checks
// them against Kaspa lane proofs) with the canvas rules, and asks the browser to send a paint order when a cell is clicked.
import { SIZE, COLOURS, COOLDOWN_TICKS, cellKey, createCanvas, refusal, paint, tickCanvas } from './core.js';
import { connectBrowser } from '../../browser/client.js';

const PALETTE = ['#f4efe4', '#1b1b1f', '#e63946', '#f4a261', '#e9c46a', '#8ac926', '#2a9d8f', '#264653',
  '#457b9d', '#00b4d8', '#a8dadc', '#6a4c93', '#ff70a6', '#5c3d2e', '#9a9a9a', '#ffffff'];
const TICK_MS = 600, PENDING_MS = 90000;
const $ = id => document.getElementById(id);
const board = $('board'), ctx = board.getContext('2d');

// ---- the state, replayed from the events
let events = [], startTick = 0, state = null, me = null, dirty = true;
const rebuild = tick => {
  state = createCanvas(); state.tick = startTick;
  for (const e of events) { while (state.tick < e.t) tickCanvas(state); paint(state, e.a, e.o, e); }
  advance(tick);
};
const advance = tick => { if (!state) return; while (state.tick < tick) tickCanvas(state); dirty = true; };
const apply = (from, evs, tick) => {
  if (from !== events.length || !state) { console.warn('events out of step: rebuilding'); events = events.slice(0, from).concat(evs); rebuild(tick); return; }
  for (const e of evs) { events.push(e); while (state.tick < e.t) tickCanvas(state); paint(state, e.a, e.o, e); }
  advance(tick);
};

// ---- ui
let colour = 2, toastTimer = null, status = {};
const toast = (t, bad = false) => { const el = $('toast'); el.textContent = t; el.className = bad ? 'bad' : ''; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.textContent = ''; }, 6000); };
for (let c = 0; c < COLOURS; c++) {
  const b = document.createElement('button'); b.style.background = PALETTE[c]; b.title = c ? 'colour ' + c : 'blank (clears a cell)';
  b.addEventListener('click', () => { colour = c; for (const x of $('palette').children) x.classList.toggle('on', x === b); });
  if (c === colour) b.classList.add('on');
  $('palette').append(b);
}
const info = () => {
  const s = state;
  $('info').textContent = s ? 'tick ' + s.tick + ' | ' + Object.keys(s.cells).length + ' cells | ' + Object.keys(s.last).length + ' painting now' + (me ? ' | you: ' + me.slice(0, 14) + '...' + me.slice(-5) : ' | watching') : 'waiting for the lane...';
  $('login').style.display = me ? 'none' : '';
};

const pending = new Map();
let hover = null;
function draw() {
  const px = board.width / SIZE;
  ctx.fillStyle = PALETTE[0]; ctx.fillRect(0, 0, board.width, board.height);
  if (state) for (const [k, c] of Object.entries(state.cells)) { const [x, y] = k.split(',').map(Number); ctx.fillStyle = PALETTE[c] || '#000'; ctx.fillRect(x * px, y * px, px, px); }
  for (const [k, p] of pending) {
    const [x, y] = k.split(',').map(Number); ctx.fillStyle = PALETTE[p.c]; ctx.fillRect(x * px, y * px, px, px);
    ctx.setLineDash([2, 2]); ctx.strokeStyle = '#000'; ctx.strokeRect(x * px + 0.5, y * px + 0.5, px - 1, px - 1); ctx.setLineDash([]);
  }
  if (hover) { ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.strokeRect(hover.x * px + 0.5, hover.y * px + 0.5, px - 1, px - 1); }
}
const cellAt = e => { const r = board.getBoundingClientRect(); const x = Math.floor((e.clientX - r.left) / r.width * SIZE), y = Math.floor((e.clientY - r.top) / r.height * SIZE); return x >= 0 && y >= 0 && x < SIZE && y < SIZE ? { x, y } : null; };
board.addEventListener('pointermove', e => { hover = cellAt(e); dirty = true; });
board.addEventListener('pointerleave', () => { hover = null; dirty = true; });
(function frame() {
  if (state) for (const [k, p] of pending) if (state.cells[k] === (p.c || undefined) || Date.now() - p.at > PENDING_MS) { pending.delete(k); dirty = true; }
  if (dirty) { dirty = false; draw(); info(); }
  requestAnimationFrame(frame);
})();

// ---- the browser
const kb = connectBrowser({
  onReset: (evs, st, tick) => { events = evs.slice(); startTick = st; rebuild(tick); },
  onEvents: (from, evs, tick) => apply(from, evs, tick),
  onTick: tick => advance(tick),
  onMe: a => { me = a; dirty = true; },
});
$('login').addEventListener('click', () => kb.login());
let lastSent = -Infinity, sending = false;
board.addEventListener('click', async e => {
  const cell = cellAt(e); if (!cell || !state) return;
  if (!me) { kb.login(); return; }
  const o = { t: 'paint', x: cell.x, y: cell.y, c: colour };
  const why = refusal(state, me, o, { c: 1 }) || (Date.now() - lastSent < COOLDOWN_TICKS * TICK_MS ? 'too soon: one cell every ' + (COOLDOWN_TICKS * TICK_MS / 1000) + ' s' : null);
  if (why) { toast(why, true); return; }
  if (sending) return;
  sending = true; lastSent = Date.now(); pending.set(cellKey(cell.x, cell.y), { c: colour, at: Date.now() }); dirty = true;
  try { const r = await kb.send(o); toast('painted ' + cell.x + ',' + cell.y + ' (' + String(r.txId).slice(0, 10) + '...)'); }
  catch (err) { pending.delete(cellKey(cell.x, cell.y)); lastSent = -Infinity; dirty = true; toast(String(err.message || err), true); }
  finally { sending = false; }
});
