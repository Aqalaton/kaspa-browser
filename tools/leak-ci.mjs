// The box's leak tests (test/leaks.html), run unattended in Chromium, Firefox and WebKit through Playwright, for CI (.github/workflows/leaks.yml).
// For each browser: the CONTROL (the old box) must leak at least once, which proves the probes can see a leak in that browser, and THE FIX must hold
// every probe. Exits 1 otherwise.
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
    for (const mode of ['control', 'fix']) {
      await page.goto(DEV + '/test/leaks.html' + (mode === 'control' ? '?control' : ''));
      await page.waitForFunction(() => window.__leaks, null, { timeout: 60000 });
      const r = await page.evaluate(() => window.__leaks);
      result[mode] = Object.entries(r.out).filter(([, v]) => v.leak).map(([k]) => k); if (mode === 'fix') result.fixAll = r.out;
    }
    await browser.close();
    const controlOk = result.control.length > 0, fixOk = result.fix.length === 0;
    if (!controlOk || !fixOk) failed++;
    console.log((controlOk && fixOk ? 'ok   ' : 'FAIL ') + name.padEnd(9) + 'control leaked ' + result.control.length + ' (' + (result.control.join(', ') || 'none: the probes saw nothing, so this browser proves nothing') + '); '
      + 'the box: ' + (fixOk ? 'all ' + Object.keys(result.fixAll || {}).length + ' probes held' : 'LEAKED ' + result.fix.join(', ')));
  }
} catch (e) { failed++; console.error('FAIL', e.message || e); }
stopAll();
console.log(failed ? failed + ' FAILED' : 'the box held in every browser');
process.exit(failed ? 1 : 0);
