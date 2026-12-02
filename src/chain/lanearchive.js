// A LANE ARCHIVE READER: a lane's history kept on Arweave, read as one more lane source after the record's feeds (host.js), untrusted like a feed.
// Kaspa's nodes keep blocks for about thirty hours, and a lane feed knows only what it has seen since it started, so an application whose start is older
// than both can be replayed only from somewhere that kept the whole history. An archive is such a place: the lane's blocks, exactly as a feed sends them,
// posted to Arweave as a chain of signed items, each ending on a lane proof at its last block with that block's header and its selected parent's.
//
// The format (below) was first KaspaVerse's; this file holds a reader and, since the fifteenth review, a minimal writer of it (writeArchiveItem,
// tools/archive-write.mjs: no upload), so the format stands on its own here. Nothing here is trusted because of who signed
// it: the signature (by a Kaspa key the application's record names) only picks out which items to read among anything anyone posts with these tags. Each
// item is checked here (its end: headers with real proof of work near the chain's difficulty, a lane proof, and the lane tip its blocks rebuild to; its
// link to the item before: no gap, no other start), and every block it gives is then checked by createLaneFeedRpc (lanefeed.js) exactly as a feed's is:
// identifiers, senders, mining proofs. Afterwards the lane checks (createLaneCheck) prove each stretch of the history at its last block as usual, which an
// archive cannot pass by leaving out a stretch any better than a feed can (and a stretch older than the nodes keep is no better proven by an archive).
//
// An item's data is gzipped JSON { t: 'arlane', content, by, sig }: `content` is the exact JSON text signed (by its SHA-256, in archiveMessage) with a Kaspa
// key; content: { v, game, sub, n, prev, after: { hash, daa }, startLane, blocks, mh, end, lane }. Tags: App-Name, Kind=lane-archive, Game, Lane, Seq,
// Prev, After-Hash, After-Daa, First-Hash, Last-Hash, Last-Daa, Tip, By, and one Day tag (DAA score / 864,000) per day an item's range touches.
// A record lists its archives as lane.archives: [{ gateway, by: [Kaspa addresses], world?: the Game tag (default: the record's `created`),
// app?: the App-Name tag (default 'KaspaVerse', the format's) }].
//
// ON GITHUB (2 Dec 2026): the same items, one file each, listed by an index.json in a public git repository and read through
// raw.githubusercontent.com (the only GitHub host this page reads from): lane.archives: [{ index: 'https://raw.githubusercontent.com/<owner>/<repo>/
// <branch>/lanes/<subnetwork id>/index.json', by: [Kaspa addresses], world? }]. An item's id there is the SHA-256 of its file (checked), and `prev`
// names the item before by that id. The index is a list for finding items, not evidence: every item is opened and checked exactly as one from
// Arweave, and its `seen` (the newest chain block the writer's feed reported after the last item, with no lane activity after it) is passed on
// as a feed passes on its newest chain block, believed no more than a feed's (the lane checks catch a false one). Written by
// tools/archive-github.mjs.
//
// UNPROVEN ITEMS (2 Dec 2026): an item whose last block nodes no longer keep cannot carry a lane proof (none can be had for it any more). Its
// `end` is null; it is read with its blocks checked as a feed's are and nothing more (no end proof to pass on), so its history rests on the
// archive alone, as a feed's does: the lane checks then mark that stretch unproven (host.js markUnproven), and a record that does not tolerate
// unproven history holds signing for it. A writer writes one only for blocks no node keeps.
import { sha256 } from '@noble/hashes/sha2';
import { checkProof, laneNext, laneKeyOf, LANE_FINALITY_DEPTH } from './lanefeed.js';
import { verifyHeader } from './headers.js';

export const ARCHIVE_KIND = 'lane-archive', ARCHIVE_APP = 'KaspaVerse';
export const ARCHIVE_DAY_DAA = 864000;                  // the Day tags: DAA scores in a day at 10 blocks a second
const MAX_ITEM = 5 * 1024 * 1024;
const MAX_ANSWER = 400;                                 // lane blocks per answer, as a feed

const enc = new TextEncoder(), dec = new TextDecoder();
const hexOf = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const err = (m, status, lie = false) => Object.assign(new Error(m), status ? { status } : {}, lie ? { lie: true } : {});
const gunzip = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

/** Undo the archive's JSON tags for big numbers and bytes: { $n } -> bigint, { $b: hex } -> Uint8Array. */
export function fromPlain(v) {
  if (Array.isArray(v)) return v.map(fromPlain);
  if (v && typeof v === 'object') {
    if (typeof v.$n === 'string' && Object.keys(v).length === 1) return BigInt(v.$n);
    if (typeof v.$b === 'string' && Object.keys(v).length === 1) return Uint8Array.from(v.$b.match(/../g) || [], h => parseInt(h, 16));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromPlain(x)]));
  }
  return v;
}

/** What the archive's Kaspa key signs: the world, the lane, the item's place in the chain, its range, the tip it ends on and its content's SHA-256. */
export const archiveMessage = ({ game, sub, n, prev, afterHash, lastHash, lastDaa, tip, contentHash }) =>
  ['KaspaVerse lane archive', game, sub, n, prev || '', afterHash, lastHash, lastDaa, tip || '', contentHash].join('|');

const laneCtxOf = b => ({ blueScore: String(b.blueScore), daaScore: String(b.daaScore), parentTimestamp: String(b.parentTimestamp), parentSeqCommit: b.parentSeqCommit,
  txs: b.txs.map(e => ({ transactionId: e.transactionId, version: Number(e.tx.version), mergeIndex: Number(e.mergeIndex) })) });
const sameLaneState = (a, b) => (!a && !b) || (!!a && !!b && a.tip === b.tip && String(a.blue) === String(b.blue));

/** The lane state after `blocks` from `start`. Throws when the lane restarts anywhere but at the first block: a proof at the end would then say nothing
 * about the blocks before the restart. */
export function rebuildArchive(kaspa, laneKey, start, blocks, finalityDepth = LANE_FINALITY_DEPTH) {
  let cur = start || null, lastBlue = -1n;
  blocks.forEach((b, i) => {
    const blue = BigInt(b.blueScore);
    if (blue <= lastBlue) throw err('archive blocks out of order at ' + b.hash, 0, true);
    if (!b.txs || !b.txs.length) throw err('archive block ' + b.hash + ' has no transactions of the lane', 0, true);
    if (i > 0 && !(cur && BigInt(cur.blue) >= blue - BigInt(finalityDepth))) throw err('the lane restarts inside an archive item (at ' + b.hash + ')', 0, true);
    lastBlue = blue;
    cur = laneNext(kaspa, laneKey, cur, laneCtxOf(b), finalityDepth);
  });
  return cur;
}

/** An item's end: its last block's header and its selected parent's (hash, proof of work, a target near the chain's: `targetOk`), and the lane proof
 * there; the lane rebuilt over the item's blocks must be the proof's. Returns { tip, blue } or throws (`lie`: the item is false; else not judged yet). */
export function checkArchiveEnd(kaspa, { laneKey, startLane, blocks, end, targetOk = () => null, finalityDepth = LANE_FINALITY_DEPTH }) {
  const last = blocks[blocks.length - 1];
  if (!end || end.hash !== last.hash) throw err('the archive item does not end on a proof at its last block', 0, true);
  const hv = verifyHeader(kaspa, end.header, end.hash);
  if (!hv.ok) throw err('the archive item\'s last block: ' + hv.why, 0, true);
  const pv = verifyHeader(kaspa, end.parentHeader, end.parentHash);
  if (!pv.ok) throw err('the archive item\'s last block\'s parent: ' + pv.why, 0, true);
  if (!((end.header.parentsByLevel && end.header.parentsByLevel[0]) || []).includes(end.parentHash)) throw err('the archive item\'s end names a parent its block does not have', 0, true);
  if (String(end.header.daaScore) !== String(last.daaScore) || String(end.header.blueScore) !== String(last.blueScore)) throw err('the archive item\'s last block is not the header it ends on', 0, true);
  if (String(end.parentHeader.timestamp) !== String(last.parentTimestamp) || String(end.parentHeader.acceptedIdMerkleRoot) !== String(last.parentSeqCommit)) throw err('the archive item\'s last block names another parent context', 0, true);
  for (const t of [hv.target, pv.target]) {
    const k = targetOk(t);
    if (k === false) throw err('the archive item\'s end block is far easier to mine than the chain', 0, true);
    if (k === null) throw err('no chain difficulty known yet to judge an archive item: asking again');
  }
  const p = checkProof(kaspa, { proof: end.proof, laneKey, blockHash: end.hash, header: end.header, parentHeader: end.parentHeader });
  const lane = rebuildArchive(kaspa, laneKey, startLane, blocks, finalityDepth);
  if (!p.active) throw err('the lane has no entry at the archive item\'s last block, yet the item shows activity', 0, true);
  if (BigInt(lane.blue) !== p.blueScore || lane.tip !== p.tip) throw err('the archive item\'s transactions do not hash to the lane tip in its proof', 0, true);
  return { tip: lane.tip, blue: String(lane.blue) };
}

/** Does item `c` follow item `prev`? null, or what is wrong (a wrong link, out of sequence, a gap, another lane state). */
export function linkProblem(prev, c) {
  if (c.prev !== prev.id) return 'an archive item that does not link to the one before it';
  if (c.n !== prev.n + 1) return 'an archive item out of sequence';
  if (c.after.hash !== prev.last.hash || String(c.after.daa) !== String(prev.last.daaScore)) return 'an archive item that does not start where the one before it ended (a gap)';
  if (!sameLaneState(c.startLane, prev.lane)) return 'an archive item that does not start from the lane state the one before it ended on';
  return null;
}

/**
 * An item's blocks as a feed sends them. Headers are stored once per item, in `mh` (block hash -> header): a mining proof names its block, and its
 * parent path (`mined.links`, from the accepting chain block down: lanefeed.js parentPathProblem) may name blocks by hash alone; both are filled in
 * from `mh` here. The writer must include, for every mining proof, that path (nodes keep the blocks only about thirty hours, after which only the
 * archive can give it), and for an order paid from outside the lane the transaction that made its coin (`prev0`, `prev1`) when it can find it; the
 * reader takes both exactly as from a feed. An item without paths is read only by an app whose record accepts senders proven by work alone.
 */
export function itemBlocks(c) {
  const mh = c.mh && typeof c.mh === 'object' ? c.mh : {};
  const link = l => (typeof l === 'string' ? { hash: l, header: mh[l] } : l);
  const fill = m => ({ ...m, ...(!m.header && mh[m.block] ? { header: mh[m.block] } : {}), ...(Array.isArray(m.links) ? { links: m.links.map(link) } : {}) });
  return c.blocks.map(b => ({ ...b, txs: b.txs.map(e => (e.mined && typeof e.mined === 'object' ? { ...e, mined: fill(e.mined) } : e)) }));
}

/** Open an item's data and check it: { id, n, prev, after, startLane, blocks (as a feed sends them), last, lane, by }, or throws (`lie`: false). */
export async function openArchiveItem(bytes, { id, kaspa, game, sub, trusted, kaspaVerify, targetOk, expect = null, finalityDepth = LANE_FINALITY_DEPTH }) {
  let o, c;
  try { o = JSON.parse(dec.decode(await gunzip(bytes))); c = JSON.parse(o.content); } catch { throw err('an archive item that is not one', 0, true); }
  if (!o || o.t !== 'arlane' || typeof o.content !== 'string' || !c || c.v !== 1) throw err('an archive item that is not one', 0, true);
  if (c.game !== game || c.sub !== String(sub).toLowerCase()) throw err('an archive item of another application', 0, true);
  if (!trusted.includes(o.by)) throw err('an archive item signed by a key the record does not name (' + String(o.by).slice(0, 24) + ')', 0, true);
  if (!Array.isArray(c.blocks) || !c.blocks.length || !c.after || c.end === undefined) throw err('an archive item with no blocks', 0, true);
  const last = c.blocks[c.blocks.length - 1];
  const msg = archiveMessage({ game, sub: c.sub, n: c.n, prev: c.prev, afterHash: c.after.hash, lastHash: last.hash, lastDaa: String(last.daaScore), tip: c.lane && c.lane.tip, contentHash: hexOf(sha256(enc.encode(o.content))) });
  if (!kaspaVerify({ message: msg, signature: o.sig, address: o.by })) throw err('an archive item whose signature does not check', 0, true);
  if (expect) { const why = linkProblem(expect, c); if (why) throw err(why, 0, true); }
  let d = Number(c.after.daa);
  for (const b of c.blocks) { if (!(Number(b.daaScore) > d)) throw err('archive blocks out of order', 0, true); d = Number(b.daaScore); }
  const blocks = itemBlocks(c), laneKey = laneKeyOf(kaspa, c.sub);
  // UNPROVEN (end: null, above): the lane is still rebuilt over the blocks (no restart inside, the tip it names), but nothing proves it
  const unproven = c.end === null;
  const lane = unproven ? rebuildArchive(kaspa, laneKey, c.startLane, blocks, finalityDepth) : checkArchiveEnd(kaspa, { laneKey, startLane: c.startLane, blocks, end: fromPlain(c.end), targetOk, finalityDepth });
  if (!sameLaneState(lane, c.lane)) throw err('an archive item that names another lane tip than its blocks give', 0, true);
  // the item's end goes with its last block, as a feed's own evidence (lanefeed.js feedConflict): read as a feed, an archive is weighed like one
  if (!unproven) blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], end: c.end };   // (as stored: JSON with the tags below, which lanefeed.js reads)
  return { id, n: c.n, prev: c.prev, after: c.after, startLane: c.startLane, blocks, last, lane, by: o.by, unproven };
}

/** A gateway's GraphQL: items with these tags, newest first ([{ id, tags }]). */
async function findItems({ gateway, tags, first = 50, fetchFn }) {
  const q = 'query($tags: [TagFilter!], $first: Int) { transactions(tags: $tags, first: $first, sort: HEIGHT_DESC) { edges { node { id tags { name value } } } } }';
  const r = await fetchFn(gateway + '/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: q, variables: { tags: tags.map(t => ({ name: t.name, values: [String(t.value)] })), first } }) });
  if (!r.ok) throw new Error('gateway search refused: ' + r.status);
  const j = await r.json();
  return ((j.data && j.data.transactions && j.data.transactions.edges) || []).map(e => ({ id: e.node.id, tags: e.node.tags }));
}
async function fetchData({ gateway, id, fetchFn }) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(id))) throw new Error('not an item id');
  const r = await fetchFn(gateway + '/raw/' + id);
  if (!r.ok) throw new Error('gateway refused: ' + r.status);
  const b = new Uint8Array(await r.arrayBuffer());
  if (b.length > MAX_ITEM) throw new Error('item too big');
  return b;
}

/**
 * The reading common to every place items are kept: answer(have, daa) as a feed answers ({ removed, blocks }, or throws with a status). Where the
 * items are is the caller's (`find`): fetch(id) -> the item's bytes, after(it) -> ids of items that may follow `it`, at(daa) -> [{ id, afterDaa,
 * lastDaa }] of items that may hold that DAA score, seen (or null) -> the newest chain block known after the last item ({ hash, daaScore }) or null.
 * Items that fail their checks are passed over (anyone can post items); the next item is the first that links to the one before and checks.
 */
function createReaderCore({ kaspa, game, sub, trusted, kaspaVerify, targetOk, finalityDepth, log, url, find }) {
  const items = new Map(), next = new Map(), byHash = new Map(), refused = new Set();
  const stats = { items: 0, refused: 0, searches: 0, bytes: 0, unproven: 0 };
  async function open(id, expect) {
    if (items.has(id)) return items.get(id);
    if (refused.has(id)) return null;
    let it;
    try {
      const bytes = await find.fetch(id); stats.bytes += bytes.length;
      it = await openArchiveItem(bytes, { id, kaspa, game, sub, trusted, kaspaVerify, targetOk, expect, finalityDepth });
    } catch (e) {
      if (e && e.lie) { refused.add(id); stats.refused++; log('lane archive: item ' + id + ' refused: ' + e.message); return null; }
      throw e;                                                       // not judged (no difficulty yet, the gateway down): asked again later
    }
    items.set(id, it); stats.items++; if (it.unproven) stats.unproven++;
    it.blocks.forEach((b, i) => byHash.set(b.hash, { it, i }));
    if (!byHash.has(it.after.hash)) byHash.set(it.after.hash, { it, i: -1 });
    return it;
  }
  async function nextOf(it) {
    if (next.has(it.id)) return next.get(it.id);
    stats.searches++;
    for (const id of await find.after(it)) {
      const n = await open(id, it), why = n && linkProblem(it, n);
      if (why) { log('lane archive: item ' + id + ': ' + why); continue; }
      if (n) { next.set(it.id, n); return n; }
    }
    return null;
  }
  async function atDaa(daa) {
    stats.searches++;
    for (const c of await find.at(daa)) {
      if (!(Number(c.afterDaa) <= daa && daa < Number(c.lastDaa))) continue;
      const it = await open(c.id, null);
      if (it && Number(it.after.daa) <= daa && daa < Number(it.last.daaScore)) { let i = -1; it.blocks.forEach((b, k) => { if (Number(b.daaScore) <= daa) i = k; }); return { it, i }; }
    }
    return null;
  }
  async function answer(have, daa = null) {
    let at = null, removed = [];
    for (let i = have.length - 1; i >= 0; i--) if (byHash.has(have[i])) { at = byHash.get(have[i]); removed = have.slice(i + 1); break; }
    if (!at && daa !== null && Number.isFinite(daa)) at = await atDaa(daa);
    if (!at) throw err('none of those blocks is in this archive', 409);
    const blocks = [];
    let it = at.it, k = at.i + 1;
    while (blocks.length < MAX_ANSWER) {
      if (k >= it.blocks.length) { const n = await nextOf(it); if (!n) break; it = n; k = 0; continue; }
      blocks.push(it.blocks[k++]);
    }
    // at the archive's end, the newest chain block its writer saw after it (find.seen), as a feed sends its newest chain block: the lane is read on
    // from there (a node keeps it while the writer runs), not from an archived block no node keeps any more. Believed no more than a feed's.
    if (blocks.length < MAX_ANSWER && k >= it.blocks.length && find.seen) {
      const s = await find.seen(), last = it.blocks[it.blocks.length - 1];
      if (s && /^[0-9a-f]{64}$/.test(String(s.hash)) && Number(s.daaScore) > Number(last.daaScore) && !have.includes(s.hash)) blocks.push({ hash: s.hash, daaScore: String(s.daaScore), txs: [] });
    }
    if (!blocks.length) throw err('the archive ends here (nothing archived after that block yet)', 404);
    return { removed, blocks };
  }
  async function fetchImpl(u) {
    const k = String(u).indexOf('/lane?'), q = new URLSearchParams(k >= 0 ? String(u).slice(k + 6) : '');
    const have = (q.get('have') || '').split(',').filter(h => /^[0-9a-f]{64}$/.test(h)), daa = q.has('daa') ? Number(q.get('daa')) : null;
    let status = 200, body;
    try { body = await answer(have, daa); } catch (e) { status = e.status || 503; body = { error: String((e && e.message) || e) }; }
    const text = JSON.stringify(body);
    return { ok: status === 200, status, text: async () => text };
  }
  return { stats, answer, fetchImpl, url };
}

/**
 * An archive on Arweave read as a lane feed: the items of `game` signed by a key in `trusted`, found on `gateway` by their tags (createReaderCore).
 * `fetchImpl` is shaped like fetch() for createLaneFeedRpc (its `url` is a name, not fetched).
 */
export function createArchiveReader({ kaspa, gateway, game, sub, trusted, kaspaVerify, app = ARCHIVE_APP, targetOk = () => null, fetchFn = (...a) => fetch(...a), finalityDepth = LANE_FINALITY_DEPTH, log = () => {} }) {
  gateway = String(gateway).replace(/\/$/, '');
  const base = [{ name: 'App-Name', value: app }, { name: 'Kind', value: ARCHIVE_KIND }, { name: 'Game', value: game }, { name: 'Lane', value: String(sub).toLowerCase() }];
  const tagOf = (it, n) => { const t = (it.tags || []).find(x => x.name === n); return t ? t.value : null; };
  const search = async tags => (await findItems({ gateway, fetchFn, first: 50, tags: [...base, ...tags] })).filter(it => trusted.includes(tagOf(it, 'By')));
  return createReaderCore({ kaspa, game, sub, trusted, kaspaVerify, targetOk, finalityDepth, log, url: 'arweave:' + gateway, find: {
    fetch: id => fetchData({ gateway, id, fetchFn }),
    after: async it => (await search([{ name: 'Prev', value: it.id }])).map(c => c.id),
    at: async daa => (await search([{ name: 'Day', value: String(Math.floor(daa / ARCHIVE_DAY_DAA)) }])).map(c => ({ id: c.id, afterDaa: tagOf(c, 'After-Daa'), lastDaa: tagOf(c, 'Last-Daa') })),
    seen: null,
  } });
}

/** An index.json on GitHub, as a record may list it: https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<path>/index.json, nothing else. */
export const GITHUB_INDEX = /^(?!.*\/\.{1,2}\/)https:\/\/raw\.githubusercontent\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*index\.json$/;
export const GITHUB_ITEM_FILE = /^[0-9]{1,20}-[0-9]{1,20}\.json\.gz$/;
const INDEX_MS = 5 * 60 * 1000, MAX_INDEX = 2 * 1024 * 1024;

/**
 * An archive on GitHub read as a lane feed (createReaderCore): the index at `index` (GITHUB_INDEX) names the items, each a file next to it
 * (GITHUB_ITEM_FILE) whose SHA-256 is its id. The index is only a list: an entry is a candidate, opened and checked like any item, and a file whose
 * bytes do not hash to the id the index gives is refused. The index is read again after INDEX_MS (new items appear there).
 */
export function createGithubArchiveReader({ kaspa, index, game, sub, trusted, kaspaVerify, targetOk = () => null, fetchFn = (...a) => fetch(...a), finalityDepth = LANE_FINALITY_DEPTH, log = () => {}, now = () => Date.now() }) {
  if (!GITHUB_INDEX.test(String(index))) throw new Error('not a lane archive index on raw.githubusercontent.com: ' + index);
  const dir = String(index).slice(0, String(index).lastIndexOf('/') + 1);
  let cached = null, at = 0;
  const hex64 = h => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h), num = x => /^[0-9]{1,20}$/.test(String(x));
  async function list() {
    if (cached && now() - at < INDEX_MS) return cached;
    const r = await fetchFn(index, { cache: 'no-store' });
    if (!r.ok) throw new Error('lane archive index: ' + r.status);
    const b = new Uint8Array(await r.arrayBuffer());
    if (b.length > MAX_INDEX) throw new Error('lane archive index too big');
    let j; try { j = JSON.parse(dec.decode(b)); } catch { throw new Error('lane archive index is not JSON'); }
    if (!j || j.v !== 1 || String(j.sub).toLowerCase() !== String(sub).toLowerCase() || !Array.isArray(j.items)) throw new Error('lane archive index of another lane, or not one');
    const items = j.items.filter(e => e && hex64(e.id) && typeof e.file === 'string' && GITHUB_ITEM_FILE.test(e.file) && e.after && num(e.after.daa) && num(e.lastDaa));
    const seen = j.seen && hex64(j.seen.hash) && num(j.seen.daa) ? { hash: j.seen.hash, daaScore: String(j.seen.daa) } : null;
    cached = { items, seen }; at = now();
    return cached;
  }
  return createReaderCore({ kaspa, game, sub, trusted, kaspaVerify, targetOk, finalityDepth, log, url: 'archive:' + index, find: {
    async fetch(id) {
      const e = (await list()).items.find(x => x.id === id);
      if (!e) throw new Error('no such item in the index');
      const r = await fetchFn(dir + e.file);
      if (!r.ok) throw new Error('lane archive item: ' + r.status);
      const b = new Uint8Array(await r.arrayBuffer());
      if (b.length > MAX_ITEM) throw err('an archive item too big', 0, true);
      if (hexOf(sha256(b)) !== id) throw err('an archive item whose file is not the one its id names', 0, true);
      return b;
    },
    after: async it => (await list()).items.filter(e => e.prev === it.id).map(e => e.id),
    at: async () => (await list()).items.map(e => ({ id: e.id, afterDaa: e.after.daa, lastDaa: e.lastDaa })),
    seen: async () => { try { return (await list()).seen; } catch { return null; } },
  } });
}

/** The archive's JSON tags for big numbers and bytes, the other way (fromPlain undone): bigint -> { $n }, Uint8Array -> { $b: hex }. */
export function toPlain(v) {
  if (typeof v === 'bigint') return { $n: v.toString() };
  if (v instanceof Uint8Array) return { $b: hexOf(v) };
  if (Array.isArray(v)) return v.map(toPlain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toPlain(x)]));
  return v;
}
const gzip = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());

/**
 * A LANE ARCHIVE WRITER, minimal (fifteenth review, 1 Dec 2026): one item of the format above, from what a writer gathered from a node it runs: the
 * lane's `blocks` after `after` ({ hash, daa }), exactly as a feed sends them (with `mined` proofs and `prev0`/`prev1` where it has them; headers a
 * mining proof or parent path names go in `mh`), the lane state the item starts from (`startLane`, the previous item's `lane`, or null) and ends on
 * (`lane`: { tip, blue }), and the `end` at the last block: { hash, header, parentHash, parentHeader, proof } (getBlock twice and
 * getSeqCommitLaneProof). It signs archiveMessage with a Kaspa key (`privateKey`, hex; `by`: its address) and gzips. Uploading the bytes with
 * `tags` (to Arweave, by any uploader) is left to the caller. Anyone may run it: a reader trusts no writer, only the keys a record lists, and
 * checks every item it reads as it checks a feed (openArchiveItem). Returns { bytes, tags, content }.
 */
export async function writeArchiveItem({ kaspa, privateKey, by, game, sub, n, prev = null, after, startLane = null, blocks, mh = {}, end, lane, app = ARCHIVE_APP }) {
  if (!Array.isArray(blocks) || !blocks.length) throw new Error('an archive item needs at least one lane block');
  const last = blocks[blocks.length - 1], laneSub = String(sub).toLowerCase();
  const content = JSON.stringify({ v: 1, game, sub: laneSub, n, prev, after: { hash: after.hash, daa: String(after.daa) }, startLane, blocks, mh, end: toPlain(end), lane });
  const message = archiveMessage({ game, sub: laneSub, n, prev, afterHash: after.hash, lastHash: last.hash, lastDaa: String(last.daaScore), tip: lane && lane.tip, contentHash: hexOf(sha256(enc.encode(content))) });
  const sig = kaspa.signMessage({ message, privateKey });
  const bytes = await gzip(enc.encode(JSON.stringify({ t: 'arlane', content, by, sig })));
  const days = []; for (let d = Math.floor(Number(after.daa) / ARCHIVE_DAY_DAA); d <= Math.floor(Number(last.daaScore) / ARCHIVE_DAY_DAA); d++) days.push(d);
  const tags = [['App-Name', app], ['Kind', ARCHIVE_KIND], ['Game', game], ['Lane', laneSub], ['Seq', String(n)], ...(prev ? [['Prev', prev]] : []), ['After-Hash', after.hash],
    ['After-Daa', String(after.daa)], ['First-Hash', blocks[0].hash], ['Last-Hash', last.hash], ['Last-Daa', String(last.daaScore)], ['Tip', (lane && lane.tip) || ''], ['By', by],
    ...days.map(d => ['Day', String(d)])].map(([name, value]) => ({ name, value }));
  return { bytes, tags, content };
}

/** A Kaspa message-signature check by address (a plain Schnorr address: its key is in its script), for openArchiveItem. */
export const kaspaVerifier = kaspa => ({ message, signature, address }) => {
  try { return kaspa.verifyMessage({ message, signature, publicKey: kaspa.payToAddressScript(address).script.slice(2, 66) }); } catch { return false; }
};

/** The archives an application's record lists (lane.archives), as reader options; malformed entries are left out. An entry is on Arweave
 * ({ gateway }) or on GitHub ({ index }: GITHUB_INDEX, raw.githubusercontent.com only). */
export function archivesOf(rec) {
  const list = rec && rec.lane && Array.isArray(rec.lane.archives) ? rec.lane.archives : [];
  const keys = a => Array.isArray(a.by) && a.by.length && a.by.every(x => typeof x === 'string' && /^kaspa(test)?:[a-z0-9]{61,63}$/.test(x));
  const gh = a => typeof a.index === 'string' && GITHUB_INDEX.test(a.index);
  return list.filter(a => a && keys(a) && (gh(a) || (typeof a.gateway === 'string' && /^https:\/\/[^\s/]+\/?$/.test(a.gateway))))
    .map(a => ({ ...(gh(a) ? { index: a.index } : { gateway: a.gateway }), trusted: a.by.slice(),
      game: typeof a.world === 'string' ? a.world : rec.created, app: typeof a.app === 'string' ? a.app : ARCHIVE_APP }));
}
