// Records every request that reaches it (the leak tests' "outside world"). GET /hits -> what arrived, as JSON. Port 5199, localhost only.
// Port 5198 is a bare TCP port that only counts connections (GET /conns on 5199): a preconnect hint opens a connection and sends no request.
// UDP port 5198 counts datagrams (GET /udp on 5199): WebTransport speaks QUIC, over UDP, so a WebTransport probe's first packet lands there.
// A WebSocket's handshake is logged as a hit (its path and ?t=). DNS lookups (dns-prefetch) reach none of these: nothing here can observe them.
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
const hits = [];
let conns = 0, udp = 0;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('access-control-allow-origin', '*');
  if (u.pathname === '/hits') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(hits)); return; }
  if (u.pathname === '/conns') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ count: conns })); return; }
  if (u.pathname === '/udp') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ count: udp })); return; }
  if (u.pathname === '/reset') { hits.length = 0; conns = 0; udp = 0; res.end('ok'); return; }
  hits.push({ path: u.pathname, t: u.searchParams.get('t'), at: Date.now() });
  res.setHeader('content-type', u.pathname.endsWith('.png') ? 'image/png' : 'text/html');
  res.end(u.pathname.endsWith('.png') ? Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex') : '<p>leaked</p>');
});
// a WebSocket's opening handshake is an HTTP GET with an Upgrade header, which Node hands to 'upgrade', not to the request handler: logged as a hit too
server.on('upgrade', (req, socket) => { const u = new URL(req.url, 'http://x'); hits.push({ path: u.pathname, t: u.searchParams.get('t'), at: Date.now() }); socket.destroy(); });
server.listen(5199, '127.0.0.1', () => {
  const d = dgram.createSocket('udp4'); d.on('message', () => { udp++; }); d.on('error', () => {});
  d.bind(5198, '127.0.0.1', () => net.createServer(s => { conns++; s.on('error', () => {}); s.end(); }).listen(5198, '127.0.0.1', () => console.log('leak logger on http://127.0.0.1:5199 (bare port 5198, TCP and UDP)')));
});
