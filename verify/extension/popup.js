const api = globalThis.browser || globalThis.chrome;
const P = (cls, text) => { const p = document.createElement('p'); p.className = cls; p.textContent = text; return p; };
const [tab] = await api.tabs.query({ active: true, currentWindow: true });
const s = tab && await api.runtime.sendMessage({ type: 'state', tabId: tab.id });
const body = document.getElementById('body'), out = [];
if (s && s.status === 'verified') {
  out.push(P('ok', 'VERIFIED'), P('', 'Kasweave Browser ' + s.version + ', commit ' + s.commit + ', release ' + s.seq), P('', s.files + ' files matched the signed release; ' + s.unlisted + ' requests for files not in it were refused.'), P('dim', 'Signed by key ' + (s.keys || []).join(', ')));
  if (s.older) out.push(P('bad', 'This is an OLDER release than one you have opened before. It is genuine, but may lack fixes.'));
} else if (s && s.status === 'blocked') out.push(P('bad', 'NOT VERIFIED: blocked'), P('', s.problem || ''));
else if (s && s.status === 'off') out.push(P('bad', 'NOT VERIFIED'), P('', 'Checking was switched off for this tab (the debugger was detached). Reload to check again.'));
else if (s && s.status === 'checking') out.push(P('dim', 'Checking...'));
if (out.length) body.replaceChildren(...out);
