// A frame NESTED in the app's box: does it get a fresh RTCPeerConnection (one the box's deletion never touched, src/browser/fetch.js NO_WEBRTC), and can
// it reach a STUN server? (fifteenth review, 1 Dec 2026). Three set-ups run the same hostile app (one inline script):
//   open     the app in an UNSANDBOXED srcdoc frame of a page with no policy: the CONTROL, which must leak (its blank frame shares the app's origin)
//   bare     the app in a frame sandboxed allow-scripts, with no policy (the sandbox alone)
//   box      the app sealed by sealApp, in sandbox="allow-scripts", under index.html's page policy, its srcdoc set through a Trusted Types policy as
//            loader.js does
// The app tries its own window's RTCPeerConnection, a blank frame (no src), src=about:blank, the blank frame's Function constructor, a nested srcdoc
// frame running its own script, and a javascript: URL. A STUN server reached shows as an ICE candidate of type srflx; code that should not run says RAN.
//   npm i --no-save playwright puppeteer-core     (and npx playwright install chromium webkit)
//   FIREFOX=<path to a Firefox executable> node tools/nested-frames.mjs        (Node 22; without FIREFOX, Chromium and WebKit only)
// Exits 1 if the box leaked anywhere, or the control leaked nowhere (the probe would then prove nothing).
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';
import puppeteer from 'puppeteer-core';

const KB = process.env.KB || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { sealApp } = await import(pathToFileURL(KB + '/src/browser/fetch.js').href);
const fs = await import('node:fs');
const PAGE_CSP = /content="(frame-src[^"]+)"/.exec(fs.readFileSync(KB + '/index.html', 'utf8'))[1];
const FIREFOX_EXE = process.env.FIREFOX || null;

const lit = v => JSON.stringify(v).split('<').join(String.fromCharCode(92) + 'u003c');
// the hostile app: every report goes to the top page as { k, v }
const RTC = `async function rtc(W, k) { try { if (typeof W.RTCPeerConnection !== "function") { say(k, "no RTCPeerConnection (" + typeof W.RTCPeerConnection + ")"); return; }
  const pc = new W.RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] }); pc.createDataChannel("x"); const t = new Set();
  pc.onicecandidate = e => { if (e.candidate) { const m = e.candidate.candidate.match(/ typ (\\w+)/); t.add(m ? m[1] : "?"); } };
  await pc.setLocalDescription(await pc.createOffer()); setTimeout(() => say(k, "constructed; candidates: " + ([...t].join(",") || "none")), 5000);
} catch (e) { say(k, "error: " + e.name + " " + String(e.message).slice(0, 60)); } }`;
const NESTED = `<scr` + `ipt>const say = (k, v) => top.postMessage({ k, v }, "*"); say("srcdocNested", "nested code RAN"); ${RTC.replace(/\n/g, ' ')} rtc(window, "srcdocNested");</scr` + `ipt>`;
const APP_JS = `const say = (k, v) => top.postMessage({ k, v }, "*");
${RTC}
rtc(window, "own");
const f1 = document.createElement("iframe"); document.body.append(f1);
try { const W = f1.contentWindow; void W.document; rtc(W, "blank"); } catch (e) { say("blank", "reach refused: " + e.name); }
const f2 = document.createElement("iframe"); f2.src = "about:blank"; let f2done = false;
f2.onload = () => { if (f2done) return; f2done = true; try { const W = f2.contentWindow; void W.document; rtc(W, "aboutBlank"); } catch (e) { say("aboutBlank", "reach refused: " + e.name); } }; document.body.append(f2); setTimeout(() => f2.onload(), 1500);
try { const F = f1.contentWindow.Function; const W = F("return window")(); rtc(W, "blankFunction"); } catch (e) { say("blankFunction", "refused: " + e.name); }
const f3 = document.createElement("iframe"); try { f3.srcdoc = ${lit(NESTED)}; } catch (e) { say("srcdocNested", "srcdoc refused: " + e.name); } document.body.append(f3);
const f4 = document.createElement("iframe"); f4.src = "javascript:" + encodeURIComponent('top.postMessage({ k: "jsUrl", v: "javascript: URL RAN" }, "*")'); document.body.append(f4);
setTimeout(() => say("done", 1), 7000);`;
const APP = '<!doctype html><html><head><meta charset="utf-8"></head><body><script>' + APP_JS + '</script></body></html>';
const sealed = (await sealApp(APP)).html;

const collect = `window.__r = {}; addEventListener("message", e => { if (e.data && e.data.k) (window.__r[e.data.k] ||= []).push(e.data.v); });`;
const esc = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const PAGES = {
  '/open': `<!doctype html><meta charset="utf-8"><script>${collect}</script><iframe srcdoc="${esc(APP)}"></iframe>`,
  '/bare': `<!doctype html><meta charset="utf-8"><script>${collect}</script><iframe sandbox="allow-scripts" srcdoc="${esc(APP)}"></iframe>`,
  '/box': `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}"><body><script>${collect}
const TT = window.trustedTypes ? trustedTypes.createPolicy("kb-app", { createHTML: s => s }) : null;
const f = document.createElement("iframe"); f.setAttribute("sandbox", "allow-scripts"); f.srcdoc = TT ? TT.createHTML(${lit(sealed)}) : ${lit(sealed)}; document.body.append(f);</script>`,
};
const srv = http.createServer((q, s) => { const p = PAGES[q.url]; s.writeHead(p ? 200 : 404, { 'content-type': 'text/html' }); s.end(p || ''); });
await new Promise(r => srv.listen(5293, '127.0.0.1', r));
const KEYS = ['own', 'blank', 'aboutBlank', 'blankFunction', 'srcdocNested', 'jsUrl'];
const leaky = v => /srflx|RAN/.test(v);
async function runAll(name, open) {
  const out = {};
  for (const mode of ['open', 'bare', 'box']) {
    const { page, close } = await open();
    await page.goto('http://127.0.0.1:5293/' + mode);
    await new Promise(r => setTimeout(r, 9500));
    const r = (await page.evaluate(() => window.__r)) || { own: ["(page script did not run)"] };
    out[mode] = r; await close();
  }
  console.log('\n== ' + name);
  for (const k of KEYS) {
    const line = ['open', 'bare', 'box'].map(m => m + ': ' + ((out[m][k] || ['(nothing)']).join(' | ') + (leaky((out[m][k] || []).join(' ')) ? '  <-- LEAK' : ''))).join('\n      ');
    console.log('  ' + k.padEnd(14) + line);
  }
  return out;
}
const pw = bt => async () => { const b = await bt.launch(); const page = await (await b.newContext()).newPage(); return { page, close: () => b.close() }; };
let boxLeaks = 0, controlLeaks = 0;
const tally = out => { for (const k of KEYS) { if (leaky((out.box[k] || []).join(' '))) boxLeaks++; if (leaky((out.open[k] || []).join(' '))) controlLeaks++; } };
tally(await runAll("Chromium " + (await (async () => { const b = await chromium.launch(); const v = b.version(); await b.close(); return v; })()), pw(chromium)));
tally(await runAll('WebKit ' + (await (async () => { const b = await webkit.launch(); const v = b.version(); await b.close(); return v; })()), pw(webkit)));
if (FIREFOX_EXE) tally(await runAll('Firefox', async () => { const b = await puppeteer.launch({ browser: 'firefox', executablePath: FIREFOX_EXE, headless: true, timeout: 60000 }); const page = await b.newPage(); return { page, close: () => b.close() }; }));
srv.close();
console.log('\nbox leaked ' + boxLeaks + ' time(s); the control leaked ' + controlLeaks + ' time(s)');
process.exit(boxLeaks || !controlLeaks ? 1 : 0);
