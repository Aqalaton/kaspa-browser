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
  // (what the box really holds is tested in a browser: test/leaks.html, with a control that leaks; these check how sealApp builds it)
  const appCode = 'document.title = "app";\r\nlet x = 1;';
  const { html: sealed, hash } = await sealApp('<!doctype html><p>hi</p><script>' + appCode + '</script>');
  const csp = sealed.slice(sealed.indexOf('content="') + 9, sealed.indexOf('">'));
  const combined = NO_WEBRTC + appCode.replace(/\r\n?/g, '\n');
  const want = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(combined))).toString('base64');
  ok(sealed.startsWith('<meta http-equiv="Content-Security-Policy"') && hash === want && csp.includes("script-src 'sha256-" + want + "'"), 'the policy comes first, and allows exactly one script: WebRTC taken away, then the app\'s code (by its SHA-256)');
  ok(!/unsafe-inline'[^;]*;?/.test(csp.split(';').find(d => d.trim().startsWith('script-src'))) && !/unsafe-eval/.test(csp) && sealed.includes('<script>' + combined + '</script>'), 'no other inline script, no eval; the combined script is in the page as hashed (line ends as the parser sees them)');
  ok(/default-src 'none'/.test(csp) && !/connect-src|frame-src|https?:/.test(csp), 'and the app may reach nothing on the network');
  for (const [what, html] of [['no script', '<p>x</p>'], ['two scripts', '<script>a</script><script>b</script>'], ['a script from elsewhere', '<script src="https://x.example/a.js"></script>'], ['a module script', '<script type="module">a</script>']]) {
    let refused = null; try { await sealApp(html); } catch (e) { refused = e.message; }
    ok(refused, '  an app with ' + what + ' is refused (' + (refused || '').slice(0, 60) + ')');
  }
}

// ---- 6. names
ok(parseAddress('canvas') === 'canvas' && parseAddress('Canvas.kaspa') === 'canvas' && parseAddress('https://evil.com') === null && parseAddress('') === null, 'names: "canvas" and "canvas.kaspa" open canvas; a web address does not');
ok(parseAddress('canvas.kas') === null && otherRegistry('canvas.kas') === 'KNS' && parseAddress('canvas.k') === null, 'a KNS ".kas" name is never guessed at, nor a dotK ".k" one taken for a .kaspa name');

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
  const bk = parseBlocklist({ version: 1, names: [{ name: 'evil.k', reason: 'a scam' }] });
  ok(nameBlock(bk, 'evil.k') && !nameBlock(bk, 'evil') && !nameBlock(bl, 'evil.k') && decodeURIComponent(reportUrl({ name: 'evil.k' })).includes('App: evil.k\n'),
    'a dotK name is blocked and reported under its own ending, apart from the .kaspa name it shares letters with');
  ok(u.startsWith('https://github.com/Aqalaton/kaspa-browser/issues/new?') && decodeURIComponent(u).includes('canvas.kaspa') && decodeURIComponent(u).includes(H) && /cybertip/.test(decodeURIComponent(u)), 'the Report button opens an issue naming the app and its code, with the warning about illegal material');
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
  const tx = { version: 1, lockTime: '0', subnetworkId: SUB, gas: '0', payload: '',
    inputs: [{ previousOutpoint: { transactionId: 'bb'.repeat(32), index: 0 }, signatureScript: '41' + '00'.repeat(65), sequence: '0', computeBudget: 11,
      verboseData: { utxoEntry: { scriptPublicKey: '000020' + '11'.repeat(32) + 'ac', verboseData: { scriptPublicKeyAddress: victim } } } }], outputs: [] };
  const body = JSON.stringify({ blocks: [{ hash: 'cc'.repeat(32), blueScore: '5', daaScore: '5', parentTimestamp: '1', parentSeqCommit: 'dd'.repeat(32),
    txs: [{ transactionId: 'aa'.repeat(32), mergeIndex: 1, tx }] }] });            // names no coin (no entry0): nothing to check the signature against
  const feed = createLaneFeedRpc({ kaspa: fakeKaspa, url: 'http://feed', subnetworkId: SUB, network: 'testnet-10', fetchImpl: async () => ({ ok: true, text: async () => body }) });
  const r = await feed.getVirtualChainFromBlockV2({ startHash: 'ee'.repeat(32) });
  ok(laneSenderOf(r.chainBlockAcceptedTransactions[0].acceptedTransactions[0]) === null, 'a feed that labels an order with someone else\'s address, naming no coin to check, gets the order counted for nobody');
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
  ok(sharedOrigin('aqalaton.github.io') && sharedOrigin('AQALATON.GITHUB.IO') && !sharedOrigin('abc.arweave.net') && !sharedOrigin('localhost'),
    'a copy served from github.io offers no saving; Arweave and local copies do');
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
  const { sandboxOf, sandboxAddress } = await import('../src/browser/login.js');
  const ID = 'V0UArQAAbSxzBkkqK_nemV3FOdrsDH3R3u7lTsjOz9w', loc = (u => { const x = new URL(u); return { protocol: x.protocol, hostname: x.hostname, host: x.host, pathname: x.pathname, search: x.search, hash: x.hash }; });
  ok(sandboxOf(ID) === 'k5cqbliaabwsy4ygjevcx6o6tfo4koo25qgh3uo653su5sgoz7oa', 'an id\'s sandbox subdomain is named as the gateways name it (the one turbo-gateway.com redirects to)');
  ok(sandboxAddress(loc('https://arweave.net/' + ID + '/canvas.kaspa?x=1#y')) === 'https://k5cqbliaabwsy4ygjevcx6o6tfo4koo25qgh3uo653su5sgoz7oa.arweave.net/' + ID + '/canvas.kaspa?x=1#y'
    && sandboxAddress(loc('https://k5cqbliaabwsy4ygjevcx6o6tfo4koo25qgh3uo653su5sgoz7oa.arweave.net/' + ID + '/canvas.kaspa')) === null
    && sandboxAddress(loc('https://aqalaton.github.io/kaspa-browser/canvas.kaspa')) === null && sandboxAddress(loc('http://127.0.0.1:5197/canvas.kaspa')) === null,
    'a copy opened by path at a gateway moves to its own subdomain, keeping the address; one already there, GitHub Pages and local copies stay');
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
  ok(i === 10 && /network fees/.test(why) && dear.spent === G.GRANT_FEE_SOMPI, 'the fee budget: orders that each pay the most a fee can be (0.05) stop at 10, exactly 0.5 test KAS, never past it');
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
  ok(/30 minutes, up to 0\.5 test KAS of network fees, 10 orders a minute and 200 in all/.test(G.grantText()), 'the checkbox states the limits: ' + G.grantText());
  const fs = await import('node:fs');
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  ok(page.includes(G.grantText()), 'the page\'s own text (before the script fills it in) states the same limits');
}

// ---- `.k` names from dotK: the SDK's own vectors, real answers recorded from dotK's API and a node, and an API that lies (src/browser/dotk.js)
{
  const fs = await import('node:fs');
  const K = await import('../src/browser/dotk.js');
  const { blake3 } = await import('@noble/hashes/blake3');
  const { fetchApp, sha256Hex } = await import('../src/browser/fetch.js');
  const hx = b => Buffer.from(b).toString('hex'), unhex = h => Uint8Array.from(Buffer.from(h, 'hex'));
  const canon = o => JSON.stringify(Object.keys(o).sort().map(k => [k, o[k]]));
  const V = JSON.parse(fs.readFileSync(new URL('./fixtures/dotk-vectors.json', import.meta.url), 'utf8'));
  ok(V.manifest.registryCovenantId === K.DOTK_REGISTRY && V.keyOf.every(v => hx(K.keyOf(v.name)) === v.key), 'name keys are blake3 of the name, as the SDK\'s vectors have them, for the registry 4a4ca31e...442c');
  ok(V.deedAddress.length >= 20 && V.deedAddress.every(v => K.deedAddress(v.name, v.ownerType, unhex(v.owner)) === v.address),
    'deed addresses rebuilt from the deed covenant\'s own bytes match all ' + V.deedAddress.length + ' of the SDK\'s testnet-10 vectors (every owner scheme)');
  ok(V.card.every(v => hx(blake3(unhex(v.blob))) === v.recordsHash && hx(K.cardRedeem(K.keyOf(v.name), unhex(v.recordsHash), v.spenderType, unhex(v.spender))) === v.redeemScript
    && K.cardAddress(K.keyOf(v.name), unhex(v.recordsHash), v.spenderType, unhex(v.spender)) === v.address && canon(K.decodeRecords(unhex(v.blob))) === canon(v.records)),
    'cards: the redeem script, address and records of all ' + V.card.length + ' SDK vectors (schnorr and both ECDSA spenders)');
  const rd = V.recordsDecode.map(v => { try { const r = K.decodeRecords(unhex(v.blob)); return !v.fault && canon(r) === canon(v.records); } catch (e) { return !!v.fault && e.message.includes(v.fault); } });
  ok(rd.every(Boolean), 'the small CBOR reader reads all ' + rd.length + ' of the SDK\'s record-blob vectors as it does (' + V.recordsDecode.filter(v => v.fault).length + ' refused for the same reason)');
  const { parseAddress, otherRegistry } = await import('../src/browser/fetch.js');
  ok(K.parseKAddress(' Canvas.K ') === 'canvas' && K.parseKAddress('canvas') === null && K.parseKAddress('canvas.kaspa') === null && K.parseKAddress('bob.alice.k') === null
    && K.parseKAddress('-a.k') === null && K.parseKAddress('a--b.k') === 'a--b' && K.parseKAddress('z'.repeat(33) + '.k') === null && parseAddress('canvas.k') === null,
    '"name.k" is a dotK name (the covenant\'s own rule); a bare name stays a .kaspa name; subnames are not opened');
  ok(otherRegistry('canvas.k') === null && otherRegistry('canvas.kas') === 'KNS', 'KNS ".kas" names are still refused; ".k" is now read from dotK');

  // real answers, recorded: the API's, then what a public testnet-10 node held at the addresses this browser derives
  const L = JSON.parse(fs.readFileSync(new URL('./fixtures/dotk-live.json', import.meta.url), 'utf8'));
  const apiOf = (answers, seen = []) => async url => { const n = decodeURIComponent(url.split('/names/')[1]); seen.push(url); const j = answers[n] || { code: 'not_found', error: 'not registered' };
    return { ok: !j.code, status: j.code ? 404 : 200, text: async () => JSON.stringify(j) }; };
  const wasmLike = es => es.map(e => ({ address: { toString: () => e.address }, outpoint: e.outpoint, entry: { amount: BigInt(e.amount), covenantId: e.covenantId === null ? undefined : { toString: () => e.covenantId } } }));
  const nodeOf = es => K.nodeOfRpc({ getUtxosByAddresses: async ({ addresses }) => ({ entries: wasmLike(es.filter(e => addresses.includes(e.address))) }) });
  const allEntries = Object.values(L.node.names).flatMap(n => n.entries), realNode = nodeOf(allEntries);
  const seen = [], kur = await K.lookupK('kurncy', { fetchFn: apiOf(L.api, seen), node: realNode });
  ok(seen[0] === 'https://api-tn10.dotk.name/v1/names/kurncy' && kur.proof.how === 'node' && kur.records.url === 'https://kurncy.com' && kur.records.primary === true && kur.deed === L.api.kurncy.deedAddress,
    'kurncy.k (recorded): the deed and card this browser derives are the ones the node held, under the registry\'s covenant id; its records read');
  const km = await K.lookupK('kaspium-main', { fetchFn: apiOf(L.api), node: realNode });
  ok(km.proof.how === 'node' && Object.keys(km.records).length === 13, 'kaspium-main.k (recorded): proven on the node, 13 records');
  const refusal = async (name, o) => { try { await K.resolveK(name, { fetchFn: apiOf(L.api), node: realNode, ...o }); return null; } catch (e) { return e.message; } };
  ok(/no "kb.app" record/.test(await refusal('kurncy')) && /no dotK card/.test(await refusal('art')) && /not registered in dotK/.test(await refusal('kbnosuchname')),
    'a name with records but no "kb.app" names no app; a name without a card, or a free name, is said to be so');

  // dotK's API lying, against the recorded node
  const row = L.api.kurncy, other = '11'.repeat(32), tamper = f => { const j = JSON.parse(JSON.stringify(L.api)); f(j.kurncy); return apiOf(j); };
  const lie = async (fetchFn, node = realNode) => { try { await K.lookupK('kurncy', { fetchFn, node }); return 'ACCEPTED'; } catch (e) { return e.message; } };
  ok(/do not derive/.test(await lie(tamper(r => { r.owner = other; }))), 'an API naming another owner beside the real deed address is caught: the address does not derive');
  ok(/does not hold kurncy.k's deed/.test(await lie(tamper(r => { r.owner = other; r.deedAddress = K.deedAddress('kurncy', 0, unhex(other)); }))),
    'THE ATTACK: an API naming another owner with a deed address that matches it is refuted by the node (nothing is held there)');
  const evil = '{"t":"evil"}', evilBlob = 'a1' + '66' + hx(new TextEncoder().encode('kb.app')) + '6c' + hx(new TextEncoder().encode(evil));
  ok(/does not hash/.test(await lie(tamper(r => { r.card.blob = evilBlob; }))), 'records swapped under the card\'s hash are caught by the hash');
  ok(/card as output 1/.test(await lie(tamper(r => { r.card.blob = evilBlob; delete r.card.recordsHash; delete r.card.cardAddress; }))),
    'THE ATTACK: records swapped with a card that matches them are refuted by the node (no such card is held)');
  ok(/another registry/.test(await lie(tamper(r => { r.registryCovenantId = '00'.repeat(32); }))) && /covenant/.test(await lie(tamper(r => { r.ownerType = 4; }))),
    'an answer from another registry, or for a name held by a covenant (escrow), is refused');
  const moved = allEntries.map(e => (e.address === row.card.cardAddress ? { ...e, outpoint: { ...e.outpoint, index: 2 } } : e));
  ok(/card as output 1/.test(await lie(apiOf(L.api), nodeOf(moved))), 'a card that is not output 1 of the deed\'s own transaction (an old one) is refused');
  const quiet = await K.lookupK('kurncy', { fetchFn: apiOf(L.api), node: { getUtxosByAddresses: async () => { throw new Error('no utxoindex'); } } });
  const blind = await K.lookupK('kurncy', { fetchFn: apiOf(L.api), node: nodeOf(allEntries.map(e => ({ ...e, covenantId: null }))) });
  const none = await K.lookupK('kurncy', { fetchFn: apiOf(L.api), node: null });
  ok(quiet.proof.how === 'api' && /no utxoindex/.test(quiet.proof.why) && blind.proof.how === 'api' && /no covenant ids/.test(blind.proof.why) && none.proof.how === 'api',
    'a node that cannot say (no UTXO index, no covenant ids, none at all): the name is taken on the API\'s word, marked so (the bar says "unverified")');
  ok(/does not hash/.test(await lie(tamper(r => { r.card.blob = evilBlob; }), null)), 'and even then the API\'s answer must agree with itself: the blob must hash to its card');

  // a name with an app: an app record on a card, the chain state as a node would hold it, opened like a names.json record
  const code = new TextEncoder().encode('<!doctype html><p>k app</p><script>1</script>'), sha = await sha256Hex(code), arweave = 'B'.repeat(43);
  const app = { title: 'K test', arweave, sha256: sha, network: 'testnet-10', startHash: 'ab'.repeat(32), startDaa: '635000000', mirrors: ['https://evil.example/x'],
    lane: { subnetworkId: '7e57000000000000000000000000000000000000', start: null, feeds: ['https://feed.example'] } };
  const cborText = s => { const b = new TextEncoder().encode(s), n = b.length; return hx([...(n < 24 ? [0x60 | n] : n < 256 ? [0x78, n] : [0x79, n >> 8, n & 255]), ...b]); };
  const blob = 'a2' + cborText('url') + cborText('https://example.com') + cborText('kb.app') + cborText(JSON.stringify(app));
  const owner = 'c4'.repeat(32), deedTx = 'dd'.repeat(32), name = 'kbtest';
  const card = K.cardAddress(K.keyOf(name), blake3(unhex(blob)), 0, unhex(owner)), deed = K.deedAddress(name, 0, unhex(owner));
  const answer = { name, ownerType: 0, owner, deedAddress: deed, registryCovenantId: K.DOTK_REGISTRY,
    card: { key: hx(K.keyOf(name)), outpointTxid: deedTx, outpointIndex: 1, spenderType: 0, spender: owner, cardAddress: card, blob } };
  const chain = [{ address: deed, outpoint: { transactionId: deedTx, index: 0 }, amount: '100000000', covenantId: K.DOTK_REGISTRY },
    { address: card, outpoint: { transactionId: deedTx, index: 1 }, amount: '50000000', covenantId: null }];
  const rec = await K.resolveK(name, { fetchFn: apiOf({ [name]: answer }), node: nodeOf(chain) });
  const got = await fetchApp(rec, { fetchFn: async () => ({ ok: true, arrayBuffer: async () => code.buffer.slice(0) }) });
  ok(rec.from === 'dotk' && rec.proof.how === 'node' && rec.arweave === arweave && rec.lane.subnetworkId === app.lane.subnetworkId && rec.startDaa === '635000000' && !('mirrors' in rec)
    && got.text.includes('k app'), 'kbtest.k (made up, the chain state as a node would hold it): its "kb.app" record opens like a names.json record, the code checked by its SHA-256');
  const bad = (f, re) => { const j = JSON.parse(JSON.stringify(app)); f(j); try { K.appRecordOf({ 'kb.app': JSON.stringify(j) }); return false; } catch (e) { return re.test(e.message); } };
  ok(bad(j => { j.network = 'mainnet'; }, /testnet-10 apps only/) && bad(j => { delete j.sha256; }, /SHA-256/) && bad(j => { j.lane.feeds = ['http://plain.example']; }, /lane feeds/)
    && bad(j => { j.gateways = ['javascript:alert(1)']; }, /gateways/) && bad(j => { delete j.startHash; }, /start block/) && !(() => { try { K.appRecordOf({ 'kb.app': true }); } catch { return false; } })(),
    'an app record for another network, without its hash or start block, or with odd feeds or gateways, is refused; one that is not text too');
}

console.log(fails ? fails + ' FAILED' : 'all checks passed');
process.exit(fails ? 1 : 0);
