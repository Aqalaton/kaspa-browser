// Keeps a lane's history in a git repository read through raw.githubusercontent.com (src/chain/lanearchive.js createGithubArchiveReader): a free
// archive that outlives the feed that served it. TESTNET ONLY. Needs Node 22 (a global WebSocket, for the node).
//   node tools/archive-github.mjs --record <record.json> --repo <checkout> --key <key file> [--feed <url>] [--backup <file>] [--push] [--dry]
//   node tools/archive-github.mjs --new-key <key file>            writes a new writer key (refuses to overwrite one) and prints its address
// --record: the app's record as names.json holds it (or src/apps/<app>/lane.json): network, created, startHash, startDaa, lane.subnetworkId, and
//   lane.feeds[0] unless --feed names a feed. Or give the lane by hand: --sub, --start-hash, --start-daa, --world (the record's `created`), --network.
// --backup: a feed's answer saved as JSON ({ blocks }) or a feed store (.jsonl, src/chain/laneserve.js in KaspaVerse), read instead of a feed.
// What it does, every run (it is safe to run every few hours; it writes only what is new):
//   1. reads lanes/<subnetwork id>/index.json from the checkout (or starts one), and from the feed (or backup) the lane blocks after the last archived
//      one. Blocks newer than the feed's tip minus SETTLE_DAA wait for the next run (a reorganisation could still drop them).
//   2. cuts them into items: a new item where the lane restarts (quiet for longer than the finality depth: rebuildArchive allows a restart only at an
//      item's first block) and every MAX_BLOCKS blocks. Each item ends on a lane proof at its last block, with that block's header and its selected
//      parent's, from a node; when no node keeps that block any more (older than about 30 hours) the item is written UNPROVEN (end: null), its
//      history resting on the archive alone, which a reader marks so.
//   3. signs each item (writeArchiveItem; the key's address is what a record names in lane.archives[].by), and checks it with the browser's own
//      reader before anything is written: openArchiveItem (format, key, signature, end proof against the chain's difficulty, link to the item before),
//      then the whole archive read back through createGithubArchiveReader and createLaneFeedRpc (ids, senders, mining proofs) from the lane's start.
//   4. writes lanes/<sub>/<firstDaa>-<lastDaa>.json.gz per item (its id: the file's SHA-256) and index.json, commits, and with --push pushes.
//      `seen` in the index (the feed's newest chain block, after the last item) is renewed with new items, or when it is older than SEEN_RENEW_DAA,
//      so that a reader with only the archive can read on from a block nodes still keep.
// Commits use GIT_AUTHOR_NAME / GIT_AUTHOR_EMAIL from the environment if set; --push uses ARCHIVE_PUSH_TOKEN (an HTTPS token, user ARCHIVE_PUSH_USER) when set.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SETTLE_DAA = 6000n;                  // ten minutes: a lane block this close to the feed's tip waits for the next run
export const MAX_BLOCKS = 200;                    // lane blocks per item at most
export const SEEN_RENEW_DAA = 432000n;            // twelve hours: an older `seen` is renewed even with nothing new to archive

const { writeArchiveItem, openArchiveItem, rebuildArchive, kaspaVerifier, createGithubArchiveReader, GITHUB_ITEM_FILE } = await import('../src/chain/lanearchive.js');
const { laneKeyOf, LANE_FINALITY_DEPTH, createLaneFeedRpc } = await import('../src/chain/lanefeed.js');
const { verifyHeader, EASY_FACTOR } = await import('../src/chain/headers.js');

export async function loadKaspa() {
  const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
  k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
  return k;
}
const plain = v => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? Array.from(v) : Array.isArray(v) ? v.map(plain)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([a, b]) => [a, plain(b)])) : v);
const HEADER_FIELDS = ['version', 'parentsByLevel', 'hashMerkleRoot', 'acceptedIdMerkleRoot', 'utxoCommitment', 'timestamp', 'bits', 'nonce', 'daaScore', 'blueWork', 'blueScore', 'pruningPoint'];
const pickHeader = (hash, h) => ({ hash, ...Object.fromEntries(HEADER_FIELDS.map(f => [f, plain(h[f])])) });
const within = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(what + ': no answer in ' + ms + ' ms')), ms))]);
const sha256Hex = b => crypto.createHash('sha256').update(b).digest('hex');
export const isPruned = e => /cannot find|not found/i.test(String((e && e.message) || e));

/** The lane, from a record (names.json's shape) and/or flags. */
export function laneOf(rec = {}, o = {}) {
  const lane = {
    network: o.network || rec.network || 'testnet-10',
    world: o.world || rec.created,
    sub: String(o.sub || (rec.lane && rec.lane.subnetworkId) || '').toLowerCase(),
    startHash: o.startHash || rec.startHash,
    startDaa: String(o.startDaa || rec.startDaa || ''),
    feed: o.feed || (rec.lane && Array.isArray(rec.lane.feeds) ? rec.lane.feeds[0] : null) || null,
  };
  if (!/^[0-9a-f]{40}$/.test(lane.sub)) throw new Error('no lane subnetwork id (--sub or the record\'s lane.subnetworkId)');
  if (!/^[0-9a-f]{64}$/.test(String(lane.startHash)) || !/^[0-9]+$/.test(lane.startDaa)) throw new Error('no start (--start-hash/--start-daa or the record\'s startHash/startDaa)');
  if (!lane.world) throw new Error('no world (--world or the record\'s `created`): the items name it, and a reader checks it');
  return lane;
}

/** Lane blocks from a saved feed answer (.json) or a feed store (.jsonl): { blocks, seen } in a feed's block shape. */
export function readBackup(file) {
  const text = fs.readFileSync(file, 'utf8');
  if (/\.jsonl$/.test(file)) {
    const blocks = [], seenOf = t => ({ hash: t.hash, daaScore: String(t.daaScore) });
    let seen = null;
    for (const line of text.split('\n').filter(Boolean)) {
      const l = JSON.parse(line);
      if (l.b) { const b = l.b, ln = b.lane || b; blocks.push({ hash: b.hash, daaScore: String(b.daaScore), blueScore: String(ln.blueScore), parentTimestamp: String(ln.parentTimestamp), parentSeqCommit: ln.parentSeqCommit, txs: ln.txs }); }
      if (l.tip) seen = seenOf(l.tip);
    }
    return { blocks, seen: seen && blocks.length && Number(seen.daaScore) <= Number(blocks[blocks.length - 1].daaScore) ? null : seen };
  }
  const j = JSON.parse(text), all = j.blocks || [];
  const lane = all.filter(b => b.txs && b.txs.length), tail = all.filter(b => !b.txs || !b.txs.length).pop();
  return { blocks: lane, seen: tail && (!lane.length || Number(tail.daaScore) > Number(lane[lane.length - 1].daaScore)) ? { hash: tail.hash, daaScore: String(tail.daaScore) } : null };
}

/** The lane blocks a feed has after `have` (oldest first; [startHash] with `daa` for the whole history): { blocks, seen }. */
export async function readFeed(feed, have, daa = null, fetchFn = fetch) {
  const blocks = [];
  let seen = null, from = have.slice(), first = true;
  for (let page = 0; page < 10000; page++) {
    const u = feed.replace(/\/$/, '') + '/lane?have=' + from.slice(-40).join(',') + (first && daa !== null ? '&daa=' + daa : '');
    const r = await within(fetchFn(u), 60000, 'feed');
    const text = await r.text();
    if (!r.ok) throw new Error('feed ' + feed + ': ' + r.status + ' ' + text.slice(0, 160));
    const j = JSON.parse(text); first = false;
    if (Array.isArray(j.removed) && j.removed.some(h => have.includes(h))) throw new Error('the feed removed a block this archive holds (' + j.removed[0].slice(0, 12) + '): left for a person to look at');
    const lane = (j.blocks || []).filter(b => b.txs && b.txs.length), tail = (j.blocks || []).filter(b => !b.txs || !b.txs.length).pop();
    if (tail) seen = { hash: tail.hash, daaScore: String(tail.daaScore) };
    if (!lane.length) break;
    blocks.push(...lane); from.push(...lane.map(b => b.hash));
    if (seen && Number(seen.daaScore) <= Number(lane[lane.length - 1].daaScore)) seen = null;
  }
  return { blocks, seen };
}

/** Headers stored once per item (lanearchive.js itemBlocks undoes this): a mining proof's header and its parent path's headers go to `mh`. */
export function slimBlocks(blocks) {
  const mh = {};
  const out = blocks.map(b => ({ ...b, txs: b.txs.map(e => {
    if (!e.mined || typeof e.mined !== 'object') return e;
    const m = { ...e.mined };
    if (m.header && m.block) { mh[m.block] = m.header; delete m.header; }
    if (Array.isArray(m.links)) m.links = m.links.map(l => (l && typeof l === 'object' && l.hash && l.header ? ((mh[l.hash] = l.header), l.hash) : l));
    return { ...e, mined: m };
  }) }));
  return { blocks: out, mh };
}

/** Cuts lane blocks into items: a new item where the lane restarts (only an item's first block may), and every `max` blocks. */
export function cutItems(kaspa, laneKey, startLane, blocks, max = MAX_BLOCKS, finalityDepth = LANE_FINALITY_DEPTH) {
  const groups = [];
  let cur = startLane, group = [];
  for (const b of blocks) {
    const restarts = !cur || BigInt(cur.blue) < BigInt(b.blueScore) - BigInt(finalityDepth);
    if (group.length && (restarts || group.length >= max)) { groups.push(group); group = []; }
    group.push(b);
    cur = rebuildArchive(kaspa, laneKey, cur, [b], finalityDepth);
  }
  if (group.length) groups.push(group);
  return groups;
}

/** What an item ends on, from a node: { hash, header, parentHash, parentHeader, proof }, or null when no node keeps that block any more. */
export async function endOf(rpc, laneKey, hash) {
  let blk;
  try { blk = (await within(rpc.getBlock({ hash, includeTransactions: false }), 30000, 'getBlock')).block; }
  catch (e) { if (isPruned(e)) return null; throw e; }
  const parentHash = blk.verboseData.selectedParentHash;
  const par = (await within(rpc.getBlock({ hash: parentHash, includeTransactions: false }), 30000, 'getBlock')).block;
  const proof = await within(rpc.getSeqCommitLaneProof({ blockHash: hash, laneKey }), 30000, 'getSeqCommitLaneProof');
  return { hash, header: pickHeader(hash, blk.header), parentHash, parentHeader: pickHeader(parentHash, par.header), proof: plain(proof) };
}

export const indexPath = (repo, sub) => path.join(repo, 'lanes', sub, 'index.json');
export function readIndex(repo, lane) {
  const f = indexPath(repo, lane.sub);
  if (!fs.existsSync(f)) return null;
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (j.sub !== lane.sub || j.start.hash !== lane.startHash || String(j.start.daa) !== lane.startDaa || j.world !== lane.world) throw new Error(f + ' is another lane\'s or another start\'s');
  return j;
}

/** A fetch() serving a checkout's files at their raw.githubusercontent.com address: the reader reads them exactly as it will from GitHub. */
export const checkoutFetch = (repo, base) => async u => {
  const rel = String(u).startsWith(base) ? String(u).slice(base.length) : null;
  const f = rel && path.join(repo, ...rel.split('/'));
  if (!f || !fs.existsSync(f)) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), text: async () => '' };
  const b = fs.readFileSync(f);
  return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), text: async () => b.toString('utf8') };
};

/**
 * The whole archive read back from the lane's start as the browser reads it (createGithubArchiveReader, then createLaneFeedRpc's checks of ids,
 * senders and mining proofs), against `expectHashes` (every lane block archived, in order). Throws on any difference.
 */
export async function readBack({ kaspa, lane, by, fetchFn, indexUrl, targetOk, expectHashes }) {
  const log = [];
  const reader = createGithubArchiveReader({ kaspa, index: indexUrl, game: lane.world, sub: lane.sub, trusted: [by], kaspaVerify: kaspaVerifier(kaspa), targetOk, fetchFn, log: m => log.push(m) });
  const rpc = createLaneFeedRpc({ kaspa, url: reader.url, subnetworkId: lane.sub, network: lane.network, fetchImpl: reader.fetchImpl, start: { hash: lane.startHash, daa: lane.startDaa },
    targetOk, linkOf: null, olderThanKept: async () => true });
  const got = [];
  let at = lane.startHash;
  for (let i = 0; i < 100000; i++) {
    let r;
    try { r = await rpc.getVirtualChainFromBlockV2({ startHash: at }); } catch (e) { if (/archive ends here/.test(e.message)) break; throw e; }
    if (!r.chainBlockAcceptedTransactions.length) break;
    for (const cb of r.chainBlockAcceptedTransactions) { if (cb.laneCtx) got.push(cb.chainBlockHeader.hash); at = cb.chainBlockHeader.hash; }
  }
  if (reader.stats.refused) throw new Error('the reader refused ' + reader.stats.refused + ' item(s): ' + log.join(' | '));
  if (got.join() !== expectHashes.join()) throw new Error('read back ' + got.length + ' lane blocks, archived ' + expectHashes.length + ': they differ');
  return { blocks: got.length, items: reader.stats.items, unproven: reader.stats.unproven, txs: rpc.stats.txs };
}

const git = (repo, args, env = {}) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, ...env } }).trim();

export async function run(o) {
  const kaspa = o.kaspa || await loadKaspa();
  const lane = o.lane, repo = path.resolve(o.repo), out = (...a) => (o.log || console.log)(...a);
  const laneKey = laneKeyOf(kaspa, lane.sub);
  const privateKey = JSON.parse(fs.readFileSync(o.key, 'utf8')).privateKey;
  const by = new kaspa.PrivateKey(privateKey).toKeypair().toAddress(lane.network).toString();
  const remote = o.rawBase || (() => { const u = git(repo, ['remote', 'get-url', 'origin']).replace(/\.git$/, ''); const m = u.match(/github\.com[/:]([^/]+)\/([^/]+)$/); if (!m) throw new Error('the checkout\'s origin is not on github.com: ' + u); return 'https://raw.githubusercontent.com/' + m[1] + '/' + m[2] + '/' + (o.branch || 'main') + '/'; })();
  const indexUrl = remote + 'lanes/' + lane.sub + '/index.json';
  const prior = readIndex(repo, lane);
  const index = prior || { v: 1, kind: 'lane-archive-index', network: lane.network, world: lane.world, sub: lane.sub, start: { hash: lane.startHash, daa: lane.startDaa }, by: [by], items: [], seen: null };
  if (!index.by.includes(by)) throw new Error('this archive is written by ' + index.by.join(', ') + ', not by this key (' + by + ')');
  const last = index.items[index.items.length - 1] || null;
  // the lane state the next item starts from: the last item's, as its (checked) content says
  let startLane = null, after = { hash: lane.startHash, daa: lane.startDaa }, have = [lane.startHash], archived = [];
  for (const e of index.items) {
    const c = JSON.parse(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(repo, 'lanes', lane.sub, e.file))).toString('utf8')).content);
    archived.push(...c.blocks.map(b => b.hash));
    if (e === last) { startLane = c.lane; after = { hash: e.lastHash, daa: e.lastDaa }; }
  }
  if (archived.length) have = archived.slice(-40);

  // 1. what is new
  const src = o.backup ? readBackup(o.backup) : await readFeed(lane.feed, have, archived.length ? null : Number(lane.startDaa));
  let fresh = src.blocks.filter(b => Number(b.daaScore) > Number(after.daa));
  const known = new Set(archived); fresh = fresh.filter(b => !known.has(b.hash));
  const rpc = o.rpc;
  const dag = await within(rpc.getBlockDagInfo(), 30000, 'getBlockDagInfo');
  const virtualDaa = BigInt(dag.virtualDaaScore);
  const tipDaa = src.seen ? BigInt(src.seen.daaScore) : virtualDaa;
  const settled = fresh.filter(b => BigInt(b.daaScore) + SETTLE_DAA <= tipDaa);
  const waiting = fresh.length - settled.length;
  out('lane ' + lane.sub.slice(0, 8) + ': ' + archived.length + ' lane blocks archived in ' + index.items.length + ' items; ' + fresh.length + ' new (' + waiting + ' too recent, for the next run)');

  // the chain's difficulty, to judge end headers as a reader does (a target more than EASY_FACTOR times easier than the node's tip is refused)
  const sink = (await rpc.getSink()).sink, sinkBlock = (await rpc.getBlock({ hash: sink, includeTransactions: false })).block;
  const ref = verifyHeader(kaspa, pickHeader(sink, sinkBlock.header), sink);
  if (!ref.ok) throw new Error('the node\'s tip header does not check: ' + ref.why);
  const targetOk = t => t <= ref.target * EASY_FACTOR;

  // 2-3. items, each checked as a reader will
  const written = [];
  let prev = last, n = last ? last.n + 1 : 0, prevItem = last ? { id: last.id, n: last.n, last: { hash: last.lastHash, daaScore: String(last.lastDaa) }, lane: startLane } : null;
  for (const group of cutItems(kaspa, laneKey, startLane, settled)) {
    const lastB = group[group.length - 1];
    const end = await endOf(rpc, laneKey, lastB.hash);
    const laneState = rebuildArchive(kaspa, laneKey, startLane, group);
    const { blocks, mh } = slimBlocks(group);
    const w = await writeArchiveItem({ kaspa, privateKey, by, game: lane.world, sub: lane.sub, n, prev: prev ? prev.id : null, after, startLane, blocks, mh, end, lane: laneState });
    const bytes = Buffer.from(w.bytes), id = sha256Hex(bytes);
    const it = await openArchiveItem(w.bytes, { id, kaspa, game: lane.world, sub: lane.sub, trusted: [by], kaspaVerify: kaspaVerifier(kaspa), targetOk, expect: prevItem });
    const file = group[0].daaScore + '-' + lastB.daaScore + '.json.gz';
    if (!GITHUB_ITEM_FILE.test(file)) throw new Error('bad item file name ' + file);
    const entry = { n, id, file, prev: prev ? prev.id : null, after, firstHash: group[0].hash, lastHash: lastB.hash, lastDaa: String(lastB.daaScore), blocks: group.length,
      txs: group.reduce((a, b) => a + b.txs.length, 0), tip: laneState.tip, proven: !!end };
    written.push({ entry, bytes });
    out('  item ' + n + ': ' + group.length + ' lane blocks, DAA ' + group[0].daaScore + '..' + lastB.daaScore + (end ? ', ends on a lane proof' : ', UNPROVEN (no node keeps its last block)') + ', ' + bytes.length + ' bytes');
    prev = entry; prevItem = { id, n, last: it.last, lane: it.lane }; startLane = it.lane; after = { hash: lastB.hash, daa: String(lastB.daaScore) }; n++;
  }

  // `seen`: the feed's newest chain block, only when nothing it sent is left out (else a reader would read past lane blocks not archived yet)
  const lastDaa = BigInt(after.daa);
  const seenNew = !waiting && src.seen && BigInt(src.seen.daaScore) > lastDaa ? { hash: src.seen.hash, daa: String(src.seen.daaScore) } : null;
  const oldSeen = index.seen && BigInt(index.seen.daa) > lastDaa ? index.seen : null;
  const renew = seenNew && (written.length || !oldSeen || BigInt(seenNew.daa) - BigInt(oldSeen.daa) >= SEEN_RENEW_DAA);
  if (!written.length && !renew && (oldSeen || !index.seen)) { out('  nothing new to write'); return { written: 0, committed: false }; }
  const next = { ...index, items: [...index.items, ...written.map(x => x.entry)], seen: renew ? seenNew : oldSeen, updated: new Date().toISOString() };

  // write to a copy first, read everything back from the lane's start as the browser will, then move it into place
  const dir = path.join(repo, 'lanes', lane.sub);
  const stage = fs.mkdtempSync(path.join(o.tmp || repo, '.stage-'));
  try {
    fs.mkdirSync(path.join(stage, 'lanes', lane.sub), { recursive: true });
    for (const e of index.items) fs.copyFileSync(path.join(dir, e.file), path.join(stage, 'lanes', lane.sub, e.file));
    for (const x of written) fs.writeFileSync(path.join(stage, 'lanes', lane.sub, x.entry.file), x.bytes);
    fs.writeFileSync(path.join(stage, 'lanes', lane.sub, 'index.json'), JSON.stringify(next, null, 1) + '\n');
    const back = await readBack({ kaspa, lane, by, fetchFn: checkoutFetch(stage, remote), indexUrl, targetOk, expectHashes: [...archived, ...settled.map(b => b.hash)] });
    out('  read back from the start as the browser reads it: ' + back.blocks + ' lane blocks, ' + back.txs + ' transactions, ' + back.items + ' items (' + back.unproven + ' unproven)');
    if (o.dry) { out('  --dry: nothing written'); return { written: written.length, committed: false, back }; }
    fs.mkdirSync(dir, { recursive: true });
    for (const x of written) fs.writeFileSync(path.join(dir, x.entry.file), x.bytes);
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(next, null, 1) + '\n');
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }

  // 4. commit (and push) only these files
  const files = [...written.map(x => path.join('lanes', lane.sub, x.entry.file)), path.join('lanes', lane.sub, 'index.json')].map(f => f.split(path.sep).join('/'));
  git(repo, ['add', '--', ...files]);
  const msg = written.length
    ? 'Lane ' + lane.sub.slice(0, 8) + ': ' + written.length + ' item(s), ' + settled.length + ' lane blocks to DAA ' + after.daa + (written.some(x => !x.entry.proven) ? ' (some unproven: older than nodes keep)' : '')
    : 'Lane ' + lane.sub.slice(0, 8) + ': seen to DAA ' + next.seen.daa;
  git(repo, ['commit', '-q', '-m', msg + (o.trailer ? '\n\n' + o.trailer : ''), '--', ...files], { TZ: 'UTC' });
  out('  committed ' + git(repo, ['rev-parse', '--short', 'HEAD']) + ': ' + msg);
  if (o.push) {
    const tok = process.env.ARCHIVE_PUSH_TOKEN;
    const cred = tok ? ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo username=' + (process.env.ARCHIVE_PUSH_USER || 'x-access-token') + '; echo password=' + tok + '; }; f'] : [];
    execFileSync('git', ['-C', repo, ...cred, 'push', '-q', 'origin', 'HEAD:' + (o.branch || 'main')], { stdio: 'inherit' });
    out('  pushed');
  }
  return { written: written.length, committed: true };
}

async function connect(kaspa, network, url) {
  if (typeof globalThis.WebSocket !== 'function') throw new Error('no WebSocket in this Node (use Node 22)');
  const r = new kaspa.RpcClient({ ...(url ? { url } : { resolver: new kaspa.Resolver() }), encoding: kaspa.Encoding.Borsh, networkId: network });
  await within(r.connect(), 30000, 'connect');
  if (!(await within(r.getServerInfo(), 10000, 'getServerInfo')).isSynced) throw new Error('the node is not synced');
  return r;
}

async function main() {
  const a = process.argv.slice(2), flag = n => { const i = a.indexOf('--' + n); return i >= 0 ? a[i + 1] : undefined; }, has = n => a.includes('--' + n);
  const kaspa = await loadKaspa();
  if (flag('new-key')) {
    const f = flag('new-key');
    if (fs.existsSync(f)) throw new Error(f + ' exists: not overwritten');
    const p = new kaspa.PrivateKey(crypto.randomBytes(32).toString('hex'));
    const address = p.toKeypair().toAddress(flag('network') || 'testnet-10').toString();
    fs.writeFileSync(f, JSON.stringify({ note: 'lane archive writer key (tools/archive-github.mjs): signs archive items; a record names its address in lane.archives[].by', address, privateKey: p.toString() }, null, 1) + '\n', { mode: 0o600 });
    console.log('new writer key in ' + f + ': ' + address);
    return;
  }
  const rec = flag('record') ? JSON.parse(fs.readFileSync(flag('record'), 'utf8')) : {};
  const lane = laneOf(rec, { sub: flag('sub'), startHash: flag('start-hash'), startDaa: flag('start-daa'), world: flag('world'), network: flag('network'), feed: flag('feed') });
  if (!flag('repo') || !flag('key') || (!lane.feed && !flag('backup'))) throw new Error('usage: node tools/archive-github.mjs --record <record.json> --repo <checkout> --key <key file> [--feed <url> | --backup <file>] [--push] [--dry]');
  const rpc = await connect(kaspa, lane.network, flag('node'));
  try {
    await run({ kaspa, lane, repo: flag('repo'), key: flag('key'), backup: flag('backup'), rpc, push: has('push'), dry: has('dry'), branch: flag('branch'), trailer: process.env.ARCHIVE_COMMIT_TRAILER || '' });
  } finally { try { await rpc.disconnect(); } catch { /* gone */ } }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then(() => process.exit(0), e => { console.error('archive-github: ' + ((e && e.message) || e)); process.exit(1); });
}
