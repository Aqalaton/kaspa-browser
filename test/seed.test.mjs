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

console.log(fails ? fails + ' FAILED' : 'all seed checks passed');
process.exit(fails ? 1 : 0);
