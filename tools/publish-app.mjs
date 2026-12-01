// Publish a built app (tools/build-app.mjs) to Arweave and write its record into the name list (public/names.json).
//   AR_KEY=<arweave key file (JWK)> node tools/publish-app.mjs canvas
// TESTNET: it uploads to ar.io's free testnet service and reads the item back through the testnet gateway, checking the SHA-256, before it writes the
// record. The app's record comes from src/apps/<name>/app.json (title, about, network, caps: the abilities it may ask the browser for) and,
// for an app with a lane of its own, src/apps/<name>/lane.json.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildDataItem, upload, fetchData, AR_TESTNET_UPLOAD, AR_TESTNET_GATEWAY, AR_MAINNET_UPLOAD } from '../src/arweave.js';
// ARWEAVE_MAINNET=yes (the owner's go-ahead): Arweave mainnet through ArDrive Turbo's free tier (an app is far under 105 KiB); refused, never
// charged, if it is not free. The record then names mainnet gateways.
const MAINNET = process.env.ARWEAVE_MAINNET === 'yes';
const ENDPOINT = MAINNET ? AR_MAINNET_UPLOAD : AR_TESTNET_UPLOAD, READ = MAINNET ? 'https://turbo-gateway.com' : AR_TESTNET_GATEWAY;
const GATEWAYS = MAINNET ? ['https://arweave.net', 'https://turbo-gateway.com'] : [AR_TESTNET_GATEWAY];
import { loadSigner } from './arweave-signer.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const name = process.argv[2] || 'canvas';
if (!process.env.AR_KEY) { console.error('AR_KEY=<arweave key file> is needed'); process.exit(1); }
const signer = loadSigner(process.env.AR_KEY);
const file = path.join(ROOT, 'dist-apps', name + '.html'), data = new Uint8Array(fs.readFileSync(file));
const sha256 = crypto.createHash('sha256').update(data).digest('hex');
const read = f => { const p = path.join(ROOT, 'src/apps', name, f); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null; };
const laneFile = read('lane.json'), app = { ...(laneFile || {}), ...(read('app.json') || {}) };
if (!app.network) { console.error('src/apps/' + name + '/app.json (or lane.json) must name the network'); process.exit(1); }
const item = await buildDataItem({ data, signer, tags: [
  { name: 'Content-Type', value: 'text/html' }, { name: 'App-Name', value: 'KaspaBrowser' }, { name: 'Kind', value: 'app' }, { name: 'Name', value: name }, { name: 'SHA-256', value: sha256 }] });
if (MAINNET && item.bytes.length > 107520) { console.error('over the free item size: nothing uploaded'); process.exit(1); }
const up = await upload(item, { endpoint: ENDPOINT });
if (MAINNET && !up.free) { console.error('Turbo did not take it for free: stopping (nothing paid)'); process.exit(1); }
console.log('uploaded', name, '|', data.length, 'bytes | id', up.id, '| free', up.free);
let back = null;
for (let i = 0; i < 30 && !back; i++) { try { back = await fetchData({ gateway: READ, id: up.id }); } catch { await new Promise(r => setTimeout(r, 4000)); } }
if (!back) { console.error('the gateway does not serve it yet: the record is NOT written'); process.exit(1); }
if (crypto.createHash('sha256').update(back).digest('hex') !== sha256) { console.error('the gateway served other bytes: the record is NOT written'); process.exit(1); }
console.log('read back through', READ, ': sha256 matches');
// a copy served with the browser itself, named by its hash: a fallback for whoever cannot reach the gateway (the hash check makes it as good)
fs.mkdirSync(path.join(ROOT, 'public/apps'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'public/apps', sha256 + '.html'), data);
const listFile = path.join(ROOT, 'public/names.json');
const list = JSON.parse(fs.readFileSync(listFile, 'utf8'));
// the record's own policy for its lane (plain / plainKinds / value / fresh / unprovenHistory: host.js VALUE BY DEFAULT and others) is kept from the record
// before, and lane.json may set it; dropping `plain` would make every order of the app value-bearing
const POLICY = ['plain', 'plainKinds', 'value', 'fresh', 'unprovenHistory'], policyOf = l => Object.fromEntries(POLICY.filter(k => l && l[k] !== undefined).map(k => [k, l[k]]));
const before = list.names[name], policy = { ...policyOf(before && before.lane), ...policyOf(app.lane) };
list.names[name] = { title: app.title || name, about: app.about || '', arweave: up.id, sha256, gateways: GATEWAYS, mirrors: ['apps/' + sha256 + '.html'],
  network: app.network, ...(Array.isArray(app.caps) && app.caps.length ? { caps: app.caps } : {}),
  ...(laneFile ? { created: app.created, startHash: app.startHash, startDaa: app.startDaa, lane: { subnetworkId: app.lane.subnetworkId, start: app.lane.start, feeds: app.lane.feeds || [], ...policy } } : {}) };
fs.writeFileSync(listFile, JSON.stringify(list, null, 1) + '\n');
console.log('record written to public/names.json');
