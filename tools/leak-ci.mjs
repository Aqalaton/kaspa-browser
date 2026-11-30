// The box's leak tests (test/leaks.html), run unattended in Chromium, Firefox and WebKit through Playwright, for CI (.github/workflows/leaks.yml).
// For each browser: the CONTROL (the old box) must leak at least once, which proves the probes can see a leak in that browser, and THE FIX must hold
// every probe. Exits 1 otherwise. A probe counts as HELD only if it leaked with no policy at all (the bare run) in that browser; one that did not
// (preconnect, dns-prefetch, WebRTC in a WebKit without it, the blank frame) is reported as "no signal": the box keeping it in proves nothing.
//   npm i --no-save playwright && npx playwright install chromium firefox webkit && node tools/leak-ci.mjs
//   BROWSERS=chromium,webkit node tools/leak-ci.mjs        only some of them
// It starts the dev server (port 5196) and the request logger (tools/leak-logger.mjs, port 5199) itself. The navigation probe needs the logger at an
// address the browser will navigate a frame to; some browsers refuse 127.0.0.1 there, so in those the control simply leaks one way fewer.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pw from 'playwright';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BROWSERS = (process.env.BROWSERS || 'chromium,firefox,webkit').split(',').map(s => s.trim()).filter(Boolean);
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
const stopAll = () => { for (const p of kids) try { p.kill(); } catch { /* gone */ } };

let failed = 0;
try {
  await start(['tools/leak-logger.mjs'], /leak logger on/);
  await start([path.join('node_modules', 'vite', 'bin', 'vite.js'), '--port', '5196', '--strictPort', '--host', '127.0.0.1'], /Local:|ready in/);
  for (const name of BROWSERS) {
    const browser = await pw[name].launch();
    const page = await (await browser.newContext()).newPage();
    const result = {};
    for (const mode of ['bare', 'control', 'fix']) {
      await page.goto(DEV + '/test/leaks.html' + (mode === 'fix' ? '' : '?' + mode));
      await page.waitForFunction(() => window.__leaks, null, { timeout: 60000 });
      const r = await page.evaluate(() => window.__leaks);
      result[mode] = Object.entries(r.out).filter(([, v]) => v.leak).map(([k]) => k); result[mode + 'All'] = r.out;
      result[mode + 'Hints'] = ['hintsMarkup', 'hintsScript', 'preconnect', 'later'].map(k => k + ' ' + r.out[k].reached + ' [' + r.out[k].saw + ']').join('; ');
    }
    // the browser's own page (index.html) under its own policy: markup slipped into it must not run script, neither through an inline handler nor
    // through a srcdoc frame it makes (which would be of the page's origin; Trusted Types refuse it)
    await page.goto(DEV + '/'); await page.waitForTimeout(1500);
    const pg = await page.evaluate(async () => {
      let refused = false;
      try { document.body.insertAdjacentHTML('beforeend', '<iframe srcdoc="<script>parent.__sd = 1</script>"></iframe><img src="data:x" onerror="window.__h = 1">'); } catch { refused = true; }
      await new Promise(r => setTimeout(r, 1500));
      return { tt: typeof trustedTypes !== 'undefined', refused, srcdoc: window.__sd === 1, handler: window.__h === 1 };
    });
    await browser.close();
    const pageOk = !pg.srcdoc && !pg.handler;
    if (!pageOk) failed++;
    console.log((pageOk ? 'ok   ' : 'FAIL ') + name.padEnd(9) + 'the page: Trusted Types ' + (pg.tt ? 'on' : 'MISSING') + ', injected markup ' + (pg.refused ? 'refused' : 'written')
      + ', srcdoc frame ' + (pg.srcdoc ? 'RAN SCRIPT' : 'ran nothing') + ', inline handler ' + (pg.handler ? 'RAN' : 'blocked'));
    // the bare frame (no policy) shows which probes can reach the outside in this browser at all; for the resource hints and deferred requests that
    // is the only evidence the probes would see a leak (the control's policy stops them too). Reported, not judged.
    console.log('     ' + name.padEnd(9) + 'with no policy, these reached the outside: ' + (result.bare.join(', ') || 'none'));
    for (const m of ['bare', 'fix']) console.log('     ' + name.padEnd(9) + m + ' hints: ' + result[m + 'Hints']);
    console.log('     ' + name.padEnd(9) + 'blank frame: bare [' + result.bareAll.blankFrame.saw + '], box [' + result.fixAll.blankFrame.saw + ']');
    const all = Object.keys(result.fixAll), signal = all.filter(k => result.fixAll[k].observable && result.bare.includes(k)), none = all.filter(k => !signal.includes(k));
    const controlOk = result.control.length > 0, fixOk = result.fix.length === 0;
    if (!controlOk || !fixOk) failed++;
    console.log((controlOk && fixOk ? 'ok   ' : 'FAIL ') + name.padEnd(9) + 'control leaked ' + result.control.length + ' (' + (result.control.join(', ') || 'none: the probes saw nothing, so this browser proves nothing') + '); '
      + 'the box: ' + (fixOk ? 'held ' + signal.length + ' of the ' + signal.length + ' probes that leak with no policy' : 'LEAKED ' + result.fix.join(', ')) + '; no signal (did not leak even with no policy, or cannot be observed): ' + (none.join(', ') || 'none'));
  }
} catch (e) { failed++; console.error('FAIL', e.message || e); }
stopAll();
console.log(failed ? failed + ' FAILED' : 'the box held in every browser');
process.exit(failed ? 1 : 0);
