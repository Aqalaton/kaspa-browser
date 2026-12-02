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

// ---- ON GITHUB (2 Dec 2026): an archive kept in a git repository and read through raw.githubusercontent.com (createGithubArchiveReader), on REAL
// testnet-10 history: the retired canvas lane's 16 lane blocks (test/fixtures/canvas-old-lane.json.gz), which no node keeps any more, so its items
// are UNPROVEN (end: null). Written here as tools/archive-github.mjs writes them, signed by a test key.
const GH = await import('../src/chain/lanearchive.js');
const { laneKeyOf, createLaneFeedRpc } = await import('../src/chain/lanefeed.js');
const fx = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'test/fixtures/canvas-old-lane.json.gz'))).toString('utf8'));
const RAW = 'https://raw.githubusercontent.com/kaspabrowser/lane-archive/main/lanes/' + fx.sub + '/';
const INDEX = RAW + 'index.json';
{
  const good = { created: GAME, lane: { archives: [{ index: INDEX, by: [archiver.addr] }] } };
  const a = GH.archivesOf(good);
  ok(a.length === 1 && a[0].index === INDEX && !a[0].gateway && a[0].game === GAME, 'a record may list an archive on GitHub by its index.json on raw.githubusercontent.com');
  const bad = ['https://github.com/kaspabrowser/lane-archive/blob/main/lanes/x/index.json', 'http://raw.githubusercontent.com/a/b/main/index.json',
    'https://raw.githubusercontent.com.evil.example/a/b/main/index.json', 'https://gist.githubusercontent.com/a/b/raw/index.json', 'https://raw.githubusercontent.com/a/b/main/x/../index.json',
    'https://raw.githubusercontent.com/a/b/main/lanes/other.json', 'https://evil.example/raw.githubusercontent.com/a/b/main/index.json', 'https://raw.githubusercontent.com/a/b/main/index.json?x=1'];
  ok(bad.every(u => GH.archivesOf({ created: GAME, lane: { archives: [{ index: u, by: [archiver.addr] }] } }).length === 0),
    '...and nothing else: not github.com, http, a look-alike host, another githubusercontent host, a path climbing out, another file, or a query');
  let threw = null; try { GH.createGithubArchiveReader({ kaspa: k, index: 'https://example.com/index.json', game: GAME, sub: SUB, trusted: [archiver.addr], kaspaVerify }); } catch (e) { threw = e; }
  ok(!!threw, 'the reader itself refuses an index anywhere but raw.githubusercontent.com');
}
// the items, cut where the lane restarts (only an item's first block may), and an index, as tools/archive-github.mjs writes them
async function writeGithubArchive({ signer = archiver, blocks = fx.blocks } = {}) {
  const laneKey = laneKeyOf(k, fx.sub), groups = [];
  let cur = null, g = [];
  for (const b of blocks) {
    if (g.length && (!cur || BigInt(cur.blue) < BigInt(b.blueScore) - 432000n)) { groups.push(g); g = []; }
    g.push(b); cur = GH.rebuildArchive(k, laneKey, cur, [b]);
  }
  groups.push(g);
  const files = new Map(), items = [];
  let startLane = null, after = { hash: fx.startHash, daa: fx.startDaa }, prev = null;
  for (const [n, grp] of groups.entries()) {
    const lane = GH.rebuildArchive(k, laneKey, startLane, grp), last = grp[grp.length - 1];
    const w = await GH.writeArchiveItem({ kaspa: k, privateKey: signer.hex, by: signer.addr, game: GAME, sub: fx.sub, n, prev, after, startLane, blocks: grp, end: null, lane });
    const id = hexOf(sha256(w.bytes)), file = grp[0].daaScore + '-' + last.daaScore + '.json.gz';
    files.set(RAW + file, w.bytes);
    items.push({ n, id, file, prev, after, lastHash: last.hash, lastDaa: String(last.daaScore), proven: false });
    prev = id; startLane = lane; after = { hash: last.hash, daa: String(last.daaScore) };
  }
  const index = { v: 1, sub: fx.sub, world: GAME, start: { hash: fx.startHash, daa: fx.startDaa }, by: [signer.addr], items, seen: { hash: fx.seen.hash, daa: String(fx.seen.daaScore) } };
  files.set(INDEX, new TextEncoder().encode(JSON.stringify(index)));
  return { files, index, groups };
}
const served = files => async u => { const b = files.get(String(u)); return b ? { ok: true, status: 200, arrayBuffer: async () => b.slice().buffer } : { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }; };
const ghReader = (files, opts = {}) => GH.createGithubArchiveReader({ kaspa: k, index: INDEX, game: GAME, sub: fx.sub, trusted: [archiver.addr], kaspaVerify, targetOk: () => true, fetchFn: served(files), ...opts });
const gh = await writeGithubArchive();
{
  const r = ghReader(gh.files);
  const a = await r.answer([fx.startHash], Number(fx.startDaa));
  const lane = a.blocks.filter(b => b.txs.length), tail = a.blocks[a.blocks.length - 1];
  ok(gh.groups.length === 2 && lane.length === 16 && lane.map(b => b.hash).join() === fx.blocks.map(b => b.hash).join() && r.stats.items === 2 && r.stats.unproven === 2 && r.stats.refused === 0,
    'GITHUB: the reader accepts the items served from raw.githubusercontent.com: 16 real lane blocks in ' + gh.groups.length + ' items (the lane restarts once), both unproven (no lane proof can be had for them)');
  ok(!tail.txs.length && tail.hash === fx.seen.hash && r.url === 'archive:' + INDEX, '...and ends with the newest chain block its writer saw (`seen`), as a feed ends, so the lane is read on from a block nodes keep');
  let e2 = null; try { await r.answer([lane[15].hash, fx.seen.hash]); } catch (x) { e2 = x; }
  ok(e2 && e2.status === 404, '...after which the archive says it ends (404): the source moves on to the node');
  // the same blocks pass a feed's checks: ids, senders, mining proofs (orders from outside coins with no parent path: old, so taken on work alone)
  const f = createLaneFeedRpc({ kaspa: k, url: r.url, subnetworkId: fx.sub, network: NET, fetchImpl: r.fetchImpl, start: { hash: fx.startHash, daa: fx.startDaa }, targetOk: () => true, olderThanKept: async () => true });
  const v = await f.getVirtualChainFromBlockV2({ startHash: fx.startHash });
  ok(v.chainBlockAcceptedTransactions.filter(c => c.laneCtx).length === 16 && f.stats.txs === 16 && f.stats.mined + f.stats.chained === 16, '...and read as a feed, all 16 orders pass the feed checks (ids; senders proven mined or by an earlier lane coin): ' + JSON.stringify({ mined: f.stats.mined, chained: f.stats.chained }));
}
{
  // TAMPERED: one paint's colour changed in an item's file, the index left as it was
  const tamper = bytes => { const o = JSON.parse(zlib.gunzipSync(Buffer.from(bytes)).toString('utf8')); o.content = o.content.replace('"payload":"504d4d4f317b2274223a227061696e74222c2278223a372c2279223a372c2263223a317d"', '"payload":"504d4d4f317b2274223a227061696e74222c2278223a372c2279223a372c2263223a327d"'); return Uint8Array.from(zlib.gzipSync(JSON.stringify(o))); };
  const f0 = RAW + gh.index.items[0].file, bad = tamper(gh.files.get(f0));
  ok(new TextDecoder().decode(zlib.gunzipSync(bad)) !== new TextDecoder().decode(zlib.gunzipSync(gh.files.get(f0))), '(the tampered item differs)');
  const files1 = new Map(gh.files); files1.set(f0, bad);
  const r1 = ghReader(files1);
  let e1 = null; try { await r1.answer([fx.startHash], Number(fx.startDaa)); } catch (x) { e1 = x; }
  ok(e1 && e1.status === 409 && r1.stats.refused === 1 && r1.stats.items === 0, 'GITHUB: a TAMPERED item (its file no longer the one the index names) is refused, and no block of it is read');
  // ... and with the index changed to name the tampered file: its signature no longer checks
  const files2 = new Map(files1), idx2 = JSON.parse(JSON.stringify(gh.index));
  idx2.items[0].id = hexOf(sha256(bad)); idx2.items[1].prev = idx2.items[0].id;
  files2.set(INDEX, new TextEncoder().encode(JSON.stringify(idx2)));
  const logs = [], r2 = ghReader(files2, { log: m => logs.push(m) });
  let e3 = null; try { await r2.answer([fx.startHash], Number(fx.startDaa)); } catch (x) { e3 = x; }
  ok(e3 && e3.status === 409 && r2.stats.refused === 1 && logs.some(m => /signature/.test(m)), '...and so is one whose index was changed to match it: the item\'s signature no longer checks');
  // ... and items a key the record does not name wrote, under the same index address
  const other = await writeGithubArchive({ signer: stranger });
  const r3 = ghReader(other.files);
  let e4 = null; try { await r3.answer([fx.startHash], Number(fx.startDaa)); } catch (x) { e4 = x; }
  ok(e4 && r3.stats.refused === 1, '...and so is an archive written by a key the record does not name');
}

// ---- THE LANE OPENS FROM THE ARCHIVE ALONE: its feed down, its start long pruned. hostLane with a canvas-like record listing the GitHub archive; a mock
// node that keeps nothing older than its pruning point and answers from the archive's `seen` block on. The app must open with all 16 paints marked unproven.
{
  const { hostLane } = await import('../src/browser/host.js');
  const { txHash, merkleRoot } = await import('../src/chain/txproof.js');
  const ZERO = '00'.repeat(32), TIP_DAA = 638944699n, PP_DAA = 637622936n, PP = 'ab'.repeat(32);
  const sink = (() => {
    const hashMerkleRoot = merkleRoot([].map(txHash));
    for (let nonce = 0n; nonce < 5000n; nonce++) {
      const f = { version: 1, parentsByLevel: [[ZERO]], hashMerkleRoot, acceptedIdMerkleRoot: ZERO, utxoCommitment: ZERO, timestamp: 1700000000000n, bits: 0x207fffff, nonce, daaScore: TIP_DAA, blueWork: '00', blueScore: TIP_DAA - 100n, pruningPoint: ZERO };
      const H = new k.Header(f), [work] = new k.PoW(H).checkWork(nonce);
      if (work) return { hash: H.finalize(), header: { ...f, timestamp: '1700000000000', nonce: String(nonce), daaScore: String(TIP_DAA), blueScore: String(TIP_DAA - 100n) } };
    }
    throw new Error('could not mine a test block');
  })();
  const cannotFind = h => new Error('RPC Server (remote error) -> cannot find header ' + h);
  const asked = [];
  const node = { url: 'wss://node.test',
    getBlockDagInfo: async () => ({ virtualDaaScore: String(TIP_DAA), pruningPointHash: PP }),
    getSink: async () => ({ sink: sink.hash }),
    getBlock: async ({ hash }) => {
      if (hash === sink.hash) return { block: { header: sink.header, verboseData: { selectedParentHash: 'ef'.repeat(32), isChainBlock: true } } };
      if (hash === PP) return { block: { header: { daaScore: String(PP_DAA) }, verboseData: { isChainBlock: true } } };
      throw cannotFind(hash);
    },
    getVirtualChainFromBlockV2: async ({ startHash }) => { asked.push(startHash); if (startHash === fx.seen.hash) return { removedChainBlockHashes: [], chainBlockAcceptedTransactions: [] }; throw cannotFind(startHash); },
    getVirtualChainFromBlock: async ({ startHash }) => { throw cannotFind(startHash); },
    getSeqCommitLaneProof: async () => { throw new Error('RPC Server (remote error) -> cannot find header'); },
  };
  const realFetch = globalThis.fetch, feedAsked = [];
  globalThis.fetch = async (u, opt) => { if (String(u).startsWith('https://feed-down.test')) { feedAsked.push(String(u)); throw new TypeError('fetch failed'); } return served(gh.files)(u, opt); };
  const rec = { network: NET, created: GAME, startHash: fx.startHash, startDaa: fx.startDaa, readerRules: 3,
    lane: { subnetworkId: fx.sub, start: null, feeds: ['https://feed-down.test'], archives: [{ index: INDEX, by: [archiver.addr] }], unprovenHistory: 'tolerate', plain: true } };
  const posts = [], statuses = [];
  let h = null, err = null;
  try { h = await hostLane({ kaspa: k, rpc: node, rec, post: m => posts.push(m), onStatus: s => statuses.push(s), witness: false, reference: null }); } catch (e) { err = e; }
  globalThis.fetch = realFetch;
  ok(h && !err && feedAsked.length > 0, 'ARCHIVE ONLY: the feed is down and nodes no longer keep the lane\'s start, yet the app opens from the GitHub archive' + (err ? ' (it failed: ' + err.message + ')' : ''));
  const reset = posts.find(m => m.type === 'reset');
  ok(!!reset && reset.events.length === 16 && reset.events.every(e => e.p === 'unproven'), '...the app is sent all 16 real paints, each marked p "unproven"' + (reset ? ' (' + reset.events.length + ' events, p: ' + [...new Set(reset.events.map(e => e.p))].join('/') + ')' : ''));
  const hi = h && h.stats.history;
  ok(h && !h.stats.lie && statuses.some(s => s.source === 'archive' && /replaying/.test(s.phase || '')) && hi && hi.bad === 0 && hi.gone === hi.stretches && hi.stretches >= 2,
    '...not halted, the bar says the history is read from the archive (then the node, from `seen`), and the history check marks every stretch "gone" (unproven), none "bad"' + (h ? ' (' + JSON.stringify({ lie: h.stats.lie, source: h.stats.source, history: hi && { stretches: hi.stretches, gone: hi.gone, bad: hi.bad } }) + ')' : ''));
  ok(asked.length >= 1 && asked.every(x => x === fx.seen.hash), '...and the node is asked to list the chain only from the archive\'s `seen` block, never from a block it no longer keeps');
  if (h) h.stop();
}

console.log(fails ? fails + ' FAILED' : 'all lane archive checks passed');
process.exit(fails ? 1 : 0);
