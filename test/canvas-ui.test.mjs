// The canvas app's page around its rules (src/apps/canvas/view.js): what became of the person's own paints. The rules (core.js) are not changed;
// these checks hold that the state the page replays is the rules' state, byte for byte, and that what the page says of a paint is what the rules did.
// Run: node test/canvas-ui.test.mjs (part of npm test)
const C = await import('../src/apps/canvas/core.js');
const V = await import('../src/apps/canvas/view.js');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const ME = 'kaspatest:qme0000000000000000000000000000000000000000000000000000me', BOB = 'kaspatest:qbob00000000000000000000000000000000000000000000000000bob';
const stateText = s => JSON.stringify({ tick: s.tick, cells: Object.keys(s.cells).sort().map(k => [k, s.cells[k]]), last: Object.keys(s.last).sort().map(k => [k, s.last[k]]) });
const fnv = text => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };

// ---- 1. THE STATE IS UNCHANGED. A recorded stream (deterministic: 60 painters, 20,000 orders, lane-intrinsic and not, one in five invalid, many
// too soon) replayed the way the app always replayed it (app.js before 2 Dec 2026: advance to e.t, paint(s, e.a, e.o, e)), and by view.js: all at
// once, in batches as the browser sends them, and with a batch out of step (a rebuild). Each must give the same state, byte for byte, and the
// state's hash is pinned (computed from core.js at main bdde346), so a change to the rules shows here too.
function stream() {
  let x = 0x2545f491;
  const rnd = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
  const ev = []; let t = 5000;
  for (let i = 0; i < 20000; i++) {
    t += rnd(4);
    const k = rnd(20);
    const o = k === 0 ? { t: 'paint', x: 64 + rnd(3), y: rnd(64), c: 1 } : k === 1 ? { t: 'paint', x: rnd(64), y: rnd(64), c: 16 + rnd(4) }
      : k === 2 ? { t: 'paint', x: rnd(64) + 0.5, y: 1, c: 2 } : k === 3 ? { t: 'other' } : { t: 'paint', x: rnd(64), y: rnd(64), c: rnd(16) };
    const c = rnd(3) ? 1 : 0, a = 'kaspatest:p' + rnd(60);
    ev.push(c ? { t, a, o, p: 'chained', c } : { t, a, o, p: 'prev' });
  }
  return { ev, end: t + 40 };
}
const { ev: REC, end: END } = stream();
const oldWay = () => { const s = C.createCanvas(); s.tick = 4990; for (const e of REC) { while (s.tick < e.t) C.tickCanvas(s); C.paint(s, e.a, e.o, e); } while (s.tick < END) C.tickCanvas(s); return s; };
const PINNED = '0fe7152a';
{
  const before = stateText(oldWay());
  const whole = V.createReplay(); whole.reset(REC, 4990, END);
  const parts = V.createReplay(); parts.reset(REC.slice(0, 700), 4990, REC[699].t);
  for (let i = 700; i < REC.length; i += 333) parts.append(i, REC.slice(i, i + 333), REC[Math.min(i + 332, REC.length - 1)].t);
  parts.advance(END);
  const skew = V.createReplay(); skew.reset(REC.slice(0, 5000), 4990, REC[4999].t);
  const rebuilt = skew.append(4000, REC.slice(4000), END) === false;
  ok(stateText(whole.state) === before && stateText(parts.state) === before && stateText(skew.state) === before && rebuilt,
    'the page\'s replay (all at once, in batches, and rebuilt after a batch out of step) gives the rules\' state byte for byte (' + before.length + ' chars)');
  ok(fnv(before) === PINNED, 'that state is the one core.js at main gave for the recorded stream (FNV-1a ' + fnv(before) + ', pinned ' + PINNED + ')');
  // every refusal the page wrote down is the rules' own: re-run on a copy, paint() refuses exactly those orders and takes the rest
  const s = C.createCanvas(); s.tick = 4990; let agree = true, refusedN = 0, tooSoon = 0;
  REC.forEach((e, n) => {
    while (s.tick < e.t) C.tickCanvas(s);
    const why = C.refusal(s, e.a, e.o, e), took = C.paint(s, e.a, e.o, e), w = whole.refused.get(n);
    if (took === !!w || (w && w.why !== why)) agree = false;
    if (w) { refusedN++; if (w.early) tooSoon++; }
  });
  ok(agree && refusedN > 3000 && tooSoon > 500, 'the reasons kept beside the state are refusal() on the state paint() refused on: ' + refusedN + ' refused, ' + tooSoon + ' of them too soon');
}

// ---- 2. THE REASONS, IN PLAIN WORDS, from the rules' own refusal()
{
  const s = C.createCanvas(); s.tick = 100;
  C.paint(s, ME, { t: 'paint', x: 1, y: 1, c: 2 }, { c: 1 });           // ME painted at tick 100
  s.tick = 104;
  const soon = V.explain(s, ME, { t: 'paint', x: 2, y: 2, c: 3 }, { c: 1 });
  ok(soon && soon.early === 6 && soon.text === 'one paint every 6 s: it reached the chain 3.6 s too soon after your last one' && soon.why === C.refusal(s, ME, { t: 'paint', x: 2, y: 2, c: 3 }, { c: 1 }),
    'too soon: "' + soon.text + '" (the rules\' cooldown, 4 ticks after the last of ' + C.COOLDOWN_TICKS + ')');
  ok(V.explain(s, ME, { t: 'paint', x: 2, y: 2, c: 3 }, { c: 0 }) === null, 'a paint whose sender the lane does not fix is never too soon (canvas rules 2): no reason');
  const cases = [[{ t: 'paint', x: 64, y: 0, c: 1 }, 'outside the canvas'], [{ t: 'paint', x: -1, y: 3, c: 1 }, 'outside the canvas'],
    [{ t: 'paint', x: 3, y: 3, c: 16 }, 'not one of the canvas\'s 16 colours'], [{ t: 'paint', x: 1.5, y: 3, c: 1 }, 'the cell or colour is not a whole number'],
    [{ t: 'other' }, 'not a paint order (the canvas ignores other kinds)'], [null, 'not a paint order (the canvas ignores other kinds)']];
  ok(cases.every(([o, text]) => { const w = V.explain(s, BOB, o, { c: 1 }); return w && w.text === text && w.why === C.refusal(s, BOB, o, { c: 1 }); }),
    'outside the canvas, no such colour, not whole numbers, not a paint: each the rules\' refusal, in plain words');
  // every refusal text the rules can give is put in plain words (if the rules' wording changes, this fails rather than show their text raw)
  const texts = new Set();
  const s2 = C.createCanvas(); s2.tick = 4990;
  for (const e of REC) { while (s2.tick < e.t) C.tickCanvas(s2); const w = V.explain(s2, e.a, e.o, e); if (w) texts.add(w.why + ' -> ' + (w.text === w.why ? 'RAW' : 'plain')); C.paint(s2, e.a, e.o, e); }
  ok(texts.size === 5 && [...texts].every(t => t.endsWith('plain')), 'all five refusals the rules give in the recorded stream have plain words: ' + [...texts].map(t => t.split(' -> ')[0]).join(' / '));
}

// ---- 3. MATCHING THE PERSON'S ORDER TO ITS EVENT: the events carry no transaction id, so by sender, cell, colour and the tick it was clicked at
{
  const ev = [
    { t: 10, a: ME, o: { t: 'paint', x: 5, y: 5, c: 2 }, p: 'prev' },                  // 0: an older paint of the same cell and colour (before the click)
    { t: 20, a: BOB, o: { t: 'paint', x: 5, y: 5, c: 2 }, p: 'prev' },                 // 1: someone else, same cell and colour
    { t: 21, a: ME, o: { t: 'paint', x: 5, y: 5, c: 2 }, p: 'prev' },                  // 2: the first click's paint
    { t: 23, a: ME, o: { t: 'paint', x: 9, y: 9, c: 4 }, p: 'chained', c: 1 },         // 3: another paint of the person's
    { t: 31, a: ME, o: { t: 'paint', x: 5, y: 5, c: 2 }, p: 'chained', c: 1 },         // 4: the third click's paint (same cell and colour again)
  ];
  const sent = [{ id: 1, x: 5, y: 5, c: 2, tick0: 18, phase: 'sent' }, { id: 2, x: 7, y: 7, c: 1, tick0: 19, phase: 'error' },
    { id: 3, x: 5, y: 5, c: 2, tick0: 19, phase: 'sent' }, { id: 4, x: 1, y: 1, c: 1, tick0: 30, phase: 'queued' }, { id: 5, x: 9, y: 9, c: 4, tick0: 22, phase: 'signing' }];
  const m = V.matchSent(ev, ME, sent);
  ok(m.get(1) === 2 && m.get(3) === 4 && m.get(5) === 3 && !m.has(2) && !m.has(4) && m.size === 3,
    'each sent paint is the person\'s first unclaimed event of that cell and colour from its click on: not an older one, not someone else\'s, not one an earlier click took');
  ok(V.matchSent(ev, BOB, sent).size === 1 && V.matchSent(ev, null, sent).size === 0, 'another sender matches only their own; no one logged in matches nothing');
  // reader rules 4: the sender is in seen.a, and e.a is null for a paint the lane does not fix
  const ev4 = ev.map(e => ({ t: e.t, a: e.c === 1 ? e.a : null, o: e.o, c: e.c === 1 ? 1 : 0, seen: { a: e.a, p: e.p } }));
  const m4 = V.matchSent(ev4, ME, sent);
  ok(m4.get(1) === 2 && m4.get(3) === 4 && m4.get(5) === 3, 'with reader rules 4 events (sender in seen.a) the same matches');
}

// ---- 4. COOLDOWN, AND "YOUR PAINTS" (also after a reload: found by sender, no transaction ids)
{
  ok(V.cooldownLeft(100, null) === 0 && V.cooldownLeft(104, 100) === 6 && V.cooldownLeft(110, 100) === 0 && V.cooldownLeft(130, 100) === 0, 'cooldown: ticks left from the last accepted paint (none, 6 left, done)');
  const ev = [
    { t: 100, a: ME, o: { t: 'paint', x: 1, y: 1, c: 2 }, p: 'prev' },               // 0 taken (not lane-fixed: starts no cooldown in the rules)
    { t: 103, a: ME, o: { t: 'paint', x: 2, y: 1, c: 3 }, p: 'chained', c: 1 },       // 1 taken, starts the cooldown
    { t: 107, a: ME, o: { t: 'paint', x: 3, y: 1, c: 4 }, p: 'chained', c: 1 },       // 2 too soon (4 ticks)
    { t: 115, a: BOB, o: { t: 'paint', x: 1, y: 1, c: 5 }, p: 'prev' },              // 3 Bob paints over the person's first cell
    { t: 116, a: ME, o: { t: 'paint', x: 2, y: 1, c: 3 }, p: 'chained', c: 1 },       // 4 taken, the cell already had this colour
  ];
  const r = V.createReplay(); r.reset(ev, 90, 120);
  const after = V.myPaints(r, ME, []);
  const [a4, a2, a1, a0] = after.rows;
  ok(after.rows.length === 4 && a4.status === 'ok' && /already had this colour/.test(a4.text) && a2.status === 'no' && a2.text === 'not taken: one paint every 6 s: it reached the chain 3.6 s too soon after your last one'
    && a1.status === 'ok' && a0.status === 'ok' && /since painted over at tick 115/.test(a0.text) && a0.t === 100 && after.lastOk === 116 && a4.txId === null,
    'after a reload the person\'s paints come from the lane by sender: on the chain with ticks, the one refused with the rules\' reason, one painted over, one that changed nothing');
  // the same with paints sent from this page: matched rows carry the transaction id, unmatched ones show where they are
  const now = 1e6;
  const sent = [{ id: 7, x: 2, y: 1, c: 3, tick0: 101, phase: 'sent', txId: 'ab'.repeat(32), at: now - 9000, sentAt: now - 8000 },
    { id: 8, x: 8, y: 8, c: 1, tick0: 118, phase: 'sent', txId: 'cd'.repeat(32), at: now - 2000, sentAt: now - 1500 },
    { id: 9, x: 9, y: 8, c: 1, tick0: 118, phase: 'error', error: 'you cancelled it', at: now - 1000 },
    { id: 10, x: 9, y: 9, c: 1, tick0: 119, phase: 'queued', at: now - 500 },
    { id: 11, x: 4, y: 4, c: 1, tick0: 60, phase: 'sent', txId: 'ef'.repeat(32), at: now - 200000, sentAt: now - 199000 }];
  const live = V.myPaints(r, ME, sent, { now });
  const by = k => live.rows.find(x => x.key === k);
  ok(by(7).status === 'ok' && by(7).txId === 'ab'.repeat(32) && by(7).t === 103 && by(8).status === 'sent' && by(8).text === 'sent, waiting for the chain'
    && by(9).status === 'error' && by(9).text === 'not sent: you cancelled it' && by(10).status === 'queued' && by(11).status === 'lost' && live.rows[0].key === 10,
    'paints sent from this page: on the chain with their transaction id, sent and waiting, not sent (the browser\'s reason), queued, and lost after ' + V.LOST_MS / 1000 + ' s; newest first');
  ok(V.myPaints(r, ME, [], { limit: 2 }).rows.length === 2 && V.myPaints(r, null, []).rows.length === 0, 'at most the limit; nothing when no one is logged in');
}

console.log(fails ? fails + ' FAILED' : 'all checks passed');
process.exit(fails ? 1 : 0);
