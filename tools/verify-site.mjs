// Check a served copy of the browser against its signed release, from the command line, trusting nothing but the pinned key(s): reads
// <url>release.json, opens it with the keys (verify/extension/config.json's, or KEYS=<hex>,<hex>), then fetches EVERY file it lists from <url> and
// checks its SHA-256. For any gateway, GitHub Pages, or a local build:
//   node tools/verify-site.mjs https://<gateway>/<manifest id>/
//   KEYS=<public key hex> node tools/verify-site.mjs http://127.0.0.1:5173/
// Exit 0 only when every file matches. (It checks what THIS machine is served; the extension checks what the browser tab is served.)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
process.removeAllListeners('warning');
const { openRelease, sha256Hex, RELEASE_FILE } = await import('../verify/extension/core.js');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** { ok, release?, problem?, bad: [path], checked } for the copy at `base` (a URL ending in /). */
export async function verifySite(base, pin, { fetchFn = fetch, log = () => {} } = {}) {
  if (!base.endsWith('/')) base += '/';
  let text;
  try { const r = await fetchFn(base + RELEASE_FILE, { cache: 'no-store' }); if (!r.ok) return { ok: false, problem: 'no release.json (' + r.status + ')', bad: [], checked: 0 }; text = await r.text(); }
  catch (e) { return { ok: false, problem: 'release.json could not be read: ' + e.message, bad: [], checked: 0 }; }
  const rel = await openRelease(text, pin);
  if (!rel.ok) return { ok: false, problem: rel.problem, bad: [], checked: 0 };
  const bad = [], files = Object.entries(rel.release.files);
  let checked = 0;
  for (let i = 0; i < files.length; i += 8) {
    await Promise.all(files.slice(i, i + 8).map(async ([p, want]) => {
      let got = null;
      try { const r = await fetchFn(base + p.split('/').map(encodeURIComponent).join('/'), { cache: 'no-store' }); if (r.ok) got = await sha256Hex(new Uint8Array(await r.arrayBuffer())); } catch { /* counted as bad */ }
      if (got === want) checked++; else { bad.push(p); log('MISMATCH ' + p + (got ? ' (' + got.slice(0, 16) + '...)' : ' (not served)')); }
    }));
  }
  return { ok: !bad.length, release: rel.release, signers: rel.signers, bad, checked, problem: bad.length ? bad.length + ' file(s) do not match' : null };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const url = process.argv[2];
  if (!url) { console.error('usage: node tools/verify-site.mjs <url of the page\'s folder>'); process.exit(2); }
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'verify/extension/config.json'), 'utf8'));
  const keys = process.env.KEYS ? process.env.KEYS.split(',') : cfg.keys;
  const out = await verifySite(url, { keys, threshold: cfg.threshold, minSeq: cfg.minSeq, revoked: cfg.revoked }, { log: console.log });
  if (out.ok) console.log('VERIFIED:', out.checked, 'files of Kasweave Browser', out.release.version, '(' + out.release.commit + ', release ' + out.release.seq + ') match the release signed by', out.signers.map(k => k.slice(0, 16)).join(', '));
  else console.log('NOT VERIFIED:', out.problem);
  process.exit(out.ok ? 0 : 1);
}
