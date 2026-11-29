// Loads the Kaspa WASM SDK once and hands out the same instance to everyone (the landing page needs it to
// work out an address from a key; the game needs it to talk to the chain).
let loading = null;

export function loadKaspa() {
  if (!loading) {
    loading = (async () => {
      // Load the SDK from a blob so the dev server's import rewriting never touches it (it is a plain ES module
      // that sits in public/; the .wasm is fetched separately below).
      const src = await (await fetch(new URL('kaspa/kaspa.js', document.baseURI))).text();
      const blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      const kaspa = await import(/* @vite-ignore */ blobUrl);
      await kaspa.default(new URL('kaspa/kaspa_bg.wasm', document.baseURI));
      if (kaspa.initConsolePanicHook) kaspa.initConsolePanicHook();
      return kaspa;
    })();
    loading.catch(() => { loading = null; });   // a failed load can be tried again
  }
  return loading;
}
