// The lane archive reader (src/chain/lanearchive.js), offline, with the real Kaspa SDK (public/kaspa): which archives a record lists, and the checks an
// item must pass before any of its blocks are read (the format, the application, the key, the signature, the end, the link to the item before), on
// items made here. A positive round trip needs a real lane proof at an item's last block, which no public fixture holds yet: the port was checked against
// the writer it reads (KaspaVerse's) on a recorded slice of real testnet history, outside this repository (30 Nov 2026: 27 lane blocks in 4 items read
// back exactly, replayed to the same lane tip, and six kinds of forged item refused). Run: npm test
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { webcrypto, randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const { archivesOf, archiveMessage, openArchiveItem, linkProblem, createArchiveReader, kaspaVerifier, ARCHIVE_APP } = await import('../src/chain/lanearchive.js');
const { createLaneSource } = await import('../src/chain/lanefeed.js');
const { sha256 } = await import('@noble/hashes/sha2');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const NET = 'testnet-10', SUB = '73fac52e00000000000000000000000000000000', GAME = '2026-11-28T23:46:42.270Z';
const key = () => { const p = new k.PrivateKey(randomBytes(32).toString('hex')); return { hex: p.toString(), addr: p.toKeypair().toAddress(NET).toString() }; };
const archiver = key(), stranger = key();
const kaspaVerify = kaspaVerifier(k);
const hex = (n, len = 64) => n.toString(16).padStart(len, '0');
const hexOf = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

// ---- 1. which archives a record lists
{
  const rec = { created: GAME, lane: { archives: [{ gateway: 'https://arweave.net', by: [archiver.addr] }, { gateway: 'http://insecure.example', by: [archiver.addr] },
    { gateway: 'https://x.example', by: ['not an address'] }, { gateway: 'https://y.example', by: [archiver.addr], world: 'other', app: 'Mine' }] } };
  const a = archivesOf(rec);
  ok(a.length === 2 && a[0].game === GAME && a[0].app === ARCHIVE_APP && a[1].game === 'other' && a[1].app === 'Mine', 'a record lists archives by gateway (https only) and the Kaspa keys whose items it reads; the world defaults to the record\'s `created`');
  ok(archivesOf({ created: GAME, lane: {} }).length === 0 && archivesOf(null).length === 0, 'no archives listed: none read');
}

// ---- 2. an item's checks, on items made here
const block = (n, extra = {}) => ({ hash: hex(0xb000 + n), daaScore: String(1000 + n * 10), blueScore: String(900 + n * 10), parentTimestamp: '1', parentSeqCommit: hex(7),
  txs: [{ transactionId: hex(0xa000 + n), mergeIndex: 1, tx: { version: 1 } }], ...extra });
function item({ by = archiver, signAs = by, game = GAME, sub = SUB, n = 0, prev = null, after = { hash: hex(1), daa: '999' }, blocks = [block(1), block(2)], end = { hash: hex(0xdead) }, lane = { tip: hex(9), blue: '920' }, tamper = null } = {}) {
  const content = JSON.stringify({ v: 1, game, sub, n, prev, after, startLane: null, blocks, mh: {}, end, lane });
  const last = blocks[blocks.length - 1];
  const sig = k.signMessage({ message: archiveMessage({ game, sub, n, prev, afterHash: after.hash, lastHash: last.hash, lastDaa: String(last.daaScore), tip: lane.tip, contentHash: hexOf(sha256(new TextEncoder().encode(content))) }), privateKey: signAs.hex });
  const o = { t: 'arlane', content: tamper ? tamper(content) : content, by: by.addr, sig };
  return Uint8Array.from(zlib.gzipSync(JSON.stringify(o)));
}
const refusal = async (bytes, opts = {}) => { try { await openArchiveItem(bytes, { id: 'x', kaspa: k, game: GAME, sub: SUB, trusted: [archiver.addr], kaspaVerify, targetOk: () => true, ...opts }); return null; } catch (e) { return e; } };
{
  let e = await refusal(Uint8Array.from(zlib.gzipSync('not json')));
  ok(e && e.lie && /not one/.test(e.message), 'something that is not an archive item: refused');
  e = await refusal(item({ game: 'another world' }));
  ok(e && e.lie && /another application/.test(e.message), 'an item of another application (or another lane): refused');
  e = await refusal(item({ by: stranger }));
  ok(e && e.lie && /does not name/.test(e.message), 'an item by a key the record does not name: refused');
  e = await refusal(item({ by: archiver, signAs: stranger }));
  ok(e && e.lie && /signature/.test(e.message), 'an item whose signature is not the named key\'s: refused');
  e = await refusal(item({ tamper: c => c.replace('"mergeIndex":1', '"mergeIndex":2') }));
  ok(e && e.lie && /signature/.test(e.message), 'an item changed after it was signed: refused');
  e = await refusal(item({ blocks: [block(2), block(1)] }));
  ok(e && e.lie && /out of order/.test(e.message), 'blocks out of order: refused');
  e = await refusal(item());
  ok(e && e.lie && /does not end on a proof/.test(e.message), 'an item signed by the right key whose end is not a lane proof at its last block: refused (the key vouches for nothing)');
  e = await refusal(item({ end: { hash: hex(0xb002), header: { version: 1 }, parentHash: hex(5), parentHeader: {} } }));
  ok(e && e.lie && /last block/.test(e.message), 'an end whose header does not hash to the block (no real proof of work): refused');
}

// ---- 3. the chain of items: no gap, no other start
{
  const prev = { id: 'P'.repeat(43), n: 4, last: { hash: hex(50), daaScore: '5000' }, lane: { tip: hex(9), blue: '920' } };
  const next = { prev: prev.id, n: 5, after: { hash: hex(50), daa: '5000' }, startLane: { tip: hex(9), blue: '920' } };
  ok(linkProblem(prev, next) === null, 'an item that starts where the one before it ended, from its lane state, follows it');
  ok(/does not link/.test(linkProblem(prev, { ...next, prev: 'Q'.repeat(43) })), '  one naming another item before it does not');
  ok(/sequence/.test(linkProblem(prev, { ...next, n: 7 })), '  one out of sequence does not');
  ok(/gap/.test(linkProblem(prev, { ...next, after: { hash: hex(51), daa: '5010' } })), '  a GAP (starting after another block) does not');
  ok(/lane state/.test(linkProblem(prev, { ...next, startLane: { tip: hex(8), blue: '920' } })), '  one starting from another lane state does not');
}

// ---- 4. the reader passes over items that fail, answers as a feed, and an archive that has nothing is not a liar: the source moves on
{
  const store = new Map();
  const put = (id, bytes, tags) => store.set(id, { id, bytes, tags: [...tags, { name: 'App-Name', value: ARCHIVE_APP }, { name: 'Kind', value: 'lane-archive' }, { name: 'Game', value: GAME }, { name: 'Lane', value: SUB }, { name: 'By', value: archiver.addr }] });
  put('A'.repeat(43), item(), [{ name: 'Day', value: '0' }, { name: 'After-Daa', value: '999' }, { name: 'Last-Daa', value: '1020' }]);
  const fetchFn = async (url, opt = {}) => {
    const u = new URL(url);
    if (u.pathname === '/graphql') {
      const { variables } = JSON.parse(opt.body);
      const edges = [...store.values()].filter(it => variables.tags.every(f => it.tags.some(t => t.name === f.name && f.values.includes(t.value)))).map(it => ({ node: { id: it.id, tags: it.tags } }));
      return { ok: true, status: 200, json: async () => ({ data: { transactions: { edges } } }) };
    }
    const it = store.get(u.pathname.replace('/raw/', ''));
    return it ? { ok: true, status: 200, arrayBuffer: async () => it.bytes.slice().buffer } : { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
  };
  const r = createArchiveReader({ kaspa: k, gateway: 'https://gw.test/', game: GAME, sub: SUB, trusted: [archiver.addr], kaspaVerify, targetOk: () => true, fetchFn });
  let e = null; try { await r.answer([hex(1)], 1005); } catch (x) { e = x; }
  ok(e && e.status === 409 && r.stats.refused === 1, 'the reader passes over an item that fails its checks (refused ' + r.stats.refused + '), and says it does not hold the start');
  const res = await r.fetchImpl('arweave:https://gw.test/lane?have=' + hex(1) + '&daa=1005');
  ok(!res.ok && res.status === 409 && /none of those blocks/.test(await res.text()), 'shaped like fetch() for the feed reader: a status and a JSON error');
  // through createLaneSource, as host.js uses it: after the feeds, the archive; neither holds it, so the node is read. Not a lie: nobody is banned.
  const nodeCalls = [];
  const node = { url: 'node', getVirtualChainFromBlockV2: async a => { nodeCalls.push(a); return { removedChainBlockHashes: [], chainBlockAcceptedTransactions: [] }; } };
  const src = createLaneSource({ kaspa: k, node, feeds: [{ url: r.url, fetchImpl: r.fetchImpl }], subnetworkId: SUB, network: NET, start: { hash: hex(1), daa: '1005' }, targetOk: () => true });
  await src.getVirtualChainFromBlockV2({ startHash: hex(1) });
  ok(src.stats.using === 'node' && src.stats.fails === 1 && src.stats.lies === 0 && nodeCalls.length === 1, 'createLaneSource takes an archive as { url, fetchImpl }; one without the blocks hands over to the node, not called a liar');
}

// ---- an item's mining proofs: headers stored once (mh), parent paths by hash, previous transactions passed through as from a feed
{
  const { itemBlocks } = await import('../src/chain/lanearchive.js');
  const M = hex(0xaa), A = hex(0xbb), prev = { version: 1, inputs: [], outputs: [] };
  const c = { mh: { [M]: { daaScore: '1' }, [A]: { daaScore: '2' } }, blocks: [{ hash: A, txs: [{ transactionId: hex(3), mined: { block: M, index: 0, path: [], links: [A] }, prev0: prev }, { transactionId: hex(4) }] }] };
  const b = itemBlocks(c)[0];
  ok(b.txs[0].mined.header.daaScore === '1' && b.txs[0].mined.links[0].hash === A && b.txs[0].mined.links[0].header.daaScore === '2' && b.txs[0].prev0 === prev && !b.txs[1].mined,
    "an archive item's mining proofs get their headers and parent paths from the item's header store; previous transactions pass through as from a feed");
}

// ---- the minimal writer (fifteenth review, lanearchive.js writeArchiveItem; tools/archive-write.mjs): its items are signed and tagged as the reader
// expects. Without a real lane proof at the end (no public fixture holds one) they are refused at the end check and nowhere before it, as the
// test's own items above are.
{
  const { writeArchiveItem } = await import('../src/chain/lanearchive.js');
  const blocks = [block(1), block(2)], after = { hash: hex(1), daa: '999' }, lane = { tip: hex(9), blue: '920' };
  const w = writeArchiveItem ? await writeArchiveItem({ kaspa: k, privateKey: archiver.hex, by: archiver.addr, game: GAME, sub: SUB, n: 0, after, blocks, end: { hash: hex(0xdead) }, lane }) : null;
  const e = w ? await refusal(w.bytes) : null;
  const tag = n => (w ? (w.tags.find(t => t.name === n) || {}).value : null);
  ok(!!w && e && e.lie && /does not end on a proof/.test(e.message) && tag('Last-Hash') === blocks[1].hash && tag('Last-Daa') === '1020' && tag('By') === archiver.addr && tag('Kind') === 'lane-archive' && tag('Day') === '0',
    'THE WRITER: an item it writes passes the reader\'s format, key and signature checks and is held only to its end (here no lane proof), with the tags the reader searches by');
  const tampered = w ? Uint8Array.from(zlib.gzipSync(JSON.stringify({ ...JSON.parse(zlib.gunzipSync(w.bytes)), by: stranger.addr }))) : null;
  const e2 = tampered ? await refusal(tampered) : null;
  ok(!!e2 && e2.lie && /does not name/.test(e2.message), '...and the reader trusts no writer: the same item claimed by a key the record does not list is refused');
}

console.log(fails ? fails + ' FAILED' : 'all lane archive checks passed');
process.exit(fails ? 1 : 0);
