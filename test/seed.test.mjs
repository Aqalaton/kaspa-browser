// The wallet's secret phrases, with the real Kaspa SDK (public/kaspa, loaded here without a browser): the same words give the same address as
// rusty-kaspa's own test (so the same as other Kaspa wallets), and every message says what is wrong. Run: npm test
import fs from 'node:fs';
import crypto, { webcrypto } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const k = await import(pathToFileURL(path.join(ROOT, 'public/kaspa/kaspa.js')).href);
k.initSync({ module: fs.readFileSync(path.join(ROOT, 'public/kaspa/kaspa_bg.wasm')) });
const { WORDS } = await import('../src/browser/bip39-english.js');
const { phraseWords, phraseProblem, suggestWord, isSeedWord, walletFromPhrase, newWallet, quizPositions, BAD_CHECKSUM } = await import('../src/browser/seed.js');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };

// ---- the word list is the standard one
ok(WORDS.length === 2048 && crypto.createHash('sha256').update(WORDS.join('\n') + '\n').digest('hex') === '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda',
  'the word list is BIP39 English, word for word (2048 words, the standard file\'s SHA-256)');

// ---- the same words, the same address as other Kaspa wallets (rusty-kaspa wallet/keys/src/derivation/gen1/hd.rs, address_test_by_ktrv)
const VECTOR = 'hunt bitter praise lift buyer topic crane leopard uniform network inquiry over grain pass match crush marine strike doll relax fortune trumpet sunny silk';
const second = walletFromPhrase(k, VECTOR, 'testnet-10', 1);
ok(second.address === 'kaspatest:qrc2959g0pqda53glnfd238cdnmk24zxzkj8n5x83rkktx4h73dkc4ave6wyg', 'rusty-kaspa\'s test phrase gives its expected address (receive #1, m/44\'/111111\'/0\'/0/1)');
const first = walletFromPhrase(k, VECTOR, 'testnet-10');
const byPath = new k.XPrv(new k.Mnemonic(VECTOR).toSeed('')).derivePath("m/44'/111111'/0'/0/0").toPrivateKey();
ok(first.address === byPath.toAddress('testnet-10').toString() && first.privateKeyHex === byPath.toString() && /^[0-9a-f]{64}$/.test(first.privateKeyHex),
  'the wallet uses the first receive address, m/44\'/111111\'/0\'/0/0 (' + first.address.slice(0, 20) + '...)');
ok(walletFromPhrase(k, '1. ' + VECTOR.split(' ').map((w, i) => (i ? (i + 1) + ') ' : '') + w.toUpperCase()).join('\n'), 'testnet-10').address === first.address,
  'a phrase pasted with numbers, capitals and line breaks opens the same wallet');
const swapped = VECTOR.split(' '); [swapped[3], swapped[4]] = [swapped[4], swapped[3]];
let refused = ''; try { walletFromPhrase(k, swapped.join(' '), 'testnet-10'); } catch (e) { refused = e.message; }
ok(refused === BAD_CHECKSUM && phraseProblem(swapped.join(' ')) === null, 'two words swapped: every word is known, and the checksum says the phrase does not check out');

// ---- new wallets
const made = newWallet(k, 'testnet-10');
ok(made.phrase.split(' ').length === 24 && walletFromPhrase(k, made.phrase, 'testnet-10').address === made.address && made.address.startsWith('kaspatest:'), 'a new wallet has 24 words, and its words open it again');
const twelve = newWallet(k, 'testnet-10', 12);
ok(twelve.phrase.split(' ').length === 12 && phraseProblem(twelve.phrase) === null, 'a 12-word phrase works too');
const q = quizPositions(24); ok(q.length === 3 && new Set(q).size === 3 && q.every(n => n >= 1 && n <= 24), 'the check asks for 3 different words of the 24 (' + q.join(', ') + ')');

// ---- what the person is told
const msg = (t, typing) => (phraseProblem(t, typing) || { msg: 'OK', kind: 'ok' });
ok(/Word 2, "bitterr", is not a seed word\. Did you mean "bitter"\?/.test(msg('hunt bitterr praise').msg), 'a misspelt word is named by its place, with the word it probably is');
ok(/Did you mean "abandon"/.test(msg('abandn').msg) && /Did you mean "friend"/.test(msg('frend').msg), 'suggestions: by the first 4 letters, or one letter off');
ok(suggestWord('qqqq') === null && /Word 1, "qqqq", is not a seed word\.$/.test(msg('qqqq').msg), 'no suggestion when nothing is close');
ok(msg('hunt bitter pra', true).kind === '' && msg('hunt bitter pra', true).msg === '3 words so far (a phrase has 12 or 24)', 'while typing: a half-typed last word is not an error, and the count is shown');
ok(msg('hunt bitter pra').kind === 'bad', 'on Next, the half word is an error');
ok(/has 12 or 24 words\. This one has 13\./.test(msg(VECTOR.split(' ').slice(0, 13).join(' ')).msg), 'a wrong number of words says how many there are');
ok(msg('').kind === 'bad' && msg('', true).kind === '', 'empty: a hint while typing, an error on Next');
ok(isSeedWord('disorder') && isSeedWord('Silk') && !isSeedWord('amateurx') && phraseProblem('disorder') !== null, 'one word is checked on its own (the phrase check would also count it as too short)');
ok(phraseWords(' Hunt,  bitter\n3. praise ').join(' ') === 'hunt bitter praise', 'spaces, commas, numbers and capitals around the words are ignored');

// ---- a new wallet that is only a private key (no words): random, on the curve, saved and opened like a pasted key
{
  const { newKeyWallet, keyAddress } = await import('../src/browser/seed.js');
  const { sealVault, openVaultAll } = await import('../src/browser/login.js');
  const { secp256k1 } = await import('@noble/curves/secp256k1');
  const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto), calls = [];
  const spy = queue => a => { const r = queue.length ? (a.set(queue.shift()), a) : real(a); calls.push({ len: a.length, bytes: Uint8Array.from(a) }); return r; };
  const swap = f => Object.defineProperty(globalThis.crypto, 'getRandomValues', { value: f, configurable: true, writable: true });
  let spied, retried;
  try {
    swap(spy([])); spied = newKeyWallet(k, 'testnet-10');
    const n1 = calls.length, first = calls[0];
    ok(n1 === 1 && first.len === 32 && Array.from(first.bytes, x => x.toString(16).padStart(2, '0')).join('') === spied.privateKeyHex,
      'a new key is the 32 bytes crypto.getRandomValues gave, one draw');
    calls.length = 0;
    swap(spy([new Uint8Array(32), new Uint8Array(32).fill(0xff), new Uint8Array(32).fill(0x07)])); retried = newKeyWallet(k, 'testnet-10');
    ok(calls.length === 3 && retried.privateKeyHex === '07'.repeat(32), 'a draw of 0 or one past the curve order is drawn again (3 draws: zero, 0xff..., then a good one)');
  } finally { delete globalThis.crypto.getRandomValues; }           // the own property goes: Crypto's own getRandomValues is back
  const a = newKeyWallet(k, 'testnet-10'), b = newKeyWallet(k, 'testnet-10');
  ok(/^[0-9a-f]{64}$/.test(a.privateKeyHex) && a.privateKeyHex !== b.privateKeyHex && secp256k1.utils.isValidPrivateKey(a.privateKeyHex) && secp256k1.utils.isValidPrivateKey(b.privateKeyHex)
    && Buffer.from(secp256k1.getPublicKey(a.privateKeyHex, true)).toString('hex') === new k.PrivateKey(a.privateKeyHex).toPublicKey().toString(),
    'a real new key is 64 hex, valid on secp256k1 (noble agrees with the SDK on its public key), and two keys differ');
  const imported = new k.PrivateKey(a.privateKeyHex).toKeypair().toAddress('testnet-10').toString();
  ok(a.address === imported && keyAddress(k, a.privateKeyHex, 'testnet-10') === imported && a.address.startsWith('kaspatest:'),
    'its testnet address is the one the "Private key" import derives from the same key (' + a.address.slice(0, 20) + '...)');
  const loginSrc = fs.readFileSync(path.join(ROOT, 'src/browser/login.js'), 'utf8');
  ok(/const addressOf = async hex => keyAddress\(await ready, hex, network\)/.test(loginSrc), '...and the login\'s import path derives through that same keyAddress');
  const v = await sealVault(a.privateKeyHex, a.address, 'correct horse 8'), stored = JSON.stringify(v);
  const back = await openVaultAll(v, 'correct horse 8');
  let wrong = ''; try { await openVaultAll(v, 'correct horse 9'); } catch (e) { wrong = e.message; }
  ok(v.iter === 600000 && !stored.includes(a.privateKeyHex) && back.k === a.privateKeyHex && back.m === undefined && keyAddress(k, back.k, 'testnet-10') === v.address && wrong === 'Wrong password.',
    'it round-trips through the vault like a pasted key: PBKDF2 600,000, no phrase, the key not in what is stored, a wrong password refused');
  const flow = loginSrc.slice(loginSrc.indexOf('async function keyMadeView'), loginSrc.indexOf('// bringing a wallet, step 1 of 2'));
  ok(flow.length > 1000 && !/console\.|fetch\(|postMessage|localStorage|sendBeacon/.test(flow) && /keyText\.data = ''/.test(flow) && /leave\(keyCheckView\)/.test(flow) && /leave\(chooseView\)/.test(flow)
    && /passwordView\(madeKey\.privateKeyHex, madeKey\.address, \(\) => keyCheckView\(\), 'Step 3 of 3'\)/.test(flow),
    'the key-only flow logs and sends nothing, clears the key\'s text from the page when it moves on, and saves through the same password step as a pasted key');
}

console.log(fails ? fails + ' FAILED' : 'all seed checks passed');
process.exit(fails ? 1 : 0);
