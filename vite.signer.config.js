// The signer window (signer/; docs/signer.md), built on its own: `npm run build-signer` -> dist-signer/, to be served from a site of its own (another
// registrable domain than the browser's). It ships the same Kaspa SDK files as the browser (public/kaspa, copied), and the list of browser origins
// it works for (signer/allow.json, or KB_SIGNER_ALLOW=origin,origin for a test build).
import fs from 'node:fs';
import path from 'node:path';

const allow = process.env.KB_SIGNER_ALLOW ? process.env.KB_SIGNER_ALLOW.split(',').map(s => s.trim()).filter(Boolean)
  : JSON.parse(fs.readFileSync(path.resolve('signer/allow.json'), 'utf8')).origins;
for (const o of allow) if (new URL(o).origin !== o) throw new Error('signer/allow.json: not an origin: ' + o);
const SDK = path.resolve('public/kaspa');
let outDir = path.resolve('dist-signer');
const copySdk = {
  name: 'kb-signer-sdk',
  configureServer(server) {                     // dev: /kaspa/* from public/kaspa
    server.middlewares.use((req, res, next) => {
      const m = /^\/kaspa\/([\w.-]+)$/.exec((req.url || '').split('?')[0]);
      if (!m || !fs.existsSync(path.join(SDK, m[1]))) return next();
      res.setHeader('Content-Type', m[1].endsWith('.wasm') ? 'application/wasm' : m[1].endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
      fs.createReadStream(path.join(SDK, m[1])).pipe(res);
    });
  },
  configResolved(c) { outDir = c.build.outDir; },
  closeBundle() { fs.cpSync(SDK, path.join(outDir, 'kaspa'), { recursive: true }); },
};
export default {
  root: 'signer',
  base: './',
  publicDir: false,
  define: { __KB_SIGNER_ALLOW__: JSON.stringify(allow) },
  plugins: [copySdk],
  build: { outDir: '../dist-signer', emptyOutDir: true, target: 'es2020' },
};
