// The leak probes of tools/leak-ci.mjs (test/leaks.html), all three runs (bare: no policy; control: the old box; fix: the box), in an official
// Firefox build through puppeteer-core. Used for the paper's Firefox row (Table 2) where Playwright's own Firefox does not start (on the author's
// Windows machine it fails to load mozglue). Same rules as leak-ci.mjs: a probe counts as HELD only if it leaked in the bare run.
//   npm i --no-save puppeteer-core @puppeteer/browsers
//   npx @puppeteer/browsers install firefox@stable          (prints where firefox.exe / firefox is)
//   FIREFOX=<path to that firefox executable> node tools/ff-leaks.mjs
// It starts the dev server (port 5196) and the request logger (tools/leak-logger.mjs, port 5199) itself, and exits 1 if the box leaked or the control
// did not leak at all (the probes would then prove nothing).
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIREFOX_EXE = process.env.FIREFOX;
if (!FIREFOX_EXE) { console.error('set FIREFOX to the path of a Firefox executable (see the top of this file)'); process.exit(2); }
const DEV = 'http://127.0.0.1:5196';
const kids = [];
const start = (args, ready) => new Promise((res, rej) => {
  const p = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  kids.push(p);
  let out = '';
  const on = d => { out += d; if (ready.test(out)) res(p); };
  p.stdout.on('data', on); p.stderr.on('data', on);
  p.on('exit', c => rej(new Error(args.join(' ') + ' exited ' + c + ': ' + out.slice(-400))));
  setTimeout(() => rej(new Error(args.join(' ') + ' did not start: ' + out.slice(-400))), 60000);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
try {
  await start(['tools/leak-logger.mjs'], /leak logger on/);
  await start([path.join('node_modules', 'vite', 'bin', 'vite.js'), '--port', '5196', '--strictPort', '--host', '127.0.0.1'], /Local:|ready in/);
  const b = await puppeteer.launch({ browser: 'firefox', executablePath: FIREFOX_EXE, headless: true, timeout: 60000 });
  console.log('version', await b.version());
  const page = await b.newPage();
  const result = {};
  for (const mode of ['bare', 'control', 'fix']) {
    await page.goto(DEV + '/test/leaks.html' + (mode === 'fix' ? '' : '?' + mode));
    // the probes that need a user gesture (fullscreen, pointer lock): a real click on each of their frames, full screen last
    await page.waitForFunction(() => window.__gesture, { timeout: 60000 });
    const gs = (await page.evaluate(() => window.__gesture)).sort((a, c) => (a.name === 'fullscreen') - (c.name === 'fullscreen'));
    for (const g of gs) { await page.mouse.click(g.x, g.y); await sleep(500); if (await page.evaluate(() => !!document.fullscreenElement || !!document.pointerLockElement)) { await page.keyboard.press('Escape'); await sleep(500); } }
    await page.waitForFunction(() => window.__leaks, { timeout: 90000 });
    const r = await page.evaluate(() => window.__leaks);
    result[mode] = Object.entries(r.out).filter(([, v]) => v.leak).map(([k]) => k); result[mode + 'All'] = r.out;
  }
  const all = Object.keys(result.fixAll), signal = all.filter(k => result.fixAll[k].observable && result.bare.includes(k)), none = all.filter(k => !signal.includes(k));
  console.log('probes', all.length, all.join(', '));
  console.log('bare leaked', result.bare.length, result.bare.join(', '));
  console.log('control leaked', result.control.length, result.control.join(', '));
  console.log('fix leaked', result.fix.length, result.fix.join(', ') || 'none');
  console.log('held', result.fix.length === 0 ? signal.length + ' of ' + signal.length : 'NO');
  console.log('no signal', none.join(', '));
  for (const k of all) console.log('  ', k, 'bare', JSON.stringify(result.bareAll[k].saw), 'fix', JSON.stringify(result.fixAll[k].saw));
  if (result.fix.length || !result.control.length) failed++;
  await b.close();
} catch (e) { console.error('FAIL', e.message || e); failed++; }
for (const p of kids) try { p.kill(); } catch { /* gone */ }
process.exit(failed ? 1 : 0);
