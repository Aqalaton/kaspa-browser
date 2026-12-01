// The relay, in the extension's isolated world: like Kastle's content script (entrypoints/content.ts, 30 Nov 2026) it takes every message posted to
// the window that looks like a wallet request and would forward it to the wallet, without asking which window posted it. Here it only counts them.
window.addEventListener('message', e => {
  if (!e.data || typeof e.data !== 'object' || !e.data.wallet) return;
  const d = document.documentElement.dataset;
  d.walletSaw = String(Number(d.walletSaw || 0) + 1);
  d.walletFrom = (d.walletFrom ? d.walletFrom + ',' : '') + String(e.data.from);
});
