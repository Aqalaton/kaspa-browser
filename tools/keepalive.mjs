// KEEP A LANE ONE STRETCH. A lane's tip commits to its history only back to its last quiet spell longer than Kaspa's finality window (about twelve
// hours: paper section 5, "stretches"); once nodes prune the blocks of an older stretch (about thirty hours), no browser can prove it, and its orders
// reach the app marked `unproven`. A lane that never goes quiet for twelve hours stays ONE stretch, committed to by its newest tip, which nodes keep.
// This sends a minimal order into an app's lane every `--every` (default 6 h, at most 11 h, so one missed send still leaves margin):
//   { t: 'keepalive' }   an order every reader accepts (protocol.js orderRefusal) and the canvas's rules ignore (core.js: "not a paint order")
// It does not repair history that is already split: the stretches before the first keep-alive stay as they are (old ones unproven once pruned).
// Each keep-alive after the first spends the change of the one before, in the same stretch, so its sender is lane-intrinsic (c = 1), not that it matters.
//
// NOT RUN. Running it spends test KAS (about 0.002 a send, about 0.01 a day) from a key, so it is the lane owner's step, not the browser's:
//   KB_KEEPALIVE_KEY_FILE=<file holding a testnet private key, hex> node tools/keepalive.mjs --name canvas [--every 6h] [--node wss://...] [--once]
//   node tools/keepalive.mjs --name canvas --dry-run           says what it would send and how often; no key, no network
// Needs Node 22 (a global WebSocket for the SDK's RPC client). TESTNET ONLY: it refuses a record whose network is not a testnet. The key is read from a
// file (never from the command line, where other processes can see it) and is never printed. One instance per lane: two would only spend twice.
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { orderRefusal } from '../src/browser/protocol.js';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i < 0 ? def : (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true); };

export const KEEPALIVE_ORDER = Object.freeze({ t: 'keepalive' });
export const MAX_EVERY_MS = 11 * 3600 * 1000;      // under the ~12 h finality window, with an hour to spare
export const MIN_EVERY_MS = 10 * 60 * 1000;
/** '6h', '90m', '3600s' or milliseconds -> ms; throws outside [MIN_EVERY_MS, MAX_EVERY_MS]. */
export function parseEvery(s) {
  const m = /^(\d+(?:\.\d+)?)(h|m|s|ms)?$/.exec(String(s).trim());
  if (!m) throw new Error('--every: say 6h, 90m or 3600s');
  const ms = Math.round(Number(m[1]) * { h: 3600000, m: 60000, s: 1000, ms: 1 }[m[2] || 'ms']);
  if (ms > MAX_EVERY_MS) throw new Error('--every ' + s + ' is longer than 11 h: a lane quiet for more than the finality window (about 12 h) splits into stretches');
  if (ms < MIN_EVERY_MS) throw new Error('--every ' + s + ' is shorter than 10 minutes: that only spends more');
  return ms;
}

async function main() {
  const name = arg('name', null), dry = !!arg('dry-run', false), once = !!arg('once', false);
  const every = parseEvery(arg('every', '6h'));
  const names = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/names.json'), 'utf8')).names || {};
  const rec = names[name];
  if (!rec || !rec.lane || !rec.lane.subnetworkId) throw new Error('no app with a lane named ' + name + ' in public/names.json (try --name canvas)');
  if (!/^testnet-/.test(String(rec.network))) throw new Error('refused: ' + name + ' is on ' + rec.network + ', and this tool is for testnets only');
  const why = orderRefusal(KEEPALIVE_ORDER);
  if (why) throw new Error('the keep-alive order would be refused by readers: ' + why);
  const plan = name + '.kaspa: lane ' + rec.lane.subnetworkId + ' on ' + rec.network + ', one ' + JSON.stringify(KEEPALIVE_ORDER) + ' every ' + (every / 3600000).toFixed(2) + ' h' + (once ? ' (once)' : '');
  if (dry) { console.log('dry run, nothing sent: ' + plan + '; about 0.002 test KAS a send'); return; }
  const keyFile = process.env.KB_KEEPALIVE_KEY_FILE;
  if (!keyFile) throw new Error('set KB_KEEPALIVE_KEY_FILE to a file holding the paying key (hex); it is never taken from the command line');
  const keyHex = fs.readFileSync(keyFile, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) throw new Error('the key file must hold one 64-character hex private key');
  if (typeof globalThis.WebSocket !== 'function') throw new Error('needs Node 22 (a global WebSocket)');
  const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
  k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
  const { createSender } = await import('../src/chain/sender.js');
  const node = arg('node', null);
  const rpc = new k.RpcClient(node ? { url: String(node), encoding: k.Encoding.Borsh, networkId: rec.network } : { resolver: new k.Resolver(), encoding: k.Encoding.Borsh, networkId: rec.network });
  await rpc.connect();
  const sender = createSender({ kaspa: k, rpc, privateKeyHex: keyHex, network: rec.network, lane: rec.lane.subnetworkId });
  console.log(plan + '; paying from ' + sender.address + ' through ' + rpc.url);
  for (;;) {
    let next = every;
    try {
      await sender.refreshFeerate();
      const r = await sender.sendOrder({ ...KEEPALIVE_ORDER });
      console.log(new Date().toISOString() + ' sent ' + r.txId + ', fee ' + (Number(r.fee) / 1e8).toFixed(5) + ' KAS');
    } catch (e) {
      next = Math.min(every, 5 * 60000);                             // try again in five minutes: a missed send must not become a quiet spell
      console.error(new Date().toISOString() + ' not sent (' + String((e && e.message) || e).slice(0, 200) + '); trying again in ' + next / 60000 + ' min');
      try { await sender.refreshUtxos(); } catch { /* the node: next time */ }
    }
    if (once && next === every) break;
    await new Promise(r => setTimeout(r, next));
  }
  await rpc.disconnect();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(String((e && e.message) || e)); process.exit(1); });
