// The release format and checks of the page verifier (verify/extension/core.js, tools/release-manifest.mjs), offline, with throwaway keys made here.
// The extension itself, in a real Chromium against a served build, is verify/test/extension.test.mjs. Run: npm test
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
process.removeAllListeners('warning');
const core = await import('../extension/core.js');
const { openRelease, signRelease, payloadProblem, scopesOf, guardOf, placeOf, expectedFor, sandboxOf, itemProblem, typeOf, signingBytes, sha256Hex } = core;
const { newReleaseKey, signDir, filesOf } = await import('../../tools/release-manifest.mjs');
const { buildDataItem } = await import('../../src/arweave.js');
const { signerOf } = await import('../../tools/arweave-signer.mjs');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const signer = k => ({ publicKey: k.publicKey, privateKey: Uint8Array.from(Buffer.from(k.privateKey, 'hex')) });
const A = await newReleaseKey(), B = await newReleaseKey(), C = await newReleaseKey();
const files = { 'index.html': 'a'.repeat(64), 'assets/index.js': 'b'.repeat(64), 'kaspa/kaspa_bg.wasm': 'c'.repeat(64) };
const payload = (x = {}) => ({ format: 1, name: 'kaspa-browser', version: '0.1.0', commit: 'abc', seq: 1000, created: 'x', fallback: 'index.html', files, ...x });

// ---- 1. signatures
{
  const text = await signRelease(payload(), [signer(A)]);
  const r = await openRelease(text, { keys: [A.publicKey] });
  ok(r.ok && r.release.files['assets/index.js'] === 'b'.repeat(64) && r.signers[0] === A.publicKey, 'a release signed by the pinned key opens');
  ok(!(await openRelease(text, { keys: [B.publicKey] })).ok, 'a release signed by another key is refused');
  ok(!(await openRelease(text, { keys: [] })).ok, 'with no key pinned, nothing opens');
  const j = JSON.parse(text);
  const swapped = JSON.stringify({ ...j, payload: j.payload.replace('b'.repeat(64), 'd'.repeat(64)) });
  ok(!(await openRelease(swapped, { keys: [A.publicKey] })).ok, 'a changed file hash in the payload breaks the signature');
  const relabel = JSON.stringify({ ...j, signatures: [{ key: B.publicKey, sig: j.signatures[0].sig }] });
  ok(!(await openRelease(relabel, { keys: [A.publicKey, B.publicKey] })).ok, 'a signature put under another pinned key counts for nothing');
  const other = await crypto.webcrypto.subtle.importKey('pkcs8', signer(A).privateKey, { name: 'Ed25519' }, false, ['sign']);
  const otherDomain = Buffer.from(await crypto.webcrypto.subtle.sign({ name: 'Ed25519' }, other, new TextEncoder().encode(j.payload))).toString('hex');
  ok(!(await openRelease(JSON.stringify({ ...j, signatures: [{ key: A.publicKey, sig: otherDomain }] }), { keys: [A.publicKey] })).ok, 'a signature over the payload without the domain prefix (made for something else) is refused');
  ok(signingBytes('x').length === core.DOMAIN.length + 2, 'what is signed is the domain, a newline and the payload text');
  const two = await signRelease(payload(), [signer(A), signer(B)]);
  ok((await openRelease(two, { keys: [A.publicKey, B.publicKey, C.publicKey], threshold: 2 })).ok, 'two of three pinned keys: a release signed by two opens');
  ok(!(await openRelease(text, { keys: [A.publicKey, B.publicKey, C.publicKey], threshold: 2 })).ok, 'two of three pinned keys: one signature is not enough');
  const dup = JSON.stringify({ ...j, signatures: [j.signatures[0], j.signatures[0]] });
  ok(!(await openRelease(dup, { keys: [A.publicKey, B.publicKey], threshold: 2 })).ok, 'the same signature twice counts once');
  const r2 = await openRelease(text, { keys: [A.publicKey], minSeq: 1001 });
  ok(!r2.ok && /older/.test(r2.problem), 'a release older than minSeq is refused');
  ok(!(await openRelease(text, { keys: [A.publicKey], revoked: [r.payloadSha] })).ok, 'a revoked release is refused');
  ok(!(await openRelease('{"kaspaBrowserRelease":1}', { keys: [A.publicKey] })).ok && !(await openRelease('nope', { keys: [A.publicKey] })).ok, 'garbage is refused');
}

// ---- 2. the payload's shape
ok(payloadProblem(payload()) === null, 'a good payload');
ok(payloadProblem(payload({ files: { ...files, '../x': 'a'.repeat(64) } })) !== null && payloadProblem(payload({ files: { ...files, '/abs': 'a'.repeat(64) } })) !== null && payloadProblem(payload({ files: { ...files, 'a//b': 'a'.repeat(64) } })) !== null, 'paths that climb, are absolute or have empty parts are refused');
ok(payloadProblem(payload({ fallback: 'nope.html' })) !== null, 'the fallback must be one of the files');
ok(payloadProblem(payload({ files: { ...files, 'x.js': 'XYZ' } })) !== null, 'a hash must be 64 hex digits');

// ---- 3. where files are served and what each response must be
{
  const id = '2Tlah3U569bjmwW7ZAQcj_GRuZXH0cT-O7CoUYUF6DA';
  const { sandboxOf: pageSandboxOf } = await import('../../src/browser/login.js');
  ok(sandboxOf(id) === pageSandboxOf(id) && sandboxOf(id).length === 52, 'the sandbox subdomain is the one the page itself moves to (login.js)');
  const scopes = scopesOf({ prefixes: ['http://127.0.0.1:8080/kb/index.html', 'https://aqalaton.github.io/kasweave-browser/'], arweave: { gateways: ['arweave.net'], manifests: [id, 'bad id'] } });
  ok(scopes.length === 4 && scopes.includes('http://127.0.0.1:8080/kb/') && scopes.includes('https://' + sandboxOf(id) + '.arweave.net/' + id + '/'), 'scopes: fixed prefixes, and each known Arweave version by path and on its sandbox subdomain');
  const R = { files, fallback: 'index.html' };
  const at = u => placeOf(u, scopes);
  ok(at('http://127.0.0.1:8080/kb/assets/index.js?v=2#x').path === 'assets/index.js', 'query and fragment are not part of the path');
  ok(at('http://127.0.0.1:8080/kb').path === '' && at('http://127.0.0.1:8080/kb/').path === '', 'the scope itself, with or without its slash, is the page');
  ok(at('http://127.0.0.1:8080/other/x.js') === null && at('http://127.0.0.1:8081/kb/x.js') === null && at('https://evil.example/kb/') === null, 'other paths, ports and hosts are not guarded');
  ok(expectedFor(R, '', true).file === 'index.html' && expectedFor(R, 'canvas.kaspa', true).file === 'index.html', 'a page load at a non-file path must be the fallback page (an app by path)');
  ok(expectedFor(R, 'canvas.kaspa', false) === null && expectedFor(R, 'evil.js', false) === null, 'a fetch or script of a path not in the release gets nothing');
  ok(expectedFor(R, 'kaspa/kaspa_bg.wasm', false).sha === 'c'.repeat(64), 'a listed file must hash to its entry');
  const g = guardOf({ prefixes: ['https://kb.example/app/', 'https://aqalaton.github.io/kasweave-browser/'], sharedHosts: ['aqalaton.github.io'], arweave: { gateways: ['arweave.net'], manifests: [id] } });
  ok(g.origins.length === 2 && g.origins.includes('https://kb.example') && g.origins.includes('https://' + sandboxOf(id) + '.arweave.net') && !g.origins.includes('https://arweave.net'), 'an origin that serves only the release (its own host, an Arweave sandbox subdomain) is guarded whole; shared hosts only at the prefix');
  ok(placeOf('https://kb.example/evil.html', g).outside && placeOf('https://' + sandboxOf(id) + '.arweave.net/other/', g).outside && placeOf('https://aqalaton.github.io/other/', g) === null && placeOf('https://arweave.net/other/', g) === null, 'a page at a dedicated origin but outside the release is caught (it could read the wallet); elsewhere on a shared host it is not ours');
  ok(typeOf('kaspa/kaspa_bg.wasm') === 'application/wasm' && /javascript/.test(typeOf('a.js')) && /html/.test(typeOf('index.html')) && typeOf('kaspa/kaspa_bg.wasm.gz.3') === 'application/octet-stream', 'files are served with a type chosen by their path, not by the server');
}

// ---- 4. tools/release-manifest.mjs on a directory
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-release-'));
  fs.mkdirSync(path.join(dir, 'assets')); fs.writeFileSync(path.join(dir, 'index.html'), '<p>hi'); fs.writeFileSync(path.join(dir, 'assets/a.js'), 'x=1');
  const text = await signDir(dir, [A], { seq: 77, version: '9', commit: 'c0ffee' });
  const r = await openRelease(fs.readFileSync(path.join(dir, 'release.json'), 'utf8'), { keys: [A.publicKey] });
  ok(r.ok && text && r.release.seq === 77 && Object.keys(r.release.files).join() === 'assets/a.js,index.html' && r.release.files['index.html'] === await sha256Hex(new TextEncoder().encode('<p>hi')), 'the tool lists every file of the directory with its SHA-256 and signs it');
  ok(!('release.json' in filesOf(dir)), 'release.json does not list itself');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- 5. an Arweave data item's id pins its bytes (ANS-104: id = SHA-256 of the signature, which covers the data)
{
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 4096, publicExponent: 65537 });
  const s = signerOf(privateKey.export({ format: 'jwk' }));
  const item = await buildDataItem({ data: new TextEncoder().encode('the page'), tags: [{ name: 'Content-Type', value: 'text/html' }], signer: s });
  ok(await itemProblem(item.bytes, item.id) === null, 'a data item checks against its id, with no gateway trusted');
  const bad = item.bytes.slice(); bad[bad.length - 1] ^= 1;
  ok(await itemProblem(bad, item.id) !== null, 'one changed byte of its data: refused');
  const other = await buildDataItem({ data: new TextEncoder().encode('the page'), signer: s });
  ok(await itemProblem(other.bytes, item.id) !== null, 'another item under this id: refused');
}

console.log(fails ? fails + ' FAILED' : 'all page-verify checks passed');
process.exit(fails ? 1 : 0);
