// Arweave data items (ANS-104, signature type 1: Arweave RSA-PSS, 4096-bit), uploads, and reading an item back. Used by tools/publish-app.mjs.
//   [2: type LE][512: signature][512: owner (RSA modulus)][1: target? 0][1: anchor? 0][8: tag count LE][8: tag bytes LE][tags, Avro][data]
// The signature is over deepHash(["dataitem", "1", "1", owner, target, anchor, tags, data]) (SHA-384), and the item's id is SHA-256 of the signature.
import { sha256, sha384 } from '@noble/hashes/sha2';

export const AR_TESTNET_UPLOAD = 'https://upload.services.ar-io.dev/v1/tx';      // ar.io's testnet (free up to 5 MiB an item; for trying this out)
export const AR_TESTNET_GATEWAY = 'https://ar-io.dev';
export const AR_MAINNET_UPLOAD = 'https://upload.ardrive.io/v1/tx';             // ArDrive Turbo (paid in credits; small items have been free)
export const AR_MAINNET_GATEWAY = 'https://arweave.net';
export const AR_MAX_ITEM = 5 * 1024 * 1024;

const enc = new TextEncoder();
const cat = (...a) => { const n = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const b64u = b => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = s => { const t = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), o = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) o[i] = t.charCodeAt(i); return o; };
export { b64u, unb64u };

/** Arweave's deep hash (SHA-384): a blob, or a list of deep-hashable things. */
export function deepHash(x) {
  if (Array.isArray(x)) {
    let acc = sha384(cat(enc.encode('list'), enc.encode(String(x.length))));
    for (const c of x) acc = sha384(cat(acc, deepHash(c)));
    return acc;
  }
  return sha384(cat(sha384(cat(enc.encode('blob'), enc.encode(String(x.length)))), sha384(x)));
}

// Avro "long" (zigzag varint) and the tags array: [{name, value}] as an Avro array of records of two byte strings.
function avroLong(n) { let z = n >= 0 ? n * 2 : -n * 2 - 1; const out = []; do { let b = z % 128; z = Math.floor(z / 128); if (z) b |= 128; out.push(b); } while (z); return Uint8Array.from(out); }
function readAvroLong(b, i) { let z = 0, m = 1, c; do { c = b[i++]; z += (c & 127) * m; m *= 128; } while (c & 128); return [z % 2 ? -(z + 1) / 2 : z / 2, i]; }
export function encodeTags(tags) {
  if (!tags.length) return new Uint8Array(0);
  const parts = [avroLong(tags.length)];
  for (const { name, value } of tags) { const n = enc.encode(name), v = enc.encode(value); parts.push(avroLong(n.length), n, avroLong(v.length), v); }
  parts.push(Uint8Array.of(0));
  return cat(...parts);
}
export function decodeTags(b) {
  const out = []; let i = 0;
  if (!b.length) return out;
  for (;;) {
    let n; [n, i] = readAvroLong(b, i);
    if (n === 0) break;
    if (n < 0) { n = -n; [, i] = readAvroLong(b, i); }
    for (let k = 0; k < n; k++) { let l; [l, i] = readAvroLong(b, i); const name = new TextDecoder().decode(b.subarray(i, i + l)); i += l; [l, i] = readAvroLong(b, i); const value = new TextDecoder().decode(b.subarray(i, i + l)); i += l; out.push({ name, value }); }
  }
  return out;
}
const le64 = n => { const o = new Uint8Array(8), dv = new DataView(o.buffer); dv.setUint32(0, n % 2 ** 32, true); dv.setUint32(4, Math.floor(n / 2 ** 32), true); return o; };

/** What a data item's signature covers. `owner`: the RSA modulus (512 bytes). */
export const signatureData = (owner, tagBytes, data) => deepHash([enc.encode('dataitem'), enc.encode('1'), enc.encode('1'), owner, new Uint8Array(0), new Uint8Array(0), tagBytes, data]);

/**
 * A signed ANS-104 data item: { bytes, id }. `signer`: { owner: Uint8Array(512), sign: async (message: Uint8Array) => Uint8Array(512) } (RSA-PSS SHA-256;
 * tools/arweave/signer.mjs makes one from a key file in Node).
 */
export async function buildDataItem({ data, tags = [], signer }) {
  if (!(signer && signer.owner && signer.owner.length === 512)) throw new Error('an Arweave signer with a 512-byte owner is needed');
  const tagBytes = encodeTags(tags), sig = await signer.sign(signatureData(signer.owner, tagBytes, data));
  if (!(sig && sig.length === 512)) throw new Error('the signature must be 512 bytes');
  const bytes = cat(Uint8Array.of(1, 0), sig, signer.owner, Uint8Array.of(0), Uint8Array.of(0), le64(tags.length), le64(tagBytes.length), tagBytes, data);
  return { bytes, id: b64u(sha256(sig)) };
}

/** Read a data item back: { type, signature, owner, tags, data, id } (no signature check: see verifyDataItem). */
export function parseDataItem(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = dv.getUint16(0, true); if (type !== 1) throw new Error('only Arweave (RSA) data items are read here');
  let i = 2; const signature = bytes.subarray(i, i + 512); i += 512; const owner = bytes.subarray(i, i + 512); i += 512;
  if (bytes[i++]) i += 32; if (bytes[i++]) i += 32;
  const nTags = dv.getUint32(i, true); i += 8; const nBytes = dv.getUint32(i, true); i += 8;
  const tags = decodeTags(bytes.subarray(i, i + nBytes)); i += nBytes;
  if (tags.length !== nTags) throw new Error('tag count does not match');
  return { type, signature, owner, tags, data: bytes.subarray(i), id: b64u(sha256(signature)) };
}

/** Post a data item to an upload service: { id, free } or throws with the service's answer. */
export async function upload(item, { endpoint = AR_TESTNET_UPLOAD, fetchFn = fetch } = {}) {
  const r = await fetchFn(endpoint, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: item.bytes });
  const text = await r.text();
  if (!r.ok) throw Object.assign(new Error('upload refused (' + r.status + '): ' + text.slice(0, 200)), { status: r.status });
  let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
  if (j && j.id && j.id !== item.id) throw new Error('the service gave another id: ' + j.id);
  return { id: item.id, free: !!(j && String(j.winc) === '0'), answer: j };
}

/** An item's data from a gateway (the raw bytes). */
export async function fetchData({ gateway = AR_MAINNET_GATEWAY, id, fetchFn = fetch, max = AR_MAX_ITEM }) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(id))) throw new Error('not an item id');
  const r = await fetchFn(gateway + '/raw/' + id);
  if (!r.ok) throw new Error('gateway refused: ' + r.status);
  const b = new Uint8Array(await r.arrayBuffer());
  if (b.length > max) throw new Error('item too big');
  return b;
}

