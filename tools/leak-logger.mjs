// Records every request that reaches it (the leak tests' "outside world"). GET /hits -> what arrived, as JSON. Port 5199, localhost only.
import http from 'node:http';
const hits = [];
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('access-control-allow-origin', '*');
  if (u.pathname === '/hits') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(hits)); return; }
  if (u.pathname === '/reset') { hits.length = 0; res.end('ok'); return; }
  hits.push({ path: u.pathname, t: u.searchParams.get('t'), at: Date.now() });
  res.setHeader('content-type', u.pathname.endsWith('.png') ? 'image/png' : 'text/html');
  res.end(u.pathname.endsWith('.png') ? Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex') : '<p>leaked</p>');
}).listen(5199, '127.0.0.1', () => console.log('leak logger on http://127.0.0.1:5199'));
