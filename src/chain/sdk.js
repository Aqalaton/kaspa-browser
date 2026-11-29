// Loads the Kaspa WASM SDK once and hands out the same instance to everyone (the login gate needs it to work out an address from a key; the
// runtime needs it to talk to the chain). Paths are relative to the page, so the browser runs from any address: GitHub Pages, or an Arweave
// path manifest (tools/publish-site.mjs).
// On Arweave the 11 MB binary is stored in pieces (an item may be at most 5 MiB on the free testnet): kaspa/wasm.json lists them and the whole
// file's SHA-256; the pieces are joined and checked before the SDK starts. Without wasm.json the single file is loaded, as on GitHub Pages.
let loading = null;
const here = p => new URL(p, document.baseURI);

async function wasmBytes() {
  let list = null;
  try { const r = await fetch(here('kaspa/wasm.json')); if (r.ok) list = await r.json(); } catch { /* no list: the single file */ }
  if (!list || !Array.isArray(list.parts) || !/^[0-9a-f]{64}$/.test(String(list.sha256))) return null;
  const parts = await Promise.all(list.parts.map(async p => { const r = await fetch(here('kaspa/' + p)); if (!r.ok) throw new Error('a piece of the Kaspa SDK is missing (' + p + ')'); return new Uint8Array(await r.arrayBuffer()); }));
  const all = new Uint8Array(parts.reduce((n, b) => n + b.length, 0)); let i = 0; for (const b of parts) { all.set(b, i); i += b.length; }
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (h !== list.sha256) throw new Error('the Kaspa SDK pieces do not match their hash');
  return all;
}

export function loadKaspa() {
  if (!loading) {
    loading = (async () => {
      // Load the SDK from a blob so the dev server's import rewriting never touches it (a plain ES module next to the page).
      const src = await (await fetch(here('kaspa/kaspa.js'))).text();
      const blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      const kaspa = await import(/* @vite-ignore */ blobUrl);
      const bytes = await wasmBytes();
      await kaspa.default({ module_or_path: bytes || here('kaspa/kaspa_bg.wasm') });
      if (kaspa.initConsolePanicHook) kaspa.initConsolePanicHook();
      return kaspa;
    })();
    loading.catch(() => { loading = null; });   // a failed load can be tried again
  }
  return loading;
}
