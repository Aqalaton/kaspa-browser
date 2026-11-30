// `.k` names from dotK (testnet-10), a second namespace beside the `.kaspa` list, and always labelled as such. dotK keeps names on Kaspa
// itself: each name is a covenant "deed" UTXO (uniqueness is enforced by consensus), and its records are a "card": a P2SH output at output 1 of
// the transaction that made the deed's current UTXO, committing to the hash of a CBOR record map (github.com/supertypo/dotk-sdk, cards.ts).
// This browser reads one record we define, "kb.app": a JSON app record of the same shape as public/names.json's, and opens it the same way
// (the code is checked against its SHA-256 as always).
//
// Trust. dotK's API (api-tn10.dotk.name) is only asked where to look. Everything it says is re-derived here from the name: the deed's address
// from the deed covenant's own bytes and the owner, the card's address from the record blob's hash and its spender. Then the browser's own node
// must hold the deed under dotK's registry covenant id, and the card as output 1 of the deed's transaction (the SDK's reader rules). An API
// that lies about the owner or the records points at addresses that hold nothing. If the node cannot be asked (no UTXO index, no covenant ids),
// the name still opens, labelled "unverified (dotK API)", and only after the API's answer agrees with itself (the blob hashes to the card).
// A node that refutes the API is believed: the name is not opened (no falling back to the API's word). Nothing here registers or spends.
import { blake3 } from '@noble/hashes/blake3';
import { blake2b } from '@noble/hashes/blake2b';
import { safeParse } from '../chain/sender.js';
import { DEED_NETWORK, DEED_REGISTRY, DEED_TEMPLATE_HASH, DEED_STATE, DEED_BYTECODE } from './dotk-deed.js';

export const K_END = '.k';
export const DOTK_API = 'https://api-tn10.dotk.name/v1';
export const DOTK_NETWORK = DEED_NETWORK, DOTK_REGISTRY = DEED_REGISTRY;
export const K_APP_KEY = 'kb.app';                    // the record key this browser reads on a name's card
export const CARD_BLOB_MAX = 16 * 1024, RECORD_DEPTH_MAX = 8;
const PREFIX = 'kaspatest';
const OWNER_KEYS = new Set([0x00, 0x85, 0x86]);       // schnorr, ECDSA odd, ECDSA even: owners a card can belong to
const OWNER_SCRIPT = 0x03, OWNER_COVENANT = 0x04;

const utf8 = s => new TextEncoder().encode(s);
const toHex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const fromHex = h => { if (typeof h !== 'string' || h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('not hex'); return Uint8Array.from(h.match(/../g) || [], x => parseInt(x, 16)); };
const concat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const is32 = h => typeof h === 'string' && /^[0-9a-f]{64}$/i.test(h);

// ---- names: 1 to 32 of a-z, 0-9 and hyphen, no hyphen at either end (the deed covenant's rule). Subnames (`bob.alice.k`) are not opened.
/** "canvas.k" -> "canvas"; anything else (a `.kaspa` name, a subname, a web address) -> null. */
export function parseKAddress(s) {
  const m = String(s || '').trim().toLowerCase().replace(/\/+$/, '').match(/^([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?)\.k$/);
  return m ? m[1] : null;
}
/** A name's key: blake3 of its bare bytes. The registry is ordered by these. */
export const keyOf = name => blake3(utf8(name));

// ---- Kaspa addresses (bech32 with a 40-bit checksum, the prefix folded in), as the SDK's bech32.ts writes them
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l', GEN = [0x98f2bc8e61n, 0x79b76d99e2n, 0xf33e5fb3c4n, 0xae2eabe2a8n, 0x1e4f43e470n];
function polymod(values) {
  let c = 1n;
  for (const d of values) { const top = c >> 35n; c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d); GEN.forEach((g, i) => { if ((top >> BigInt(i)) & 1n) c ^= g; }); }
  return c ^ 1n;
}
function fiveBit(bytes) {
  const out = []; let buf = 0, bits = 0;
  for (const b of bytes) { buf = (buf << 8) | b; for (bits += 8; bits >= 5; bits -= 5) out.push((buf >> (bits - 5)) & 31); buf &= (1 << bits) - 1; }
  if (bits > 0) out.push((buf << (5 - bits)) & 31);
  return out;
}
export function encodeAddress(prefix, version, payload) {
  const data = fiveBit([version, ...payload]), pre = [...prefix].map(c => c.charCodeAt(0) & 31);
  const sum = polymod([...pre, 0, ...data, 0, 0, 0, 0, 0, 0, 0, 0]);
  const check = Array.from({ length: 8 }, (_, i) => Number((sum >> BigInt(35 - 5 * i)) & 31n));
  return prefix + ':' + [...data, ...check].map(v => CHARSET[v]).join('');
}
/** A P2SH address: blake2b-256 of the redeem script (version 8). */
const scriptAddress = redeem => encodeAddress(PREFIX, 8, blake2b(redeem, { dkLen: 32 }));

// ---- the deed: the covenant's bytes with the deed's state written over its state span
const le64 = n => { const o = new Uint8Array(8); new DataView(o.buffer).setBigUint64(0, BigInt(n), true); return o; };
let deedBytes = null;
/** The deed covenant's bytes, refused unless they hash to the pinned template hash (as the covenants pin each other). */
function deedTemplate() {
  if (deedBytes) return deedBytes;
  const b = fromHex(DEED_BYTECODE), pre = b.subarray(0, DEED_STATE.offset), suf = b.subarray(DEED_STATE.offset + DEED_STATE.len);
  if (toHex(blake3(concat(le64(pre.length), pre, le64(suf.length), suf))) !== DEED_TEMPLATE_HASH) throw new Error("the dotK deed template does not match its pinned hash");
  return (deedBytes = b);
}
/** An ACTIVE deed's state: status 2, key, owner scheme, owner, the name zero-padded to 32 bytes (one push per field). */
function deedState(name, ownerType, owner) {
  const padded = new Uint8Array(32); padded.set(utf8(name));
  return concat([0x01, 0x02], [0x20], keyOf(name), [0x01, ownerType], [0x20], owner, [0x20], padded);
}
/** Where the deed of `name` sits when `owner` (32 bytes) under `ownerType` holds it. */
export function deedAddress(name, ownerType, owner) {
  const script = deedTemplate().slice(); script.set(deedState(name, ownerType, owner), DEED_STATE.offset);
  return scriptAddress(script);
}

// ---- the card: `<key> <records> OP_DROP OP_DROP "dotk" OP_EQUALVERIFY <spender> OP_CHECKSIG(ECDSA)`
const push = d => concat([d.length], d);              // every push here is under 76 bytes
/** The card's redeem script for a name key, a records hash, and the key that may sweep it. */
export function cardRedeem(key, records, spenderType, spender) {
  const who = spenderType === 0x00 ? concat(push(spender), [0xac]) : concat(push(concat([0x02 | (spenderType & 1)], spender)), [0xab]);
  return concat(push(key), push(records), [0x75, 0x75], push(utf8('dotk')), [0x88], who);
}
export const cardAddress = (key, records, spenderType, spender) => scriptAddress(cardRedeem(key, records, spenderType, spender));

// ---- the record blob: a CBOR map of text keys. A value is text, a flag, or any other definite item, kept as its bytes (the SDK's decodeRecords)
function cborReader(b) {
  let at = 0;
  const fail = why => { throw new Error('the record blob ' + why); };
  const byte = () => (at < b.length ? b[at++] : fail('is truncated'));
  const take = n => (at + n <= b.length ? b.subarray(at, (at += n)) : fail('is truncated'));
  const num = s => s.reduce((n, x) => n * 256 + x, 0);
  const unsupported = h => fail('uses an unsupported CBOR head 0x' + h.toString(16).padStart(2, '0'));
  /** A head whose argument is a length (at most 4 bytes): [major, n]. */
  const head = () => { const h = byte(), info = h & 31; return [h >> 5, info < 24 ? info : info < 27 ? num(take(1 << (info - 24))) : unsupported(h)]; };
  const text = () => {
    const [major, n] = head(); if (major !== 3) fail('has a key or value that is not text');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(take(n)); } catch (e) { if (/truncated/.test(e.message)) throw e; return fail('has text that is not UTF-8'); }
  };
  /** Skip one item of any kind; `depth`: the containers around it. */
  function skip(depth) {
    const h = byte(), major = h >> 5, info = h & 31;
    const arg = () => (info < 24 ? info : info < 27 ? num(take(1 << (info - 24))) : info === 27 && (major <= 1 || major === 6) ? (take(8), 0) : unsupported(h));
    const deeper = () => (depth >= RECORD_DEPTH_MAX ? fail('nests too deep (more than ' + RECORD_DEPTH_MAX + ' containers)') : depth + 1);
    if (major <= 1) arg();
    else if (major <= 3) take(arg());
    else if (major === 4) { const n = arg(), d = deeper(); for (let i = 0; i < n; i++) skip(d); }
    else if (major === 5) { const n = arg(), d = deeper(); for (let i = 0; i < 2 * n; i++) skip(d); }
    else if (major === 6) { arg(); skip(deeper()); }
    else if (info === 24) { if (byte() < 0x20) unsupported(h); }   // a one-byte simple value under 32 is ill-formed
    else if (info >= 25 && info <= 27) take(1 << (info - 24));
    else if (info > 27) unsupported(h);
  }
  return { head, text, skip, get at() { return at; }, set at(v) { at = v; } };
}
/** The records of a blob, as { key: text | true/false | { opaque: hex } }; throws on a blob that is not a record map. */
export function decodeRecords(blob) {
  if (blob.length > CARD_BLOB_MAX) throw new Error('the record blob is over ' + CARD_BLOB_MAX + ' bytes');
  const c = cborReader(blob), [major, n] = c.head(), records = {};
  if (major !== 5) throw new Error('the record blob is not a CBOR map');
  for (let i = 0; i < n; i++) {
    const key = c.text(), next = blob[c.at];
    let value;
    if (next === 0xf4 || next === 0xf5) { c.at += 1; value = next === 0xf5; }
    else if (next !== undefined && next >> 5 === 3) value = c.text();
    else { const from = c.at; c.skip(0); value = { opaque: toHex(blob.subarray(from, c.at)) }; }
    if (Object.prototype.hasOwnProperty.call(records, key)) throw new Error('the record blob has the key ' + JSON.stringify(key) + ' twice');
    Object.defineProperty(records, key, { value, enumerable: true, writable: true, configurable: true });   // `__proto__` stays a plain key
  }
  if (c.at !== blob.length) throw new Error('the record blob has ' + (blob.length - c.at) + ' trailing bytes');
  return records;
}

// ---- the app record ("kb.app"): the same fields as a names.json record, checked field by field; anything else is dropped
const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i, HTTPS_URL = /^https:\/\/[^\s"'<>]{1,200}$/i;
const list = (v, max, ok, what) => { if (v === undefined) return undefined; if (!Array.isArray(v) || v.length > max || !v.every(ok)) throw new Error('its ' + what + ' are not valid'); return v.slice(); };
function laneOf(j) {
  const l = j.lane;
  if (l === undefined) return {};
  if (!l || typeof l !== 'object' || !/^[0-9a-f]{40}$/i.test(String(l.subnetworkId))) throw new Error('its lane has no subnetwork id');
  const startHash = l.startHash !== undefined ? l.startHash : j.startHash, startDaa = String(l.startDaa !== undefined ? l.startDaa : j.startDaa);
  if (!is32(startHash) || !/^\d{1,20}$/.test(startDaa)) throw new Error('its lane has no start block (startHash, startDaa)');
  if (!(l.start === null || l.start === undefined || is32(l.start))) throw new Error('its lane start is not a block hash');
  const feeds = list(l.feeds, 4, u => typeof u === 'string' && HTTPS_URL.test(u), 'lane feeds') || [];
  return { startHash: startHash.toLowerCase(), startDaa, lane: { subnetworkId: l.subnetworkId.toLowerCase(), start: l.start || null, feeds } };
}
/** The app record a name's records hold under "kb.app", checked; throws saying what is wrong. */
export function appRecordOf(records) {
  if (!Object.prototype.hasOwnProperty.call(records, K_APP_KEY)) throw new Error('its dotK card has no "' + K_APP_KEY + '" record, so it names no app');
  const v = records[K_APP_KEY];
  if (typeof v !== 'string') throw new Error('its "' + K_APP_KEY + '" record is not text');
  let j; try { j = safeParse(v); } catch (e) { throw new Error('its "' + K_APP_KEY + '" record is not an app record (' + e.message + ')'); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('its "' + K_APP_KEY + '" record is not an app record');
  if (j.network !== DOTK_NETWORK) throw new Error('its app is for ' + String(j.network).slice(0, 20) + ': this browser opens ' + DOTK_NETWORK + ' apps only');
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(j.arweave)) || !/^[0-9a-f]{64}$/.test(String(j.sha256))) throw new Error('its app record names no Arweave item and SHA-256');
  const text = (k, max) => (j[k] === undefined ? undefined : typeof j[k] === 'string' && j[k].length <= max ? j[k] : (() => { throw new Error('its ' + k + ' is not short text'); })());
  const rec = { title: text('title', 64), about: text('about', 200), arweave: j.arweave, sha256: j.sha256, network: j.network, created: text('created', 40),
    gateways: list(j.gateways, 4, u => typeof u === 'string' && HTTPS_ORIGIN.test(u), 'gateways'), caps: list(j.caps, 8, c => typeof c === 'string' && /^[a-z]{1,16}$/.test(c), 'abilities'), ...laneOf(j) };
  for (const k of Object.keys(rec)) if (rec[k] === undefined) delete rec[k];
  return rec;
}

// ---- asking dotK's API, and checking its answer against itself
async function askApi(name, { fetchFn, api, timeoutMs }) {
  const stop = typeof AbortController !== 'undefined' ? new AbortController() : null, timer = stop && setTimeout(() => stop.abort(), timeoutMs);
  try {
    const r = await fetchFn(api + '/names/' + encodeURIComponent(name), { cache: 'no-store', ...(stop ? { signal: stop.signal } : {}) });
    const t = await r.text();
    if (t.length > 4 * CARD_BLOB_MAX + 8192) throw new Error("dotK's answer is too long");
    const j = JSON.parse(t);
    if (r.status === 404 || (j && j.code === 'not_found')) throw Object.assign(new Error(name + K_END + ' is not registered in dotK'), { notFound: true });
    if (!r.ok) throw new Error("dotK's API answered " + r.status + (j && j.code ? ' (' + String(j.code).slice(0, 30) + ')' : ''));
    return j;
  } catch (e) { if (e && e.name === 'AbortError') throw new Error("dotK's API did not answer in " + timeoutMs / 1000 + ' s'); throw e; }
  finally { if (timer) clearTimeout(timer); }
}
/**
 * The deed and card the API names for `name`, re-derived here: the deed's address from the name and owner, the card's from the blob's hash and
 * its spender. Throws if the API's answer is for another registry or name, names an escrowed name, or disagrees with what it derives.
 */
export function checkApiAnswer(name, row) {
  if (!row || String(row.registryCovenantId).toLowerCase() !== DOTK_REGISTRY) throw new Error("dotK's API serves another registry than testnet-10's");
  if (row.name !== name) throw new Error("dotK's API answered about another name");
  if (row.ownerType === OWNER_COVENANT) throw new Error(name + K_END + ' is held by a covenant (in escrow or for sale): it carries no records');
  if (!(OWNER_KEYS.has(row.ownerType) || row.ownerType === OWNER_SCRIPT) || !is32(row.owner)) throw new Error("dotK's API names an owner this browser cannot read");
  const deed = deedAddress(name, row.ownerType, fromHex(row.owner));
  if (row.deedAddress !== deed) throw new Error("dotK's API names a deed address that " + name + K_END + " and its owner do not derive");
  const c = row.card;
  if (!c) throw new Error(name + K_END + ' has no dotK card, so no records and no app');
  if (String(c.key).toLowerCase() !== toHex(keyOf(name))) throw new Error("dotK's API listed a card for another name");
  if (!OWNER_KEYS.has(c.spenderType) || !is32(c.spender) || !is32(c.outpointTxid)) throw new Error("dotK's API listed a card this browser cannot read");
  if (typeof c.blob !== 'string' || c.blob.length > 2 * CARD_BLOB_MAX) throw new Error("the card's record blob is over " + CARD_BLOB_MAX + ' bytes');
  const blob = fromHex(c.blob), recordsHash = blake3(blob);
  if (c.recordsHash !== undefined && String(c.recordsHash).toLowerCase() !== toHex(recordsHash)) throw new Error("the card's record blob does not hash to what the card commits to");
  const card = cardAddress(keyOf(name), recordsHash, c.spenderType, fromHex(c.spender));
  if (c.cardAddress !== undefined && c.cardAddress !== card) throw new Error("dotK's API names a card address that its own record blob does not derive");
  return { deed, card, blob, owner: row.address || null };
}

// ---- the node's word
/** The browser's node (the Kaspa SDK's RpcClient) as the one call this file asks of it. */
export const nodeOfRpc = rpc => ({
  async getUtxosByAddresses(addresses) {
    const { entries } = await rpc.getUtxosByAddresses({ addresses });
    return entries.map(e => ({ address: String(e.address), transactionId: String(e.outpoint.transactionId).toLowerCase(), index: Number(e.outpoint.index),
      covenantId: e.entry && e.entry.covenantId != null ? String(e.entry.covenantId).toLowerCase() : null }));
  },
});
const within = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(what + ' did not answer in ' + ms / 1000 + ' s')), ms))]);
/**
 * Prove a checked answer on the node: the deed must be held under dotK's registry covenant id, and the card must be output 1 of the deed's own
 * transaction (the reader rules: a card from an older transfer, or one minted elsewhere, does not count). { how: 'node' } when proven;
 * { how: 'api', why } when the node cannot say; throws when the node refutes it.
 */
export async function proveOnNode(name, found, node, timeoutMs = 10000) {
  if (!node) return { how: 'api', why: 'no node to ask' };
  let utxos;
  try { utxos = await within(node.getUtxosByAddresses([found.deed, found.card]), timeoutMs, 'the node'); }
  catch (e) { return { how: 'api', why: 'the node could not be asked (' + String((e && e.message) || e).slice(0, 80) + ')' }; }
  const atDeed = utxos.filter(u => u.address === found.deed);
  if (atDeed.length && atDeed.every(u => !u.covenantId)) return { how: 'api', why: 'the node reports no covenant ids' };
  const deed = atDeed.find(u => u.covenantId === DOTK_REGISTRY);
  if (!deed) throw new Error("the node does not hold " + name + K_END + "'s deed: dotK's answer is refuted (or its API is ahead of this node)");
  const card = utxos.find(u => u.address === found.card && u.transactionId === deed.transactionId && u.index === 1);
  if (!card) throw new Error("the node does not hold " + name + K_END + "'s card as output 1 of its deed's transaction: its records are refuted");
  return { how: 'node' };
}

/**
 * Look up `name` (bare) in dotK: { records, proof: { how: 'node' } or { how: 'api', why }, owner, deed }. `node`: nodeOfRpc(rpc), or null.
 * Throws when the name is free, the API's answer does not check out, or the node refutes it.
 */
export async function lookupK(name, { fetchFn = (...a) => fetch(...a), node = null, api = DOTK_API, timeoutMs = 10000 } = {}) {
  const found = checkApiAnswer(name, await askApi(name, { fetchFn, api, timeoutMs }));
  const records = decodeRecords(found.blob);
  const proof = await proveOnNode(name, found, node, timeoutMs);
  return { records, proof, owner: found.owner, deed: found.deed };
}
/** The app `name.k` names: its "kb.app" record, checked, with where it came from ({ from: 'dotk', proof, owner }). */
export async function resolveK(name, opts = {}) {
  const got = await lookupK(name, opts);
  return { ...appRecordOf(got.records), from: 'dotk', proof: got.proof, owner: got.owner };
}
