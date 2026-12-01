// tools/ext-frames.mjs: an app's sandboxed frame (made as the browser makes it, loader.js) next to a wallet extension (test/mock-wallet-ext). What the
// app can and cannot reach of the wallet: its object (window.mockwallet, injected into all frames the way KasWare's is), a relay that forwards window
// messages without asking which window posted them (as Kastle's content script does), and a BroadcastChannel (as KasWare's page script talks to its
// content script, under a random name), which the app tries to join under the very name the page uses.
const got = [];
window.addEventListener('message', e => { if (e.data && e.data.wallet) got.push({ from: e.data.from, sees: e.data.sees }); });
const bc = new BroadcastChannel('kb-test-wallet-channel'), heard = [];
bc.onmessage = e => heard.push(e.data);
const f = document.createElement('iframe');
f.setAttribute('sandbox', 'allow-scripts');                          // as loader.js: scripts only, an opaque origin
f.srcdoc = '<script>parent.postMessage({ wallet: "signTx", from: "app", sees: typeof window.mockwallet }, "*");'
  + 'try { new BroadcastChannel("kb-test-wallet-channel").postMessage("from the app"); } catch (e) { parent.postMessage({ wallet: "bc", from: "app-bc-error", sees: String(e.name) }, "*"); }</scr' + 'ipt>';
document.body.append(f);
// the page posting to itself, as an extension's own provider talks to its relay
setTimeout(() => window.postMessage({ wallet: 'getAccount', from: 'page' }, location.origin), 300);
window.__report = () => ({ got, heard, relaySaw: Number(document.documentElement.dataset.walletSaw || 0), relayFrom: document.documentElement.dataset.walletFrom || '', topHas: typeof window.mockwallet });
