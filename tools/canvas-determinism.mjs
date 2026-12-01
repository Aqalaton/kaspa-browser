// A7 FOR THE CANVAS, MEASURED (eleventh review, 1 Dec 2026): the canvas's rules (src/apps/canvas/core.js) give the same state from the same orders in
// Node and in each browser engine. One deterministic stream (50 painters, 40,000 orders over about 100,000 ticks, one in five invalid: off the canvas,
// no such colour, a fraction, another kind; many too soon) is replayed by the rules, and the final state (tick, every cell, every cooldown) is
// written down in a fixed order and hashed (FNV-1a over the text, so no engine's crypto is involved). Every engine must print the same line.
//   npm i --no-save playwright   then   node tools/canvas-determinism.mjs                       (Node 22: Node, Chromium and WebKit)
//   CHROMIUM=<chrome.exe>        a Chromium to use instead of Playwright's own
//   FIREFOX=<firefox.exe> PUPPETEER=<folder of puppeteer-core>      Firefox too, through puppeteer-core
// It checks one application's rules, which use only integers and plain objects; it says nothing of an application that reads Date, Math.random or
// the transcendental Math functions (A7 stays the application's job).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-det-'));
const SRC = `
import { createCanvas, paint, tickCanvas } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/apps/canvas/core.js')).href)};
export function run() {
  let x = 0x9e3779b9 >>> 0;
  const rnd = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
  const s = createCanvas(); s.tick = 1000;
  let t = 1000;
  for (let i = 0; i < 40000; i++) {
    t += rnd(6);
    while (s.tick < t) tickCanvas(s);
    const k = rnd(20);
    const o = k === 0 ? { t: 'paint', x: 64 + rnd(3), y: rnd(64), c: 1 } : k === 1 ? { t: 'paint', x: rnd(64), y: rnd(64), c: 16 + rnd(4) }
      : k === 2 ? { t: 'paint', x: rnd(64) + 0.5, y: 1, c: 2 } : k === 3 ? { t: 'other' } : { t: 'paint', x: rnd(64), y: rnd(64), c: rnd(16) };
    paint(s, 'kaspatest:p' + rnd(50), o, { c: 1 });   // every painter lane-intrinsic: the same state rules 1 gave (canvas rules 2 read c)
  }
  while (s.tick < t + 50) tickCanvas(s);
  const text = JSON.stringify({ tick: s.tick, cells: Object.keys(s.cells).sort().map(k => [k, s.cells[k]]), last: Object.keys(s.last).sort().map(k => [k, s.last[k]]) });
  let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return 'tick ' + s.tick + ', ' + Object.keys(s.cells).length + ' cells, state ' + text.length + ' chars, FNV-1a ' + h.toString(16).padStart(8, '0');
}`;
fs.writeFileSync(path.join(dir, 'det-src.mjs'), SRC);
// esbuild takes a path, Node a file: URL (a Windows "C:/..." is a URL scheme to it)
const toPath = { name: 'file-url', setup(b) { b.onResolve({ filter: /^file:/ }, a => ({ path: fileURLToPath(a.path) })); } };
const iife = (await esbuild.build({ entryPoints: [path.join(dir, 'det-src.mjs')], bundle: true, format: 'iife', globalName: 'DET', write: false, logLevel: 'error', plugins: [toPath] })).outputFiles[0].text;
const html = '<!doctype html><meta charset="utf-8"><script>' + iife + ';window.__r = DET.run();</script>';
const lines = [];
const node = await import(pathToFileURL(path.join(dir, 'det-src.mjs')).href);
lines.push(['node ' + process.version, node.run()]);
// a package from another folder: its "exports" entry for import (as tools/dns-leaks.mjs)
const imp = (env, name) => {
  const d = process.env[env];
  if (!d) return import(name);
  const pkg = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')), e = pkg.exports && pkg.exports['.'];
  const entry = (e && (typeof e === 'string' ? e : e.import && (typeof e.import === 'string' ? e.import : e.import.default))) || pkg.module || 'index.mjs';
  return import(pathToFileURL(path.join(d, entry)).href);
};
try {
  const pw = await import('playwright');
  for (const name of ['chromium', 'webkit']) {
    try {
      const b = await pw[name].launch(name === 'chromium' && process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
      const p = await b.newPage(); await p.setContent(html); const r = await p.evaluate(() => window.__r);
      lines.push([name + ' ' + b.version(), r]); await b.close();
    } catch (e) { lines.push([name, 'did not run: ' + String(e.message || e).split('\n')[0]]); }
  }
} catch { lines.push(['playwright', 'not installed']); }
if (process.env.FIREFOX) {
  try {
    const pp = (await imp('PUPPETEER', 'puppeteer-core')).default;
    const b = await pp.launch({ browser: 'firefox', executablePath: process.env.FIREFOX, headless: true });
    const p = await b.newPage(); await p.setContent(html); const r = await p.evaluate(() => window.__r);
    lines.push(['firefox ' + await b.version(), r]); await b.close();
  } catch (e) { lines.push(['firefox', 'did not run: ' + String(e.message || e).split('\n')[0]]); }
}
fs.rmSync(dir, { recursive: true, force: true });
for (const [who, r] of lines) console.log(who.padEnd(34) + r);
const results = new Set(lines.map(l => l[1]).filter(r => /^tick /.test(r)));
console.log(results.size === 1 ? 'the same state in all ' + lines.filter(l => /^tick /.test(l[1])).length + ' engines that ran' : 'ENGINES DISAGREE');
process.exit(results.size === 1 ? 0 : 1);
