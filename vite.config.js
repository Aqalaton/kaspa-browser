// The browser is one page (index.html). base './': it may be served from any path (GitHub Pages serves it under /kaspa-browser/).
// The crypto libraries go in a chunk of their own, and the chain checks (src/chain/) in another, so no file of the page is over 105 KiB (Arweave's
// free upload tier, tools/publish-site.mjs).
export default {
  base: './',
  build: { target: 'es2020', rollupOptions: { output: { manualChunks: id => (id.includes('node_modules/@noble/') ? 'crypto' : id.includes('/src/chain/') ? 'chain' : undefined) } } },
};
