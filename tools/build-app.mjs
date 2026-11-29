// Build a Kaspa-browser app into ONE self-contained HTML file (README.md): the app's script bundled with esbuild and put inline,
// so the file needs nothing from the network. Prints its size and SHA-256 (what the name registry records, and what the browser checks).
//   node tools/build-app.mjs canvas         -> dist-apps/canvas.html
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const name = process.argv[2] || 'canvas';
const dir = path.join(ROOT, 'src/apps', name);
const out = await esbuild.build({ entryPoints: [path.join(dir, 'app.js')], bundle: true, format: 'iife', minify: true, write: false, target: 'es2020', legalComments: 'none' });
const js = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const tpl = fs.readFileSync(path.join(dir, 'app.html'), 'utf8');
if (!tpl.includes('<script>/*APP*/</script>')) throw new Error('app.html needs <script>/*APP*/</script>');
const html = tpl.replace('<script>/*APP*/</script>', () => '<script>' + js + '</script>');
fs.mkdirSync(path.join(ROOT, 'dist-apps'), { recursive: true });
const file = path.join(ROOT, 'dist-apps', name + '.html');
fs.writeFileSync(file, html);
const bytes = fs.readFileSync(file);
console.log(JSON.stringify({ file: path.relative(ROOT, file), bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }));
