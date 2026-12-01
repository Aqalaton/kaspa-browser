// The page verifier (verify/extension/) in a real Chromium, loaded unpacked into a throwaway profile, against copies of the built page (dist/,
// `npm run build` first) served on 127.0.0.1 and on a second host name (kb-gw.localhost, mapped to 127.0.0.1: a *.localhost name, because a page the extension fulfils from a name that is not
// local is treated as public by Local Network Access and may not load from 127.0.0.1), with a throwaway release key made here:
//   honest                the build, signed: VERIFIED, every file checked (the SDK's wasm too), a file not in the release refused, an app by path
//   honest, bad headers   the same with a Refresh header on every response: the page never gets the server's headers
//   one byte of a JS chunk changed | a script injected into index.html | the wasm swapped | signed by another key | no release at all: BLOCKED
//   control               the injected copy at a place the extension does not guard: the injected script runs (so the probes do work)
//   own host              a release on a host that serves nothing else: VERIFIED; another page at that origin is BLOCKED (it could read the wallet)
//   switched off          the debugger detached from a verified tab: its next requests to the guarded place are blocked, not let through
// Run (Node 22, Playwright 1.65.1: npm i --no-save playwright@1.65.1): node verify/test/extension.test.mjs  (KB_CHROMIUM=<chrome.exe> to use another
// Chromium build: branded Chrome no longer loads unpacked extensions from the command line)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
process.removeAllListeners('warning');
const { newReleaseKey, signDir } = await import('../../tools/release-manifest.mjs');
const { verifySite } = await import('../../tools/verify-site.mjs');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), DIST = path.join(ROOT, 'dist');
if (!fs.existsSync(path.join(DIST, 'index.html'))) { console.error('no dist/: run npm run build first'); process.exit(1); }
let fails = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ok = (c, m, dbg) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) { fails++; if (dbg !== undefined) console.log('     ', JSON.stringify(dbg).slice(0, 600)); } };
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-verify-'));
const site = v => path.join(work, 'site', v);

// ---- the copies, and a throwaway release key (and another, for the wrongly signed copy)
const key = await newReleaseKey(), stranger = await newReleaseKey();
fs.cpSync(DIST, site('honest'), { recursive: true });
await signDir(site('honest'), [key], { commit: 'test' });
const variant = (name, change) => { fs.cpSync(site('honest'), site(name), { recursive: true }); change(site(name)); };
const chunk = fs.readdirSync(path.join(DIST, 'assets')).find(f => /^index-.*\.js$/.test(f));
variant('js1', d => {                                                  // ONE byte of the page's main chunk, inside a string ("Kaspa" -> "Kaspb")
  const f = path.join(d, 'assets', chunk), b = fs.readFileSync(f), i = b.indexOf('Kaspa'); b[i + 4] = 'b'.charCodeAt(0); fs.writeFileSync(f, b);
});
const INJECT = '<script>window.__injected = 1; fetch("/beacon/" + location.pathname.split("/")[1])</script>';   // tells the server it ran
variant('inject', d => { const f = path.join(d, 'index.html'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('</head>', INJECT + '</head>')); });
variant('control', d => { const f = path.join(d, 'index.html'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('</head>', INJECT + '</head>')); });
variant('wasm', d => { const f = path.join(d, 'kaspa/kaspa_bg.wasm'), b = fs.readFileSync(f); b[b.length >> 1] ^= 0xff; fs.writeFileSync(f, b); });
fs.cpSync(DIST, site('otherkey'), { recursive: true }); await signDir(site('otherkey'), [stranger], { commit: 'test' });
fs.cpSync(DIST, site('unsigned'), { recursive: true });
// the layout Arweave serves (tools/publish-site.mjs STAGE=, mainnet: the SDK gzipped in pieces), with release.json signed by publish-site itself
fs.writeFileSync(path.join(work, 'key.local.json'), JSON.stringify(key));
execFileSync(process.execPath, [path.join(ROOT, 'tools/publish-site.mjs')], { env: { ...process.env, STAGE: site('pieces'), ARWEAVE_MAINNET: 'yes', RELEASE_KEY: path.join(work, 'key.local.json'), AR_KEY: '' }, stdio: 'ignore' });

// ---- a server like a gateway: any path that is not a file gets the page (the manifest's fallback); /headers/ adds a Refresh header
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
const beacons = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  let [, v, ...rest] = u.pathname.split('/');
  if (/^kb-own\./.test(req.headers.host || '') && v !== 'beacon') {   // a host of the release's own: /app/ is the release, /evil.html another page
    if (v === 'evil.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(fs.readFileSync(path.join(site('control'), 'index.html'))); }
    if (v === 'app') v = 'honest'; else { res.writeHead(404); return res.end(); }
  }
  if (v === 'beacon') { beacons.push(rest[0]); res.writeHead(204); return res.end(); }
  const dir = v === 'headers' ? site('honest') : site(v);
  if (!v || !fs.existsSync(dir)) { res.writeHead(404); return res.end('no'); }
  let f = path.join(dir, ...rest.map(decodeURIComponent));
  if (!f.startsWith(dir)) { res.writeHead(400); return res.end(); }
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { if (rest.join('/') === 'release.json') { res.writeHead(404); return res.end('none'); } f = path.join(dir, 'index.html'); }
  const h = { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' };
  if (v === 'headers') h.Refresh = '1; url=/control/';
  res.writeHead(200, h); res.end(fs.readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port, A = 'http://127.0.0.1:' + PORT, B = 'http://kb-gw.localhost:' + PORT, C = 'http://kb-own.localhost:' + PORT;
const guarded = [C + '/app/', A + '/pieces/', A + '/honest/', B + '/headers/', B + '/js1/', B + '/inject/', B + '/wasm/', B + '/otherkey/', B + '/unsigned/'];

// ---- the extension, with the test key pinned and the test places guarded
const ext = path.join(work, 'ext');
fs.cpSync(path.join(ROOT, 'verify/extension'), ext, { recursive: true });
const cfg = JSON.parse(fs.readFileSync(path.join(ext, 'config.json'), 'utf8'));
fs.writeFileSync(path.join(ext, 'config.json'), JSON.stringify({ ...cfg, keys: [key.publicKey], prefixes: guarded, sharedHosts: ['127.0.0.1', 'kb-gw.localhost'], arweave: { gateways: [], manifests: [] } }));
const ctx = await chromium.launchPersistentContext(path.join(work, 'profile'), {
  channel: 'chromium', headless: true, ...(process.env.KB_CHROMIUM ? { executablePath: process.env.KB_CHROMIUM } : {}),   // KB_CHROMIUM: another chrome.exe
  args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext, '--host-resolver-rules=MAP kb-gw.localhost 127.0.0.1, MAP kb-own.localhost 127.0.0.1'],
});
let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
const EXT = sw.url().replace(/[^/]*$/, '');                    // chrome-extension://<id>/
await sw.evaluate(() => globalThis.kbReady);
const states = () => sw.evaluate(async () => Promise.all((await chrome.tabs.query({})).map(async t => ({ tab: t.id, url: t.url, badge: await chrome.action.getBadgeText({ tabId: t.id }), ...(globalThis.kbStates.get(t.id) || {}) }))));
async function settle(prefix, want, ms = 20000) {
  const end = Date.now() + ms; let s;
  while (Date.now() < end) { s = (await states()).find(x => x.prefix === prefix); if (s && want.includes(s.status)) return s; await new Promise(r => setTimeout(r, 200)); }
  return s || null;
}
async function waitUrl(page, test, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end && !test(page.url())) await sleep(100); return page.url(); }
async function open(url) { const page = await ctx.newPage(); await page.goto(url).catch(() => {}); return page; }

try {
  // 1. honest
  {
    const page = await open(A + '/honest/');
    const s = await settle(A + '/honest/', ['verified', 'blocked']);
    await waitUrl(page, u => u === A + '/honest/');
    await page.waitForSelector('#status', { timeout: 10000 }).catch(() => {});
    await sleep(1500);
    const s2 = (await states()).find(x => x.prefix === A + '/honest/');
    ok(s && s.status === 'verified' && s2.badge === 'OK' && page.url() === A + '/honest/' && await page.$('#status') !== null, 'the honest build: VERIFIED (badge OK), and the page runs at its own address', [s, page.url(), await states()]);
    ok(s2.files >= 6 && s2.version && s2.commit === 'test' && s2.keys && s2.keys.length === 1, 'every file it loaded was checked (' + s2.files + ': the page, its chunks, names, blocklist, reference header)', s2);
    const wasm = await page.evaluate(() => fetch('kaspa/kaspa_bg.wasm').then(r => r.arrayBuffer()).then(b => b.byteLength, e => 'refused: ' + e.message));
    ok(wasm === fs.statSync(path.join(DIST, 'kaspa/kaspa_bg.wasm')).size, 'the SDK\'s wasm (11 MB) is checked and delivered');
    const evil = await page.evaluate(() => fetch('evil.js').then(r => 'delivered ' + r.status, () => 'refused'));
    const s3 = (await states()).find(x => x.prefix === A + '/honest/');
    ok(evil === 'refused' && s3.status === 'verified' && s3.unlisted >= 1, 'a file not in the release is never delivered (the server would have answered it)');
    const byPath = await open(A + '/honest/canvas.kaspa');
    await sleep(1500);
    const s4 = (await states()).find(x => x.url === A + '/honest/canvas.kaspa');
    ok(s4 && s4.status === 'verified' && byPath.url() === A + '/honest/canvas.kaspa', 'an app by path (/canvas.kaspa) gets the release\'s fallback page, verified');
    await byPath.close();
    // switched off: detach the debugger from the verified tab, as the user's "Cancel" on the debugging bar would
    // (detach() called by the extension fires no onDetach, so the test hands the event to the extension's own handler)
    await sw.evaluate(async u => { const t = (await chrome.tabs.query({})).find(t => t.url === u); await chrome.debugger.detach({ tabId: t.id }); await globalThis.kbDetached({ tabId: t.id }, 'canceled_by_user'); }, A + '/honest/');
    await sleep(500);
    const after = await page.evaluate(() => fetch('names.json', { cache: 'no-store' }).then(r => 'delivered ' + r.status, () => 'refused'));
    const s5 = (await states()).find(x => x.url === A + '/honest/');
    ok(after === 'refused' && s5.status === 'off' && s5.badge === 'OFF', 'checking switched off (debugger detached): the badge says OFF and the guarded place is blocked for the tab, not let through', [after, s5, await states()]);
    await page.close();
  }
  // 1b. the Arweave layout: an app by path loads the SDK from its pieces, every piece checked
  {
    const page = await open(A + '/pieces/canvas.kaspa');
    const s = await settle(A + '/pieces/', ['verified', 'blocked']);
    const end = Date.now() + 30000; let s2;
    while (Date.now() < end) { s2 = (await states()).find(x => x.prefix === A + '/pieces/'); if (s2.status !== 'verified' || s2.files >= 20) break; await sleep(300); }
    await sleep(1000); s2 = (await states()).find(x => x.prefix === A + '/pieces/');
    const pieces = fs.readdirSync(path.join(site('pieces'), 'kaspa')).filter(f => /\.gz\.\d+$/.test(f)).length;
    ok(s && s.status === 'verified' && s2.status === 'verified' && s2.files >= pieces + 6 && page.url() === A + '/pieces/canvas.kaspa', 'the layout publish-site stages for Arweave (signed by publish-site): VERIFIED, the SDK pieces (' + pieces + ' gzipped) each checked, ' + s2.files + ' files in all', s2);
    await page.close();
  }
  // 1c. the same check from the command line (tools/verify-site.mjs), no browser
  {
    const good = await verifySite(A + '/honest/', { keys: [key.publicKey] }), bad = await verifySite(A + '/js1/', { keys: [key.publicKey] }), other = await verifySite(A + '/otherkey/', { keys: [key.publicKey] });
    ok(good.ok && good.checked === Object.keys(good.release.files).length && !bad.ok && bad.bad.length === 1 && bad.bad[0] === 'assets/' + chunk && !other.ok, 'tools/verify-site.mjs: the honest copy passes (' + good.checked + ' files), the changed chunk and a stranger’s release do not', [good.problem, bad.bad, other.problem]);
  }
  // 2. honest bytes, hostile headers
  {
    const direct = await fetch(B.replace('kb-gw.localhost', '127.0.0.1') + '/headers/');
    ok(direct.headers.get('refresh') === '1; url=/control/', '(the server does send a Refresh header to /control/)');
    const page = await open(B + '/headers/');
    const s = await settle(B + '/headers/', ['verified', 'blocked']);
    await sleep(3000);
    ok(s && s.status === 'verified' && page.url() === B + '/headers/', 'a Refresh header from the server never reaches the page: still on the verified page after 3 s', [s, page.url()]);
    await page.close();
  }
  // 3. tampered copies
  for (const [v, what, re] of [['js1', 'one byte of a JS chunk changed', /assets\/index-.*does not match/], ['inject', 'a script injected into index.html', /index\.html does not match/],
    ['otherkey', 'a release signed by another key', /not signed by a pinned release key/], ['unsigned', 'no signed release', /no signed release/]]) {
    const page = await open(B + '/' + v + '/');
    await settle(B + '/' + v + '/', ['blocked']);                    // (the page itself may verify first: a chunk is checked after it)
    await waitUrl(page, u => u.startsWith(EXT + 'blocked.html'));
    await sleep(300);
    const s = (await states()).find(x => x.prefix === B + '/' + v + '/');
    ok(s && s.status === 'blocked' && re.test(s.problem) && page.url().startsWith(EXT + 'blocked.html') && (await states()).find(x => x.prefix === B + '/' + v + '/').badge === 'NO', what + ': BLOCKED before it ran (' + (s && s.problem) + ')', [s, page.url(), await states()]);
    await page.close();
  }
  ok(!beacons.includes('inject'), 'the injected script never ran (it would have told the server)', beacons);
  // 4. the wasm swapped: the page itself verifies, the SDK does not
  {
    const page = await open(B + '/wasm/');
    const s = await settle(B + '/wasm/', ['verified', 'blocked']);
    const got = await page.evaluate(() => fetch('kaspa/kaspa_bg.wasm').then(r => 'delivered ' + r.status, () => 'refused')).catch(() => 'refused (page gone)');
    const s2 = await settle(B + '/wasm/', ['blocked']);
    await waitUrl(page, u => u.startsWith(EXT + 'blocked.html'));
    ok(s && s.status !== 'blocked' && got.startsWith('refused') && s2.status === 'blocked' && /kaspa_bg\.wasm does not match/.test(s2.problem) && page.url().startsWith(EXT + 'blocked.html'), 'the SDK\'s wasm swapped: never delivered, and the page is taken away (' + s2.problem.slice(0, 60) + '...)', [s, got, s2, page.url()]);
    await page.close();
  }
  // 5. a host of the release's own (kb-own: not listed as shared): the release at /app/ verifies; another page at the same origin is blocked,
  //    because it could read the page's storage (the saved wallet)
  {
    const page = await open(C + '/app/');
    const s = await settle(C + '/app/', ['verified', 'blocked']);
    await waitUrl(page, u => u === C + '/app/');
    ok(s && s.status === 'verified' && page.url() === C + '/app/', 'a release on a host of its own: VERIFIED', s);
    await page.close();
    const evil = await open(C + '/evil.html');
    const e = await settle(C + '/', ['blocked', 'verified']);
    await waitUrl(evil, u => u.startsWith(EXT + 'blocked.html'));
    ok(e && e.status === 'blocked' && /not part of its release/.test(e.problem) && evil.url().startsWith(EXT + 'blocked.html') && !beacons.includes('control'), 'another page at that origin (outside the release folder) is BLOCKED and never ran', [e, evil.url(), beacons]);
    await evil.close();
  }
  // 6. control: the same injected copy where the extension does not guard
  {
    const page = await open(A + '/control/');
    await page.waitForSelector('#status', { timeout: 10000 }).catch(() => {});
    await sleep(500);
    ok(await page.evaluate(() => window.__injected) === 1 && beacons.includes('control'), 'control: the injected script RUNS where the extension does not guard (so the blocked cases above were real)');
    await page.close();
  }
} finally {
  await ctx.close().catch(() => {});
  server.close();
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(fails ? fails + ' FAILED' : 'all extension checks passed');
process.exit(fails ? 1 : 0);
