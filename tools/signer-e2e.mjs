// The signer window, end to end in real browsers (docs/signer.md). Two sites on this machine: the browser's side (test/signer-e2e.html, no key) and the
// signer (signer/, built with a test list of browser origins). A throwaway key ('22' x 32) is typed into the signer window's own login panel; the
// page has orders signed (none is sent: the coins are made up), and then:
//   - the key's hex is looked for in the page's JavaScript heap (Chromium: a heap snapshot through the DevTools protocol), and, as the control that
//     shows the search works, in the signer window's heap, where it must be;
//   - the renderer processes in the browser's process tree are counted as the windows open: a signer window of another site gets a process of its
//     own (Chromium), or does not (WebKit keeps a pop-up opened with an opener in the opener's process; one opened with noopener, of another site,
//     gets its own). Process counts are what the operating system shows; they are evidence, not a proof of what any one page could reach.
// Chromium: the two sites are kb.test and signer.test (--host-resolver-rules). WebKit (Playwright's build, which has no such switch): localhost and
// 127.0.0.1, which are two sites too. Firefox is not run here (Playwright's Firefox does not start on the machine this was written on).
//   npm i --no-save playwright@1.65.1 && node tools/signer-e2e.mjs        (Node 22)        BROWSERS=chromium node tools/signer-e2e.mjs
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import * as pw from 'playwright';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BROWSERS = (process.env.BROWSERS || 'chromium,webkit').split(',').map(s => s.trim()).filter(Boolean);
const KEY = '22'.repeat(32);                                  // throwaway: never a key that holds anything
const PAGE_PORT = 5301, SIGNER_PORT = 5302, BROWSER_PORT = 5304;   // BROWSER_PORT: the Kaspa Browser's own page (its build), on the page's site
const SITES = { chromium: { page: 'http://kb.test:' + PAGE_PORT, signer: 'http://signer.test:' + SIGNER_PORT }, webkit: { page: 'http://localhost:' + PAGE_PORT, signer: 'http://127.0.0.1:' + SIGNER_PORT } };
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-signer-e2e-'));

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };

// ---- build: the signer (its real build, with the test pages' origins as its list) and the page's side (one bundle)
const vite = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'vite.signer.config.js', '--outDir', path.join(OUT, 'signer')],
  { cwd: ROOT, env: { ...process.env, KB_SIGNER_ALLOW: Object.values(SITES).flatMap(s => [s.page, s.page.replace(':' + PAGE_PORT, ':' + BROWSER_PORT)]).join(',') }, encoding: 'utf8' });
if (vite.status !== 0) { console.error(vite.stdout, vite.stderr); process.exit(1); }
fs.mkdirSync(path.join(OUT, 'page'));
await esbuild.build({ entryPoints: [path.join(ROOT, 'test/signer-e2e.js')], bundle: true, format: 'esm', target: 'es2020', outfile: path.join(OUT, 'page/signer-e2e.bundle.js'), logLevel: 'error' });
fs.copyFileSync(path.join(ROOT, 'test/signer-e2e.html'), path.join(OUT, 'page/index.html'));
// and the browser itself (its real page, loader.js), told where its signer window is by signer.json (written per browser below)
const vb = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', path.join(OUT, 'browser'), '--emptyOutDir'], { cwd: ROOT, encoding: 'utf8' });
if (vb.status !== 0) { console.error(vb.stdout, vb.stderr); process.exit(1); }

// ---- two static servers (one per site); /kaspa/ is the SDK on both
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
const BLANK = '<!doctype html><meta charset="utf-8"><title>blank</title><p>blank';
const serve = (dir, port) => new Promise(res => {
  const s = http.createServer((req, rsp) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (u === '/blank.html') { rsp.writeHead(200, { 'Content-Type': TYPES['.html'] }); rsp.end(BLANK); return; }
    const f = u.startsWith('/kaspa/') ? path.join(ROOT, 'public', u) : path.join(dir, u === '/' ? 'index.html' : u);
    if (!f.startsWith(ROOT) && !f.startsWith(OUT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rsp.writeHead(404); rsp.end(); return; }
    rsp.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(f).pipe(rsp);
  }).listen(port, '127.0.0.1', () => res(s));
});
const servers = [await serve(path.join(OUT, 'page'), PAGE_PORT), await serve(path.join(OUT, 'signer'), SIGNER_PORT), await serve(path.join(OUT, 'browser'), BROWSER_PORT)];

// ---- the renderer processes under a browser's own process: chrome.exe --type=renderer, or WebKit's WebKitWebProcess
function renderers(rootPid, engine) {
  const rows = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 64 << 20 }));
  const kids = new Map(); for (const r of rows) { if (!kids.has(r.ParentProcessId)) kids.set(r.ParentProcessId, []); kids.get(r.ParentProcessId).push(r); }
  const all = [], stack = [rootPid];
  while (stack.length) { const p = stack.pop(); for (const r of kids.get(p) || []) { all.push(r); stack.push(r.ProcessId); } }
  return all.filter(r => (engine === 'chromium' ? /--type=renderer/.test(r.CommandLine || '') && !/--extension-process/.test(r.CommandLine || '') : /WebProcess/i.test(r.Name))).length;
}
const settle = ms => new Promise(r => setTimeout(r, ms));
async function heapHas(ctx, page, needles) {
  const cdp = await ctx.newCDPSession(page);
  const chunks = [];
  cdp.on('HeapProfiler.addHeapSnapshotChunk', e => chunks.push(e.chunk));
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  const snap = chunks.join('').toLowerCase();
  await cdp.detach();
  return Object.fromEntries(needles.map(n => [n, snap.includes(n.toLowerCase())]));
}
// open a window from a real click in `page` and wait for it (features: e.g. 'noopener')
async function popupFrom(page, url, features) {
  await page.evaluate(([u, f]) => { const b = document.createElement('button'); b.id = 'pp'; b.textContent = 'open'; b.onclick = () => window.open(u, '_blank', f); document.body.prepend(b); }, [url, features]);
  const [p] = await Promise.all([page.context().waitForEvent('page'), page.click('#pp')]);
  await p.waitForLoadState(); await page.evaluate(() => document.getElementById('pp').remove());
  return p;
}

try {
  for (const name of BROWSERS) {
    console.log('---- ' + name);
    const site = SITES[name];
    // (Playwright's Chromium is the headless shell, which leaves site isolation off unless told: --site-per-process is what desktop Chrome does by default)
    const server = await pw[name].launchServer({ ...(name === 'chromium' && process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}), args: name === 'chromium' ? ['--host-resolver-rules=MAP kb.test 127.0.0.1, MAP signer.test 127.0.0.1', '--site-per-process'] : [] });
    const rootPid = server.process().pid;
    const browser = await pw[name].connect(server.wsEndpoint());
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(site.page + '/?signer=' + encodeURIComponent(site.signer + '/'));
    await settle(800);
    const r0 = renderers(rootPid, name);

    // log in through the signer window, typing the key there
    const [pop] = await Promise.all([page.waitForEvent('popup'), page.click('#connect')]);
    await pop.getByRole('button', { name: /I already have a wallet/ }).click({ timeout: 60000 });
    await pop.getByRole('tab', { name: 'Private key' }).click();
    await pop.locator('#kblogin input[type=password]').fill(KEY);
    await pop.getByRole('button', { name: 'Next' }).click();
    await pop.getByRole('button', { name: 'Log in without saving' }).click({ timeout: 30000 });
    await page.waitForFunction(() => window.__e2e && window.__e2e.address, null, { timeout: 30000 });
    const address = await page.evaluate(() => window.__e2e.address);
    ok(/^kaspatest:/.test(address), name + ': logged in through the signer window: the page has the address ' + address.slice(0, 18) + '...');
    await settle(800);
    const r1 = renderers(rootPid, name);

    // an order, shown in the signer window and signed there
    await page.click('#paint');
    await pop.locator('#ask:not([hidden])').waitFor({ timeout: 30000 });
    const shown = await pop.locator('#a-order').textContent(), lane = await pop.locator('#a-lane').textContent(), fee = await pop.locator('#a-fee').textContent(), from = await pop.locator('#a-from').textContent();
    ok(/"t": "paint"/.test(shown) && lane === '73fac52e00000000000000000000000000000000' && /^0\.0001 test KAS/.test(fee) && from.includes(site.page), name + ': the signer window shows the order read from the transaction, its lane, its exact fee and who asked');
    // held until the pointer has moved onto the request and 600 ms have passed (src/browser/arm.js): a click meant for the app cannot sign
    ok(await pop.locator('#a-ok').isDisabled() && await pop.locator('#a-again').isDisabled(), name + ': Sign and "don\'t ask again" are held when the request appears');
    { const b = await pop.locator('#ask').boundingBox(); await pop.mouse.move(b.x + 20, b.y + 20); await pop.mouse.move(b.x + 80, b.y + 40, { steps: 5 }); await settle(800); }
    await pop.locator('#a-again').check();                            // and: don't ask again for paint orders in this lane
    await pop.click('#a-ok');
    await page.waitForFunction(() => window.__e2e && window.__e2e.paint, null, { timeout: 30000 });
    let r = await page.evaluate(() => window.__e2e.paint);
    ok(r.ok && r.sameId && r.sig === 132 && r.lane === '73fac52e00000000000000000000000000000000', name + ': the page got its own transaction back, signed, its signature checked (' + (r.error || r.id.slice(0, 12) + '...') + ')');
    await page.evaluate(() => { delete window.__e2e.paint; });
    await page.click('#paint');                                       // covered by the signer's grant: signed without the dialog
    await page.waitForFunction(() => window.__e2e && window.__e2e.paint, null, { timeout: 30000 });
    r = await page.evaluate(() => window.__e2e.paint);
    ok(r.ok && await pop.locator('#ask').isHidden() && /without asking/.test(await pop.locator('#log').textContent()), name + ': with "don\'t ask again" ticked in the signer, the next paint is signed there without asking, and listed');
    await page.click('#steal');
    await page.waitForFunction(() => window.__e2e && window.__e2e.steal, null, { timeout: 30000 });
    r = await page.evaluate(() => window.__e2e.steal);
    ok(!r.ok && /pays someone else/.test(r.error), name + ': an order that pays someone else is refused by the signer (' + r.error + ')');
    await page.evaluate(() => { window.__e2e.cancel = undefined; });
    // a paint is covered by the grant; cancel needs the dialog: the grant is per kind, and 'cancel' sends a paint too, so the grant is used up first
    await pop.evaluate(() => { document.querySelector('#log').textContent = ''; });
    await pop.close();                                                // closing the signer window logs the page out of it
    await settle(1200);
    await page.click('#cancel');
    await page.waitForFunction(() => window.__e2e && window.__e2e.cancel, null, { timeout: 30000 });
    r = await page.evaluate(() => window.__e2e.cancel);
    ok(!r.ok && /not open/.test(r.error), name + ': with the signer window closed, nothing is signed and the page is told so (' + r.error + ')');

    // log in again (a new window, nothing saved) and cancel an order there
    const [pop2] = await Promise.all([page.waitForEvent('popup'), page.click('#connect')]);
    await pop2.getByRole('button', { name: /I already have a wallet/ }).click({ timeout: 60000 });
    await pop2.getByRole('tab', { name: 'Private key' }).click();
    await pop2.locator('#kblogin input[type=password]').fill(KEY);
    await pop2.getByRole('button', { name: 'Next' }).click();
    await pop2.getByRole('button', { name: 'Log in without saving' }).click({ timeout: 30000 });
    await settle(500);
    await page.evaluate(() => { delete window.__e2e.cancel; });
    await page.click('#cancel');
    await pop2.locator('#ask:not([hidden])').waitFor({ timeout: 30000 });
    await pop2.click('#a-no');
    await page.waitForFunction(() => window.__e2e && window.__e2e.cancel, null, { timeout: 30000 });
    r = await page.evaluate(() => window.__e2e.cancel);
    ok(!r.ok && /cancelled/.test(r.error), name + ': Cancel in the signer window reaches the page as a refusal; nothing signed');

    // the key is in the signer window's heap, never in the page's
    // (The signer window holds the key as a Kaspa SDK PrivateKey, in WebAssembly memory, which a heap snapshot does not list as a string; so the
    // control is a page of the same site that holds the same 64 characters as a string built at run time, as a page that took the key would.)
    if (name === 'chromium') {
      const inPage = await heapHas(ctx, page, [KEY, address]);
      const ctl = await ctx.newPage(); await ctl.goto(site.page + '/blank.html');
      await ctl.evaluate(() => { window.__held = new TextDecoder().decode(new Uint8Array(64).fill(0x32)); });   // a flat string, as decoded text is
      const inCtl = await heapHas(ctx, ctl, [KEY]); await ctl.close();
      ok(inCtl[KEY], name + ': control: a page that holds the key as a string has it found by the same search');
      ok(inPage[address] && !inPage[KEY], name + ': the key is NOT in the browser page\'s heap (its address is: the search sees strings there)');
    }

    // processes: the signer window of another site has its own; a same-site pop-up shares the page's (the control); WebKit: noopener vs opener
    await settle(800);
    const r2 = renderers(rootPid, name);
    const same = await popupFrom(page, site.page + '/blank.html', ''); await settle(1000);
    const r3 = renderers(rootPid, name);
    let r4 = null;
    if (name === 'webkit') { const no = await popupFrom(page, site.signer + '/blank.html', 'noopener'); await settle(1500); r4 = renderers(rootPid, name); await no.close(); }
    await same.close();
    console.log('     renderer processes: page alone ' + r0 + ', with the signer window ' + r1 + ', (later) ' + r2 + ', plus a same-site pop-up ' + r3 + (r4 !== null ? ', plus a cross-site noopener pop-up ' + r4 : ''));
    if (name === 'chromium') ok(r1 === r0 + 1 && r3 === r2, name + ': the signer window got a renderer process of its own (' + r0 + ' -> ' + r1 + '); a same-site pop-up did not (' + r2 + ' -> ' + r3 + ')');
    if (name === 'webkit') ok(r1 === r0 && r4 === r3 + 1, name + ': the signer window opened WITH an opener stayed in the page\'s process (' + r0 + ' -> ' + r1 + '); a cross-site pop-up with noopener got its own (' + r3 + ' -> ' + r4 + ')');
    // the browser's own page: Log in offers the signer window; logging in there puts the address (and "(signer)") in its bar; closing the window
    // logs the page out
    fs.writeFileSync(path.join(OUT, 'browser/signer.json'), JSON.stringify({ url: site.signer + '/' }));
    const kb = await ctx.newPage();
    await kb.goto(site.page.replace(':' + PAGE_PORT, ':' + BROWSER_PORT) + '/');
    await kb.locator('#status').filter({ hasText: 'home' }).waitFor({ timeout: 30000 });
    await kb.click('#wallet');
    await kb.locator('#wchoose[open]').waitFor({ timeout: 10000 });
    const choices = await kb.locator('#w-list button').allTextContents();
    ok(choices.length === 2 && /^Signer window/.test(choices[0]) && /^Key in this page/.test(choices[1]), name + ': Log in on the browser page offers the signer window first (' + choices.map(c => c.slice(0, 14)).join(' | ') + ')');
    const [sp] = await Promise.all([kb.waitForEvent('popup'), kb.locator('#w-list button').first().click()]);
    await sp.getByRole('button', { name: /I already have a wallet/ }).click({ timeout: 60000 });
    await sp.getByRole('tab', { name: 'Private key' }).click();
    await sp.locator('#kblogin input[type=password]').fill(KEY);
    await sp.getByRole('button', { name: 'Next' }).click();
    await sp.getByRole('button', { name: 'Log in without saving' }).click({ timeout: 30000 });
    await kb.locator('#wallet').filter({ hasText: '(signer)' }).waitFor({ timeout: 30000 });
    ok((await kb.locator('#wallet').textContent()).startsWith(address.slice(0, 12)), name + ': the bar of the browser page shows the address from the signer window: ' + await kb.locator('#wallet').textContent());
    await sp.close();
    await kb.locator('#wallet').filter({ hasText: 'Log in' }).waitFor({ timeout: 10000 });
    ok(true, name + ': closing the signer window logs the browser out of it');
    await browser.close(); await server.close();
  }
} finally {
  for (const s of servers) s.close();
  fs.rmSync(OUT, { recursive: true, force: true });
}
if (fails) { console.log(fails + ' FAILED'); process.exit(1); }
console.log('signer e2e: all passed');
process.exit(0);
