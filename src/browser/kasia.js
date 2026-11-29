// Kasia-compatible messages (Kasia: github.com/K-Kluster/Kasia, ISC; wire format as its `staging` branch writes it, late 2026).
// Encryption, exactly as Kasia's cipher crate (cipher/src/lib.rs):
//   the recipient's key is the 32-byte x-only key in its Schnorr address, lifted with even Y (0x02 || x);
//   a random ephemeral secp256k1 key does ECDH; the shared point's x goes through HKDF-SHA256 (no salt, empty info) to a 32-byte key;
//   ChaCha20-Poly1305 with a random 12-byte nonce and no associated data;
//   sealed = nonce(12) || ephemeral public key (33, compressed) || ciphertext || tag(16).
// Only the browser's page uses this module: it holds the key. An app gets plaintext of its user's own messages, never the key.
import { secp256k1 } from '@noble/curves/secp256k1';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { chacha20poly1305 } from '@noble/ciphers/chacha';
import { randomBytes } from '@noble/hashes/utils';

const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: true });
const concat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
export const toHex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
export const fromHex = h => { if (typeof h !== 'string' || h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('not hex'); const o = new Uint8Array(h.length / 2); for (let i = 0; i < o.length; i++) o[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16); return o; };
const b64 = b => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const kdf = x => hkdf(sha256, x, undefined, new Uint8Array(0), 32);

/** Seal UTF-8 text for the holder of the x-only key `recipientX` (32 bytes, from their address). `opts.ephemeral`/`opts.nonce`: for tests only. */
export function seal(recipientX, text, opts = {}) {
  if (!(recipientX instanceof Uint8Array) || recipientX.length !== 32) throw new Error('a recipient key is 32 bytes (x-only)');
  const e = opts.ephemeral || secp256k1.utils.randomPrivateKey();
  const x = secp256k1.getSharedSecret(e, concat(Uint8Array.of(2), recipientX), true).slice(1);
  const nonce = opts.nonce || randomBytes(12);
  return concat(nonce, secp256k1.getPublicKey(e, true), chacha20poly1305(kdf(x), nonce).encrypt(enc.encode(text)));
}

/** Open sealed bytes with a 32-byte secret key. Throws if they were not sealed for this key (or were changed). */
export function open(secret, sealed) {
  if (!(sealed instanceof Uint8Array) || sealed.length < 12 + 33 + 16) throw new Error('too short to be a sealed message');
  const keyLen = sealed[12] === 2 || sealed[12] === 3 ? 33 : 32;          // as Kasia's from_bytes
  const nonce = sealed.slice(0, 12), eph = sealed.slice(12, 12 + keyLen), ct = sealed.slice(12 + keyLen);
  const x = secp256k1.getSharedSecret(secret, eph, true).slice(1);
  return dec.decode(chacha20poly1305(kdf(x), nonce).decrypt(ct));
}

// ---- addresses: the x-only key inside a Schnorr pay-to-public-key address (kaspa:q... / kaspatest:q...), checksum checked
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values) {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n; c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    if (c0 & 1n) c ^= 0x98f2bc8e61n; if (c0 & 2n) c ^= 0x79b76d99e2n; if (c0 & 4n) c ^= 0xf33e5fb3c4n; if (c0 & 8n) c ^= 0xae2eabe2a8n; if (c0 & 16n) c ^= 0x1e4f43e470n;
  }
  return c ^ 1n;
}
/** The 32-byte x-only key of a Kaspa Schnorr address; throws on anything else (an ECDSA or script address, a bad checksum, a typo). */
export function xOnlyOfAddress(address) {
  const s = String(address || '').toLowerCase(), i = s.lastIndexOf(':');
  if (i < 1) throw new Error('not a Kaspa address');
  const prefix = s.slice(0, i), data = [...s.slice(i + 1)].map(ch => CHARSET.indexOf(ch));
  if (data.length < 9 || data.some(v => v < 0)) throw new Error('not a Kaspa address');
  if (polymod([...[...prefix].map(ch => ch.charCodeAt(0) & 31), 0, ...data]) !== 0n) throw new Error('the address checksum is wrong');
  const words = data.slice(0, -8), bytes = []; let acc = 0, bits = 0;
  for (const w of words) { acc = (acc << 5) | w; bits += 5; while (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255); } }
  if (bytes[0] !== 0 || bytes.length !== 33) throw new Error('only Schnorr pay-to-public-key addresses can receive Kasia messages');
  return Uint8Array.from(bytes.slice(1));
}

// ---- payloads (the bytes of a transaction's payload)
export const PREFIX = 'ciph_msg:';
const H = { handshake: 'ciph_msg:1:handshake:', comm: 'ciph_msg:1:comm:', payment: 'ciph_msg:1:payment:', stash: 'ciph_msg:1:self_stash:', bcast: 'ciph_msg:1:bcast:' };
export const ALIAS = /^[0-9a-f]{12}$/i;
/** A fresh alias: 6 random bytes as lowercase hex (Kasia's). */
export const newAlias = () => toHex(randomBytes(6));

export const handshakePayload = sealed => concat(enc.encode(H.handshake), sealed);
export const commPayload = (myAlias, sealed) => { if (!ALIAS.test(myAlias)) throw new Error('an alias is 12 hex characters'); return enc.encode(H.comm + myAlias + ':' + b64(sealed)); };
export const paymentPayload = sealed => concat(enc.encode(H.payment), sealed);

/** The JSON a handshake seals. A response names the other side's alias and says so. */
export function handshakeJson({ alias, theirAlias = null, timestamp = Date.now() }) {
  if (!ALIAS.test(alias) || (theirAlias !== null && !ALIAS.test(theirAlias))) throw new Error('an alias is 12 hex characters');
  return JSON.stringify(theirAlias ? { type: 'handshake', alias, theirAlias, timestamp, version: 1, isResponse: true } : { type: 'handshake', alias, timestamp, version: 1 });
}

/** Read a handshake's opened JSON, as Kasia accepts it; null if it is not one. */
export function readHandshake(text) {
  let j; try { j = JSON.parse(text.startsWith(H.handshake) ? text.slice(H.handshake.length) : text); } catch { return null; }
  if (!j || j.type !== 'handshake' || typeof j.alias !== 'string' || !ALIAS.test(j.alias) || (j.version !== undefined && j.version > 1)) return null;
  return { alias: j.alias.toLowerCase(), theirAlias: typeof j.theirAlias === 'string' && ALIAS.test(j.theirAlias) ? j.theirAlias.toLowerCase() : null, isResponse: j.isResponse === true, timestamp: Number(j.timestamp) || 0 };
}

/**
 * What a payload is: { kind: 'handshake'|'payment'|'stash', sealed } | { kind: 'comm', alias, sealed } | { kind: 'bcast', channel, text } |
 * { kind: 'legacy', sealed } | null (not Kasia's).
 */
export function parsePayload(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < PREFIX.length) return null;
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 64)));
  if (!head.startsWith(PREFIX)) return null;
  const after = s => bytes.subarray(enc.encode(s).length);
  if (head.startsWith(H.handshake)) return { kind: 'handshake', sealed: after(H.handshake) };
  if (head.startsWith(H.payment)) return { kind: 'payment', sealed: after(H.payment) };
  if (head.startsWith(H.comm)) {
    let text; try { text = dec.decode(bytes); } catch { return null; }
    const rest = text.slice(H.comm.length), i = rest.indexOf(':');
    if (i < 0) return null;
    const alias = rest.slice(0, i), body = rest.slice(i + 1);
    let sealed; try { sealed = unb64(body); } catch { try { sealed = fromHex(body); } catch { return null; } }   // base64, falling back to hex (as Kasia reads it)
    return ALIAS.test(alias) ? { kind: 'comm', alias: alias.toLowerCase(), sealed } : null;
  }
  if (head.startsWith(H.stash)) { const t = new TextDecoder().decode(after(H.stash)); const i = t.indexOf(':'); return i < 0 ? null : { kind: 'stash', scope: t.slice(0, i), sealed: after(H.stash + t.slice(0, i) + ':') }; }
  if (head.startsWith(H.bcast)) { let text; try { text = dec.decode(after(H.bcast)); } catch { return null; } const i = text.indexOf(':'); return i < 0 ? null : { kind: 'bcast', channel: text.slice(0, i), text: text.slice(i + 1) }; }
  if (!head.startsWith('ciph_msg:1:')) return { kind: 'legacy', sealed: after(PREFIX) };
  return null;
}
