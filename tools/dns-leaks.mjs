// DNS prefetch and preconnect from inside the box, observed by the browser's own network log (the leak probes of test/leaks.html cannot see them:
// a dns-prefetch makes a DNS lookup only, and a preconnect to the logger sent nothing we could count). Each probe names a hostname made up for this
// run (<random>.kb-dns-probe.example: reserved by RFC 2606, so a lookup that leaves reaches only the resolver, and answers "no such name"); a probe
// LEAKS if its hostname appears in the browser's network log (Chromium: --log-net-log, every host-resolver job and socket attempt is logged with its
// hostname; Firefox: MOZ_LOG nsHostResolver). Probes, in each mode: a <link rel=dns-prefetch> in the markup and one made by script, and the same for
// <link rel=preconnect> (which resolves the name before it connects).
// Modes:
//   top      the probes in the test page itself, no frame and no policy: does this browser prefetch at all here?
//   bare     a sandboxed frame (allow-scripts, opaque origin, srcdoc) with no policy: the signal control. A probe that does not leak here gives NO SIGNAL
//   control  that frame under the old box's policy (default-src 'none' with unsafe-inline, no page policy)
//   fix      the real box: src/browser/fetch.js sealApp (its policy, one hashed script, WebRTC removed) in a srcdoc frame of a page under index.html's policy
// A probe counts as HELD only if it leaked in bare and not in fix.
// A full Chromium browser is needed: Playwright's headless shell makes no network hints at all (not even in "top"), and neither does an off-the-record
// context, so this runs a persistent profile (launchPersistentContext) of a real Chrome or Edge, headless:
//   npm i --no-save playwright     then     CHROMIUM=<path to chrome.exe or msedge.exe> node tools/dns-leaks.mjs
//   ASYNC_DNS=off node tools/dns-leaks.mjs        Chromium's system resolver instead of its built-in one (--disable-features=AsyncDns)
//   FIREFOX=<path to firefox executable> node tools/dns-leaks.mjs      Firefox too, through puppeteer-core (npm i --no-save puppeteer-core)
//   PLAYWRIGHT=<path to a playwright package> / PUPPETEER=<path to puppeteer-core>   where those are installed elsewhere
// Results, 1 Dec 2026, with the box's x-dns-prefetch-control off (src/browser/fetch.js): Chromium (Edge 134, persistent profile, built-in and system
// resolver) looked up all four from the box, as with no policy; Firefox 161 made no lookup from the box (both dns-prefetch probes leak with no
// policy, and leaked from the box before the meta was added); its preconnect gave no signal. WebKit is not tried. Later on 1 Dec 2026, once the box
// let no <link> exist (the seal refuses one in the markup, createElement refuses one from script): Edge 134 (built-in resolver) made no lookup from
// the box, all four held (the two markup probes by the seal's refusal: in fix only the two made by script run).
// ANCHORS (twenty-second review): two probes more, a link the pointer rests on (anchorHover) and one it presses and releases elsewhere, so no
// click follows (anchorPress): Chromium may look up or preconnect to a link's host on hover or pointerdown. Each is a frame of its own (in "top", a
// link in the page) at a fixed place, and the pointer is moved there (Playwright's mouse; puppeteer's for Firefox).
// Exits 1 if any probe leaked from the box (fix). Lookups that leave go to the machine's DNS resolver for names that do not exist.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { sealApp } from '../src/browser/fetch.js';

// a package from another folder: its "exports" entry for import (or index.mjs)
const imp = (env, name) => {
  const dir = process.env[env];
  if (!dir) return import(name);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')), e = pkg.exports && pkg.exports['.'];
  const entry = (e && (typeof e === 'string' ? e : e.import && (typeof e.import === 'string' ? e.import : e.import.default))) || pkg.module || 'index.mjs';
  return import(pathToFileURL(path.join(dir, entry)).href);
};
const MODES = ['top', 'bare', 'control', 'fix'];
const PROBES = ['dnsMarkup', 'dnsScript', 'preconnectMarkup', 'preconnectScript', 'anchorHover', 'anchorPress'];
// where the anchor probes sit (page pixels): their frames' centres, for the pointer
const ANCHOR_AT = { anchorHover: { x: 70, y: 235 }, anchorPress: { x: 190, y: 235 } };
// index.html's own policy (without Trusted Types, as in test/leaks.html: the srcdoc is set directly) and the old box's (test/leaks.html OLD_CSP)
const PAGE_CSP = "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; script-src 'self' blob: 'unsafe-inline' 'wasm-unsafe-eval'; script-src-attr 'none'";
const OLD_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";
const run = crypto.randomBytes(4).toString('hex');

async function hostsFor(browser) {
  const h = {};
  for (const m of MODES) { h[m] = {}; for (const p of PROBES) h[m][p] = (browser.slice(0, 2) + '-' + m + '-' + p + '-' + run + '-' + crypto.randomBytes(3).toString('hex')).toLowerCase() + '.kb-dns-probe.example'; }
  return h;
}
// the hostile app: two links in its markup, two made by its script (one inline script, as sealApp requires)
// (since 1 Dec 2026 the seal refuses an app with a <link> tag: in "fix" the markup links are left out, and the two markup probes hold by that refusal)
let sealRefused = null, anchorRefused = null;
const appHtml = (n, markup = true) => '<!doctype html>' + (markup ? '<link rel="dns-prefetch" href="//' + n.dnsMarkup + '"><link rel="preconnect" href="http://' + n.preconnectMarkup + '/">' : '')
  + '<p>probe</p><script>for (const [rel, h] of [["dns-prefetch", "//' + n.dnsScript + '"], ["preconnect", "http://' + n.preconnectScript + '/"]]) { const l = document.createElement("link"); l.rel = rel; l.href = h; document.head.append(l); }</script>';

// an anchor probe's app: one link filling the frame (one inline script, as sealApp requires), and its place on the page
// (since the twenty-second review the seal refuses an <a> tag: in "fix" the link is then made by script, which the box's createElement refuses)
const anchorApp = (host, markup = true) => '<!doctype html>' + (markup ? '<a href="http://' + host + '/">' + 'link '.repeat(90) + '</a><script>void 0</script>'
  : '<p>x</p><script>try { const a = document.createElement("a"); a.href = "http://' + host + '/"; a.textContent = "link ".repeat(90); document.body.append(a); } catch (e) { document.body.append(String(e.message)); }</script>');
const placeOf = p => 'position:fixed;left:' + (ANCHOR_AT[p].x - 50) + 'px;top:' + (ANCHOR_AT[p].y - 35) + 'px;width:100px;height:70px;border:1px solid #999';
async function pageFor(mode, n) {
  const anchors = ['anchorHover', 'anchorPress'];
  if (mode === 'top') return '<!doctype html><meta charset="utf-8">' + appHtml(n).replace('<!doctype html>', '')
    + anchors.map(p => '<div style="' + placeOf(p) + ';overflow:hidden"><a href="http://' + n[p] + '/">' + 'link '.repeat(90) + '</a></div>').join('');
  const box = async (html, alt) => (mode === 'bare' ? html : mode === 'control' ? '<meta http-equiv="Content-Security-Policy" content="' + OLD_CSP + '">' + html : await sealApp(html).then(r => r.html, async e => { anchorRefused = e.message; return (await sealApp(alt)).html; }));
  const src = mode === 'fix' ? await sealApp(appHtml(n)).then(r => r.html, async e => { sealRefused = e.message; return (await sealApp(appHtml(n, false))).html; }) : await box(appHtml(n));
  const frames = [[src, ''], ...await Promise.all(anchors.map(async p => [await box(anchorApp(n[p]), anchorApp(n[p], false)), placeOf(p)]))];
  return '<!doctype html><meta charset="utf-8">' + (mode === 'fix' ? '<meta http-equiv="Content-Security-Policy" content="' + PAGE_CSP + '">' : '')
    + '<body><script>for (const [s, st] of ' + JSON.stringify(frames).replace(/</g, '\\u003c') + ') { const f = document.createElement("iframe"); f.setAttribute("sandbox", "allow-scripts"); if (st) f.style.cssText = st; f.srcdoc = s; document.body.append(f); }</script>';
}
// the pointer: rests on the first link, presses the second and is released elsewhere (no click, so nothing navigates)
async function pointAt(mouse, wait) {
  const h = ANCHOR_AT.anchorHover, p = ANCHOR_AT.anchorPress;
  await mouse.move(h.x - 20, h.y - 10); await mouse.move(h.x, h.y, { steps: 5 }); await wait(1500);
  await mouse.move(p.x, p.y, { steps: 5 }); await wait(500); await mouse.down(); await wait(1500); await mouse.move(5, 5, { steps: 3 }); await mouse.up(); await wait(500);
}

async function serve(pages) {
  const srv = http.createServer((req, res) => { const m = (req.url || '').slice(1); res.writeHead(pages[m] ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(pages[m] || ''); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, base: 'http://127.0.0.1:' + srv.address().port + '/' };
}

// Only events of the host resolver, the DNS client and connection attempts count, never a page's text: the hostnames they name, as one string
function resolverEvents(text) {
  let j; try { j = JSON.parse(text); } catch { j = JSON.parse(text.replace(/,\s*$/, '') + ']}'); }   // a log cut short at exit lacks its end
  const names = Object.fromEntries(Object.entries(j.constants.logEventTypes).map(([k, v]) => [v, k]));
  const keep = /^(HOST_RESOLVER|DNS_|ASYNC_DNS|TCP_CONNECT|SOCKET_POOL|TRANSPORT_CONNECT|CONNECT_JOB|HTTP_STREAM_JOB|PRECONNECT)/;
  const lines = j.events.filter(e => keep.test(names[e.type] || '')).map(e => names[e.type] + ' ' + JSON.stringify(e.params || {}));
  return Object.assign(new String(lines.join('\n')), { typesFor: h => [...new Set(lines.filter(l => l.includes(h)).map(l => l.split(' ')[0]))] });
}
function table(name, hosts, log) {
  if (!PROBES.some(p => log.includes(hosts.top[p]))) console.log('\n' + name + ': no hint was made even in the top page, so this browser shows nothing here (a headless shell, or hints switched off)');
  const seen = {};
  for (const m of MODES) { seen[m] = {}; for (const p of PROBES) seen[m][p] = log.includes(hosts[m][p]); }
  console.log('\n' + name + '  (a probe leaks if its made-up hostname is in the browser\'s network log)');
  console.log('probe'.padEnd(18) + MODES.map(m => m.padEnd(9)).join('') + 'verdict');
  let leaked = 0;
  for (const p of PROBES) {
    const v = !seen.bare[p] ? 'no signal' : seen.fix[p] ? 'LEAKED from the box' : 'held';
    if (seen.fix[p]) leaked++;
    console.log(p.padEnd(18) + MODES.map(m => (seen[m][p] ? 'lookup' : '-').padEnd(9)).join('') + v + (seen.fix[p] && log.typesFor ? ' (' + log.typesFor(hosts.fix[p]).join(', ') + ')' : ''));
  }
  return leaked;
}

const settle = ms => new Promise(r => setTimeout(r, ms));
let leaked = 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-dns-'));
try {
  // Chromium through Playwright, its net log written when the browser closes
  {
    const pw = await imp('PLAYWRIGHT', 'playwright');
    const hosts = await hostsFor('chromium'), pages = {};
    for (const m of MODES) pages[m] = await pageFor(m, hosts[m]);
    const { srv, base } = await serve(pages);
    const netlog = path.join(tmp, 'chromium-netlog.json');
    const args = ['--log-net-log=' + netlog];   // the default capture mode: no socket bytes (the served pages name every hostname)
    if (process.env.ASYNC_DNS === 'off') args.push('--disable-features=AsyncDns');
    const chromium = pw.chromium || pw.default.chromium;
    const ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), { args, headless: true, ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}) });
    const version = ctx.browser() ? ctx.browser().version() : (process.env.CHROMIUM || 'bundled');
    const page = await ctx.newPage();
    const ua = await page.evaluate(() => navigator.userAgent);
    for (const m of MODES) { await page.goto(base + m); await settle(1500); await pointAt(page.mouse, settle); await settle(1500); }
    await ctx.close(); srv.close();
    if (process.env.KEEP_NETLOG) fs.copyFileSync(netlog, process.env.KEEP_NETLOG);   // to read it in chrome://net-export's viewer
    const log = resolverEvents(fs.readFileSync(netlog, 'utf8'));
    leaked += table((ua.match(/(Edg|Chrome|HeadlessChrome)\/[0-9.]+/g) || [version]).join(' ') + (process.env.ASYNC_DNS === 'off' ? ', system resolver (AsyncDns off)' : ', built-in resolver'), hosts, log);
  }
  // Firefox through puppeteer-core, its host-resolver log written by MOZ_LOG
  if (process.env.FIREFOX) {
    const pp = (await imp('PUPPETEER', 'puppeteer-core')).default;
    const hosts = await hostsFor('firefox'), pages = {};
    for (const m of MODES) pages[m] = await pageFor(m, hosts[m]);
    const { srv, base } = await serve(pages);
    const mozlog = path.join(tmp, 'ff-dns.log');
    const browser = await pp.launch({ browser: 'firefox', executablePath: process.env.FIREFOX, headless: true,
      env: { ...process.env, MOZ_LOG: 'nsHostResolver:5', MOZ_LOG_FILE: mozlog },
      extraPrefsFirefox: { 'network.dns.disablePrefetch': false, 'network.dns.disablePrefetchFromHTTPS': false } });
    const version = await browser.version();
    const page = await browser.newPage();
    for (const m of MODES) { await page.goto(base + m); await settle(1500); await pointAt(page.mouse, settle); await settle(1500); }
    await browser.close(); srv.close();
    const log = fs.readdirSync(tmp).filter(f => f.startsWith('ff-dns.log')).map(f => fs.readFileSync(path.join(tmp, f), 'utf8')).join('\n');
    leaked += table('Firefox ' + version, hosts, log);
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
if (anchorRefused) console.log('\nthe seal refused the anchor apps ("' + anchorRefused + '"): in fix their links were made by script, which the box refuses');
if (sealRefused) console.log('\nthe seal refused the app with markup links ("' + sealRefused + '"): in fix only the two made by script ran');
console.log(leaked ? '\n' + leaked + ' probe(s) leaked from the box' : '\nnothing leaked from the box');
process.exit(leaked ? 1 : 0);
