// The memo of checked signatures (src/chain/sigcheck.js A MEMO OF CHECKED SIGNATURES), kept between visits in this page's IndexedDB. Only this
// page's origin can read or write it: an app's box has an opaque origin of its own, and a site that could write here could change the page itself
// (A1). It holds 64-character keys, never transactions, addresses or anything about the person beyond which public signatures this page checked.
// At most MEMO_MAX keys (about 70 bytes each); past that, new results are not remembered (loads are only as slow as before).
export const MEMO_MAX = 500000;
const DB = 'kb-sigmemo', STORE = 'ok';

/** Opens the memo: { has, add, size, flush }. Without IndexedDB (a private window, storage off), a memo for this page load only. */
export async function openSigMemo({ idb = globalThis.indexedDB, max = MEMO_MAX, flushMs = 5000 } = {}) {
  const set = new Set(), pending = [];
  let db = null;
  const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  if (idb) {
    try {
      const open = idb.open(DB, 1);
      open.onupgradeneeded = () => { if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE); };
      db = await req(open);
      const keys = await req(db.transaction(STORE, 'readonly').objectStore(STORE).getAllKeys());
      for (const k of keys) if (typeof k === 'string' && /^[0-9a-f]{64}$/.test(k)) set.add(k);
    } catch { db = null; }                                            // no storage: this load only
  }
  const flush = () => {
    if (!db || !pending.length) return;
    const batch = pending.splice(0);
    try { const st = db.transaction(STORE, 'readwrite').objectStore(STORE); for (const k of batch) st.put(1, k); } catch { /* full or gone: not remembered */ }
  };
  const timer = db && typeof setInterval === 'function' ? setInterval(flush, flushMs) : null;
  if (db && typeof addEventListener === 'function') addEventListener('pagehide', flush);
  return {
    has: k => set.has(k),
    add: k => { if (set.has(k) || set.size >= max) return; set.add(k); pending.push(k); },
    get size() { return set.size; },
    get stored() { return !!db; },
    flush,
    stop() { if (timer) clearInterval(timer); flush(); },
  };
}
