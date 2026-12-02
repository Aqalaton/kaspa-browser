// Loads the Kaspa WASM SDK once and hands out the same instance to everyone (the login gate needs it to work out an address from a key; the
// runtime needs it to talk to the chain). Paths are relative to the page, so the browser runs from any address: GitHub Pages, or an Arweave
// path manifest (tools/publish-site.mjs).
// On Arweave the SDK is stored in pieces: Arweave's free upload tier takes items of at most 105 KiB, the testnet 5 MiB. A piece list next to the
// file (kaspa/wasm.json, kaspa/js.json: { parts, sha256, gzip? }) names them; the pieces are joined, gunzipped if `gzip`, and the result's
// SHA-256 checked before it is used. Without a list the single file is loaded, as on GitHub Pages.
let loading = null;
const here = p => new URL(p, document.baseURI);

/** The bytes of `name` from its pieces (kaspa/<list>), checked; null if there is no piece list. */
async function fromPieces(list) {
  let l = null;
  try { const r = await fetch(here('kaspa/' + list)); if (r.ok) l = await r.json(); } catch { /* no list: the single file */ }
  if (!l || !Array.isArray(l.parts) || !/^[0-9a-f]{64}$/.test(String(l.sha256))) return null;
  const parts = await Promise.all(l.parts.map(async p => { const r = await fetch(here('kaspa/' + p)); if (!r.ok) throw new Error('a piece of the Kaspa SDK is missing (' + p + ')'); return new Uint8Array(await r.arrayBuffer()); }));
  let all = new Uint8Array(parts.reduce((n, b) => n + b.length, 0)); let i = 0; for (const b of parts) { all.set(b, i); i += b.length; }
  if (l.gzip) all = new Uint8Array(await new Response(new Blob([all]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (h !== l.sha256) throw new Error('the Kaspa SDK pieces do not match their hash (' + list + ')');
  return all;
}

export function loadKaspa() {
  if (!loading) {
    loading = (async () => {
      // the module (11 MB) is fetched while the script is (2 Dec 2026: it waited for the script and its import); checked the same way
      const wasmP = fromPieces('wasm.json').then(b => b || fetch(here('kaspa/kaspa_bg.wasm')));
      wasmP.catch(() => {});                                           // (awaited below; a failure there is the load's)
      // the SDK's module from a blob, so the dev server's import rewriting never touches it (a plain ES module next to the page)
      const js = await fromPieces('js.json');
      const src = js ? new TextDecoder().decode(js) : await (await fetch(here('kaspa/kaspa.js'))).text();
      const blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      const kaspa = await import(/* @vite-ignore */ blobUrl);
      await kaspa.default({ module_or_path: await wasmP });
      if (kaspa.initConsolePanicHook) kaspa.initConsolePanicHook();
      return kaspa;
    })();
    loading.catch(() => { loading = null; });   // a failed load can be tried again
  }
  return loading;
}
