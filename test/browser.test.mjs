// The Kaspa browser's checks that need no network and no Kaspa SDK: what an app is told when its lane changes, how it replays, the orders it may ask
// to sign, the code check against the record's SHA-256, the policy put in front of the app, and names. Run: npm test
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;          // Web Crypto, as in a page (Node 18 does not put it on the global)
const { diffEvents, replayEvents, orderRefusal } = await import('../src/browser/protocol.js');
const { fetchApp, sealApp, NO_WEBRTC, sha256Hex, parseAddress, otherRegistry } = await import('../src/browser/fetch.js');
const { createCanvas, paint, tickCanvas, COOLDOWN_TICKS } = await import('../src/apps/canvas/core.js');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const RULES = { createState: createCanvas, applyOrder: paint, advanceTick: tickCanvas };
const view = s => JSON.stringify({ tick: s.tick, cells: s.cells, last: s.last });

// ---- 1. replaying the stream: all at once, or as it arrives, the same canvas; the cooldown counted in ticks
{
  const P = ['kaspatest:qann', 'kaspatest:qben'], ev = [];
  for (let i = 0; i < 200; i++) if (i % 3 === 0) ev.push({ t: 1000 + i, a: P[i % 2], o: { t: 'paint', x: i % 64, y: i % 7, c: 1 + i % 15 }, c: 1 });
  const whole = replayEvents(RULES, 1000, ev, 1300);
  const s = createCanvas(); s.tick = 1000;                                     // as an app does: event by event, then time
  for (const e of ev) { while (s.tick < e.t) tickCanvas(s); paint(s, e.a, e.o, e); }
  while (s.tick < 1300) tickCanvas(s);
  ok(view(whole) === view(s) && Object.keys(s.cells).length > 10, 'replaying the stream at once or as it arrives gives the same canvas (' + Object.keys(s.cells).length + ' cells)');
  const quick = replayEvents(RULES, 1000, [{ t: 1000, a: P[0], o: { t: 'paint', x: 1, y: 1, c: 2 }, c: 1 }, { t: 1000 + COOLDOWN_TICKS - 1, a: P[0], o: { t: 'paint', x: 2, y: 2, c: 3 }, c: 1 }], 1100);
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
  // the lane keep-alive (tools/keepalive.mjs, not run: it spends test KAS): every reader takes its order, the canvas's rules ignore it, and it
  // refuses an interval that would let the lane go quiet past the finality window
  {
    const { KEEPALIVE_ORDER, parseEvery } = await import('../tools/keepalive.mjs');
    const { refusal, createCanvas } = await import('../src/apps/canvas/core.js');
    let long = null; try { parseEvery('12h'); } catch (e) { long = e.message; }
    ok(orderRefusal(KEEPALIVE_ORDER) === null && refusal(createCanvas(), 'kaspatest:x', KEEPALIVE_ORDER) === 'not a paint order' && parseEvery('6h') === 21600000 && /longer than 11 h/.test(long || ''),
      'the keep-alive order passes every reader\'s limits, changes no canvas, and its interval stays under the finality window');
  }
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
  // an app that ships with the page (no Arweave item yet): only its copies are asked, with the same hash check; a record with neither is refused
  const shipped = await fetchApp({ sha256: h, mirrors: ['apps/' + h + '.html'] }, { fetchFn: net, base: site });
  ok(shipped.text === '<!doctype html><p>app</p>' && shipped.source === 'me.example (a copy)', 'a record with no Arweave item but a copy served with the page is fetched from the copy, hash-checked');
  let none = null; try { await fetchApp({ sha256: h }, { fetchFn: net, base: site }); } catch (e) { none = e.message; }
  let badShip = null; try { await fetchApp({ sha256: h, mirrors: ['apps/bad.html'] }, { fetchFn: net, base: site }); } catch (e) { badShip = e.message; }
  ok(/no Arweave item and no copy/.test(String(none)) && /does not match/.test(String(badShip)), 'a record with neither an Arweave item nor a copy is refused, and a shipped copy with other code too');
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
  // (what the box really holds is tested in a browser: test/leaks.html, with a control that leaks; these check how sealApp builds it)
  const appCode = 'document.title = "app";\r\nlet x = 1;';
  const { html: sealed, hash } = await sealApp('<!doctype html><p>hi</p><script>' + appCode + '</script>');
  // DNS prefetch is switched off first (tenth review; tools/dns-leaks.mjs: it stops Firefox's lookups, not Chromium's), then the policy
  const DNS_OFF = '<meta http-equiv="x-dns-prefetch-control" content="off">';
  const cspAt = sealed.indexOf('<meta http-equiv="Content-Security-Policy" content="') + '<meta http-equiv="Content-Security-Policy" content="'.length;
  const csp = sealed.slice(cspAt, sealed.indexOf('">', cspAt));
  const combined = NO_WEBRTC + appCode.replace(/\r\n?/g, '\n');
  const want = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(combined))).toString('base64');
  ok(sealed.startsWith(DNS_OFF + '<meta http-equiv="Content-Security-Policy"') && hash === want && csp.includes("script-src 'sha256-" + want + "'"), 'the policy comes first, and allows exactly one script: WebRTC taken away, then the app\'s code (by its SHA-256)');
  ok(!/unsafe-inline'[^;]*;?/.test(csp.split(';').find(d => d.trim().startsWith('script-src'))) && !/unsafe-eval/.test(csp) && sealed.includes('<script>' + combined + '</script>'), 'no other inline script, no eval; the combined script is in the page as hashed (line ends as the parser sees them)');
  ok(/default-src 'none'/.test(csp) && !/connect-src|frame-src|https?:/.test(csp), 'and the app may reach nothing on the network');
  ok(/require-trusted-types-for 'script'; trusted-types default$/.test(csp) && /delete window\.WebTransport;/.test(NO_WEBRTC) && /delete window\.HTMLLinkElement;/.test(NO_WEBRTC),
    'HTML from strings only through the box\'s own policy; WebTransport and HTMLLinkElement taken away (CI run 46659547594: Firefox sent WebTransport datagrams, WebKit preconnected)');
  const linkOk = await sealApp('<p>a <b>linked</b> list, &lt;link&gt; as text</p><link-card></link-card><script>var s = "<link rel=preconnect>";</script>');
  ok(linkOk.html.includes('<link-card>'), 'markup with the word link, an escaped <link>, a <link-card> element or a link tag inside the script is sealed');
  const aOk = await sealApp('<abbr>a</abbr><article><aside>&lt;a href&gt;</aside></article><script>var s = "<a href=x>";</script>');
  ok(aOk.html.includes('<abbr>') && /delete window\.HTMLAnchorElement;delete window\.HTMLAreaElement;/.test(NO_WEBRTC) && /n==="a"\|\|n==="area"/.test(NO_WEBRTC) && /createlink/.test(NO_WEBRTC),
    'THE FIX (links the pointer presses): <abbr>, <article>, <aside>, an escaped <a> or one inside the script are sealed; the guard refuses the names a and area, deletes their constructors and refuses createLink');
  for (const [what, html] of [['no script', '<p>x</p>'], ['two scripts', '<script>a</script><script>b</script>'], ['a script from elsewhere', '<script src="https://x.example/a.js"></script>'], ['a module script', '<script type="module">a</script>'],
    ['a preconnect link', '<link rel="preconnect" href="http://x.example"><script>a</script>'], ['an upper-case LINK tag', '<LINK\nrel=dns-prefetch href=//x.example><script>a</script>'], ['a link tag at the end', '<script>a</script><link/>'],
    ['a link to press (twenty-second review)', '<a href="http://x.example/">x</a><script>a</script>'], ['an upper-case A tag', '<A\nHREF=//x.example>x</A><script>a</script>'],
    ['an area tag', '<map><area href="http://x.example/"></map><script>a</script>'], ['an svg:a tag', '<svg:a href="http://x.example/">x</svg:a><script>a</script>']]) {
    let refused = null; try { await sealApp(html); } catch (e) { refused = e.message; }
    ok(refused, '  an app with ' + what + ' is refused (' + (refused || '').slice(0, 60) + ')');
  }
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
  const { appEvents } = await import('../src/browser/blocklist.js');
  const all = appEvents(bl, ev, { replay: 'all' });
  ok(appEvents(bl, ev, {}).length === 1 && all.length === 3 && all[0].h === 1 && all[2].h === 1 && !all[1].h && all[1] === ev[1],
    'an app whose state others must agree on ("replay": "all") is handed every order, a blocked sender\'s marked to hide when displaying; others get them left out');
  const rep = (list) => list.reduce((s, e) => s + (e.a === GOOD ? 1 : 2), 0);
  ok(rep(appEvents(bl, ev, { replay: 'all' })) === rep(appEvents(shipped, ev, { replay: 'all' })) && rep(appEvents(bl, ev, {})) !== rep(appEvents(shipped, ev, {})),
    '...so two copies with different blocklists replay it to the same state (they do not when orders are left out)');
  for (const [what, j] of [['no version', {}], ['a list that is not a list', { version: 1, names: 'evil' }], ['a bad hash', { version: 1, hashes: [{ sha256: 'xyz' }] }], ['a bad address', { version: 1, senders: [{ address: 'bob' }] }]]) {
    let threw = false; try { parseBlocklist(j); } catch { threw = true; }
    ok(threw, '  a blocklist with ' + what + ' is refused (the browser then opens nothing)');
  }
  const u = reportUrl({ name: 'canvas', sha256: H, arweave: 'A'.repeat(43) });
  ok(u.startsWith('https://github.com/kaspabrowser/kaspa-browser/issues/new?') && decodeURIComponent(u).includes('canvas.kaspa') && decodeURIComponent(u).includes(H) && /cybertip/.test(decodeURIComponent(u)), 'the Report button opens an issue naming the app and its code, with the warning about illegal material');
}

// ---- 8. Kasia: the cipher against Kasia's own code, payloads, what is mine, what the browser will send
{
  const fs = await import('node:fs');
  const K = await import('../src/browser/kasia.js');
  const { readScanned, createKasiaScan } = await import('../src/browser/kasia-scan.js');
  const { kasiaRefusal, kasiaPayload, HANDSHAKE_SOMPI } = await import('../src/browser/kasia-host.js');
  const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/kasia-vectors.json', import.meta.url), 'utf8'));
  const secret = K.fromHex(fx.secret);
  ok(fx.vectors.length >= 4 && fx.vectors.every(v => K.open(secret, K.fromHex(v.sealedHex)) === v.text), 'messages sealed by Kasia\'s own cipher code open here, UTF-8 and a long one included (' + fx.vectors.length + ')');
  const other = K.fromHex('33'.repeat(32));
  let refused = 0; for (const v of fx.vectors) { try { K.open(other, K.fromHex(v.sealedHex)); } catch { refused++; } }
  ok(refused === fx.vectors.length, 'and another key opens none of them');
  const x = K.xOnlyOfAddress(fx.address);
  ok(K.open(secret, K.seal(x, 'round trip ✓')) === 'round trip ✓', 'sealing to an address and opening with its key gives the text back');
  let bad = null; try { K.xOnlyOfAddress(fx.address.slice(0, -1) + (fx.address.endsWith('q') ? 'p' : 'q')); } catch (e) { bad = e.message; }
  ok(bad && /checksum/.test(bad), 'an address with a typo is refused (' + bad + '), so nothing is sealed to a wrong key');
  const sealed = K.seal(x, 'hi');
  const hs = K.handshakePayload(sealed), cm = K.commPayload('a1b2c3d4e5f6', sealed);
  ok(new TextDecoder().decode(hs.subarray(0, 21)) === 'ciph_msg:1:handshake:' && K.parsePayload(hs).kind === 'handshake' && K.open(secret, K.parsePayload(hs).sealed) === 'hi', 'a handshake payload is the header then the sealed bytes, and reads back');
  const pc = K.parsePayload(cm);
  ok(/^ciph_msg:1:comm:a1b2c3d4e5f6:[A-Za-z0-9+/=]+$/.test(new TextDecoder().decode(cm)) && pc.kind === 'comm' && pc.alias === 'a1b2c3d4e5f6' && K.open(secret, pc.sealed) === 'hi', 'a message payload is text: the header, the sender\'s alias, base64 of the sealed bytes');
  ok(K.parsePayload(new TextEncoder().encode('PMMO1{"t":"paint"}')) === null && K.parsePayload(new TextEncoder().encode('ciph_msg:1:bcast:kaspa:hello')).kind === 'bcast', 'other payloads are not Kasia\'s; a broadcast is read as plain text');
  const resp = K.readHandshake(K.handshakeJson({ alias: 'aaaaaaaaaaaa', theirAlias: 'bbbbbbbbbbbb' }));
  ok(resp.isResponse && resp.alias === 'aaaaaaaaaaaa' && resp.theirAlias === 'bbbbbbbbbbbb' && K.readHandshake('{"type":"handshake","alias":"zz","version":1}') === null && K.readHandshake('{"type":"handshake","alias":"aaaaaaaaaaaa","version":2}') === null, 'handshake JSON: a response names both aliases; a bad alias or a newer version is refused, as Kasia does');
  // what a scanned transaction means to me
  const ME = fx.address, PEER = 'kaspatest:qq' + 'p'.repeat(58), OPEN = s => K.open(secret, s);
  const scanned = (sender, outputs, payload) => ({ txId: 'aa' + Math.random(), block: 'b', time: 1, sender, outputs, parsed: K.parsePayload(payload) });
  const toMe = readScanned(scanned(PEER, [ME, PEER], K.handshakePayload(K.seal(x, K.handshakeJson({ alias: 'cccccccccccc' })))), ME, OPEN);
  ok(toMe && toMe.mine && toMe.kind === 'handshake' && toMe.from === PEER, 'a handshake sealed for me, paying me first, is mine');
  ok(readScanned(scanned(PEER, ['kaspatest:qq' + 'z'.repeat(58), PEER], K.handshakePayload(K.seal(x, K.handshakeJson({ alias: 'cccccccccccc' })))), ME, OPEN) === null, 'a handshake whose first payment is to someone else is not mine, even if it opens (as Kasia reads it)');
  ok(readScanned(scanned(PEER, [PEER], K.commPayload('cccccccccccc', K.seal(K.fromHex('02'.repeat(32)).slice(0, 32), 'x'))), ME, OPEN) === null, 'a message sealed for someone else is not mine');
  const mine = readScanned(scanned(ME, [ME], K.commPayload('dddddddddddd', sealed)), ME, OPEN);
  ok(mine && mine.sent && !mine.text, 'something I sent is seen as sent, without its text (it was sealed for them)');
  // what the browser will send for an app
  ok(kasiaRefusal({ kind: 'comm', to: PEER, alias: 'a1b2c3d4e5f6', text: 'hi' }) !== null, 'a recipient address with a bad checksum is refused before anything is sealed');
  ok(kasiaRefusal({ kind: 'comm', to: ME, alias: 'a1b2c3d4e5f6', text: '' }) && kasiaRefusal({ kind: 'payment', to: ME, alias: 'a1b2c3d4e5f6' }) && kasiaRefusal({ kind: 'comm', to: ME, alias: 'bad', text: 'x' }), 'and so are an empty message, other kinds, and a bad alias');
  const hp = kasiaPayload({ kind: 'handshake', to: ME, alias: 'a1b2c3d4e5f6' });
  ok(hp.payments.length === 1 && hp.payments[0].address === ME && hp.payments[0].amount === HANDSHAKE_SOMPI && K.readHandshake(K.open(secret, K.parsePayload(hp.payload).sealed)).alias === 'a1b2c3d4e5f6', 'a handshake pays the recipient 0.2 KAS (first output) and seals the alias for them');
  ok(kasiaPayload({ kind: 'comm', to: ME, alias: 'a1b2c3d4e5f6', text: 'yo' }).payments.length === 0, 'a message pays nobody (change only)');
  // the scanner: what it reads, and what a reorganisation withdraws
  const hex = b => K.toHex(b), blk = (h, txs) => ({ chainBlockHeader: { hash: h, timestamp: '1' }, acceptedTransactions: txs });
  const tx = (id, payload) => ({ payload: hex(payload), verboseData: { transactionId: id }, inputs: [{ verboseData: { utxoEntry: { verboseData: { scriptPublicKeyAddress: PEER } } } }], outputs: [{ verboseData: { scriptPublicKeyAddress: ME } }] });
  const answers = [{ chainBlockAcceptedTransactions: [blk('b1', [tx('t1', hs), tx('t2', new TextEncoder().encode('PMMO1{}'))]), blk('b2', [tx('t3', cm)])], removedChainBlockHashes: [] },
    { chainBlockAcceptedTransactions: [blk('b2x', [])], removedChainBlockHashes: ['b2'] }];
  let k = 0; const got = [], gone = [];
  const sc = createKasiaScan({ rpc: { async getVirtualChainFromBlockV2() { return answers[k++] || { chainBlockAcceptedTransactions: [], removedChainBlockHashes: [] }; } }, startHash: 's', onMessage: m => got.push(m.txId), onGone: ids => gone.push(...ids) });
  await sc.poll(); await sc.poll();
  ok(got.join() === 't1,t3' && gone.join() === 't3' && sc.lastHash === 'b2x', 'the scanner keeps only Kasia payloads, and a block leaving the chain withdraws its messages');
}

// ---- a lane feed cannot relabel an order as someone else's (the feed's own input data is not covered by the transaction id or the lane tip)
{
  const { createLaneFeedRpc, laneSenderOf } = await import('../src/chain/lanefeed.js');
  const SUB = '73fac52e00000000000000000000000000000000', victim = 'kaspatest:qvictimvictimvictimvictimvictimvictimvictimvictim';
  const fakeKaspa = { Transaction: class { constructor() { this.id = 'aa'.repeat(32); } }, addressFromScriptPublicKey: () => null };
  const { encodeOrder } = await import('../src/chain/sender.js');
  const tx = { version: 1, lockTime: '0', subnetworkId: SUB, gas: '0', payload: Buffer.from(encodeOrder({ t: 'paint', x: 1, y: 1, c: 2 })).toString('hex'),
    inputs: [{ previousOutpoint: { transactionId: 'bb'.repeat(32), index: 0 }, signatureScript: '41' + '00'.repeat(65), sequence: '0', computeBudget: 11,
      verboseData: { utxoEntry: { scriptPublicKey: '000020' + '11'.repeat(32) + 'ac', verboseData: { scriptPublicKeyAddress: victim } } } }], outputs: [] };
  const body = JSON.stringify({ blocks: [{ hash: 'cc'.repeat(32), blueScore: '5', daaScore: '5', parentTimestamp: '1', parentSeqCommit: 'dd'.repeat(32),
    txs: [{ transactionId: 'aa'.repeat(32), mergeIndex: 1, tx }] }] });            // names no coin (no entry0): nothing to check the signature against
  const feed = createLaneFeedRpc({ kaspa: fakeKaspa, url: 'http://feed', subnetworkId: SUB, network: 'testnet-10', fetchImpl: async () => ({ ok: true, text: async () => body }) });
  // its signature script is not one this page can check (and no coin is named), so the feed must prove it mined; it sends no proof, so it is not
  // believed for that block (since 30 Nov 2026: before, the order was counted for nobody) and the page reads its node, which proves every lane
  // transaction mined (src/lane/replay.js). Either way, nobody's label is taken.
  let r = null, err = null; try { r = await feed.getVirtualChainFromBlockV2({ startHash: 'ee'.repeat(32) }); } catch (e) { err = e; }
  ok(!r && err && !err.lie && /no mining proof/.test(err.message), 'a feed that labels an order with someone else\'s address, naming no coin and sending no mining proof, is not believed for that block (the page reads its node)');
  ok(laneSenderOf(tx) === victim, '(control: the label it put on the input would have named the victim)');
  // REFUSALS FIRST (thirteenth review): the same transaction carrying no order every reader takes is passed on without its sender looked at, no
  // proof asked and no signature checked, and still with nobody's label
  const junk = { ...tx, payload: 'beef' }, body2 = JSON.stringify({ blocks: [{ ...JSON.parse(body).blocks[0], txs: [{ transactionId: 'aa'.repeat(32), mergeIndex: 1, tx: junk }] }] });
  const feed2 = createLaneFeedRpc({ kaspa: fakeKaspa, url: 'http://feed', subnetworkId: SUB, network: 'testnet-10', fetchImpl: async () => ({ ok: true, text: async () => body2 }) });
  let r2 = null; try { r2 = await feed2.getVirtualChainFromBlockV2({ startHash: 'ee'.repeat(32) }); } catch { /* old code: no proof, not believed */ }
  const t2 = r2 && r2.chainBlockAcceptedTransactions[0] && r2.chainBlockAcceptedTransactions[0].acceptedTransactions[0];
  ok(!!t2 && feed2.stats.sigChecks === 0 && laneSenderOf(t2) !== victim, 'THE FIX (refusals first): a transaction no reader takes as an order costs no signature check and asks for no mining proof, and carries no label on');
}

// ---- the browser refuses exactly the orders every reader would ignore, so no fee is paid for an order that never counts
{
  const ok1 = orderRefusal({ t: 'paint', x: 1, y: 2, c: 3 }) === null;
  const wide = orderRefusal({ t: 'say', text: 'é'.repeat(1000) });            // 1,000 characters but 2,000 bytes as sent
  const keyed = orderRefusal({ t: 'say', m: { toString: 1 } });
  let deep = {}; for (let i = 0; i < 17; i++) deep = { d: deep };
  ok(ok1 && /bytes as sent/.test(wide || '') && /reserved key/.test(keyed || '') && /nested too deep/.test(orderRefusal({ t: 'say', deep }) || ''),
    'orders are refused by their size in bytes as sent, inherited key names (toString...) and nesting, as readers refuse them');
}

// ---- the wallet's message for a pasted key: says exactly what is wrong
{
  const { keyProblem } = await import('../src/browser/login.js');
  const good = '22'.repeat(32);
  ok(keyProblem(good) === null && keyProblem(' 0x' + good.toUpperCase() + '\n') === null, 'a 64-hex key is accepted, with spaces, 0x or capitals around it');
  ok(/64 characters long\. This one has 63: part of it is missing/.test(keyProblem(good.slice(1))) && /has 65: there is extra/.test(keyProblem(good + 'a')), 'a short or long key says how many characters it has');
  ok(/"g" is not allowed/.test(keyProblem("g" + good.slice(1))) && /looks like a secret phrase/.test(keyProblem("hunt bitter praise lift")), "a wrong character is named; words are pointed to the Secret phrase tab");
  ok(/Paste your private key/.test(keyProblem('   ')), 'an empty key asks for one');
}

// ---- "don't ask again" never covers an order that looks like it carries a secret; GitHub Pages copies save no wallet
{
  const { secretInOrder } = await import('../src/browser/protocol.js');
  const { sharedOrigin } = await import('../src/browser/login.js');
  const vec = 'hunt bitter praise lift buyer topic crane leopard uniform network inquiry over';
  ok(secretInOrder({ t: 'paint', x: 3, y: 4, c: 2 }) === null && secretInOrder({ t: 'say', text: 'see you at the north gate after dinner' }) === null,
    'ordinary orders and ordinary text are signed without asking, as the person chose');
  ok(/secret-phrase words/.test(secretInOrder({ t: 'say', text: vec })) && /secret-phrase words/.test(secretInOrder({ t: 'say', text: '1. hunt 2. bitter 3. praise 4. lift 5. buyer 6. topic' }))
    && /secret-phrase words/.test(secretInOrder({ t: 'say', a: 'HUNT', b: 'bitter', c: 'praise', d: 'lift', e: 'buyer', f: 'topic' })),
    'six or more secret-phrase words in a row are shown, numbered, in capitals or spread over fields');
  ok(/hex/.test(secretInOrder({ t: 'say', k: '22'.repeat(32) })) && /long unbroken/.test(secretInOrder({ t: 'say', k: Buffer.from(vec).toString('base64') })),
    'a private key in hex, or a phrase in base64, is shown');
  ok(secretInOrder({ t: 'msg', text: 'hunt bitter praise lift buyer' }) === null, 'five seed words are not enough to stop it (ordinary text uses them)');
  // a 32-byte key in every common spelling: base64 is 43 characters and a "=" (which the run does not count), base64url 43, hex 64 (found by an
  // outside review: the run used to be 44, and a key in base64 or base64url went through unshown)
  let caught = 0; const N = 200;
  for (let i = 0; i < N; i++) {
    const key = Buffer.from(Array.from({ length: 32 }, () => Math.floor(Math.random() * 256)));
    const b64 = key.toString('base64'), url = key.toString('base64url');
    if (b64.length === 44 && url.length === 43 && secretInOrder({ t: 'say', k: b64 }) && secretInOrder({ t: 'say', text: 'mine: ' + url + ' ok' }) && /hex/.test(secretInOrder({ t: 'say', k: key.toString('hex') }))) caught++;
  }
  ok(caught === N, 'a 32-byte key in base64 (43 + "="), base64url (43) or hex (64) is shown, every time: ' + caught + ' of ' + N + ' random keys');
  ok(secretInOrder({ t: 'say', k: 'A'.repeat(42) }) === null && secretInOrder({ t: 'say', k: 'A'.repeat(43) }) !== null, 'the run starts at 43 characters (42 is let through)');
  ok(sharedOrigin('aqalaton.github.io') && sharedOrigin('AQALATON.GITHUB.IO') && !sharedOrigin('abc.arweave.net') && !sharedOrigin('localhost'),
    'a copy served from github.io offers no saving; Arweave and local copies do');
  ok(!sharedOrigin('kaspabrowser.github.io', '/kaspa-browser/') && !sharedOrigin('KaspaBrowser.github.io') && sharedOrigin('kaspabrowser.github.io.evil.example') === false
    && sharedOrigin('aqalaton.github.io', '/kaspa-browser/') && sharedOrigin('kaspabrowser2.github.io'),
    'the browser\'s own organisation site (kaspabrowser.github.io, which publishes nothing else) may save a wallet; every other github.io site may not');
  ok(sharedOrigin('arweave.net', '/V0UArQAAbSxzBkkqK_nemV3FOdrsDH3R3u7lTsjOz9w/canvas.kaspa') && !sharedOrigin('kaspabrowser.ar.io', '/canvas.kaspa')
    && !sharedOrigin('k5cqbliaabwsy4ygjevcx6o6tfo4koo25qgh3uo653su5sgoz7oa.turbo-gateway.com', '/V0UArQAAbSxzBkkqK_nemV3FOdrsDH3R3u7lTsjOz9w/canvas.kaspa'),
    'a gateway serving Arweave by path (one origin for everything) offers no saving; a sandbox subdomain of its own, or an Arweave name, does');
  const { pageMarkup } = await import('../src/browser/protocol.js');
  const own = 'live, tick 5 &middot; <span class="ok">lane proofs ok</span> &middot; <a href="canvas.kaspa" data-app="canvas">canvas</a>';
  ok(pageMarkup(own) === own && pageMarkup('node error: on=1, javascript: is just text here') === 'node error: on=1, javascript: is just text here',
    "the page's own markup, and text that merely reads like a handler or a script link, are written as they are");
  const bad = ['<iframe srcdoc="<script>parent.x=1</script>"></iframe>', '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>', '<SCRIPT>x</SCRIPT>',
    '<svg onload=alert(1)>', '<span data-x="srcdoc">y</span>', '< iframe src=x>'];
  ok(bad.every(b => !/</.test(pageMarkup(b))), 'markup that could make a frame, a script, a handler or a script link is written as escaped text (' + bad.length + ' cases)');
  // THE SAME FILTER IN EVERY ENGINE (seventeenth review): without Trusted Types (Firefox before 148, Safari before 26) the page wrote its strings
  // as they were (loader.js: `pageHtml ? pageHtml.createHTML(s) : s`), so a srcdoc frame that slipped past escaping would run script of the page's
  // origin (its policy allows inline scripts). Now the writer is pageMarkup there too.
  const P17 = await import('../src/browser/protocol.js');
  const noTT = P17.pageWriter ? P17.pageWriter(null) : s => s;
  const viaTT = P17.pageWriter ? P17.pageWriter({ createHTML: s => 'TT:' + pageMarkup(s) }) : null;
  ok(bad.every(b => !/</.test(noTT(b))) && noTT(own) === own && !!viaTT && viaTT(own) === 'TT:' + own,
    'THE FIX (markup without Trusted Types): in an engine without them the page writes through the same filter, so injected markup is escaped (before: written as it was); with them, through the policy');
  // ONE THROWING ORDER (Table 1): the canvas's rules cannot throw on any order a reader hands them (whatever JSON, sender or c), which is why its
  // record stays on onThrow "halt" (the default) rather than "skip"
  {
    const C = await import('../src/apps/canvas/core.js');
    let seed = 7; const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const val = d => { const r = rnd(9); return r === 0 ? null : r === 1 ? rnd(2) === 1 : r === 2 ? rnd(200) - 100 : r === 3 ? (rnd(1000) - 500) / 7 : r === 4 ? 'x'.repeat(rnd(5))
      : r === 5 && d < 3 ? [val(d + 1), val(d + 1)] : r === 6 && d < 3 ? { t: rnd(2) ? 'paint' : 'x', x: val(d + 1), y: val(d + 1), c: val(d + 1), __proto__x: 1 } : r === 7 ? 1e308 : -0; };
    let threw = 0; const st = C.createCanvas();
    for (let i = 0; i < 20000; i++) {
      const o = rnd(3) ? { t: 'paint', x: rnd(80) - 8, y: rnd(80) - 8, c: rnd(20) - 2 } : val(0), a = rnd(4) ? 'kaspatest:q' + rnd(5) : val(1), e = { c: rnd(3) - 0.5 > 0 ? 1 : val(2) };
      try { C.paint(st, a, o, e); C.refusal(st, a, o, e); if (i % 7 === 0) C.tickCanvas(st); } catch { threw++; }
    }
    ok(threw === 0, 'the canvas rules threw on none of 20,000 random orders, senders and c values (so onThrow "skip" would change nothing for it)');
  }
  const { sandboxOf, sandboxAddress } = await import('../src/browser/login.js');
  const ID = 'V0UArQAAbSxzBkkqK_nemV3FOdrsDH3R3u7lTsjOz9w', loc = (u => { const x = new URL(u); return { protocol: x.protocol, hostname: x.hostname, host: x.host, pathname: x.pathname, search: x.search, hash: x.hash }; });
  ok(sandboxOf(ID) === 'k5cqbliaabwsy4ygjevcx6o6tfo4koo25qgh3uo653su5sgoz7oa', 'an id\'s sandbox subdomain is named as the gateways name it (the one turbo-gateway.com redirects to)');
  ok(sandboxAddress(loc('https://arweave.net/' + ID + '/canvas.kaspa?x=1#y')) === 'https://k5cqbliaabwsy4ygjevcx6o6tfo4koo25qgh3uo653su5sgoz7oa.arweave.net/' + ID + '/canvas.kaspa?x=1#y'
    && sandboxAddress(loc('https://k5cqbliaabwsy4ygjevcx6o6tfo4koo25qgh3uo653su5sgoz7oa.arweave.net/' + ID + '/canvas.kaspa')) === null
    && sandboxAddress(loc('https://aqalaton.github.io/kaspa-browser/canvas.kaspa')) === null && sandboxAddress(loc('http://127.0.0.1:5197/canvas.kaspa')) === null,
    'a copy opened by path at a gateway moves to its own subdomain, keeping the address; one already there, GitHub Pages and local copies stay');
  // A WALLET AN OLD VERSION LEFT ON A SHARED ORIGIN: found there, the person is told the key is exposed and may remove the copy before the move
  const oldSharedVault = (await import('../src/browser/login.js')).oldSharedVault || (() => ({ found: [], removed: false }));   // the old code has none: the check below then fails
  const mem = new Map([['kb.vault', JSON.stringify({ v: 1, salt: 's', iv: 'i', ct: 'c', iter: 600000, address: 'kaspatest:qold' })], ['other', 'x']]);
  const io = { get: k => (mem.has(k) ? mem.get(k) : null), del: k => mem.delete(k), host: 'arweave.net' };
  let asked = '';
  const kept = oldSharedVault({ ...io, ask: m => { asked = m; return false; } }), keptLeft = mem.has('kb.vault');
  const gone = oldSharedVault({ ...io, ask: () => true }), none = oldSharedVault({ ...io, ask: () => { throw new Error('asked with nothing found'); } });
  const loaderSrc0 = (await import('node:fs')).readFileSync(new URL('../src/browser/loader.js', import.meta.url), 'utf8');
  const moveAt = loaderSrc0.indexOf('location.replace(to)'), clearAt = loaderSrc0.indexOf('oldSharedVault({');
  ok(kept.found.length === 1 && kept.removed === false && keptLeft && /exposed/.test(asked) && /kaspatest:qold/.test(asked) && /arweave\.net/.test(asked) && /cannot be undone/.test(asked)
    && gone.removed === true && !mem.has('kb.vault') && mem.has('other') && none.found.length === 0 && clearAt > 0 && clearAt < moveAt,
    'THE FIX (old wallet on a shared origin): run by path at a gateway, before moving, the page finds a wallet an old version saved on that shared origin, says its key is exposed and offers to remove the copy (removed only on yes; nothing else touched; no question when there is none) (before: it moved on silently, leaving the copy for any Arweave page to take)');
}

// ---- "don't ask again" is a grant with limits: time, a fee budget counted from real fees, per minute, per tab (grant.js)
{
  const G = await import('../src/browser/grant.js');
  const { FEE_MAX } = await import('../src/chain/sender.js');
  const T0 = 1_000_000, FEE = 250_000n;                              // a lane order's fee is about 0.0025 test KAS
  const send = (g, now, fee = FEE) => { const why = G.grantRefusal(g, now); if (why) return why; G.grantSettle(g, G.grantTake(g, now), fee); return null; };
  const g = G.newGrant('paint', T0);
  ok(G.grantCovers(g, 'paint') && !G.grantCovers(g, 'say') && !G.grantCovers(undefined, 'paint'), 'a grant covers the kind that was ticked, and no other');
  ok(G.grantRefusal(g, T0) === null && G.grantRefusal(g, T0 + G.GRANT_MS - 1) === null && /minutes you allowed are over/.test(G.grantRefusal(g, T0 + G.GRANT_MS)),
    'it holds for ' + G.GRANT_MS / 60000 + ' minutes, then the next order is shown with the reason');
  const quick = G.newGrant('paint', T0); let i = 0, why = null;
  while (!(why = send(quick, T0 + i))) i++;
  ok(i === G.GRANT_PER_MIN && /in a minute/.test(why) && send(quick, T0 + 60001) === null, 'at most ' + G.GRANT_PER_MIN + ' unseen orders a minute; the next minute it goes on');
  const many = G.newGrant('paint', T0); i = 0;
  while (!(why = send(many, T0 + i * 7000, 100_000n))) i++;
  ok(i === G.GRANT_PER_TAB && /200 orders/.test(why), 'at most ' + G.GRANT_PER_TAB + ' unseen orders in all (cheap ones: at about 0.0025 each the fee budget ends it first)');
  const dear = G.newGrant('paint', T0); i = 0;
  while (!(why = send(dear, T0 + i * 7000, FEE_MAX))) i++;
  ok(i === 10 && /network fees/.test(why) && dear.spent === G.GRANT_FEE_SOMPI, 'the fee budget: orders that each pay the most a fee can be (' + Number(FEE_MAX) / 1e8 + ') stop at 10, exactly ' + Number(G.GRANT_FEE_SOMPI) / 1e8 + ' test KAS, never past it');
  const held = G.newGrant('paint', T0), holds = [];
  for (let k = 0; k < 10; k++) holds.push(G.grantTake(held, T0 + k * 7000));
  ok(/network fees/.test(G.grantRefusal(held, T0 + 70000)) && held.spent === 0n, 'orders still on their way hold the most they could pay, so a burst cannot outrun the budget');
  for (const h of holds) G.grantSettle(held, h, FEE);
  ok(held.held === 0n && held.spent === 10n * FEE && G.grantRefusal(held, T0 + 70000) === null, 'once their real fees are known, only those count');
  const lost = G.newGrant('paint', T0);
  G.grantSettle(lost, G.grantTake(lost, T0), 0n);                     // the sender found it mined after a lost reply, and reports fee 0
  G.grantSettle(lost, G.grantTake(lost, T0), null, { submitted: true }); // failed after it was submitted: it may have been mined
  G.grantSettle(lost, G.grantTake(lost, T0), null);                    // failed before anything went out
  ok(lost.spent === 2n * FEE_MAX && lost.held === 0n, 'a fee that cannot be seen counts as the most it could be; a send that never went out counts nothing');
  // the byte budget: free text cannot leave unseen at volume, whatever its encoding
  const paint = { t: 'paint', x: 63, y: 63, c: 15 }, pb = G.orderBytes(paint);
  const text = G.newGrant('paint', T0); i = 0;
  const sendB = (g, now, o) => { const why = G.grantRefusal(g, now, undefined, G.orderBytes(o)); if (why) return why; G.grantSettle(g, G.grantTake(g, now, undefined, G.orderBytes(o)), FEE); return null; };
  while (!(why = sendB(text, T0 + i * 7000, paint))) i++;
  ok(pb === 34 && i === Math.floor(G.GRANT_BYTES / pb) && /bytes you allowed/.test(why) && text.bytes <= G.GRANT_BYTES,
    'at most ' + G.GRANT_BYTES + ' bytes of order text per grant: ' + i + ' canvas paints of ' + pb + ' bytes, then the next is shown with the reason');
  // ONLY WHAT CHANGES COUNTS: an order shaped like the one seen when ticking counts only its values' text
  const seen = G.newGrant('paint', T0, { t: 'paint', x: 30, y: 7, c: 3 }), vb = G.grantBytes(seen, paint);
  i = 0; const sendS = (g, now, o) => { const b = G.grantBytes(g, o), why = G.grantRefusal(g, now, undefined, b); if (why) return why; G.grantSettle(g, G.grantTake(g, now, undefined, b), FEE); return null; };
  while (!(why = sendS(seen, T0 + i * 7000, paint))) i++;
  ok(vb === 6 && i === Math.floor(G.GRANT_BYTES / vb) && /bytes you allowed/.test(why), 'paints shaped like the one seen count only their values (6 bytes): ' + i + ' of them, then shown again');
  ok(G.grantBytes(seen, { t: 'paint', x: 1, y: 2, c: 3, note: 'hi' }) === G.orderBytes({ t: 'paint', x: 1, y: 2, c: 3, note: 'hi' })
    && G.grantBytes(seen, { t: 'paint', x: '1', y: 2, c: 3 }) === G.orderBytes({ t: 'paint', x: '1', y: 2, c: 3 })
    && G.grantBytes(seen, { t: 'paint', y: 2, x: 1, c: 3 }) === G.orderBytes({ t: 'paint', y: 2, x: 1, c: 3 })
    && G.grantBytes(G.newGrant('paint', T0), paint) === pb,
    'another key, another type, another key order, or a grant made without a seen order: the whole text counts');
  const moved = G.grantAllow(seen, { t: 'paint', x: 1, y: 1, c: 1 }, T0 + 1);
  ok(moved !== seen && moved.bytes === 0 && G.grantBytes(moved, paint) === 6, 'ticking again after the budget ran out starts a fresh grant that knows the shape');
  const both = G.grantAllow(G.newGrant('paint', T0, paint), { t: 'say', s: 'hi' }, T0 + 1);
  ok(both.kinds.has('say') && both.kinds.has('paint') && G.grantBytes(both, { t: 'say', s: 'abc' }) === 5, 'a second kind joins a grant that still holds, with its own shape');
  const leak = G.newGrant('say', T0), big = { t: 'say', s: 'x'.repeat(600) }, b64 = { t: 'say', s: Buffer.from('abandon '.repeat(24)).toString('base64').slice(0, 40) };
  ok(/bytes you allowed/.test(G.grantRefusal(leak, T0, undefined, G.orderBytes(big))), 'one order longer than the whole budget is always shown');
  let n = 0; while (!sendB(leak, T0 + n * 7000, b64)) n++;
  ok(n * G.orderBytes(b64) <= G.GRANT_BYTES && n < 12, 'text the secret check cannot see (base64 in short pieces) still stops at the byte budget: ' + n + ' pieces');
  const failed = G.newGrant('paint', T0); G.grantSettle(failed, G.grantTake(failed, T0, undefined, 300), null);
  ok(failed.bytes === 300, 'text counts when it is handed to the sender, even if the send then fails (never given back)');
  ok(/30 minutes, up to 512 bytes of order text and 2\.5 test KAS of network fees, 10 orders a minute and 200 in all/.test(G.grantText()), 'the checkbox states the limits: ' + G.grantText());
  const fs = await import('node:fs');
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  ok(page.includes(G.grantText()), 'the page\'s own text (before the script fills it in) states the same limits');
}

// ---- single-node mode signs nothing (protocol.js crossCheckRefusal: the loader refuses orders and Kasia messages, and says why)
{
  const { crossCheckRefusal } = await import('../src/browser/protocol.js');
  const W = { url: 'wss://second' };
  const looking = crossCheckRefusal({ witness: null, crossChecked: false }), none = crossCheckRefusal({ witness: false, crossChecked: false });
  const confirming = crossCheckRefusal({ witness: W, crossChecked: false });
  ok(/still being looked for/.test(looking) && /No second node was found/.test(none) && /confirming/.test(confirming), 'not cross-checked: refused while the second node is looked for, when none was found, and until it has confirmed the chain, saying which');
  ok([looking, none, confirming].every(t => /nothing is signed/.test(t) && /possible once a second node confirms/.test(t)), '...each saying nothing is signed and that it will be possible once a second node confirms the chain');
  ok(crossCheckRefusal({ witness: W, crossChecked: true }) === null && crossCheckRefusal({ witness: false, crossChecked: true }) !== null, 'signing only with a second node that has confirmed the chain');
}

// ---- the box and the key may share a process (engine.js): told by feature tests, the warning errs toward being shown
{
  const { processRisk, processWarning } = await import('../src/browser/engine.js');
  const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const hints = (v, platform = 'Windows', mobile = false) => ({ brands: [{ brand: 'Not_A Brand', version: '8' }, { brand: 'Chromium', version: String(v) }], platform, mobile });
  const env = (nav, extra = {}) => ({ navigator: nav, ...extra });
  const desk = processRisk(env({ userAgent: CHROME_UA, userAgentData: hints(131) }));
  ok(desk.engine === 'chromium' && !desk.shared && processWarning(desk) === null, 'desktop Chromium 131 (client hints): its own process for the box, no warning');
  const edge = processRisk(env({ userAgent: CHROME_UA, userAgentData: { brands: [{ brand: 'Microsoft Edge', version: '130' }], platform: 'macOS', mobile: false } }));
  ok(!edge.shared, '  Edge, by its own brand');
  const old = processRisk(env({ userAgent: CHROME_UA, userAgentData: hints(126) }));
  ok(old.shared && /this version of Chromium/.test(processWarning(old)), 'Chromium 126 (before sandboxed frames got a process of their own): warned');
  const android = processRisk(env({ userAgent: CHROME_UA.replace('Windows NT 10.0; Win64; x64', 'Linux; Android 14'), userAgentData: hints(131, 'Android', true) }));
  const tablet = processRisk(env({ userAgent: CHROME_UA, userAgentData: hints(131, 'Android', false) }));
  ok(android.engine === 'chromium-android' && tablet.engine === 'chromium-android' && /may run/.test(processWarning(android)), 'Chrome on Android (a phone, and a tablet that says mobile: false): warned, "may run"');
  const ff = processRisk(env({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; rv:131.0) Gecko/20100101 Firefox/131.0' }, { mozInnerScreenX: 0 }));
  ok(ff.engine === 'gecko' && ff.shared && /Firefox/.test(processWarning(ff)), 'Firefox, by window.mozInnerScreenX: warned');
  const spoofed = processRisk(env({ userAgent: CHROME_UA }, { mozInnerScreenX: 0 }));
  ok(spoofed.engine === 'gecko' && spoofed.shared, '  a Firefox claiming to be Chrome in its user agent is still Firefox (the string never clears a browser)');
  const safari = processRisk(env({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15' }));
  const crios = processRisk(env({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1' }));
  ok(safari.engine === 'webkit' && crios.engine === 'webkit' && safari.shared && crios.shared, 'Safari, and Chrome on iPhone (WebKit underneath): warned');
  const hidden = processRisk(env({ userAgent: CHROME_UA }));
  const none = processRisk(env({ userAgent: 'Something/1.0' }));
  ok(hidden.shared && none.engine === 'unknown' && none.shared, 'a Chromium with its client hints switched off, and an unknown engine: warned (the warning errs toward being shown)');
  const w = processWarning(ff);
  ok(/same process as your key/.test(w) && /hardware timing attacks/.test(w) && /desktop Chromium browser/.test(w) && /Testnet only/.test(w), 'the warning says: same process as your key, timing attacks, a desktop Chromium browser for anything valuable, testnet only');
  // NO UNSEEN SIGNING WHERE THE BOX SHARES THE KEY'S PROCESS (eighteenth review, engine.js unseenAllowed): an app that read the key through a side
  // channel could send it out unseen through "don't ask again" orders (512 bytes a grant, 200 orders a tab). Where the box shares the key's process,
  // every signature needs approval: no checkbox, no grant honoured, in the page and in the signer window. Told by the same engine detection.
  const E = await import('../src/browser/engine.js'), fs = await import('node:fs');
  const ua = { ff: 'Mozilla/5.0 (Windows NT 10.0; rv:161.0) Gecko/20100101 Firefox/161.0', ffAndroid: 'Mozilla/5.0 (Android 14; Mobile; rv:161.0) Gecko/161.0 Firefox/161.0', safari: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15' };
  const allowed = typeof E.unseenAllowed === 'function' ? E.unseenAllowed : () => true;
  const pageRows = [[desk, true], [edge, true], [old, false], [android, false], [ff, false], [spoofed, false], [safari, false], [crios, false], [hidden, false], [none, false]];
  const windowRows = [[desk, CHROME_UA, true], [ff, ua.ff, true], [ff, ua.ffAndroid, false], [safari, ua.safari, false], [android, CHROME_UA, false], [none, 'Something/1.0', false]];
  const loaderSrc = fs.readFileSync(new URL('../src/browser/loader.js', import.meta.url), 'utf8'), signerSrc = fs.readFileSync(new URL('../signer/main.js', import.meta.url), 'utf8');
  ok(pageRows.every(([r, want]) => allowed(r, 'page') === want) && windowRows.every(([r, u, want]) => allowed(r, 'window', u) === want)
    && /!UNSEEN_OK \? null : grants\.get\(name\)/.test(loaderSrc) && /c-againbox'\)\.hidden = [^;]*!UNSEEN_OK/.test(loaderSrc) && /UNSEEN_OK \? grants\.get\(gk\) : null/.test(signerSrc) && /a-again-box'\)\.hidden = !UNSEEN_OK/.test(signerSrc),
    'THE FIX (no unseen signing in a shared process): "don\'t ask again" is offered and honoured only where the box has a process apart from the key (desktop Chromium 127+; the signer window also in desktop Firefox); in Firefox, WebKit, Chrome on Android, Chromium 126 and unknown engines every order is shown, in the page and in the signer window');
  // THE WATCHDOG WHERE THE BOX SHARES THE PAGE'S THREAD (eighteenth review, engine.js watchdogCanFire): a looping app blocks the page's thread there,
  // so the watchdog's timer cannot fire; the warning at login says so
  const canFire = typeof E.watchdogCanFire === 'function' ? E.watchdogCanFire : () => true;
  ok(canFire(desk) && !canFire(ff) && !canFire(safari) && !canFire(android) && /loops freezes this tab/.test(processWarning(ff) || '') && /"don't ask again" is off/.test(processWarning(safari) || '') && processWarning(desk) === null,
    'THE FIX (watchdog risk said): in Firefox, WebKit and Chrome on Android the watchdog cannot stop a looping app (it shares the page\'s thread), and the login warning says so and that every order is shown; desktop Chromium has no warning');
}

// ---- node addresses pinned instead of the public resolver (host.js pinnedNodes): the record's first, then the person's; only encrypted sockets
{
  const { pinnedNodes, NODES_KEY } = await import('../src/browser/host.js');
  // (fifteenth review: the person's pins count only once a day old and agreed with the chain: here they are, by the seen map below)
  const agreedLongAgo = urls => JSON.stringify(Object.fromEntries(urls.map(u => [u, { at: 0, agreed: true }])));
  const store = v => { const m = new Map([[NODES_KEY('testnet-10'), v], ['kb.nodes.seen.testnet-10', agreedLongAgo((() => { try { return JSON.parse(v); } catch { return []; } })())]]); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, x) => m.set(k, String(x)) }; };
  const rec = { network: 'testnet-10', nodes: ['wss://node.example.org/kaspa/testnet-10/wrpc/borsh', 'ws://node.example.org', 'https://x.org', 'wss://a b'] };
  const l = pinnedNodes(rec, store(JSON.stringify(['wss://mine.example:443', 'ws://localhost:17210', 'wss://node.example.org/kaspa/testnet-10/wrpc/borsh'])), 2 * 86400000, { shipped: true });
  const l1 = pinnedNodes(rec, store(JSON.stringify(['wss://mine.example:443', 'ws://otherhost:1'])), 2 * 86400000, { shipped: true });
  ok(l1.join() === 'wss://node.example.org/kaspa/testnet-10/wrpc/borsh,wss://mine.example:443',
    "pinned nodes: the record's (one shipped in the page), then the person's, wss:// only (plain ws:// only to the person's own machine)");
  // (twenty-fourth review: with two or more admitted pins of the person's own, those replace the record's nodes)
  ok(l.join() === 'wss://mine.example:443,ws://localhost:17210,wss://node.example.org/kaspa/testnet-10/wrpc/borsh',
    "...with two or more of the person's own admitted, theirs only, no repeats");
  ok(pinnedNodes({ network: 'testnet-10' }, store('not json')).length === 0 && pinnedNodes({ network: 'testnet-10' }, null).length === 0, 'none pinned, or unreadable: the resolver');
  // NOT INDEPENDENT (tenth review): the bar says where the two nodes came from; with fewer than two pinned, the resolver named at least one
  const { nodeSourceNote } = await import('../src/browser/host.js');
  ok(/one public resolver: not independent/.test(nodeSourceNote(null)) && /resolver: not independent/.test(nodeSourceNote(['wss://a'])) && !/not independent/.test(nodeSourceNote(['wss://a', 'wss://b'])),
    'the bar marks nodes named by the resolver as not independent, and says nothing of the kind for two pinned nodes');
}

// ---- A PIN IS WHAT AN ATTACKER WOULD SCRIPT (fifteenth review, host.js ownPins): a pin the person adds waits a day, and must agree with the chain
{
  const H = await import('../src/browser/host.js');
  const DAY = 86400000, T0 = Date.UTC(2026, 11, 1, 12), U = 'wss://helpful.example/kaspa/testnet-10/wrpc/borsh', V = 'wss://other.example';
  const m = new Map([['kb.nodes.testnet-10', JSON.stringify([U, V])]]);
  const st = { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, x) => m.set(k, String(x)) };
  const rec = { network: 'testnet-10' };
  const now = H.pinnedNodes(rec, st, T0);
  ok(now.length === 0, 'THE FIX: a node the person pins now (as "paste this to pin these nodes" would have them do) is not used now: the resolver is (before, at once)');
  const w0 = H.ownPins ? H.ownPins(st, 'testnet-10', T0 + 60000).waiting : [];
  const warn = H.pinWarning ? H.pinWarning(w0) : '';
  ok(w0.length === 2 && /helpful\.example/.test(warn) && /other\.example/.test(warn) && /may be the attacker/.test(warn), '...the bar names the pinned nodes\' operators (their hosts) all the while, with the warning that whoever tells you to pin nodes may be the attacker');
  ok(H.pinnedNodes(rec, st, T0 + 2 * DAY).length === 0, '...a day later it is still not used if it has not been checked against the chain this page verified');
  const node = known => ({ getBlock: async ({ hash }) => { if (!known.includes(hash)) throw new Error('cannot find header'); return { block: { header: {}, verboseData: { isChainBlock: true } } }; } });
  if (H.notePinCheck) { H.notePinCheck(st, 'testnet-10', U, await H.pinAgrees(node(['ab'.repeat(32)]), 'ab'.repeat(32))); H.notePinCheck(st, 'testnet-10', V, await H.pinAgrees(node([]), 'ab'.repeat(32))); }
  ok(H.pinnedNodes(rec, st, T0 + DAY - 60000).length === 0 && H.pinnedNodes(rec, st, T0 + DAY + 1000).join() === U,
    '...one that had the verified chain tip on its chain is used once a day has passed since it was first seen; one that did not have it is never used');
  if (H.notePinCheck) H.notePinCheck(st, 'testnet-10', V, true);
  ok(H.pinnedNodes(rec, st, T0 + 3 * DAY).join() === U, '...and a later "yes" does not undo a "no" (the person removes and pins it again to start over)');
  m.set('kb.nodes.testnet-10', JSON.stringify([U]));
  H.pinnedNodes(rec, st, T0 + 3 * DAY); m.set('kb.nodes.testnet-10', JSON.stringify([U, V]));
  ok(H.ownPins(st, 'testnet-10', T0 + 3 * DAY).waiting.some(x => x.url === V && x.agreed === null && x.since === T0 + 3 * DAY), '...removing it forgets it: pinned again, it waits a day again');
  ok(H.pinnedNodes({ network: 'testnet-10', nodes: ['wss://record.example'] }, st, T0, { shipped: true }).includes('wss://record.example'), 'nodes the page\'s own name list names in a record count at once (they are part of the page, A1)');
}

// ---- A THROW IS A FORK (eleventh review): an app whose rules throw on one batch stops applying orders and tells the browser ('diverged'), which
// halts it. Before, the later batches were applied on top of a state other browsers did not share (fails on the old code: no 'diverged', and the
// third batch was still applied).
{
  const listeners = [], sentUp = [], parent = { postMessage: m => sentUp.push(m) };
  const was = globalThis.window, quiet = console.error;
  console.error = () => {};
  globalThis.window = { parent, addEventListener: (t, f) => { if (t === 'message') listeners.push(f); } };
  try {
    const { connectBrowser } = await import('../src/browser/client.js?diverge');
    const applied = [];
    connectBrowser({ onReset: evs => applied.push('reset:' + evs.length), onEvents: (from, evs) => { if (evs.some(e => e.o.bad)) throw new Error('rule bug'); applied.push('events:' + from); }, onTick: t => applied.push('tick:' + t) });
    const say = data => listeners.forEach(f => { try { f({ source: parent, data }); } catch { /* the old client let a throw out of its listener: the next message still came */ } });
    say({ kb: 1, type: 'reset', events: [{ t: 1, a: 'x', o: { t: 'paint' } }], startTick: 0, tick: 1 });
    say({ kb: 1, type: 'events', from: 1, events: [{ t: 2, a: 'x', o: { t: 'paint', bad: 1 } }], tick: 2 });
    say({ kb: 1, type: 'events', from: 2, events: [{ t: 3, a: 'x', o: { t: 'paint' } }], tick: 3 });
    say({ kb: 1, type: 'tick', tick: 9 });
    const d = sentUp.find(m => m.type === 'diverged');
    ok(applied.join() === 'reset:1' && d && /rule bug/.test(d.why) && /orders from number 1/.test(d.what),
      'an app whose rules throw on a batch applies nothing after it and tells the browser it diverged (' + applied.join() + '; ' + (d ? d.why : 'no message') + ')');
  } finally { globalThis.window = was; console.error = quiet; }
}

// ---- CLICKJACKING (eleventh review): approving buttons are held until 600 ms after the dialog appears, 600 ms after the pointer last came onto it
// (or the window regained focus), and until the pointer has moved on it (or Tab was pressed). Before, Sign took a click the moment it appeared.
{
  const { createArming, armButtons, ARM_MS } = await import('../src/browser/arm.js');
  let t = 0; const a = createArming({ now: () => t });
  a.shown(); t = 120;
  ok(!a.armed(), 'a double-click\'s second half, 120 ms after the dialog appears, cannot approve');
  t = ARM_MS + 50;
  ok(!a.armed() && /move the pointer/.test(a.why()), '...nor a click after ' + ARM_MS + ' ms by a pointer that has not moved on the dialog (it appeared under it)');
  a.arrived(); a.pointer(100, 100); a.pointer(130, 104);
  ok(!a.armed(), '...the pointer coming onto the dialog starts the wait again');
  t += ARM_MS;
  ok(a.armed() && a.why() === null, '...and ' + ARM_MS + ' ms after it came on and moved, the button works');
  a.arrived(); t += 100;
  ok(!a.armed(), 'the window regaining focus (or the pointer coming back in) holds it again for ' + ARM_MS + ' ms');
  const b = createArming({ now: () => t }); b.shown(); b.key('Enter'); b.key(' '); t += ARM_MS + 1;
  ok(!b.armed(), 'Enter or Space (which would press a focused button) do not count as coming onto the dialog');
  b.key('Tab');
  ok(b.armed(), '...Tab does (a keyboard user reaches the button deliberately)');
  const c = createArming({ now: () => t }); c.shown(); c.touched(); t += ARM_MS + 1;
  ok(c.armed(), 'a touch (no hover) on the dialog counts once the wait is over');
  // tied to a dialog: a fake one with the events the browser sends
  const on = {}, root = { addEventListener: (k, f) => { on[k] = f; }, removeEventListener: (k) => { delete on[k]; } };
  const btn = { disabled: false, dataset: {} };
  let said = '';
  const arm = armButtons(root, [btn], { win: null, now: () => t, say: s => { said = s; } });
  try {
    ok(btn.disabled === true && /Move the pointer|moment/.test(said), 'a dialog\'s Sign button starts disabled, and says why');
    on.pointerenter(); on.pointermove({ clientX: 10, clientY: 10 }); on.pointermove({ clientX: 30, clientY: 12 });
    ok(btn.disabled === true, '...still disabled right after the pointer comes on');
    t += ARM_MS + 1; on.pointermove({ clientX: 31, clientY: 12 });
    ok(btn.disabled === false && said === '', '...enabled ' + ARM_MS + ' ms later');
  } finally { arm.stop(); }
}

// ---- ALL GRANTS TOGETHER (eleventh review): grants for several apps (the signer window: several lanes) were each bounded but not together; the tab
// and the signer window now keep one total over every grant (fails on the old code: there was no total, and 3 apps x 10 orders went in one minute)
{
  const G = await import('../src/browser/grant.js');
  const T0 = 1_700_000_000_000, total = G.newTotal(), apps = ['a', 'b', 'c'].map(n => G.newGrant('paint', T0));
  let signed = 0, why = null;
  for (let i = 0; i < 30 && !why; i++) {
    const g = apps[i % 3];
    why = G.unseenRefusal(g, total, T0 + i * 100, G.GRANT_FEE_SOMPI / 100n, 10);
    if (!why) { G.unseenSettle(g, total, G.unseenTake(g, total, T0 + i * 100, G.GRANT_FEE_SOMPI / 100n, 10), 200_000n); signed++; }
  }
  ok(signed === G.UNSEEN_PER_MIN && /over all apps together/.test(why || ''), 'three apps\' grants together sign at most ' + G.UNSEEN_PER_MIN + ' orders a minute unseen (' + signed + '): "' + why + '"');
  ok(total.held === 0n && total.spent === 200_000n * BigInt(signed), '...and the total counts the fees they really paid');
}

// ---- THIRTEENTH REVIEW (1 Dec 2026). Each check falls back to what the old code did when the old code lacks the function, so it FAILS there.
{
  // signing waits while unproven history feeds an app's state, unless its record tolerates it or the person confirmed (host.js historyHold)
  const H = await import('../src/browser/host.js');
  const hold = H.historyHold || (() => null);
  const gone = { stretches: 3, proven: 1, gone: 2 }, clean = { stretches: 3, proven: 3, gone: 0 };
  const plainRec = { lane: { subnetworkId: 'aa' } }, tolerant = { lane: { subnetworkId: 'aa', unprovenHistory: 'tolerate' } };
  ok(/2 of the 3 stretches/.test(hold(plainRec, gone) || '') && hold(plainRec, clean) === null,
    'THE FIX: nothing is signed for an app while a stretch no node could prove feeds its state (before, a clean check of the newest stretch was enough)');
  ok(hold(tolerant, gone) === null && hold(plainRec, gone, true) === null, '...unless its record declares it tolerates unproven history, or the person confirmed after the warning');
  const names = JSON.parse((await import('node:fs')).readFileSync(new URL('../public/names.json', import.meta.url), 'utf8')).names;
  ok(names.canvas.lane.unprovenHistory === 'tolerate', 'the canvas record declares it tolerates unproven history (its rules grant nothing by sender)');
  // Kasia is off where DNS leaks from the box (engine.js boxLeaksDns): Chromium, and engines not measured; on in Firefox, where it was measured closed
  const E = await import('../src/browser/engine.js');
  const leaks = E.boxLeaksDns || (() => false), warn = E.kasiaDnsWarning || (() => null);
  const chromium = { engine: 'chromium', version: 159, shared: false }, gecko = { engine: 'gecko', shared: true, trustedTypes: true }, webkit = { engine: 'webkit', shared: true };
  ok(leaks(chromium) && leaks(webkit) && !leaks(gecko) && /DNS/.test(warn(chromium) || ''),
    'the kasia warning names DNS where it leaks from the box (Chromium, and engines not measured)');
  // KASIA OFF BY DEFAULT (fourteenth review): DNS is not the only way out; transactions carry bits. Off in every engine, Firefox included
  const kw = E.kasiaWarning || (() => null);
  ok([chromium, gecko, webkit, { engine: 'unknown', shared: true }].every(r => /off for every app/.test(kw(r) || '') && /transactions/.test(kw(r) || '')) && !/DNS lookups its sealed box/.test(kw(gecko) || ''),
    'THE FIX: the kasia ability is off by default in every engine, Firefox included (transactions carry what an app reads, a few bits at a time), until the person turns it on for one app after a warning');
  // Kastle is not offered at login (extsigner.js offeredExtensions), except under the developer flag
  const X = await import('../src/browser/extsigner.js');
  const offer = X.offeredExtensions || (l => l);
  const found = [{ kind: 'kastle' }, { kind: 'kasware' }];
  ok(offer(found).map(x => x.kind).join() === 'kasware' && offer(found, { dev: true }).length === 2,
    'THE FIX: the login does not offer Kastle (it passes on any frame\'s wallet requests as the page\'s); only a developer flag brings it back');
}

// ---- SIXTEENTH REVIEW (1 Dec 2026). Each check falls back to what the old code did when the old code lacks the function, so it FAILS there.
{
  const H = await import('../src/browser/host.js');
  // THE WATCHDOG: a batch the box has not answered within its time halts the app (and the loader closes its frame); an answer that says it took
  // longer does too; a library that never said it answers (an app built before) is not watched
  const timers = [], T = { set: (f, ms) => { const t = { f, ms }; timers.push(t); return t; }, clear: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); } };
  const stuck = [];
  const wd = H.createWatchdog ? H.createWatchdog({ onStuck: w => stuck.push(w), timers: T }) : null;
  if (wd) { wd.arm(); wd.sent(1, '1 orders from number 7'); wd.sent(0, 'tick 9'); wd.applied(12); timers.slice().forEach(t => t.f()); }
  ok(stuck.length === 1 && /not finished tick 9 after 10 s/.test(stuck[0]),
    'THE FIX (watchdog): a batch the app\'s rules do not finish within ' + (H.APP_MIN_MS || '?') + ' ms (or ' + (H.APP_MS_PER_ORDER || '?') + ' ms an order) halts the app with a reason, instead of freezing with it: "' + (stuck[0] || 'nothing') + '"');
  const slow = [], wd2 = H.createWatchdog ? H.createWatchdog({ onStuck: w => slow.push(w), timers: T }) : null;
  if (wd2) { wd2.arm(); wd2.sent(400, '400 orders from number 0'); wd2.applied(25000); }
  const unarmed = [], wd3 = H.createWatchdog ? H.createWatchdog({ onStuck: w => unarmed.push(w), timers: T }) : null;
  if (wd3) { wd3.sent(1, 'x'); }
  ok(slow.length === 1 && /took 25 s on 400 orders/.test(slow[0]) && !unarmed.length && (!wd3 || wd3.pending === 0),
    '...a batch that finished but says it took longer than its time (400 orders: 20 s) halts too; an app whose library never said it answers is not watched');

  // onThrow 'skip': the library applies orders one at a time and skips one its rules throw on, exactly as if it had never been sent
  const listeners = [], up = [], parent = { postMessage: m => up.push(m) };
  const was = globalThis.window, quiet = console.error;
  console.error = () => {};
  globalThis.window = { parent, addEventListener: (t, f) => { if (t === 'message') listeners.push(f); } };
  const say = data => listeners.forEach(f => { try { f({ source: parent, data }); } catch { /* old client */ } });
  try {
    const { connectBrowser } = await import('../src/browser/client.js?skip16');
    const rules = { createState: () => ({ tick: 0, n: [] }), advanceTick: s => { s.tick++; },
      applyOrder: (s, a, o) => { s.n.push(o.v); if (o.bad) throw new Error('rule bug ' + o.v); if (o.deep) throw new RangeError('Maximum call stack size exceeded'); } };
    let seen = null;
    const kb = connectBrowser({ rules, onState: (s, info) => { seen = { n: s.n.slice(), tick: s.tick, skipped: info.skipped.length }; } });
    say({ kb: 1, type: 'reset', onThrow: 'skip', events: [{ t: 1, a: null, o: { v: 1 } }, { t: 2, a: null, o: { v: 2, bad: 1 } }, { t: 2, a: null, o: { v: 3 } }], startTick: 0, tick: 3 });
    say({ kb: 1, type: 'events', from: 3, events: [{ t: 4, a: null, o: { v: 4, bad: 1 } }, { t: 5, a: null, o: { v: 5 } }], tick: 6 });
    ok(seen && seen.n.join() === '1,3,5' && seen.tick === 6 && kb.skipped.length === 2 && !up.some(m => m.type === 'diverged') && up.filter(m => m.type === 'applied').length === 2 && up.some(m => m.type === 'skipped' && m.count === 2),
      'THE FIX (onThrow skip): a record asking to skip gets orders its rules throw on dropped exactly (the state as if never sent: ' + (seen ? seen.n.join() : 'none') + '), the app goes on, and the browser is told how long each batch took and how many were skipped');
    say({ kb: 1, type: 'events', from: 5, events: [{ t: 7, a: null, o: { v: 6, deep: 1 } }], tick: 7 });
    ok(up.some(m => m.type === 'diverged' && /call stack/.test(m.why)) && seen.n.join() === '1,3,5', '...but an engine limit (a RangeError: stack or size, which differ between engines) still halts, with the state left as it was before the batch');
  } finally { globalThis.window = was; console.error = quiet; }
  {
    const l2 = [], up2 = [], p2 = { postMessage: m => up2.push(m) };
    globalThis.window = { parent: p2, addEventListener: (t, f) => { if (t === 'message') l2.push(f); } };
    console.error = () => {};
    try {
      const { connectBrowser } = await import('../src/browser/client.js?halt16');
      let n = null;
      connectBrowser({ rules: { createState: () => ({ tick: 0, n: [] }), advanceTick: s => { s.tick++; }, applyOrder: (s, a, o) => { if (o.bad) throw new Error('rule bug'); s.n.push(o.v); } }, onState: s => { n = s.n.slice(); } });
      l2.forEach(f => f({ source: p2, data: { kb: 1, type: 'reset', events: [{ t: 1, a: null, o: { v: 1 } }, { t: 2, a: null, o: { v: 2, bad: 1 } }], startTick: 0, tick: 2 } }));
      ok(up2.some(m => m.type === 'diverged') && n === null && H.onThrowOf && H.onThrowOf({}) === 'halt' && H.onThrowOf({ onThrow: 'skip' }) === 'skip',
        '...and a record that does not ask to skip halts on the first throw, as before (the default)');
    } finally { globalThis.window = was; console.error = quiet; }
  }

  // CANVAS RULES 2: the cooldown reads only lane-intrinsic senders. Two sources naming different senders for a paint paid from outside the lane
  // (a re-signed copy mined by someone, A5) give the same canvas; under the old rule the paint started a cooldown for whoever the source named
  const C = await import('../src/apps/canvas/core.js');
  const ev = who => [{ t: 1, a: who, o: { t: 'paint', x: 1, y: 1, c: 3 }, c: 0 }, { t: 3, a: 'kaspatest:alice', o: { t: 'paint', x: 2, y: 2, c: 4 }, c: 1 }];
  const canvasOf = list => { const s = C.createCanvas(); for (const e of list) { while (s.tick < e.t) C.tickCanvas(s); C.paint(s, e.a, e.o, e); } return JSON.stringify(s.cells); };
  const a = canvasOf(ev('kaspatest:alice')), b = canvasOf(ev('kaspatest:mallory')), nobody = canvasOf(ev(null));
  ok(a === b && b === nobody && /"2,2":4/.test(a) && C.CANVAS_RULES === 2,
    'THE FIX (canvas rules 2): two sources naming different senders for a paint from outside the lane, or none (reader rules 4 and 5), give one canvas: ' + a + ' / ' + b + ' (fails on the old rules: the first paint started a cooldown for whoever the source named)');

  // A PIN IS CHECKED AGAINST THE WORK CHECK: the tip a waiting pin must hold is the light client's own verified tip, never the lane check's
  const pinTip = H.pinCheckTip || ((lc, laneTip) => laneTip);
  ok(pinTip(null, 'ab'.repeat(32)) === null && pinTip({ ready: false, status: () => ({ tip: null }) }, 'ab'.repeat(32)) === null && pinTip({ ready: true, status: () => ({ tip: { hash: 'cd'.repeat(32) } }) }, 'ab'.repeat(32)) === 'cd'.repeat(32),
    'THE FIX (pins): a waiting pin is checked against the tip the header-chain work check verified, and waits while there is none (before: any tip the lane check proved through the resolver\'s nodes)');

  // A CONFLICT IS NOT A LASTING VETO: the halt shows its evidence, and the feed can be left out for the session
  const usable = H.usableFeeds || ((f, { bad, now }) => f.filter(u => !(bad[u] > now)));
  ok(usable(['https://a', 'https://b', 'https://c'], { bad: { 'https://a': 2e12 }, session: new Set(['https://b']), now: 1e12 }).join() === 'https://c',
    'THE FIX (conflict veto): a feed the person chose to go on without after a conflict halt is not read again this session (one skipped for an hour after a failed check neither)');
  const evText = (H.conflictEvidence || (() => ''))({ hash: 'ef'.repeat(32), daa: '10', blue: '9', target: 255n, blueWork: 4096n, nodes: ['unknown', 'on its chain'], nodeLane: { active: true, blue: '5', atBlue: '20' } });
  ok(/target 0xff/.test(evText) && /first node: unknown, the second node: on its chain/.test(evText) && /last moved at blue score 5/.test(evText), '...and the halt shows the evidence: ' + evText.slice(0, 120));
}

// ---- NINETEENTH REVIEW
{
  const H = await import('../src/browser/host.js');
  const DAY = 86400000, T0 = Date.UTC(2026, 11, 1, 12), R = 'wss://record-node.example/kaspa/testnet-10/wrpc/borsh';
  // RECORD NODES: a record's nodes count at once only while the record ships in the page; one from anywhere else waits as a person's pin does
  const m = new Map(), st = { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, x) => m.set(k, String(x)) };
  const rec = { network: 'testnet-10', nodes: [R] };
  const shippedNow = H.pinnedNodes(rec, st, T0, { shipped: true }), otherNow = H.pinnedNodes(rec, st, T0, { shipped: false });
  const waiting = H.waitingPins ? H.waitingPins(st, rec, T0 + 1000) : [];
  if (H.notePinCheck) H.notePinCheck(st, 'testnet-10', R, true);
  const otherLater = H.pinnedNodes(rec, st, T0 + DAY + 1000, { shipped: false }), otherEarly = H.pinnedNodes(rec, st, T0 + DAY - 60000, { shipped: false });
  ok(shippedNow.join() === R && otherNow.length === 0 && waiting.length === 1 && waiting[0].from === 'record' && /record did not come with this page/.test(H.pinWarning(waiting))
    && otherEarly.length === 0 && otherLater.join() === R,
    'THE FIX (record nodes): a record shipped in the page has its nodes used at once; a record from anywhere else (the registry, once built) has them wait a day and agree with the verified chain, as a person\'s pins do, and the bar says so (before: every record\'s nodes at once)');
  // VALUE NEEDS NODES YOU CHOSE: a value-bearing transaction is refused while both nodes come from the public resolver; a plain one still signs
  const isValue = H.isValueOrder || (() => false), refuse = H.valueRefusal || (() => null);
  const vrec = { network: 'testnet-10', lane: { value: ['pay', 'trade'], plainKinds: ['paint'] } };
  const pay = isValue(vrec, { t: 'pay', to: 'x', n: 5 }), paint = isValue(vrec, { t: 'paint' }), asked = isValue(vrec, { t: 'paint' }, true);
  ok(pay && !paint && asked && /nodes you trust are pinned/.test(refuse({ value: true, pins: null }) || '') && refuse({ value: true, pins: ['wss://mine.example', 'wss://yours.example'], nodes: ['wss://mine.example', 'wss://yours.example'] }) === null && refuse({ value: false, pins: null }) === null,
    'THE FIX (value on resolver nodes): a transaction its record marks as value-bearing (lane.value), or the app sends so, is refused while no node is pinned (both from the public resolver), saying to pin one; with one pinned it signs; a plain transaction signs either way (before: every transaction signed on the resolver\'s nodes)');
  // RE-ENTRY: the page sees its own coin is not in the set; a coin it sent in the last two minutes counts as in
  const need = H.reentryNeed || (() => null), R6 = { senders: 'intrinsic' }, R3 = {};
  const coin = { key: 'ab'.repeat(32) + ':0', amount: 50_000_000n };
  const out = need({ rules: R6, coin, inSet: () => false, now: T0 }), in3 = need({ rules: R3, coin, inSet: () => false, now: T0 });
  const pending = need({ rules: R6, coin, inSet: () => false, recent: new Map([['ab'.repeat(32), T0 - 30000]]), now: T0 });
  const poor = need({ rules: R6, coin: { ...coin, amount: 10_500_000n }, inSet: () => false, now: T0 });
  ok(!!out && out.canEnter === true && /count for nobody/.test(out.why) && in3 === null && pending === null && need({ rules: R6, coin, inSet: () => true, now: T0 }) === null && poor && poor.canEnter === false,
    'THE FIX (re-entry): under reader rules 4 and later the page tells when its wallet\'s coin is not in the lane\'s coin set (its next transaction would count for nobody) and whether it can re-enter (a change of 0.11 KAS or more); not under 3, not for a coin in the set, not for the change of a transaction it sent minutes ago');
}

// ---- TWENTIETH REVIEW (1 Dec 2026). Each check falls back to what the old code did when the old code lacks the function, so it FAILS there.
{
  const H = await import('../src/browser/host.js');
  const fs = await import('node:fs');
  const DAY = 86400000, T0 = Date.UTC(2026, 11, 1, 12), U = 'wss://mine.example/kaspa/testnet-10/wrpc/borsh', V = 'wss://friend.example';
  const mem = () => { const m = new Map(); return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, x) => m.set(k, String(x)) }; };
  // TWO PINS: one admitted pin left the second node to the resolver; a value-bearing transaction now needs two, and the message names the panel
  const refuse = H.valueRefusal;
  const one = refuse({ value: true, pins: [U] }) || '', none = refuse({ value: true, pins: null }) || '';
  ok(!!one && refuse({ value: true, pins: [U, V], nodes: [U, V] }) === null && /Nodes button/.test(none) && !/kb\.nodes|browser storage|localStorage/.test(none + one) && /console/.test(none),
    'THE FIX (two pins): a value-bearing transaction is refused with only one admitted pin (its second node came from the resolver) and signs with two; the message points to the Nodes panel and warns against the console, never to browser storage (before: one pin signed, and the message said to edit kb.nodes)');
  // A PIN IS CHECKED AT EVERY LANE CHECK: an admitted pin that later stops agreeing is dropped after PIN_STRIKES "no"s in a row; silence says nothing
  const st = mem();
  st.setItem('kb.nodes.testnet-10', JSON.stringify([U, V]));
  st.setItem('kb.nodes.seen.testnet-10', JSON.stringify({ [U]: { at: T0 - 2 * DAY, agreed: true }, [V]: { at: T0 - 2 * DAY, agreed: true } }));
  const rec = { network: 'testnet-10' };
  const before = H.pinnedNodes(rec, st, T0).join();
  // the old code asked a pin once, only while it waited (agreed null), and a "yes" stood for good
  const recheck = H.recheckPins || (async ({ storage, rec: r, ask }) => { for (const w of H.waitingPins(storage, r).filter(x => x.agreed === null)) H.notePinCheck(storage, r.network, w.url, await ask(w.url)); return { agreed: [], failed: [] }; });
  const strikes = new Map(), answers = { [U]: [false, false, false], [V]: [null, false, true] };
  const results = [];
  for (let i = 0; i < 3; i++) results.push(await recheck({ storage: st, rec, tip: 'ab'.repeat(32), strikes, now: T0 + i * 10000, ask: async u => answers[u][i] }));
  const after = H.pinnedNodes(rec, st, T0 + 60000).join();
  ok(before === U + ',' + V && after === V && results[2].failed.join() === U,
    'THE FIX (pin re-check): a pin admitted after a day is asked again at every lane check; one that no longer has the verified tip on its chain three checks in a row is dropped for good (' + after + '), while a silent answer or one "no" between "yes"es is not (before: asked once, and a "yes" stood for good)');
  const rowsU = (H.pinRows || (() => []))(st, rec, T0 + 60000).find(r => r.url === U);
  ok(!!rowsU && rowsU.state === 'failed' && /three|3 checks in a row/.test(rowsU.why || '') && /failed/.test(H.pinStateText(rowsU, T0)), '...and the pin panel shows it failed, and why');
  // THE PIN PANEL: add, show (waiting with a countdown), remove; export and import a short line that carries no admission
  const add = H.addPin || (() => ({ ok: false })), p = mem();
  const added = add(p, 'testnet-10', U, T0), bad = add(p, 'testnet-10', 'https://not-a-node.example', T0), dup = add(p, 'testnet-10', U, T0);
  const rows = (H.pinRows || (() => []))(p, rec, T0 + 3600000);
  const text = rows[0] ? H.pinStateText(rows[0], T0 + 3600000) : '';
  ok(added.ok && !bad.ok && !dup.ok && rows.length === 1 && rows[0].state === 'waiting' && /in 23 h 00 min/.test(text) && H.pinnedNodes(rec, p, T0 + 3600000).length === 0,
    'THE FIX (pin panel): the page adds a pin by address (wss:// only, no repeats) and shows it waiting, with the day\'s countdown: "' + text.slice(0, 90) + '" (before: only by editing browser storage in the developer tools)');
  const line = H.exportPins ? H.exportPins(p, 'testnet-10', T0) : '';
  const q = mem();
  // a line claiming the pin was seen long ago and agreed: an import takes the addresses only
  const imp = H.importPins ? H.importPins(q, line + ' ', T0 + 5000) : { added: [] };
  const forged = H.parsePins ? H.parsePins('kaspa-pins testnet-10 ' + U + ' {"at":0,"agreed":true}') : { urls: [U] };
  ok(line === 'kaspa-pins testnet-10 ' + U && imp.added.join() === U && H.pinnedNodes(rec, q, T0 + 6000).length === 0 && H.ownPins(q, 'testnet-10', T0 + 6000).waiting[0].since === T0 + 5000 && !!forged.why,
    'THE FIX (pin export): pins export as one line ("' + line.slice(0, 40) + '...") and import into another copy of the page, where they wait a day again; a line with anything but addresses is refused');
  H.removePin && H.removePin(p, 'testnet-10', U, T0);
  ok(H.ownPins(p, 'testnet-10', T0).waiting.length === 0 && !/browser storage/.test(H.pinWarning([{ url: U, host: 'mine.example', until: T0, agreed: null, from: 'you' }])), '...removing a pin forgets it, and the bar\'s warning names the Nodes button, not browser storage');
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  ok(/id="nodes"/.test(html) && /<dialog id="nodesd"/.test(html) && /Never paste anything into this browser's console/.test(html) && /a new version starts with no pins/.test(html),
    '...the bar has a Nodes button; its panel warns never to paste anything into the console and says pins are lost with each new version (export them)');

  // NOT IN ANOTHER PAGE'S FRAME: the page refuses to build its wallet UI inside a frame, and shows a link that opens it directly
  let G = null; try { G = await import('../src/browser/frameguard.js'); } catch { /* the old code has no guard */ }
  const fakeDoc = () => { const body = { kids: null, replaceChildren(...k) { this.kids = k; } }; return { body, createElement: tag => ({ tag, kids: [], append(...k) { this.kids.push(...k); } }) }; };
  const top = {}, framedWin = { top, self: null, location: { href: 'https://example.github.io/kaspa-browser/canvas.kaspa' } }; framedWin.self = framedWin;
  const ownWin = { location: { href: 'x' } }; ownWin.top = ownWin; ownWin.self = ownWin;
  const d1 = fakeDoc(), d2 = fakeDoc();
  const refused = G ? G.refuseFramed(framedWin, d1) : false, notRefused = G ? G.refuseFramed(ownWin, d2) : true;
  const link = d1.body.kids && d1.body.kids[0] && d1.body.kids[0].kids.find(k => k.tag === 'a');
  const throwing = G ? G.framed({ get top() { throw new Error('denied'); } }) : false;
  const loaderSrc = fs.readFileSync(new URL('../src/browser/loader.js', import.meta.url), 'utf8');
  const guardAt = loaderSrc.indexOf('refuseFramed(window, document)'), firstUse = Math.min(...['sandboxAddress(location)', "document.getElementById", 'TT.createPolicy'].map(x => { const i = loaderSrc.indexOf(x); return i < 0 ? Infinity : i; }));
  ok(refused && !notRefused && d2.body.kids === null && !!link && link.href === framedWin.location.href && link.target === '_blank' && /noopener/.test(link.rel) && throwing && guardAt > 0 && guardAt < firstUse,
    'THE FIX (frame guard): inside another page\'s frame the page replaces itself with a link that opens it directly (and refuses when the check itself throws), before the loader does anything else; in a tab of its own it runs (before: it ran framed, and the meta policy cannot say frame-ancestors)');

  // OLDER READER RULES ARE SAID ON THE BAR
  const RR = await import('../src/lane/readerrules.js');
  const w3 = RR.readerRulesOf({ readerRules: 3 }).old || '', w1 = RR.readerRulesOf({ readerRules: 1 }).old || '', w6 = RR.readerRulesOf({ readerRules: 6 }).old;
  ok(/reader rules 3/.test(w3) && /senders may be forged/.test(w3) && /memory is unbounded/.test(w3) && /4 or later/.test(w3) && /reader rules 1/.test(w1) && !w6 && RR.readerRulesOf({ readerRules: 4 }).old === undefined,
    'THE FIX (older reader rules): a record pinning reader rules 3 or older gets a warning for the bar (senders may be forged, memory unbounded, S3 needs 4 or later); 4 and later none (before: only the number)');
  const loaderBar = /s\.readerRules\.old/.test(loaderSrc);
  ok(loaderBar, '...and the loader puts it on the bar');

  // THE CANVAS RECORD: its published rules start a cooldown by sender, so it no longer accepts senders proven by a mining header's work alone
  const names = JSON.parse(fs.readFileSync(new URL('../public/names.json', import.meta.url), 'utf8')).names;
  ok(names.canvas.lane.senders === undefined && names.canvas.readerRules === 3 && /reader rules 3/.test(RR.readerRulesOf(names.canvas).old || ''),
    'THE FIX (canvas record): the canvas record takes the strict default for senders (no "work": a feed\'s mined-only proof is not believed), keeps reader rules 3 (its rules 2 build is not uploaded), and its bar shows the older-rules warning (before: senders "work" while its cooldown grants by sender)');

  // DNS BY TRUSTED TYPES: since 8db0022 no <link> can exist in the box where the engine has Trusted Types; elsewhere DNS is taken to leak
  const E = await import('../src/browser/engine.js');
  const L = E.boxLeaksDns;
  const chromeTT = { engine: 'chromium', version: 159, shared: false, trustedTypes: true }, oldFirefox = { engine: 'gecko', shared: true, trustedTypes: false };
  const oldSafari = { engine: 'webkit', shared: true, trustedTypes: false }, newSafari = { engine: 'webkit', shared: true, trustedTypes: true }, unknownTT = { engine: 'unknown', shared: true, trustedTypes: true };
  const env = { trustedTypes: { createPolicy() {} }, navigator: { userAgentData: { brands: [{ brand: 'Chromium', version: '159' }], platform: 'Windows', mobile: false } } };
  ok(!L(chromeTT) && L(oldFirefox) && L(oldSafari) && !L(newSafari) && L(unknownTT) && E.processRisk(env).trustedTypes === true && E.processRisk({ navigator: {} }).trustedTypes === false
    && !/DNS lookups its sealed box/.test(E.kasiaWarning(chromeTT)) && /DNS lookups/.test(E.kasiaWarning(oldFirefox)) && /off for every app/.test(E.kasiaWarning(chromeTT)),
    'THE FIX (DNS by Trusted Types): DNS from the box is taken as closed where the engine has Trusted Types (Chromium; Firefox 148+, Safari 26+) and as leaking without them or in an unknown engine; Kasia stays off by default everywhere (before: Chromium was taken to leak, Firefox never)');

  // KASIA SEND: the loader called kasiaDnsOk, a function gone since 7e4bd19, so every Kasia send threw
  const calls = [...loaderSrc.matchAll(/\b(kasia[A-Za-z]*)\(/g)].map(x => x[1]);
  const defined = name => new RegExp('(const|function|let)\\s+' + name + '\\b|import \\{[^}]*\\b' + name + '\\b').test(loaderSrc);
  const undef = [...new Set(calls)].filter(n => !defined(n));
  ok(undef.length === 0, 'THE FIX (kasia send): every kasia... function the loader calls is defined or imported (before: kasiaDnsOk, gone since 7e4bd19, made every Kasia send throw)' + (undef.length ? ': ' + undef.join() : ''));
}

// ---- TWENTY-FIRST REVIEW (1 Dec 2026). Each check falls back to what the old code did when the old code lacks the function, so it FAILS there.
{
  const H = await import('../src/browser/host.js');
  const fs = await import('node:fs');
  const DAY = 86400000, T0 = Date.UTC(2026, 11, 1, 12);
  const A = 'wss://mine.example/kaspa/testnet-10/wrpc/borsh', B = 'wss://friend.example/kaspa/testnet-10/wrpc/borsh', RES = 'wss://resolver-picked.example/kaspa/testnet-10/wrpc/borsh';
  const mem = () => { const m = new Map(); return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, x) => m.set(k, String(x)) }; };
  const same = H.sameNode || ((a, b) => a === b);
  // TWO PINS FOR VALUE MEANS THE NODES IN USE. The exact scenario: pin A admitted, pin B added a day and a half later. The tab opens while only A
  // is admitted: its first node is A, and connectWitness (fewer than two pins) takes the second from the resolver. B's day passes while the tab
  // is open; two pins are now admitted, but the nodes in use are still A and the resolver's.
  const st = mem(), rec = { network: 'testnet-10' };
  st.setItem('kb.nodes.testnet-10', JSON.stringify([A, B]));
  st.setItem('kb.nodes.seen.testnet-10', JSON.stringify({ [A]: { at: T0 - 2 * DAY, agreed: true }, [B]: { at: T0 - DAY / 2, agreed: true } }));
  // a stand-in for the Kaspa SDK: a client made with a url connects to that node; one made with the resolver gets the resolver's pick
  const kaspa = { Encoding: { Borsh: 0 }, Resolver: class {}, RpcClient: class { constructor(o) { this.url = o.url || RES; } async connect() {} async getServerInfo() { return { isSynced: true }; } async disconnect() {} } };
  const pinsAtOpen = H.pinnedNodes(rec, st, T0);
  const rpc = await H.connectNode(kaspa, 'testnet-10', { urls: pinsAtOpen.length ? pinsAtOpen : null });
  const witness = await H.connectWitness(kaspa, 'testnet-10', rpc.url, pinsAtOpen.length ? pinsAtOpen : null);
  const later = T0 + DAY / 2 + 60000, pinsLater = H.pinnedNodes(rec, st, later);
  const refusal = H.valueRefusal({ value: true, pins: pinsLater, nodes: [rpc.url, witness.url] });
  ok(pinsAtOpen.join() === A && rpc.url === A && witness.url === RES && pinsLater.length === 2 && !!refusal && /reload/.test(refusal) && /resolver/.test(refusal),
    'THE FIX (value on the nodes in use): a tab that opened with one admitted pin (its second node from the resolver) does not sign value when a second pin is admitted later; it says to reload: "' + String(refusal).slice(0, 110) + '..." (before: two admitted pins signed, checked against the resolver\'s node)');
  const rpc2 = await H.connectNode(kaspa, 'testnet-10', { urls: pinsLater }), wit2 = await H.connectWitness(kaspa, 'testnet-10', rpc2.url, pinsLater);
  ok(H.valueRefusal({ value: true, pins: pinsLater, nodes: [rpc2.url, wit2.url] }) === null && same(rpc2.url, A) && same(wit2.url, B)
    && !!H.valueRefusal({ value: true, pins: pinsLater, nodes: [A, A + '/'] }) && H.valueRefusal({ value: false, pins: null, nodes: [A, RES] }) === null,
    '...after a reload both nodes are the admitted pins and value signs; one node twice (the same address) does not count as two; a plain transaction signs either way');
  const loaderSrc = fs.readFileSync(new URL('../src/browser/loader.js', import.meta.url), 'utf8');
  ok((loaderSrc.match(/valueRefusal\(\{ value, pins: valuePinsOf\(rec\), nodes: nodesInUse\(\), record: rec\.nodes \}\)/g) || []).length === 2 && /const nodesInUse = \(\) => \[rpc \? rpc\.url : null, witness \? witness\.url : null\]/.test(loaderSrc),
    '...and the loader passes the two nodes in use, when asked and again right before signing');

  // A PIN'S AGREEMENT IS NOT ITS OWN WORD. pinVerdict: a header alone, without verboseData saying it is a chain block, is not a "yes"
  const node = block => ({ getBlock: async () => ({ block }) });
  const hdr = { hash: 'ab'.repeat(32) };
  const bare = await H.pinVerdict(node({ header: hdr }), 'ab'.repeat(32)), proven = await H.pinVerdict(node({ header: hdr, verboseData: { isChainBlock: true } }), 'ab'.repeat(32));
  const off = await H.pinVerdict(node({ header: hdr, verboseData: { isChainBlock: false } }), 'ab'.repeat(32));
  ok(bare === false && proven === true && off === false,
    'THE FIX (pin proof): a pin that returns the tip\'s header without verboseData proving it a chain block is not agreeing (it says ' + bare + '); with isChainBlock true it is (before: any header counted)');
  // the circle: both pins are the nodes in use, and the light client's tip came through pin A. A's "yes" about that tip is its own word; it
  // counts only if the other node in use has the tip too. A tip verified through another node counts at once.
  const answer = H.pinAnswer || (async ({ url, verdict }) => verdict(url));
  const says = map => async u => (u in map ? map[u] : null);
  const own = await answer({ url: A, tipFrom: A, verdict: says({ [A]: true, [B]: null }), others: [A, B] });
  const backed = await answer({ url: A, tipFrom: A, verdict: says({ [A]: true, [B]: true }), others: [A, B] });
  const fromOther = await answer({ url: B, tipFrom: A, verdict: says({ [A]: true, [B]: true }), others: [A, B] });
  const lone = await answer({ url: A, tipFrom: null, verdict: says({ [A]: true }), others: [A] });
  ok(own === null && backed === true && fromOther === true && lone === null,
    'THE FIX (not its own word): a pin agreeing with a tip the light client verified through that same pin says nothing (' + own + ') unless another node in use has the tip; a tip verified through another node counts (before: the pin vouched for its own tip)');
  // the same through recheckPins: a pin that waits is not admitted on its own word
  const w = mem();
  w.setItem('kb.nodes.testnet-10', JSON.stringify([A]));
  w.setItem('kb.nodes.seen.testnet-10', JSON.stringify({ [A]: { at: T0 - 2 * DAY, agreed: null } }));
  for (let i = 0; i < 3; i++) await H.recheckPins({ storage: w, rec, tip: 'ab'.repeat(32), now: T0 + i * 10000, ask: u => answer({ url: u, tipFrom: A, verdict: says({ [A]: true }), others: [A] }) });
  ok(H.pinnedNodes(rec, w, T0 + 60000).length === 0 && H.ownPins(w, 'testnet-10', T0 + 60000).waiting[0].agreed === null,
    '...so a waiting pin whose "yes" only its own tip backs stays waiting, not admitted');
  ok(/pinAnswer\(\{ url, tipFrom: before\.from, verdict, others: inUse \}\)/.test(loaderSrc) && /from: \(active && active\.url\) \|\| null/.test(fs.readFileSync(new URL('../src/chain/lightclient.js', import.meta.url), 'utf8')),
    '...and the light client records which node its tip came through, which the loader hands to the check');

  // READER RULES 7: an app is handed only orders the page would sign (2,000 bytes for every kind; no back, no batch)
  const RR = await import('../src/lane/readerrules.js'), S = await import('../src/chain/sender.js');
  const hex = o => Buffer.from(S.encodeOrder(o)).toString('hex');
  const big = n => 'x'.repeat(n);
  const back = hex({ t: 'back', d: big(3000) }), batch = hex({ t: 'batch', d: big(3000) }), paint2k = hex({ t: 'paint', d: big(1950) }), paint3k = hex({ t: 'paint', d: big(2100) }), odd = hex({ t: 'Paint!', x: 1 });
  const r7 = RR.READER_RULE_SETS[7], r6 = RR.READER_RULE_SETS[6];
  const take = (p, r) => !!RR.readerOrder(p, r);
  ok(!!r7 && !take(back, r7) && !take(batch, r7) && take(paint2k, r7) && !take(paint3k, r7) && !take(odd, r7) && take(back, r6) && take(batch, r6) && RR.READER_RULES === 7
    && RR.readerRulesOf({ readerRules: 6 }).version === 6 && RR.readerRulesOf({ readerRules: 7 }).version === 7,
    'THE FIX (reader rules 7): under 7 an app is handed only orders the page would sign (a 3,000-byte back or batch order is refused, a 2,000-byte paint taken, a 2,100-byte one refused); 6 keeps its rules and stays selectable (before: back had no cap, batch 4,000 bytes)');
  const replaySrc = fs.readFileSync(new URL('../src/lane/replay.js', import.meta.url), 'utf8');
  ok((replaySrc.match(/readerOrder\(t\.payload, rules\)/g) || []).length === 2, '...and the replay applies the record\'s version when it decides what is an order');
}

// ---- TWENTY-SECOND REVIEW (1 Dec 2026). Falls back to what the old code did, so it FAILS there.
{
  const H = await import('../src/browser/host.js');
  const U = 'wss://mine.example', V = 'wss://friend.example';
  // FAIL CLOSED: with two admitted pins but no list of the nodes in use, the old code judged the count alone and signed value
  const noList = H.valueRefusal({ value: true, pins: [U, V] }), notArray = H.valueRefusal({ value: true, pins: [U, V], nodes: U + ',' + V });
  ok(!!noList && !!notArray && /could not tell which nodes/.test(noList) && H.valueRefusal({ value: true, pins: [U, V], nodes: [U, V] }) === null && H.valueRefusal({ value: false, pins: [U, V] }) === null,
    'THE FIX (value fails closed): two admitted pins but no list of the nodes this tab uses (missing, or not a list) refuse a value-bearing transaction; with the two pins as the nodes in use it signs; a plain one always does');
  // THE VIEW HOLD reaches the page: the loader dims the app and the page has the banner
  const fs = await import('node:fs');
  const loaderSrc = fs.readFileSync(new URL('../src/browser/loader.js', import.meta.url), 'utf8'), page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  ok(/showViewHold\(f, haltHold\(s\) \|\| \(!s\.lie && s\.viewHold \? s\.viewHold : null\)\)/.test(loaderSrc) && /frame\.setAttribute\('inert', ''\)/.test(loaderSrc) && /id="viewheld"/.test(page) && /#view\.viewheld iframe \{ opacity: \.06/.test(page)
    && /dimmed and nothing is signed/.test(H.viewHoldText ? H.viewHoldText({ why: 'the chain has not moved for 90 s' }) : ''),
    'THE FIX (view hold, page): a held view dims the app frame (inert, behind a banner saying what it shows may be false); the bar says NOT CURRENT');
}

// ---- TWENTY-THIRD REVIEW (1 Dec 2026). Falls back to what the old code did, so it FAILS there.
{
  const fs = await import('node:fs');
  // NOT OPENED BY ANOTHER PAGE: a page that window.open()s the genuine copy keeps a handle and can send that window to a lookalike after the
  // person logs in. The old code had no opener guard: it ran the wallet in such a window (falls back to "not refused").
  let G = null; try { G = await import('../src/browser/frameguard.js'); } catch { /* none */ }
  const refuseOpened = G && G.refuseOpened, isOpened = G && G.opened;
  const fakeDoc = () => { const body = { kids: null, replaceChildren(...k) { this.kids = k; } }; return { body, createElement: tag => ({ tag, kids: [], textContent: '', append(...k) { this.kids.push(...k); } }) }; };
  const attacker = { location: {} };
  const openedWin = { opener: attacker, location: { href: 'https://example.github.io/kaspa-browser/canvas.kaspa' } }; openedWin.top = openedWin; openedWin.self = openedWin;
  const ownWin = { opener: null, location: { href: 'x' } }; ownWin.top = ownWin; ownWin.self = ownWin;
  const d1 = fakeDoc(), d2 = fakeDoc();
  const refused = refuseOpened ? refuseOpened(openedWin, d1) : false, notRefused = refuseOpened ? refuseOpened(ownWin, d2) : true;
  const para = d1.body.kids && d1.body.kids[0], link = para && para.kids.find(k => k.tag === 'a');
  const throwing = isOpened ? isOpened({ get opener() { throw new Error('denied'); } }) : false;
  const loaderSrc = fs.readFileSync(new URL('../src/browser/loader.js', import.meta.url), 'utf8');
  const guardAt = loaderSrc.indexOf('refuseOpened(window, document)'), firstUse = Math.min(...['sandboxAddress(location)', 'document.getElementById', 'TT.createPolicy', 'showLogin('].map(x => { const i = loaderSrc.indexOf(x); return i < 0 ? Infinity : i; }));
  ok(refused && !notRefused && d2.body.kids === null && openedWin.opener === null && !!para && /typed or bookmarked/.test(para.textContent) && /recovery phrase/.test(para.textContent)
    && !!link && link.href === openedWin.location.href && link.target === '_blank' && /noopener/.test(link.rel) && throwing && guardAt > 0 && guardAt < firstUse,
    'THE FIX (opener guard): in a window another page opened (window.opener set) the page nulls the opener and builds no wallet, login or app, saying to open it from a typed or bookmarked address (and refuses when the check throws), before the loader does anything else; a window nothing opened runs (before: it ran, and the opener could later send it to a lookalike asking for the phrase)');
  const signerSrc = fs.readFileSync(new URL('../signer/main.js', import.meta.url), 'utf8');
  ok(!/refuseOpened|frameguard/.test(signerSrc) && /if \(!window\.opener \|\| !ALLOW\.includes\(from\)\)/.test(signerSrc),
    '...the signer window, which this page opens on purpose, has no opener guard: it requires its opener, at an origin on its list');

  // VALUE BY DEFAULT: an unmarked transaction counts as value-bearing unless the record opts out (lane.plain, or lane.value listing the kinds)
  const H = await import('../src/browser/host.js');
  const token = { network: 'testnet-10', lane: { subnetworkId: 'aa' } };
  const optOut = { lane: { subnetworkId: 'aa', plain: true } }, none = { lane: { subnetworkId: 'aa', value: [] } }, listed = { lane: { subnetworkId: 'aa', value: ['pay'] } };
  const transfer = { t: 'transfer', to: 'x', n: 5 };
  ok(H.isValueOrder(token, transfer) === true && H.isValueOrder(optOut, transfer) === false
    && H.isValueOrder(listed, { t: 'pay' }) === true && H.isValueOrder(optOut, transfer, true) === true && H.isValueOrder({}, transfer) === true
    && !!H.valueRefusal({ value: H.isValueOrder(token, transfer), pins: null }),
    'THE FIX (value by default): a transaction its record does not mark counts as value-bearing, so the worked attack\'s token app (no lane.value) has its transfers refused on the resolver\'s nodes; lane.plain: true opts out, a listed kind is value, and send(o, { value: true }) marks one anyway (before: unmarked meant plain, failing open)');
  // A VALUE LIST NO LONGER OPTS OUT THE REST: a kind is plain only when the record names it plain (lane.plain: true, or lane.plainKinds)
  const kinds = { lane: { subnetworkId: 'aa', value: ['pay'], plainKinds: ['paint', 'pay'] } }, plainOnly = { lane: { subnetworkId: 'aa', plainKinds: ['paint'] } };
  const both = { lane: { subnetworkId: 'aa', plain: true, value: ['pay'] } };
  ok(H.isValueOrder(listed, transfer) === true && H.isValueOrder(none, transfer) === true && H.isValueOrder(none, { t: 'paint' }) === true
    && H.isValueOrder(kinds, { t: 'paint' }) === false && H.isValueOrder(kinds, { t: 'pay' }) === true && H.isValueOrder(kinds, transfer) === true
    && H.isValueOrder(plainOnly, { t: 'paint' }) === false && H.isValueOrder(plainOnly, transfer) === true && H.isValueOrder(plainOnly, {}) === true
    && H.isValueOrder(both, { t: 'pay' }) === true && H.isValueOrder(both, transfer) === false,
    'THE FIX (a value list fails closed): with lane.value listing kinds, a kind it does not list is still value-bearing unless the record names it plain (lane.plainKinds, or lane.plain: true); an empty lane.value opts nothing out; a kind in both lists is value (before: every kind a value list left out counted as plain, so a kind added later signed on the resolver\'s nodes)');
  const names = JSON.parse(fs.readFileSync(new URL('../public/names.json', import.meta.url), 'utf8')).names;
  ok(names.canvas.lane.plain === true && H.isValueOrder(names.canvas, { t: 'paint' }) === false && !names.kasia.lane,
    '...the canvas record opts out explicitly (it grants nothing of value), so it still paints without pins; Kasia has no lane');
  const msg = H.valueRefusal({ value: true, pins: null }) || '';
  ok(/run by different operators/.test(msg) && /different addresses/.test(msg) && /record does not say/.test(msg),
    '...and the refusal asks for two nodes run by different operators, saying the page can only check they are different addresses: "' + msg.slice(0, 90) + '..."');
}

// ---- TWENTY-FOURTH REVIEW (1 Dec 2026). Falls back to what the old code did, so it FAILS there.
{
  const H = await import('../src/browser/host.js');
  const fs = await import('node:fs');
  const DAY = 86400000, T0 = Date.UTC(2026, 11, 1, 12);
  const R1 = 'wss://n1.one-operator.example/kaspa/testnet-10/wrpc/borsh', R2 = 'wss://n2.one-operator.example/kaspa/testnet-10/wrpc/borsh';
  const A = 'wss://mine.example/kaspa/testnet-10/wrpc/borsh', B = 'wss://friend.example/kaspa/testnet-10/wrpc/borsh', RES = 'wss://resolver-picked.example/kaspa/testnet-10/wrpc/borsh';
  const mem = () => { const m = new Map(); return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, x) => m.set(k, String(x)) }; };
  const kaspa = { Encoding: { Borsh: 0 }, Resolver: class {}, RpcClient: class { constructor(o) { this.url = o.url || RES; } async connect() {} async getServerInfo() { return { isSynced: true }; } async disconnect() {} } };
  // the old loader gave the value gate every pinned node, the record's included (pinsOf); the new one gives it the person's own admitted pins
  const gatePins = (st, rec, shipped) => (H.valuePins ? H.valuePins(st, rec, T0) : H.pinnedNodes(rec, st, T0, { shipped }));
  // RECORD NODES ARE FOR READING. A record that ships in the page names two nodes of one operator; the person pinned nothing.
  const st = mem(), rec = { network: 'testnet-10', nodes: [R1, R2] };
  const read = H.pinnedNodes(rec, st, T0, { shipped: true });
  const rpc = await H.connectNode(kaspa, 'testnet-10', { urls: read }), witness = await H.connectWitness(kaspa, 'testnet-10', rpc.url, read);
  const refusal = H.valueRefusal({ value: true, pins: gatePins(st, rec, true), nodes: [rpc.url, witness.url], record: rec.nodes });
  const note = H.nodeSourceNote(read, H.valuePins ? H.valuePins(st, rec, T0) : []);
  ok(read.join() === R1 + ',' + R2 && [rpc.url, witness.url].sort().join() === [R1, R2].sort().join() && !!refusal && /record/.test(refusal) && !/both nodes pinned/.test(note) && /record/.test(note) && /value needs two nodes you pinned/.test(note),
    'THE FIX (record nodes are for reading): a shipped record naming two nodes of one operator has them used at once for reading, but a value-bearing transaction on them is refused ("' + String(refusal).slice(0, 80) + '...") and the bar says "' + note + '" (before: value signed with no action by the person, and the bar read "both nodes pinned")');
  // a record from elsewhere whose nodes passed the day and the agreement check: still reading only
  const st2 = mem(), rec2 = { network: 'testnet-10', nodes: [R1, R2] };
  st2.setItem('kb.nodes.rec.seen.testnet-10', JSON.stringify({ [R1]: { at: T0 - 2 * DAY, agreed: true }, [R2]: { at: T0 - 2 * DAY, agreed: true } }));
  const read2 = H.pinnedNodes(rec2, st2, T0);
  ok(read2.length === 2 && !!H.valueRefusal({ value: true, pins: gatePins(st2, rec2, false), nodes: [R1, R2], record: rec2.nodes }),
    'THE FIX (admitted record nodes are for reading too): a record\'s nodes admitted after their day still never count for value');
  // YOUR PINS: two admitted pins of the person's own replace the record's nodes, so the tab's two nodes are theirs and value signs
  const st3 = mem();
  st3.setItem('kb.nodes.testnet-10', JSON.stringify([A, B]));
  st3.setItem('kb.nodes.seen.testnet-10', JSON.stringify({ [A]: { at: T0 - 2 * DAY, agreed: true }, [B]: { at: T0 - 2 * DAY, agreed: true } }));
  const read3 = H.pinnedNodes(rec, st3, T0, { shipped: true });
  const rpc3 = await H.connectNode(kaspa, 'testnet-10', { urls: read3 }), wit3 = await H.connectWitness(kaspa, 'testnet-10', rpc3.url, read3);
  const own3 = H.valuePins ? H.valuePins(st3, rec, T0) : read3;
  ok(read3.join() === A + ',' + B && H.valueRefusal({ value: true, pins: own3, nodes: [rpc3.url, wit3.url], record: rec.nodes }) === null && H.nodeSourceNote(read3, own3) === 'both nodes are ones you pinned',
    '...with two admitted pins of the person\'s own, those are the nodes in use (the record\'s step aside) and value signs; the bar says both nodes are ones you pinned');
  // DISTINCT: two admitted pins on one host (two ports, or two paths) are one machine
  const C1 = 'wss://one-box.example:17210', C2 = 'wss://one-box.example:17211/other';
  ok(!!H.valueRefusal({ value: true, pins: [C1, C2], nodes: [C1, C2] }) && /one host/.test(H.valueRefusal({ value: true, pins: [C1, C2], nodes: [C1, C2] }) || ''),
    'THE FIX (distinct hosts): two of the person\'s pins on one host (different ports or paths) do not count as two nodes for value (before: different addresses were enough)');
  const loaderSrc = fs.readFileSync(new URL('../src/browser/loader.js', import.meta.url), 'utf8');
  ok(/const valuePinsOf = rec => valuePins\(localStore\(\), rec, Date\.now\(\)\)/.test(loaderSrc) && (loaderSrc.match(/nodeSourceNote\(pinsOf\(rec\), valuePinsOf\(rec\)\)/g) || []).length === 2 && !/used at once, as part of the page\./.test(loaderSrc),
    '...and the loader gives the value gate and the bar the person\'s own pins, and the Nodes panel says the record\'s nodes are for reading only');
}

// ---- FASTER FIRST LOAD (2 Dec 2026): which node is asked and which copy is fetched change; no check does
{
  const H = await import('../src/browser/host.js');
  const mem = () => { const m = new Map(); return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, x) => m.set(k, String(x)), removeItem: k => m.delete(k) }; };
  const X = 'wss://vector-10.example/kaspa/testnet-10/wrpc/borsh', Y = 'wss://electron-10.example/kaspa/testnet-10/wrpc/borsh', BAD = 'wss://gone.example/kaspa/testnet-10/wrpc/borsh';
  const made = [];                                                     // the node addresses clients were made for, in order ('resolver': the SDK's own lookup)
  const kaspa = { Encoding: { Borsh: 0 },
    Resolver: class { get urls() { return ['https://jake.kaspa.green', 'https://noah.kaspa.blue', 'https://mark.kaspa.green']; } },
    RpcClient: class { constructor(o) { this.url = o.url || 'resolver'; made.push(this.url); } async connect() { if (this.url === BAD) throw new Error('refused'); } async getServerInfo() { return { isSynced: true }; } async disconnect() {} } };
  // two resolver hosts answer as a Cloudflare 52x does in a page: no CORS header, so fetch throws; the third names X, then Y
  const asked = [];
  let turn = 0;
  const fetchFn = async url => { const host = new URL(url).host; asked.push(host); if (host !== 'mark.kaspa.green') throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, json: async () => ({ url: turn++ % 2 ? Y : X }) }; };
  const st = mem();
  const r1 = await H.connectNode(kaspa, 'testnet-10', { storage: st, fetchFn });
  const dead = JSON.parse(st.getItem(H.DEAD_HOSTS_KEY) || '{}');
  ok(r1.url === X && !made.includes('resolver') && dead['jake.kaspa.green'] > Date.now() + H.DEAD_MS - 60000 && dead['noah.kaspa.blue'] && !dead['mark.kaspa.green'],
    'a node is looked up at the resolvers the SDK lists; the two whose lookup failed as a CORS block does are noted dead for an hour, the one that answered is not');
  asked.length = 0; made.length = 0;
  const r2 = await H.connectNode(kaspa, 'testnet-10', { storage: st, fetchFn });
  ok(!asked.includes('jake.kaspa.green') && !asked.includes('noah.kaspa.blue') && made[0] === X && r2.url === X,
    '...the next load skips the dead resolver hosts, and the node that worked last is tried first, at once (asked: ' + [...new Set(asked)].join(', ') + '; made: ' + made.join(', ') + ')');
  const stOld = mem(); stOld.setItem(H.DEAD_HOSTS_KEY, JSON.stringify({ 'jake.kaspa.green': Date.now() - 1, 'noah.kaspa.blue': Date.now() + 60000 }));
  asked.length = 0;
  await H.connectNode(kaspa, 'testnet-10', { storage: stOld, fetchFn });
  ok(asked.includes('jake.kaspa.green') && !asked.includes('noah.kaspa.blue'), '...and a host whose hour has passed is asked again (one still within its hour is not)');
  // NOT A PIN: a remembered node never counts as pinned, for reading or value, and the bar still says the resolver named it
  const rec = { network: 'testnet-10' };
  ok(H.rememberedNodes(st, 'testnet-10').includes(X) && H.pinnedNodes(rec, st).length === 0 && H.valuePins(st, rec).length === 0
    && !!H.valueRefusal({ value: true, pins: H.valuePins(st, rec), nodes: [X, Y] }) && /public resolver/.test(H.nodeSourceNote(null, H.valuePins(st, rec))),
    'a remembered node is no pin: pinnedNodes and valuePins stay empty, value is refused on it, and the bar says one public resolver named both nodes');
  // pinned nodes replace the resolver: no remembered node and no lookup joins their race
  made.length = 0; asked.length = 0;
  const P = 'wss://mine.example/kaspa/testnet-10/wrpc/borsh';
  const rp = await H.connectNode(kaspa, 'testnet-10', { urls: [P], storage: st, fetchFn: async u => { asked.push(u); return fetchFn(u); } });
  ok(rp.url === P && made.join() === P && !asked.length && !H.rememberedNodes(st, 'testnet-10').includes(P), '...with a pin, only the pin is asked (no remembered node, no lookup), and a pin is not remembered as a resolver\'s node');
  // ONE RACE FOR BOTH NODES: the spare is a second, other synced node, from the same race
  const st2 = mem(); turn = 0; made.length = 0;
  let spared = null;
  const first = await new Promise((res, rej) => { H.connectNode(kaspa, 'testnet-10', { storage: st2, fetchFn, attempts: 16, spare: r => { spared = r; } }).then(res, rej); });
  for (let i = 0; i < 50 && spared === null; i++) await new Promise(r => setTimeout(r, 20));
  ok(spared && spared.url !== first.url && [X, Y].includes(spared.url) && made.filter(u => u === first.url).length === 1,
    'the second node comes from the first node\'s own race: another synced node (' + (spared && spared.url) + '), never the first again');
  // a remembered node that no longer connects is forgotten (the race goes on without it)
  const st3 = mem(); H.rememberNode(st3, 'testnet-10', BAD); turn = 0;
  const r3 = await H.connectNode(kaspa, 'testnet-10', { storage: st3, fetchFn });
  ok(r3.url === X && !H.rememberedNodes(st3, 'testnet-10').includes(BAD) && H.rememberedNodes(st3, 'testnet-10').includes(X), 'a remembered node that does not connect is dropped from the list; the one that answered takes its place');
  // without a list of resolvers (an SDK that does not give one) or without storage: the SDK looks up, as before
  made.length = 0;
  const plain = { ...kaspa, Resolver: class {} };
  asked.length = 0; turn = 0;
  const viaList = await H.connectNode(plain, 'testnet-10', { storage: mem(), fetchFn });
  ok(viaList.url === X && asked.length > 0 && asked.every(h => H.PUBLIC_RESOLVERS.some(u => u.endsWith('//' + h))) && H.PUBLIC_RESOLVERS.length === 16 && (await H.connectNode(kaspa, 'testnet-10', { fetchFn })).url === 'resolver',
    'the SDK\'s Resolver hands out no default list, so its sixteen public resolvers are looked up from a copy (PUBLIC_RESOLVERS); without storage, the SDK\'s own resolver as before');

  // THE MIRROR RACES THE GATEWAYS: every source is asked at once; the first whose bytes match the record's hash wins, the rest are aborted
  const code = new TextEncoder().encode('<!doctype html><p>app</p>'), h = await sha256Hex(code), id = 'B'.repeat(43), site = 'https://me.example/kaspa-browser/';
  const aborted = [];
  const net = async (url, o) => {
    if (url.startsWith(site + 'apps/')) { const b = url.endsWith(h + '.html') ? code : new TextEncoder().encode('<p>evil</p>'); return { ok: true, arrayBuffer: async () => b.buffer.slice(0) }; }
    return new Promise((_, no) => o.signal.addEventListener('abort', () => { aborted.push(url); no(Object.assign(new Error('aborted'), { name: 'AbortError' })); }));   // a gateway that hangs
  };
  const t0 = Date.now();
  const got = await fetchApp({ arweave: id, sha256: h, gateways: ['https://arweave.net', 'https://turbo-gateway.com'], mirrors: ['apps/' + h + '.html'] }, { fetchFn: net, base: site });
  await new Promise(r => setTimeout(r, 0));
  ok(got.source === 'me.example (a copy)' && Date.now() - t0 < 1000 && aborted.length === 2,
    'THE FIX (fetch): the copy served with the page answers at once while both gateways hang; it is used after the hash check, and the gateways are aborted (before: each gateway was given 10 s first)');
  const evil = () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode('<p>evil</p>').buffer });
  const fast = async url => (url.startsWith(site) ? evil() : new Promise(r => setTimeout(() => r({ ok: true, arrayBuffer: async () => code.buffer.slice(0) }), 50)));
  const slowGood = await fetchApp({ arweave: id, sha256: h, gateways: ['https://arweave.net'], mirrors: ['apps/x.html'] }, { fetchFn: fast, base: site });
  let wrong = null; try { await fetchApp({ arweave: id, sha256: h, gateways: ['https://arweave.net'], mirrors: ['apps/x.html'] }, { fetchFn: async () => evil(), base: site }); } catch (e) { wrong = e.message; }
  ok(slowGood.source === 'arweave.net' && /arweave\.net: the code does not match its record/.test(wrong || '') && /\(a copy\): the code does not match/.test(wrong || ''),
    '...a faster source with other code never wins: the slower gateway with the right bytes does; with other code everywhere, nothing runs and each source is named');
  const fs = await import('node:fs');
  const loaderSrc = fs.readFileSync(new URL('../src/browser/loader.js', import.meta.url), 'utf8');
  ok(/if \(rec\.lane\) prepChain\(rec\)\.catch/.test(loaderSrc) && loaderSrc.indexOf('if (rec.lane) prepChain(rec)') < loaderSrc.indexOf('await fetchApp(rec') && /await prepChain\(rec\)/.test(loaderSrc),
    'the loader starts the chain side (SDK, nodes, reference header, light client) before fetching the code, and the app\'s \'ready\' awaits it');
}

console.log(fails ? fails + ' FAILED' : 'all checks passed');
process.exit(fails ? 1 : 0);
