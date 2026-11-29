// Kasia in the Kaspa browser (README.md, Kasia): encrypted messages, compatible with the Kasia app (github.com/K-Kluster/Kasia). The app never sees
// a key and has no network: the browser opens the person's messages with their key and streams them here; to send, the app asks, and the browser
// shows the person what goes to whom before sealing and sending it. Conversations follow Kasia's rules: one per peer address; each side writes
// under its own alias; a handshake from someone new is a request to accept; messages count once the conversation is active and the alias matches.
import { connectBrowser } from '../../browser/client.js';

const $ = id => document.getElementById(id);
const newAlias = () => [...crypto.getRandomValues(new Uint8Array(6))].map(b => b.toString(16).padStart(2, '0')).join('');
const short = a => a ? a.slice(0, 16) + '...' + a.slice(-6) : '';
const ALIAS = /^[0-9a-f]{12}$/i;

let me = null, open = null, loaded = false;
let state = { convs: {}, seen: [] };        // convs: peer address -> { myAlias, theirAlias, status: pending|incoming|active, initiatedByMe, msgs: [] }
const seen = new Set();
const save = () => { state.seen = [...seen].slice(-3000); kb.store.save(state); };
const toast = (t, ms = 6000) => { $('toast').textContent = t; clearTimeout(toast.t); toast.t = setTimeout(() => { $('toast').textContent = ''; }, ms); };
const conv = peer => state.convs[peer];

function onMessage(r) {
  if (seen.has(r.txId)) return;
  seen.add(r.txId);
  if (r.sent) {                                                                        // something I sent, seen on the chain
    const c = conv(r.to); if (c) { const m = c.msgs.find(x => x.id === r.txId); if (m) m.state = 'on chain'; }
  } else if (r.kind === 'handshake') {
    let hs = null; try { hs = JSON.parse(r.text); } catch { /* not JSON */ }
    if (!hs || hs.type !== 'handshake' || !ALIAS.test(String(hs.alias)) || (hs.version !== undefined && hs.version > 1)) return;
    let c = conv(r.from);
    if (!c) {
      c = state.convs[r.from] = { myAlias: newAlias(), theirAlias: hs.alias.toLowerCase(), status: hs.isResponse && ALIAS.test(String(hs.theirAlias)) ? 'active' : 'incoming', initiatedByMe: false, msgs: [] };
      c.msgs.push({ sys: true, text: 'They started a conversation', time: r.time });
    } else {
      c.theirAlias = hs.alias.toLowerCase();
      if (hs.isResponse && c.status === 'pending') { c.status = 'active'; c.msgs.push({ sys: true, text: 'They accepted', time: r.time }); }
    }
  } else if (r.kind === 'comm') {
    const c = conv(r.from);
    if (!c || c.status !== 'active' || c.theirAlias !== r.alias) return;               // as Kasia: only from an accepted conversation, under their alias
    c.msgs.push({ id: r.txId, dir: 'in', text: r.text, time: r.time });
  } else if (r.kind === 'payment') {
    const c = conv(r.from); let p = null; try { p = JSON.parse(r.text); } catch { /* not JSON */ }
    if (c && p && p.type === 'payment') c.msgs.push({ sys: true, text: 'They sent ' + p.amount + ' KAS' + (c.status === 'active' && p.message && p.message.trim() ? ': ' + p.message : ''), time: r.time });
  }
  save(); render();
}

const kb = connectBrowser({
  onMe: a => { me = a; $('me').textContent = 'you: ' + short(a); kb.store.load(); },
  onStore: v => {
    if (v && v.convs) { state = v; for (const id of v.seen || []) seen.add(id); }
    loaded = true; render(); kb.kasia.start();
  },
  onKasia: onMessage,
  onKasiaGone: ids => { for (const c of Object.values(state.convs)) for (const m of c.msgs) if (ids.includes(m.id)) m.state = 'left the chain (it may come back)'; save(); render(); },
  onKasiaDenied: () => toast('Without your permission this app cannot read or send your Kasia messages.', 15000),
});
$('login').addEventListener('click', () => kb.login());

$('start').addEventListener('click', async () => {
  const to = $('to').value.trim();
  if (!me) { kb.login(); return; }
  if (!/^kaspa(test)?:q[a-z0-9]{40,}$/.test(to)) { toast('That is not a Kaspa address (kaspatest:q...).'); return; }
  if (to === me) { toast('That is you.'); return; }
  if (conv(to)) { open = to; render(); return; }
  const myAlias = newAlias();
  try {
    const r = await kb.kasia.handshake(to, myAlias);
    state.convs[to] = { myAlias, theirAlias: null, status: 'pending', initiatedByMe: true, msgs: [{ sys: true, text: 'You started this conversation (tx ' + r.txId.slice(0, 10) + '...). Waiting for them to accept.', time: Date.now() }] };
    seen.add(r.txId); open = to; $('to').value = ''; save(); render();
  } catch (e) { toast(e.message); }
});

async function accept(peer) {
  const c = conv(peer);
  try {
    const r = await kb.kasia.handshake(peer, c.myAlias, c.theirAlias);
    c.status = 'active'; c.msgs.push({ sys: true, text: 'You accepted', time: Date.now() }); seen.add(r.txId); save(); render();
  } catch (e) { toast(e.message); }
}

$('send').addEventListener('click', async () => {
  const c = open && conv(open), text = $('text').value;
  if (!c || c.status !== 'active' || !text.trim()) return;
  $('send').disabled = true;
  try {
    const r = await kb.kasia.message(open, c.myAlias, text);
    c.msgs.push({ id: r.txId, dir: 'out', text, time: Date.now(), state: 'sent' }); seen.add(r.txId); $('text').value = ''; save();
  } catch (e) { toast(e.message); }
  render();
});
$('text').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('send').click(); } });

function render() {
  const list = $('convs'); list.textContent = '';
  const peers = Object.keys(state.convs).sort((a, b) => (last(state.convs[b]) - last(state.convs[a])));
  for (const p of peers) {
    const c = state.convs[p], li = document.createElement('li');
    li.className = p === open ? 'on' : '';
    const who = document.createElement('div'); who.className = 'who'; who.textContent = short(p);
    const tag = document.createElement('span'); tag.className = 'tag ' + (c.status === 'incoming' ? 'req' : c.status === 'pending' ? 'wait' : 'ok'); tag.textContent = c.status === 'incoming' ? 'wants to chat' : c.status === 'pending' ? 'waiting' : 'active';
    who.append(tag); li.append(who);
    li.addEventListener('click', () => { open = p; render(); });
    list.append(li);
  }
  const c = open && conv(open), head = $('head'), msgs = $('msgs');
  head.textContent = '';
  msgs.textContent = '';
  if (!c) {
    head.textContent = 'No conversation open';
    const e = document.createElement('div'); e.className = 'empty';
    e.textContent = me ? (loaded ? 'Start a chat with a Kaspa testnet address, or open one on the left. New messages are read from the chain while this page is open.' : 'Loading...') : 'Log in to read and send Kasia messages.';
    if (!me) { const b = document.createElement('button'); b.className = 'main'; b.textContent = 'Log in'; b.style.marginTop = '12px'; b.onclick = () => kb.login(); e.append(document.createElement('br'), b); }
    msgs.append(e);
  } else {
    const t = document.createElement('span'); t.textContent = open; head.append(t);
    if (c.status === 'incoming') { const b = document.createElement('button'); b.className = 'main'; b.textContent = 'Accept'; b.onclick = () => accept(open); head.append(b); }
    for (const m of c.msgs) {
      const d = document.createElement('div');
      if (m.sys) { d.className = 'sys'; d.textContent = m.text; }
      else { d.className = 'm' + (m.dir === 'out' ? ' out' : ''); d.textContent = m.text; const s = document.createElement('small'); s.textContent = new Date(m.time).toLocaleString() + (m.state ? ' · ' + m.state : ''); d.append(s); }
      msgs.append(d);
    }
    msgs.scrollTop = msgs.scrollHeight;
  }
  const can = !!(c && c.status === 'active');
  $('text').disabled = !can; $('send').disabled = !can;
  $('text').placeholder = !c ? 'Open a conversation' : c.status === 'incoming' ? 'Accept to reply' : c.status === 'pending' ? 'Waiting for them to accept' : 'Write an encrypted message';
}
const last = c => { for (let i = c.msgs.length - 1; i >= 0; i--) if (c.msgs[i].time) return c.msgs[i].time; return 0; };
render();
