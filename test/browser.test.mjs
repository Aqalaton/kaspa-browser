// The Kaspa browser's checks that need no network and no Kaspa SDK: what an app is told when its lane changes, how it replays, the orders it may ask
// to sign, the code check against the record's SHA-256, the policy put in front of the app, and names. Run: npm test
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;          // Web Crypto, as in a page (Node 18 does not put it on the global)
const { diffEvents, replayEvents, orderRefusal } = await import('../src/browser/protocol.js');
const { fetchApp, sandboxedHtml, sha256Hex, parseAddress, otherRegistry, APP_CSP } = await import('../src/browser/fetch.js');
const { createCanvas, paint, tickCanvas, COOLDOWN_TICKS } = await import('../src/apps/canvas/core.js');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const RULES = { createState: createCanvas, applyOrder: paint, advanceTick: tickCanvas };
const view = s => JSON.stringify({ tick: s.tick, cells: s.cells, last: s.last });

// ---- 1. replaying the stream: all at once, or as it arrives, the same canvas; the cooldown counted in ticks
{
  const P = ['kaspatest:qann', 'kaspatest:qben'], ev = [];
  for (let i = 0; i < 200; i++) if (i % 3 === 0) ev.push({ t: 1000 + i, a: P[i % 2], o: { t: 'paint', x: i % 64, y: i % 7, c: 1 + i % 15 } });
  const whole = replayEvents(RULES, 1000, ev, 1300);
  const s = createCanvas(); s.tick = 1000;                                     // as an app does: event by event, then time
  for (const e of ev) { while (s.tick < e.t) tickCanvas(s); paint(s, e.a, e.o); }
  while (s.tick < 1300) tickCanvas(s);
  ok(view(whole) === view(s) && Object.keys(s.cells).length > 10, 'replaying the stream at once or as it arrives gives the same canvas (' + Object.keys(s.cells).length + ' cells)');
  const quick = replayEvents(RULES, 1000, [{ t: 1000, a: P[0], o: { t: 'paint', x: 1, y: 1, c: 2 } }, { t: 1000 + COOLDOWN_TICKS - 1, a: P[0], o: { t: 'paint', x: 2, y: 2, c: 3 } }], 1100);
  ok(quick.cells['1,1'] === 2 && quick.cells['2,2'] === undefined, 'a second paint inside the cooldown is refused by the app\'s own rules');
}

// ---- 2. what the app is told
{
  const e = (t, n) => ({ t, a: 'kaspatest:qx', o: { t: 'paint', x: n, y: 0, c: 1 } });
  const sent = [e(1, 1), e(2, 2)];
  ok(diffEvents(sent, sent.map(x => ({ ...x, o: { ...x.o } }))).kind === 'none', 'the same orders (copies) mean nothing new');
  const d = diffEvents(sent, [...sent, e(3, 3)]);
  ok(d.kind === 'append' && d.from === 2 && d.events.length === 1, 'a new order is appended from where the app is');
  ok(diffEvents(sent, [e(1, 1), e(2, 9)]).kind === 'reset' && diffEvents(sent, [e(1, 1)]).kind === 'reset', 'a reorganisation (an order changed or gone) means start again');
}

// ---- 3. the orders an app may ask the browser to sign
{
  ok(orderRefusal({ t: 'paint', x: 1, y: 2, c: 3 }) === null, 'an app\'s own order may be signed');
  for (const t of ['cv', 'ckpt', 'snap', 'save', 'challenge', 'batch']) ok(orderRefusal({ t }) !== null, '  an engine order "' + t + '" may not');
  ok(orderRefusal([1]) && orderRefusal('paint') && orderRefusal({ x: 1 }) && orderRefusal({ t: 'Paint!' }), 'nor anything but a plain object with a short lower-case kind');
  ok(orderRefusal({ t: 'paint', s: 'x'.repeat(3000) }) !== null && orderRefusal(JSON.parse('{"t":"paint","__proto__":{"a":1}}')) !== null, 'nor one too long, or with a reserved key');
}

// ---- 4. the code is checked against its record; a gateway is not trusted
{
  const code = new TextEncoder().encode('<!doctype html><p>app</p>'), h = await sha256Hex(code), id = 'A'.repeat(43);
  const gw = { 'https://bad.gw': new TextEncoder().encode('<!doctype html><p>evil</p>'), 'https://good.gw': code };
  const asked = [];
  const fetchFn = async url => { const g = url.slice(0, url.indexOf('/raw/')); asked.push(g); return gw[g] ? { ok: true, arrayBuffer: async () => gw[g].buffer.slice(0) } : { ok: false, status: 404 }; };
  const got = await fetchApp({ arweave: id, sha256: h, gateways: ['https://down.gw', 'https://bad.gw', 'https://good.gw'] }, { fetchFn });
  ok(got.text === '<!doctype html><p>app</p>' && got.source === 'good.gw' && asked.length === 3, 'a gateway that is down, then one serving other code, are passed over');
  // a gateway this machine cannot reach at all (blocked: "Failed to fetch"): the record's copy next to the browser is used, checked the same way
  const site = 'https://me.example/kaspa-browser/', copies = { [site + 'apps/' + h + '.html']: code, [site + 'apps/bad.html']: gw['https://bad.gw'] };
  const net = async url => { if (url.startsWith('https://blocked.gw')) throw new TypeError('Failed to fetch'); const b = copies[url]; return b ? { ok: true, arrayBuffer: async () => b.buffer.slice(0) } : { ok: false, status: 404 }; };
  const viaCopy = await fetchApp({ arweave: id, sha256: h, gateways: ['https://blocked.gw'], mirrors: ['apps/' + h + '.html'] }, { fetchFn: net, base: site });
  ok(viaCopy.text === '<!doctype html><p>app</p>' && viaCopy.source === 'me.example (a copy)', 'a blocked gateway: the copy served with the browser is used, after the same hash check');
  let badCopy = null; try { await fetchApp({ arweave: id, sha256: h, gateways: ['https://blocked.gw'], mirrors: ['apps/bad.html'] }, { fetchFn: net, base: site }); } catch (e) { badCopy = e.message; }
  ok(badCopy && /blocked\.gw: Failed to fetch/.test(badCopy) && /\(a copy\): the code does not match/.test(badCopy), 'and a copy with other code is refused like a lying gateway');
  const hang = async (url, o) => new Promise((_, no) => o.signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  let slow = null; const t0 = Date.now(); try { await fetchApp({ arweave: id, sha256: h, gateways: ['https://slow.gw'] }, { fetchFn: hang, timeoutMs: 200 }); } catch (e) { slow = e.message; }
  ok(slow && /no answer in 0.2 s/.test(slow) && Date.now() - t0 < 2000, 'a source that never answers is passed over after its time limit');
  let refused = null; try { await fetchApp({ arweave: id, sha256: h, gateways: ['https://bad.gw'] }, { fetchFn }); } catch (e) { refused = e.message; }
  ok(refused && /does not match its record/.test(refused), 'code that does not match its record is never run');
  let noHash = null; try { await fetchApp({ arweave: id, gateways: ['https://good.gw'] }, { fetchFn }); } catch (e) { noHash = e.message; }
  ok(noHash && /no SHA-256/.test(noHash), 'a record without a hash is refused: nothing runs unchecked');
}

// ---- 5. the box
{
  const sealed = sandboxedHtml('<script>fetch("https://x.example")</script>');
  ok(sealed.startsWith('<meta http-equiv="Content-Security-Policy"') && sealed.indexOf('<script>') > sealed.indexOf(APP_CSP), 'the browser\'s policy comes before anything of the app\'s');
  ok(/default-src 'none'/.test(APP_CSP) && !/connect-src/.test(APP_CSP) && !/https?:/.test(APP_CSP), 'and allows no network at all');
}

// ---- 6. names
ok(parseAddress('canvas') === 'canvas' && parseAddress('Canvas.kaspa') === 'canvas' && parseAddress('https://evil.com') === null && parseAddress('') === null, 'names: "canvas" and "canvas.kaspa" open canvas; a web address does not');
ok(parseAddress('canvas.kas') === null && otherRegistry('canvas.kas') === 'KNS' && otherRegistry('canvas.k') === 'dotk.name', 'a KNS ".kas" or dotk ".k" name is never guessed at');

// ---- 7. the blocklist: names, code hashes, senders; it fails closed
{
  const { parseBlocklist, nameBlock, hashBlock, senderBlock, visibleEvents, reportUrl } = await import('../src/browser/blocklist.js');
  const fs = await import('node:fs');
  const shipped = parseBlocklist(JSON.parse(fs.readFileSync(new URL('../public/blocklist.json', import.meta.url), 'utf8')));
  ok(shipped.names.size === 0 && shipped.hashes.size === 0 && shipped.senders.size === 0, 'the shipped blocklist reads, and blocks nothing today');
  const BAD = 'kaspatest:qq' + 'x'.repeat(58), GOOD = 'kaspatest:qq' + 'y'.repeat(58), H = 'ab'.repeat(32);
  const bl = parseBlocklist({ version: 1, names: [{ name: 'evil', reason: 'a scam', added: '2026-11-29' }], hashes: [{ sha256: H, reason: 'illegal content' }], senders: [{ address: BAD, reason: 'abuse' }] });
  ok(nameBlock(bl, 'Evil').reason === 'a scam' && !nameBlock(bl, 'canvas'), 'a blocked name is found (any case); others are not');
  ok(hashBlock(bl, H.toUpperCase()).reason === 'illegal content' && !hashBlock(bl, 'cd'.repeat(32)), 'code with a blocked hash is found, under whatever name it comes');
  const ev = [{ t: 1, a: BAD, o: { t: 'paint' } }, { t: 2, a: GOOD, o: { t: 'paint' } }, { t: 3, a: BAD.toUpperCase(), o: { t: 'paint' } }];
  const shown = visibleEvents(bl, ev);
  ok(shown.length === 1 && shown[0].a === GOOD && senderBlock(bl, BAD), 'a blocked sender\'s orders are hidden from the app; everyone else\'s are shown');
  ok(visibleEvents(shipped, ev) === ev, 'control: with nothing blocked, the app is shown every order');
  for (const [what, j] of [['no version', {}], ['a list that is not a list', { version: 1, names: 'evil' }], ['a bad hash', { version: 1, hashes: [{ sha256: 'xyz' }] }], ['a bad address', { version: 1, senders: [{ address: 'bob' }] }]]) {
    let threw = false; try { parseBlocklist(j); } catch { threw = true; }
    ok(threw, '  a blocklist with ' + what + ' is refused (the browser then opens nothing)');
  }
  const u = reportUrl({ name: 'canvas', sha256: H, arweave: 'A'.repeat(43) });
  ok(u.startsWith('https://github.com/Aqalaton/kaspa-browser/issues/new?') && decodeURIComponent(u).includes('canvas.kaspa') && decodeURIComponent(u).includes(H) && /cybertip/.test(decodeURIComponent(u)), 'the Report button opens an issue naming the app and its code, with the warning about illegal material');
}

console.log(fails ? fails + ' FAILED' : 'all checks passed');
process.exit(fails ? 1 : 0);
