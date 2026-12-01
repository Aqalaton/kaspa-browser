// An app's frame next to a wallet extension, in a real Chromium-based browser with an extension loaded unpacked into a THROWAWAY profile (a new temp
// directory, deleted after): test/mock-wallet-ext, injected the way KasWare's and Kastle's content scripts are (their sources, 30 Nov 2026). It
// records what an app can reach of a wallet extension (docs/signer.md "Wallet extensions"):
//   - the wallet's object: NOT in the app's sandboxed srcdoc frame, though the content script runs in all frames (no match_about_blank, as KasWare);
//   - a relay listening for window messages without asking which window posted them (as Kastle's content script): it DOES see a wallet request the
//     app posts to the browser's window. Nothing in the page can stop that (a content script's listener gets the message whatever the page's own
//     listeners do), so Kastle would take it as the browser page's request and show its approval for it;
//   - a BroadcastChannel (as KasWare's page script and content script talk, under a random name): the app's opaque-origin frame cannot reach it
//     even under the right name.
// Chromium-branded Chrome no longer loads unpacked extensions from the command line (from 137), and Playwright's own Chromium may not start on every
// machine, so the browser is picked by CHANNEL (default msedge; 'chromium' for Playwright's).     node tools/ext-frames.mjs     (Node 22, playwright)
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import * as pw from 'playwright';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'test/mock-wallet-ext');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-ext-frames-')), PROFILE = path.join(OUT, 'profile');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };

await esbuild.build({ entryPoints: [path.join(ROOT, 'test/ext-frames.js')], bundle: true, format: 'esm', target: 'es2020', outfile: path.join(OUT, 'g.js'), logLevel: 'error' });
const PAGE = '<!doctype html><meta charset="utf-8"><title>extension frames</title><body><script type="module" src="/g.js"></script>';
const srv = await new Promise(res => { const s = http.createServer((q, r) => {
  if (q.url.startsWith('/g.js')) { r.writeHead(200, { 'Content-Type': 'text/javascript' }); fs.createReadStream(path.join(OUT, 'g.js')).pipe(r); return; }
  r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(PAGE);
}).listen(5303, '127.0.0.1', () => res(s)); });
const ctx = await pw.chromium.launchPersistentContext(PROFILE, { channel: process.env.CHANNEL || 'msedge', headless: true,
  args: ['--disable-extensions-except=' + EXT, '--load-extension=' + EXT] });
try {
  const p = await ctx.newPage();
  await p.goto('http://127.0.0.1:5303/'); await p.waitForTimeout(1500);
  const r = await p.evaluate(() => window.__report());
  console.log('     ' + JSON.stringify(r) + ' (' + ctx.browser()?.version() + ')');
  ok(r.topHas === 'object', 'the extension is loaded: the browser\'s page has the wallet\'s object');
  const app = r.got.find(g => g.from === 'app');
  ok(app && app.sees === 'undefined', 'the app\'s frame does NOT have the wallet\'s object (typeof ' + (app && app.sees) + '), although the content script runs in all frames');
  ok(r.relaySaw === 2 && /app/.test(r.relayFrom), 'a relay like Kastle\'s DOES see the wallet request the app posted to the browser\'s window (' + r.relayFrom + '): the wallet\'s own approval is the guard');
  ok(r.heard.length === 0, 'the app cannot reach a BroadcastChannel of the page (as KasWare\'s), even by its name (heard ' + JSON.stringify(r.heard) + ')');
} finally {
  await ctx.close(); srv.close();
  fs.rmSync(OUT, { recursive: true, force: true });
}
if (fails) { console.log(fails + ' FAILED'); process.exit(1); }
console.log('extension frames: all as recorded');
