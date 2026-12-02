// Secret phrases (BIP39, 12 or 24 words), the way every Kaspa wallet does them (Kaspium, Kasware, Kaspa NG, Kasia): the phrase -> a seed
// (no extra passphrase) -> the standard Kaspa path m/44'/111111'/0'/0/0 -> the wallet's first receive address. So the same words opened in any
// of those wallets show the same address and coins. Checked against rusty-kaspa's own test vector in test/seed.test.mjs.
// The SDK (k) does the cryptography; this file only shapes the words and says, in plain words, what is wrong with them. It also makes a wallet
// that is only a private key (newKeyWallet), for people who ask for no words.
import { WORDS } from './bip39-english.js';

const KNOWN = new Set(WORDS);
export const PHRASE_LENGTHS = [12, 15, 18, 21, 24];
/** Whether one word is in the list. */
export const isSeedWord = w => KNOWN.has(String(w).toLowerCase());

/** The words of a typed or pasted phrase: lower case, numbers ("1." or "1)") and punctuation between words dropped. */
export const phraseWords = text => String(text).toLowerCase().replace(/\b\d+[.)]/g, ' ').split(/[^a-z]+/).filter(Boolean);

/** The seed word closest to a word that is not one: same first 4 letters (unique in the list), else one letter off. */
export function suggestWord(w) {
  if (w.length >= 4) { const p = WORDS.find(x => x.startsWith(w.slice(0, 4))); if (p) return p; }
  return WORDS.find(x => Math.abs(x.length - w.length) <= 1 && edits(w, x) <= 1) || null;
}
/** Edits between two words: a letter changed, added or dropped, or two next to each other swapped, each counts 1. */
function edits(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

/**
 * What is wrong with a phrase, before the checksum: { msg, kind } with kind 'bad' (an error), '' (still typing: a count), or null if every word is
 * a seed word and the count is right (then the SDK checks the checksum). `typing`: the last word may be half typed, and too few words is a count.
 */
export function phraseProblem(text, typing = false) {
  const w = phraseWords(text);
  if (!w.length) return { msg: 'Type or paste your 12 or 24 words, with spaces between them.', kind: typing ? '' : 'bad' };
  for (let i = 0; i < w.length; i++) {
    if (KNOWN.has(w[i])) continue;
    if (typing && i === w.length - 1 && /[a-z]$/.test(String(text)) && WORDS.some(x => x.startsWith(w[i]))) continue;   // still typing this one
    const s = suggestWord(w[i]);
    return { msg: 'Word ' + (i + 1) + ', "' + w[i] + '", is not a seed word.' + (s ? ' Did you mean "' + s + '"?' : ''), kind: 'bad' };
  }
  if (!PHRASE_LENGTHS.includes(w.length)) {
    if (typing && w.length < 24) return { msg: w.length + ' word' + (w.length === 1 ? '' : 's') + ' so far (a phrase has 12 or 24)', kind: '' };
    return { msg: 'A secret phrase has 12 or 24 words. This one has ' + w.length + '.', kind: 'bad' };
  }
  return null;
}
export const BAD_CHECKSUM = 'Every word is a seed word, but the phrase does not check out: one word is wrong, or two are in the wrong order.';

/** The wallet of a phrase: its first receive key and address (`index` for a later one). Throws BAD_CHECKSUM if the SDK refuses the phrase. */
export function walletFromPhrase(k, text, network, index = 0) {
  const phrase = phraseWords(text).join(' ');
  let m; try { m = new k.Mnemonic(phrase); } catch { throw new Error(BAD_CHECKSUM); }
  const key = new k.PrivateKeyGenerator(new k.XPrv(m.toSeed('')), false, 0n).receiveKey(index);
  return { phrase, privateKeyHex: key.toString(), address: key.toAddress(network).toString() };
}

/** A new random phrase (24 words) and its wallet. */
export const newWallet = (k, network, words = 24) => walletFromPhrase(k, k.Mnemonic.random(words).phrase, network);

// A WALLET WITH NO WORDS: just a private key. Nothing can recover it but the key itself (the 24 words stay the recommended way).
const CURVE_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;   // secp256k1's group order: a key is 1 .. N-1
/** The address of a private key (64 hex): the import path's derivation, used by both the login's key tab and a new key-only wallet. Throws if the SDK refuses it. */
export const keyAddress = (k, hex, network) => new k.PrivateKey(hex).toKeypair().toAddress(network).toString();
/** A new random private key (32 bytes from crypto.getRandomValues, drawn again in the ~2^-128 case it is 0 or >= N) and its address. */
export function newKeyWallet(k, network) {
  const b = new Uint8Array(32);
  for (;;) {
    crypto.getRandomValues(b);
    const hex = Array.from(b, x => x.toString(16).padStart(2, '0')).join(''), n = BigInt('0x' + hex);
    b.fill(0);
    if (n === 0n || n >= CURVE_N) continue;
    return { privateKeyHex: hex, address: keyAddress(k, hex, network) };
  }
}

/** `n` different word positions (1-based, sorted) to ask back, so the person shows the phrase was written down. */
export function quizPositions(count, n = 3) {
  const picked = new Set(), r = new Uint32Array(1);
  while (picked.size < Math.min(n, count)) { crypto.getRandomValues(r); picked.add(1 + (r[0] % count)); }
  return [...picked].sort((a, b) => a - b);
}
