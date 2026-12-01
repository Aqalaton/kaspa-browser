// Writes one lane archive item (src/chain/lanearchive.js writeArchiveItem) from what a writer gathered from a node it runs; it uploads nothing.
//   node tools/archive-write.mjs <item.json> <key file> <out.gz>
// item.json: { game, sub, n, prev, after: { hash, daa }, startLane, blocks, mh, end: { hash, header, parentHash, parentHeader, proof }, lane: { tip, blue } }
//   blocks: the lane's blocks after `after`, exactly as a lane feed sends them (lanefeed.js createLaneFeedRpc), ending at end.hash;
//   end: getBlock(end.hash).header, its selected parent's hash and header, and getSeqCommitLaneProof({ blockHash: end.hash, laneKey }).
// key file: the writer's Kaspa private key (hex). A record names the writer's address in lane.archives[].by; a reader trusts no other key.
// Writes <out.gz> (the item's data) and <out.gz>.tags.json (the tags to upload it with, to Arweave by any uploader), and checks the item the way a
// reader will, up to its end (a reader also needs a difficulty to judge the end headers by; here any target passes, so only the format is checked).
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = webcrypto;

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const [itemFile, keyFile, out] = process.argv.slice(2);
if (!itemFile || !keyFile || !out) { console.error('usage: node tools/archive-write.mjs <item.json> <key file> <out.gz>'); process.exit(2); }
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const { writeArchiveItem, openArchiveItem, kaspaVerifier } = await import('../src/chain/lanearchive.js');

const item = JSON.parse(fs.readFileSync(itemFile, 'utf8'));
const privateKey = fs.readFileSync(keyFile, 'utf8').trim();
const network = String(item.network || 'testnet-10');
const by = new k.PrivateKey(privateKey).toKeypair().toAddress(network).toString();
const w = await writeArchiveItem({ kaspa: k, privateKey, by, ...item });
fs.writeFileSync(out, w.bytes);
fs.writeFileSync(out + '.tags.json', JSON.stringify(w.tags, null, 1));
try {
  await openArchiveItem(w.bytes, { id: 'local', kaspa: k, game: item.game, sub: item.sub, trusted: [by], kaspaVerify: kaspaVerifier(k), targetOk: () => true });
  console.log('item written and read back: ' + out + ' (' + w.bytes.length + ' bytes), signed by ' + by);
} catch (e) {
  console.error('item written, but a reader refuses it: ' + e.message);
  process.exit(1);
}
