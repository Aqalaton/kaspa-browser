// The browser is one page (index.html). base './': it may be served from any path (GitHub Pages serves it under /kaspa-browser/).
// The crypto libraries go in a chunk of their own, and the chain checks (src/chain/) in another, so no file of the page is over 105 KiB (Arweave's
// free upload tier, tools/publish-site.mjs).
export default {
  base: './',
  // (twentieth review: the page outgrew one chunk) the lane replay and host in a chunk of their own too
  build: { target: 'es2020', rollupOptions: { output: { manualChunks: id => (id.includes('node_modules/@noble/') ? 'crypto' : id.includes('/src/chain/') ? 'chain'
    : /\/src\/(lane\/|browser\/host\.js)/.test(id) ? 'lane'
    // (2 Dec 2026: the steps panel and the waiting dialog) the wallet panel and its word list, and ux.js, in chunks of their own
    : /\/src\/browser\/(login|seed|bip39-english|engine)\.js/.test(id) ? 'wallet' : /\/src\/browser\/ux\.js/.test(id) ? 'ux' : undefined) } } },
};
