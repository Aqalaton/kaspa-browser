// An Arweave signer for Node (src/chain/arweave.js buildDataItem): an RSA-4096 key as a JWK file (the format Arweave wallets export).
//   loadSigner(path) -> { owner, sign, address } ; makeKeyFile(path) writes a new key (only when asked: a key is an identity on Arweave).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2';
import { b64u, unb64u } from '../src/arweave.js';

export function signerOf(jwk) {
  const key = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  const owner = unb64u(jwk.n);
  if (owner.length !== 512) throw new Error('an Arweave key is RSA-4096');
  return {
    owner,
    address: b64u(sha256(owner)),                   // an Arweave address is SHA-256 of the owner
    // RSA-PSS with SHA-256 and a 32-byte salt, as Arweave's own libraries sign
    sign: async message => new Uint8Array(crypto.sign('sha256', message, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 })),
  };
}
export const loadSigner = path => signerOf(JSON.parse(fs.readFileSync(path, 'utf8')));
export function makeKeyFile(path) {
  if (fs.existsSync(path)) throw new Error(path + ' exists: not overwriting a key');
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 4096, publicExponent: 65537 });
  const jwk = privateKey.export({ format: 'jwk' });
  fs.writeFileSync(path, JSON.stringify(jwk), { mode: 0o600 });
  return signerOf(jwk);
}
/** Check a data item's signature (src/chain/arweave.js parseDataItem + signatureData). */
export function verifyItem({ owner, signature, message }) {
  const key = crypto.createPublicKey({ key: { kty: 'RSA', n: b64u(owner), e: 'AQAB' }, format: 'jwk' });
  return crypto.verify('sha256', message, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_AUTO }, signature);
}
