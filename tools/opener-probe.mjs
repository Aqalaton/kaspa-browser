// CAN A PAGE KEEP A HANDLE ON THE BROWSER'S WINDOW THAT THE OPENER GUARD DOES NOT SEE? (twenty-fifth review, 1 Dec 2026). frameguard.js refuses
// to run in a window whose window.opener is set. This probe serves two origins (the attacker at http://127.0.0.1:18761, the browser at
// http://localhost:18762 running the real frameguard.js), has a person click once on the attacker's page, and then, 2.5 s after the browser's
// page loaded, has the attacker try to send that window to a lookalike. Five ways in:
//   naive          window.open(browser): the guard sees the opener (it refuses, and nulls it)
//   sever          w = window.open('about:blank'); w.opener = null; w.location = browser: the opener is cut before the browser loads
//   midpage        window.open(a page of the attacker's that nulls its own opener and moves to the browser)
//   reverse        window.open(a popup); then the attacker's OWN tab goes to the browser; the popup later sets opener.location
//   noopenerNamed  window.open(browser, 'name', 'noopener'); later window.open(lookalike, 'name') (a new window, not the browser's)
// plus a control (a page with no guard, opened naively, which must be sent away, or the probe proves nothing).
//   npm i --no-save playwright puppeteer-core     (and npx playwright install chromium webkit)
//   FIREFOX=<path to a Firefox executable> node tools/opener-probe.mjs        (Node 20+; without FIREFOX, Chromium and WebKit only)
// Prints, per engine and way, whether the guard refused at load and where the browser's window was 2.5 s later.
// RESULT (1 Dec 2026; Playwright's Chromium and WebKit, Firefox 161): the control was sent away everywhere. naive: refused everywhere; Chromium
// and WebKit then refuse the attacker's navigation (SecurityError: nulling the opener takes the right away), Firefox lets it through to a page
// that already refused. sever and midpage: the guard sees no opener in every engine; Chromium and WebKit refuse the later navigation, Firefox
// sends the running browser to the lookalike. reverse: the guard sees nothing and the browser's tab is sent to the lookalike in all three.
// noopenerNamed: the name finds no window, a new one opens. So the guard stops a naive window.open only; the fix is a Cross-Origin-Opener-Policy
// header, which neither GitHub Pages nor an Arweave gateway lets this page send.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KB = process.env.KB || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FG = fs.readFileSync(KB + '/src/browser/frameguard.js', 'utf8');
const VICTIM = `<!doctype html><meta charset=utf-8><body>loading<script type=module>
import { opened, refuseOpened } from './frameguard.js';
const seen = opened(window), refused = refuseOpened(window, document);
document.title = 'KB opener seen=' + seen + ' refused=' + refused;
</script>`;
const LOOK = '<!doctype html><title>LOOKALIKE</title>lookalike';
const NAV = `try { w.location = location.origin + '/look.html'; } catch (e) { document.title = 'blocked: ' + e.name; }`;
const SCEN = {
  control:       `window.w = window.open(B.replace('victim', 'plain')); setTimeout(() => { ${NAV} }, 2500);`,
  naive:         `window.w = window.open(B); setTimeout(() => { ${NAV} }, 2500);`,
  sever:         `window.w = window.open('about:blank'); w.opener = null; w.location = B; setTimeout(() => { ${NAV} }, 2500);`,
  midpage:       `window.w = window.open('/mid.html?b=' + B); setTimeout(() => { ${NAV} }, 2500);`,
  reverse:       `window.open('/pop.html'); setTimeout(() => { location = B; }, 300);`,
  noopenerNamed: `window.open(B, 'kbwin', 'noopener'); setTimeout(() => { window.open(location.origin + '/look.html', 'kbwin'); }, 2500);`,
};
const ATT = s => `<!doctype html><meta name=referrer content=no-referrer><body><button id=go style="width:300px;height:100px">go</button><script>
const B = location.href.split('?b=')[1];
document.getElementById('go').onclick = () => { try { ${s} } catch (e) { document.title = 'ERR ' + e; } };
</script>`;
const MID = `<!doctype html><meta name=referrer content=no-referrer><script>window.opener = null; location.replace(location.href.split('?b=')[1]);</script>`;
const POP = `<!doctype html><title>popup</title><script>setTimeout(() => { try { opener.location = location.origin + '/look.html'; } catch (e) { document.title = 'blocked: ' + e.name; } }, 2500);</script>`;
const serve = (port, routes) => new Promise(r => { const s = http.createServer((q, res) => {
  const h = routes[q.url.split('?')[0]];
  if (!h) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': q.url.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(h);
}).listen(port, '127.0.0.1', () => r(s)); });
const PA = 18761, PB = 18762, B = `http://localhost:${PB}/victim.html`;
const att = {}; for (const [k, v] of Object.entries(SCEN)) att['/' + k + '.html'] = ATT(v);
const sA = await serve(PA, { ...att, '/look.html': LOOK, '/mid.html': MID, '/pop.html': POP });
const sB = await serve(PB, { '/plain.html': '<!doctype html><title>KB-less page</title>plain', '/victim.html': VICTIM, '/frameguard.js': FG });
const wait = ms => new Promise(r => setTimeout(r, ms));
const short = u => u.replace(/http:..(127.0.0.1|localhost):\d+/, m => (m.includes('localhost') ? 'browser' : 'attacker')).split('?')[0];

async function run(name, newContext) {
  console.log('=== ' + name);
  for (const k of Object.keys(SCEN)) {
    const { pages, page, close } = await newContext();
    await page.goto(`http://127.0.0.1:${PA}/${k}.html?b=${B}`);
    await page.click('#go');
    const snap = async () => (await Promise.all((await pages()).map(async p => short(p.url()) + ' "' + (await p.title().catch(() => '?')) + '"'))).join(' | ');
    await wait(1500); const atLoad = await snap();
    await wait(2700); const later = await snap();
    console.log(k.padEnd(14) + ' load:  ' + atLoad + '\n' + ' '.repeat(14) + ' later: ' + later);
    await close();
  }
}
const { chromium, webkit } = await import('playwright');
for (const [name, L] of [['chromium', chromium], ['webkit', webkit]]) {
  const b = await L.launch();
  await run(name, async () => { const c = await b.newContext(); return { page: await c.newPage(), pages: async () => c.pages(), close: () => c.close() }; });
  await b.close();
}
if (process.env.FIREFOX) {
  const puppeteer = (await import('puppeteer-core')).default;
  const b = await puppeteer.launch({ browser: 'firefox', executablePath: process.env.FIREFOX, headless: true, timeout: 60000 });
  await run('firefox', async () => { const c = await b.createBrowserContext(); return { page: await c.newPage(), pages: () => c.pages(), close: () => c.close() }; });
  await b.close();
}
sA.close(); sB.close();
