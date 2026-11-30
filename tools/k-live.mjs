// A live check of `.k` names in a real (headless) browser, against dotK's testnet-10 API and a public testnet-10 node. Read-only: nothing is
// registered, signed or sent. It opens the browser's page at a real dotK name, and reports what the bar says, then checks a name's deed and card
// on the node from inside the page (dotk.js lookupK with the page's own Kaspa SDK).
//   npm i --no-save playwright && npx playwright install chromium && node tools/k-live.mjs [name]
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = process.argv[2] || 'kurncy', DEV = 'http://127.0.0.1:5198';
const vite = spawn(process.execPath, [path.join('node_modules', 'vite', 'bin', 'vite.js'), '--port', '5198', '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => { let out = ''; const on = d => { out += d; if (/Local:|ready in/.test(out)) res(); }; vite.stdout.on('data', on); vite.stderr.on('data', on); setTimeout(() => rej(new Error('vite did not start: ' + out)), 60000); });
let failed = 0;
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(DEV + '/' + NAME + '.k');
  await page.waitForFunction(() => /dotK|not registered|refuted|no app/.test(document.getElementById('status').textContent) && !/looking up|connecting|loading/.test(document.getElementById('status').textContent), null, { timeout: 90000 });
  const bar = await page.evaluate(() => document.getElementById('status').textContent);
  console.log('the bar at /' + NAME + '.k: ' + bar);
  const proof = await page.evaluate(async name => {
    const { loadKaspa } = await import('/src/chain/sdk.js'), { connectNode } = await import('/src/browser/host.js'), K = await import('/src/browser/dotk.js');
    const kaspa = await loadKaspa(), rpc = await connectNode(kaspa, 'testnet-10');
    try { const r = await K.lookupK(name, { node: K.nodeOfRpc(rpc) }); return { node: rpc.url, proof: r.proof, keys: Object.keys(r.records) }; }
    catch (e) { return { node: rpc.url, error: e.message }; }
    finally { rpc.disconnect().catch(() => {}); }
  }, NAME);
  console.log('in the page, ' + NAME + '.k checked on ' + proof.node + ': ' + JSON.stringify(proof.proof || proof.error) + (proof.keys ? ', records: ' + proof.keys.join(', ') : ''));
  if (!proof.proof || proof.proof.how !== 'node') failed++;
} catch (e) { failed++; console.error('FAIL', e.message || e); }
await browser.close(); vite.kill();
console.log(failed ? 'FAILED' : 'ok');
process.exit(failed ? 1 : 0);
