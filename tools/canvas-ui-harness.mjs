// Look at the canvas app's page (src/apps/canvas) without a chain: the built, sealed app (dist-apps/canvas.html, tools/build-app.mjs) in a sandboxed
// frame, under a page that plays the browser's side of the protocol (README "The protocol between the browser and an app"): a reset with a drawn
// canvas, ticks every 600 ms, 'me' on login, 'sent' replies to sends, and each sent paint landing in the lane a little later. It walks through a
// paint signing, sent, on the chain, a queued one during the cooldown, one the rules refuse (a paint from another device landed just before it), one
// the person cancels, and a reload, and saves a screenshot of each step.
//   npm i --no-save playwright-core   (or PW=<path to a playwright-core folder>)   CHROME=<chrome.exe>   OUT=<folder>
//   node tools/build-app.mjs canvas && node tools/canvas-ui-harness.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;          // Web Crypto, as in a page (Node 18 does not put it on the global)
const { sealApp } = await import('../src/browser/fetch.js');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.env.OUT || path.join(ROOT, 'docs/whitepaper-draft');
const pw = await import(process.env.PW ? pathToFileURL(path.join(process.env.PW, 'index.mjs')).href : 'playwright-core');
const { html } = await sealApp(fs.readFileSync(path.join(ROOT, 'dist-apps/canvas.html'), 'utf8'));

const HARNESS = `<!doctype html><meta charset="utf-8"><title>canvas harness</title>
<style>html,body{margin:0;background:#15151a}iframe{border:0;width:100%;height:100vh;display:block}</style>
<body><script>
const APP = ${JSON.stringify(html).replace(/<\//g, '<\\/')};
const ME = 'kaspatest:qz7ulu8mmmul6hdcnssmjnt28h2xfdxenw4dyf0rvpwgdkx9uwvd4dlx2vksp';
const H = window.H = { me: null, tick: 1300, events: [], next: 'ok', signMs: 1500, landMs: 2500, first: true, frame: null };
const post = m => H.frame && H.frame.contentWindow.postMessage({ kb: 1, ...m }, '*');
const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
H.land = evs => { const from = H.events.length; H.events.push(...evs); post({ type: 'events', from, events: evs, tick: H.tick }); };
// a canvas already drawn by others: a sun, a hill and a few strokes
(() => { const ev = []; const put = (x, y, c, a) => ev.push({ t: 1000 + Math.floor(ev.length / 8), a, o: { t: 'paint', x, y, c }, p: 'prev' });
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const d = (x - 46) ** 2 + (y - 14) ** 2; if (d < 50) put(x, y, d < 20 ? 4 : 3, 'kaspatest:qsun'); }
  for (let x = 0; x < 64; x++) { const top = 44 + Math.round(6 * Math.sin(x / 9)); for (let y = top; y < 64; y++) put(x, y, y - top < 2 ? 5 : 6, 'kaspatest:qhill'); }
  for (let i = 0; i < 18; i++) put(8 + i, 20 + (i % 3), 9, 'kaspatest:qbird');
  H.events = ev; })();
H.mount = () => { if (H.frame) H.frame.remove(); const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts'); f.srcdoc = APP; document.body.append(f); H.frame = f; };
window.addEventListener('message', e => {
  if (!H.frame || e.source !== H.frame.contentWindow) return;
  const m = e.data; if (!m || m.kb !== 1) return;
  if (m.type === 'ready') { post({ type: 'reset', events: H.events, startTick: 900, tick: H.tick, onThrow: 'halt' }); if (H.me) post({ type: 'me', address: H.me }); }
  else if (m.type === 'login') { H.me = ME; post({ type: 'me', address: ME }); }
  else if (m.type === 'send') {
    const how = H.next; H.next = 'ok';
    setTimeout(() => {
      if (how === 'cancel') { post({ type: 'sent', id: m.id, ok: false, error: 'you cancelled it' }); return; }
      post({ type: 'sent', id: m.id, ok: true, txId: hex() });
      const c = H.first ? 0 : 1; H.first = false;
      if (how === 'refuse') {   // a paint from the person's other device lands first: this one comes 4 ticks after it, inside the cooldown
        setTimeout(() => H.land([{ t: H.tick, a: ME, o: { t: 'paint', x: 20, y: 38, c: 12 }, p: 'chained', c: 1 }]), 300);
        setTimeout(() => H.land([{ t: H.tick, a: ME, o: m.order, p: 'chained', c: 1 }]), 300 + 4 * 600 + 50);
      } else setTimeout(() => H.land([{ t: H.tick, a: ME, o: m.order, p: c ? 'chained' : 'prev', ...(c ? { c: 1 } : {}) }]), H.landMs);
    }, how === 'cancel' ? 900 : H.signMs);
  }
});
setInterval(() => { H.tick++; post({ type: 'tick', tick: H.tick }); }, 600);
H.mount();
</script></body>`;

fs.mkdirSync(OUT, { recursive: true });
const file = path.join(OUT, 'canvas-ui-harness.html');
fs.writeFileSync(file, HARNESS);
const browser = await pw.chromium.launch({ executablePath: process.env.CHROME || undefined });
const page = await browser.newPage({ viewport: { width: 980, height: 720 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push(String(e)));
await page.goto(pathToFileURL(file).href);
const wait = ms => page.waitForTimeout(ms);
const app = () => page.frames().find(f => f !== page.mainFrame());
const clickCell = async (x, y) => { const b = await app().locator('#board').boundingBox(); await page.mouse.click(b.x + (x + 0.5) * b.width / 64, b.y + (y + 0.5) * b.height / 64); };
const shot = async name => { const p = path.join(OUT, 'canvas-ui-' + name + '.png'); await page.screenshot({ path: p }); console.log('saved ' + p); };
const text = async sel => (await app().locator(sel).innerText()).replace(/\s+/g, ' ').trim();

await wait(1200);
await app().locator('#login').click(); await wait(300);
await app().locator('#palette button').nth(2).click();
await clickCell(30, 30); await wait(600);
await shot('1-signing');
console.log('  gate: ' + await text('#gate') + ' | marks: ' + await text('#marks'));
await wait(1500);
await shot('2-sent');
console.log('  marks: ' + await text('#marks'));
await wait(2700);
await app().locator('#palette button').nth(8).click();
await clickCell(31, 30); await wait(400);
await shot('3-on-chain-and-queued');
console.log('  gate: ' + await text('#gate') + ' | marks: ' + await text('#marks'));
await wait(10000);                                         // the queued paint goes out after the cooldown, signs and lands
console.log('  gate: ' + await text('#gate') + ' | list: ' + await text('#mine'));
await wait(6500);
await page.evaluate(() => { window.H.next = 'refuse'; });
await app().locator('#palette button').nth(12).click();
await clickCell(32, 30);
await wait(1500 + 300 + 2400 + 900);
await shot('4-not-taken');
console.log('  marks: ' + await text('#marks'));
await wait(6500);
await page.evaluate(() => { window.H.next = 'cancel'; });
await clickCell(33, 31); await wait(1300);
await shot('5-cancelled');
console.log('  marks: ' + await text('#marks'));
await page.evaluate(() => window.H.mount()); await wait(1500);
await shot('6-after-reload');
console.log('  list after reload: ' + await text('#mine'));
await page.setViewportSize({ width: 390, height: 1100 }); await wait(400);
await shot('7-phone');
console.log(errors.length ? 'ERRORS: ' + errors.join(' | ') : 'no console errors');
await browser.close();
