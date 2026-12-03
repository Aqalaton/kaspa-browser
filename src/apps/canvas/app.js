// The canvas as an app for the Kaspa browser (README.md): bundled into one HTML file (tools/build-app.mjs), stored on
// Arweave, and run in the browser's sandbox with no network and no key. It replays its lane's orders (handed to it by the browser, which checks
// them against Kaspa lane proofs) with the canvas rules, and asks the browser to send a paint order when a cell is clicked.
//
// WHAT BECAME OF EACH PAINT (2 Dec 2026). A paint the person clicks is drawn at once as a dashed outline in its colour with a label that follows
// it: signing -> sent, waiting for the chain -> on the chain (tick N) or not taken, with the rules' own reason (view.js explain). "Your paints"
// lists the last ten, found in the lane by sender, so they are there after a reload. Clicks during the cooldown (counted from the person's last
// accepted paint, in lane ticks, as the rules count it) wait: one is queued and sent when the rules will take it. None of this changes the state:
// view.js replays the events exactly as before.
import { SIZE, COLOURS, COOLDOWN_TICKS, cellKey } from './core.js';
import { createReplay, myPaints, cooldownLeft, secs, TICK_MS } from './view.js';
import { connectBrowser } from '../../browser/client.js';

const PALETTE = ['#f4efe4', '#1b1b1f', '#e63946', '#f4a261', '#e9c46a', '#8ac926', '#2a9d8f', '#264653',
  '#457b9d', '#00b4d8', '#a8dadc', '#6a4c93', '#ff70a6', '#5c3d2e', '#9a9a9a', '#ffffff'];
const SHOW_OK_MS = 5000, SHOW_NO_MS = 12000, SHOW_ERR_MS = 6000, KEEP_SENT = 30;
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; };
const board = $('board'), ctx = board.getContext('2d');

// ---- the state, replayed from the events (view.js: the rules' state, plus why a paint was refused)
const r = createReplay();
let me = null, dirty = true, tickSeen = { tick: 0, at: 0 };
const seenTick = () => { if (r.state && r.state.tick !== tickSeen.tick) tickSeen = { tick: r.state.tick, at: Date.now() }; };

// ---- the person's paints from this page: { id, x, y, c, tick0, phase: queued|signing|sent|error, at, sentAt, txId, error, doneAt }
const sent = [];
let nextId = 1, view = { rows: [], lastOk: null, matches: new Map() }, viewKey = '';
const queued = () => sent.find(p => p.phase === 'queued') || null;
const recompute = () => {
  view = myPaints(r, me, sent);
  for (const p of sent) if (view.matches.has(p.id) && !p.doneAt) p.doneAt = Date.now();
  dirty = true;
};

// ---- ui
let colour = 2, toastTimer = null;
const toast = (t, bad = false) => { const x = $('toast'); x.textContent = t; x.className = bad ? 'bad' : ''; clearTimeout(toastTimer); toastTimer = setTimeout(() => { x.textContent = ''; }, 6000); };
for (let c = 0; c < COLOURS; c++) {
  const b = document.createElement('button'); b.style.background = PALETTE[c]; b.title = c ? 'colour ' + c : 'blank (clears a cell)';
  b.addEventListener('click', () => { colour = c; for (const x of $('palette').children) x.classList.toggle('on', x === b); });
  if (c === colour) b.classList.add('on');
  $('palette').append(b);
}
const short = a => a.slice(0, 14) + '...' + a.slice(-5);
const info = () => {
  const s = r.state;
  // (3 Dec 2026) written only when it changes: a write each frame made the page lay itself out each frame (about 60 a second while a paint showed)
  const text = s ? 'tick ' + s.tick + ' | ' + Object.keys(s.cells).length + ' cells | ' + Object.keys(s.last).length + ' painting now' + (me ? ' | you: ' + short(me) : ' | watching') : 'waiting for the lane...';
  if ($('info').textContent !== text) $('info').textContent = text;
  const show = me ? 'none' : '';
  if ($('login').style.display !== show) $('login').style.display = show;
};

// When the person may paint next. The rules count the cooldown in lane ticks from the last paint they took, and a paint lands at a tick no earlier
// than the one this page has seen, so a paint sent once the seen tick is COOLDOWN_TICKS past the last accepted one is never refused for it. A paint
// still on its way (signing, or sent and not yet in the lane) holds the next one too: where it lands, the cooldown starts again.
const inFlight = () => sent.find(p => (p.phase === 'signing' || p.phase === 'sent') && !view.matches.has(p.id) && !(p.phase === 'sent' && Date.now() - p.sentAt > 90000)) || null;
const gate = () => {
  if (!r.state) return { ok: false, why: 'waiting for the lane' };
  const f = inFlight();
  if (f) return { ok: false, why: f.phase === 'signing' ? 'confirm your paint in the browser' : 'your last paint is on its way to the chain', flight: true };
  const left = cooldownLeft(r.state.tick, view.lastOk);
  if (left > 0) {
    // the countdown runs on between ticks (the lane reports them about once a second), but never says less than the seen tick allows
    const est = Math.min(left, Math.max(0, left - (Date.now() - tickSeen.at) / TICK_MS));
    return { ok: false, left, est, why: 'next paint in ' + (est < 0.2 ? 'a moment' : Math.ceil(est * TICK_MS / 100) / 10 + ' s') };
  }
  return { ok: true };
};
let gateText = '';
function showGate() {
  const g = gate(), q = queued();
  const t = !me ? 'Log in to paint: one cell every ' + secs(COOLDOWN_TICKS) + '.' : g.ok ? 'Ready: click a cell to paint.' : g.why + (q ? ' (then cell ' + q.x + ',' + q.y + ' is sent)' : '');
  const frac = g.left ? Math.max(0, Math.min(1, 1 - g.est / COOLDOWN_TICKS)) : g.ok || !me ? 1 : 0;
  if (t !== gateText) { gateText = t; $('gate-text').textContent = t; }
  $('gate').classList.toggle('wait', !!me && !g.ok);
  $('gate-bar').style.width = (frac * 100).toFixed(1) + '%';
  board.classList.toggle('wait', !!me && !g.ok);
  return g;
}

// ---- drawing: the canvas, then each paint of the person's still being followed (its outline, and a label beside it)
let hover = null, ants = 0;
const shown = p => {
  const age = p.doneAt ? Date.now() - p.doneAt : 0;
  if (p.phase === 'error') return Date.now() - p.errAt < SHOW_ERR_MS;
  if (!p.doneAt) return !(p.phase === 'sent' && Date.now() - p.sentAt > 120000);
  const n = view.matches.get(p.id);
  return n !== undefined && age < (r.refused.has(n) ? SHOW_NO_MS : SHOW_OK_MS);
};
const stateOf = p => {
  const n = view.matches.get(p.id);
  if (p.phase === 'error') return { kind: 'no', text: 'not sent: ' + p.error };
  if (n !== undefined) { const no = r.refused.get(n); return no ? { kind: 'no', text: 'not taken: ' + no.text } : { kind: 'ok', text: 'on the chain, tick ' + r.events[n].t }; }
  if (p.phase === 'queued') { const g = gate(); return { kind: 'wait', text: g.left ? 'queued: sends in ' + Math.max(0.1, Math.ceil(g.est * TICK_MS / 100) / 10) + ' s' : 'queued' }; }
  if (p.phase === 'signing') return { kind: 'wait', text: 'signing...' };
  return Date.now() - p.sentAt > 90000 ? { kind: 'no', text: 'not in the lane yet: it may have been dropped' } : { kind: 'wait', text: 'sent, waiting for the chain...' };
};
function draw() {
  const px = board.width / SIZE;
  ctx.fillStyle = PALETTE[0]; ctx.fillRect(0, 0, board.width, board.height);
  if (r.state) for (const [k, c] of Object.entries(r.state.cells)) { const [x, y] = k.split(',').map(Number); ctx.fillStyle = PALETTE[c] || '#000'; ctx.fillRect(x * px, y * px, px, px); }
  if (hover) { ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.strokeRect(hover.x * px + 0.5, hover.y * px + 0.5, px - 1, px - 1); }
  const marks = $('marks'), live = new Set(), followed = sent.filter(shown), newest = followed.length ? followed[followed.length - 1] : null;
  for (const p of followed) {
    const st = stateOf(p), X = p.x * px, Y = p.y * px;
    if (st.kind === 'wait') {
      ctx.globalAlpha = 0.55; ctx.fillStyle = PALETTE[p.c]; ctx.fillRect(X, Y, px, px); ctx.globalAlpha = 1;
      ctx.lineWidth = 2; ctx.setLineDash([3, 3]); ctx.lineDashOffset = -ants;
      ctx.strokeStyle = '#15151a'; ctx.strokeRect(X - 3, Y - 3, px + 6, px + 6);
      ctx.lineDashOffset = -ants + 3; ctx.strokeStyle = PALETTE[p.c] === '#1b1b1f' ? '#ffffff' : PALETTE[p.c]; ctx.strokeRect(X - 3, Y - 3, px + 6, px + 6);
      ctx.setLineDash([]); ctx.lineDashOffset = 0;
    } else if (st.kind === 'ok') {
      ctx.lineWidth = 2; ctx.strokeStyle = '#2bb673'; ctx.strokeRect(X - 3, Y - 3, px + 6, px + 6);
    } else {
      ctx.lineWidth = 2; ctx.strokeStyle = '#e5383b'; ctx.beginPath();
      ctx.moveTo(X - 2, Y - 2); ctx.lineTo(X + px + 2, Y + px + 2); ctx.moveTo(X + px + 2, Y - 2); ctx.lineTo(X - 2, Y + px + 2); ctx.stroke();
      ctx.setLineDash([3, 3]); ctx.strokeRect(X - 3, Y - 3, px + 6, px + 6); ctx.setLineDash([]);
    }
    // the label: an element over the board at the cell (text drawn into a 512-pixel canvas would be too small to read)
    if (p !== newest) continue;                             // one label (the newest paint's): the others are in "Your paints"
    live.add(p.id);
    let b = marks.querySelector('[data-id="' + p.id + '"]');
    if (!b) { b = el('div', 'mark'); b.dataset.id = p.id; marks.append(b); }
    const label = (st.kind === 'ok' ? '✓ ' : st.kind === 'no' ? '✕ ' : '') + st.text;
    if (b.textContent !== label) b.textContent = label;
    const cls = 'mark ' + st.kind + (p.y < 6 ? ' below' : '') + (p.x < 10 ? ' left' : p.x > SIZE - 11 ? ' right' : ''), left = ((p.x + 0.5) / SIZE * 100) + '%', top = ((p.y + (p.y < 6 ? 1 : 0)) / SIZE * 100) + '%';
    if (b.className !== cls) b.className = cls;                // (only on a change: see info)
    if (b.style.left !== left) b.style.left = left;
    if (b.style.top !== top) b.style.top = top;
  }
  for (const b of [...marks.children]) if (!live.has(Number(b.dataset.id))) b.remove();
}

// ---- "Your paints"
const STATUS = { queued: 'queued', signing: 'signing', sent: 'sent', lost: 'not seen', error: 'not sent', ok: '✓ on chain', no: '✕ not taken' };
async function copy(text, btn) {
  let ok = false;
  try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); ok = true; } } catch { /* not allowed in the box */ }
  if (!ok) {
    const t = el('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0'; document.body.append(t); t.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    t.remove();
  }
  btn.textContent = ok ? 'copied' : 'copy failed';
  if (!ok) toast('could not copy here: the transaction id is ' + text);
  setTimeout(() => { btn.textContent = 'copy'; }, 1500);
}
function list() {
  const rows = view.rows;
  const key = (me || '') + '|' + rows.map(x => x.key + x.status + x.text + (x.txId || '')).join(';');
  if (key === viewKey) return;
  viewKey = key;
  const box = $('mine'); box.textContent = '';
  if (!me) { box.append(el('p', 'none', 'Log in to see your paints.')); return; }
  if (!rows.length) { box.append(el('p', 'none', 'None yet: click a cell to paint it.')); return; }
  for (const x of rows) {
    const row = el('div', 'row ' + x.status);
    const sw = el('span', 'sw'); sw.style.background = PALETTE[x.c] || '#000'; sw.title = 'colour ' + x.c;
    const head = el('div', 'head');
    head.append(sw, el('span', 'cell', x.x + ',' + x.y), el('span', 'st', STATUS[x.status] || x.status), el('span', 'tick', x.t != null ? 'tick ' + x.t : ''));
    row.append(head);
    if (x.status !== 'ok' || /already|painted over/.test(x.text)) row.append(el('div', 'why', x.status === 'ok' ? x.text.replace(/^on the chain, tick \d+(; )?/, '') : x.text.replace(/^not (taken|sent): /, '')));
    if (x.txId) {
      const tx = el('div', 'tx'), id = String(x.txId), b = el('button', 'copy', 'copy');
      tx.append(el('code', '', id.slice(0, 8) + '...' + id.slice(-6)), b); tx.title = id;
      b.addEventListener('click', () => copy(id, b));
      row.append(tx);
    }
    box.append(row);
  }
}

let lastView = 0, lastVersion = -1;
(function frame() {
  const now = Date.now();
  if (r.version !== lastVersion || now - lastView > 500) { lastVersion = r.version; lastView = now; recompute(); }
  const g = showGate();
  const q = queued();
  if (q && g.ok && me) sendPaint(q);
  const anyLive = sent.some(shown);
  // the dashed border of a paint on its way steps every 80 ms: the board is drawn again then, not every frame (3 Dec 2026)
  if (anyLive) { const a = Math.floor(now / 80) % 6; if (a !== ants) { ants = a; dirty = true; } }
  if (dirty) { dirty = false; draw(); info(); list(); }
  requestAnimationFrame(frame);
})();

// ---- the browser
const kb = connectBrowser({
  onReset: (evs, st, tick) => { r.reset(evs, st, tick); seenTick(); dirty = true; },
  onEvents: (from, evs, tick) => { if (!r.append(from, evs, tick)) console.warn('events out of step: rebuilt'); seenTick(); dirty = true; },
  onTick: tick => { r.advance(tick); seenTick(); dirty = true; },
  onMe: a => { me = a; recompute(); },
});
$('login').addEventListener('click', () => kb.login());

async function sendPaint(p) {
  p.phase = 'signing'; p.at = p.at || Date.now(); p.tick0 = r.state.tick; dirty = true; recompute();
  try {
    const res = await kb.send({ t: 'paint', x: p.x, y: p.y, c: p.c });
    p.phase = 'sent'; p.sentAt = Date.now(); p.txId = res.txId || null;
  } catch (err) {
    p.phase = 'error'; p.errAt = Date.now(); p.error = String((err && err.message) || err).slice(0, 160);
  }
  recompute();
}
const cellAt = e => { const b = board.getBoundingClientRect(); const x = Math.floor((e.clientX - b.left) / b.width * SIZE), y = Math.floor((e.clientY - b.top) / b.height * SIZE); return x >= 0 && y >= 0 && x < SIZE && y < SIZE ? { x, y } : null; };
board.addEventListener('pointermove', e => { hover = cellAt(e); dirty = true; });
board.addEventListener('pointerleave', () => { hover = null; dirty = true; });
board.addEventListener('click', e => {
  const cell = cellAt(e); if (!cell || !r.state) return;
  if (!me) { kb.login(); return; }
  const k = cellKey(cell.x, cell.y);
  if ((r.state.cells[k] || 0) === colour && !sent.some(p => p.x === cell.x && p.y === cell.y && !p.doneAt && p.phase !== 'error')) {
    toast('cell ' + k + ' already has this colour: nothing to paint', true); return; }
  const p = { id: nextId++, x: cell.x, y: cell.y, c: colour, tick0: r.state.tick, phase: 'queued', at: Date.now() };
  const g = gate(), q = queued();
  if (q) { sent.splice(sent.indexOf(q), 1); toast('queued cell ' + k + ' instead of ' + q.x + ',' + q.y); }
  sent.push(p);
  while (sent.length > KEEP_SENT) sent.shift();
  if (g.ok) sendPaint(p);
  recompute();
});
