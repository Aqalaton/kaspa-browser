// The signer window, from the browser's side (docs/signer.md). The key lives in a page on ANOTHER SITE (registrable domain), opened as a pop-up
// window: the person logs in there, and this page only ever sees the address and signed transactions. Browsers that isolate sites (desktop
// Chromium, Firefox with Fission) give that page a process of its own, apart from this page and the apps' frames in it.
// Messages go both ways by postMessage, each end checking the other: this page accepts only messages whose source is the window it opened and
// whose origin is the signer's; it posts only to the signer's origin. A window must be opened from a click (pop-up blockers), so connect() is
// called from one; signTx() throws { code: 'closed' } when the window is gone, and the caller asks for a click to open it again.
import { SIGNER_PROTOCOL } from '../signer/txcheck.js';
import { sameSite } from './site.js';

export const SIGNER_ANSWER_MS = 10 * 60000;          // the person may take their time over an order; then the request is given up
export const SIGNER_READY_MS = 60000;                // the signer page (and its Kaspa SDK) must load within this
const closed = msg => Object.assign(new Error(msg), { code: 'closed' });

/** An outside wallet (outside.js) that is the signer page at `url` (https, or http on this machine), for `network`. */
export function signerWindow({ url, network = 'testnet-10', win = window, features = 'popup,width=460,height=720', onGone = () => {} }) {
  const u = new URL(url);
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.(test|localhost))$/i.test(u.hostname)))) throw new Error('the signer must be served over https');
  const origin = u.origin;
  // another SITE (registrable domain, site.js), not only another origin: browsers isolate by site, and a same-site pop-up may share this page's
  // process (until 1 Dec 2026 only the page's own origin was refused, so a signer at another <name>.ar.io passed)
  let pageHost = null; try { pageHost = new URL(win.location.origin).hostname; } catch { /* unreadable: the same site */ }
  if (origin === win.location.origin || sameSite(u.hostname, pageHost)) throw new Error('the signer must be on another site (registrable domain) than this page: ' + u.host + ' is not');
  let pop = null, ready = null, readyOk = null, address = null, seq = 0, watch = 0;
  const waiting = new Map();
  const failAll = why => { for (const [, w] of waiting) w.reject(closed(why)); waiting.clear(); };
  // the window logged out or closed: every request waiting fails, and the page is told (onGone) if it was logged in through it
  const gone = why => { const was = address; address = null; readyOk = null; ready = null; failAll(why); clearInterval(watch); watch = 0; if (was) onGone(why); };
  win.addEventListener('message', e => {
    if (!pop || e.source !== pop || e.origin !== origin) return;      // only the window this page opened, at the signer's origin
    const m = e.data;
    if (!m || typeof m !== 'object' || m.kbs !== SIGNER_PROTOCOL) return;
    if (m.type === 'ready') { if (readyOk) { readyOk(); readyOk = null; } return; }
    if (m.type === 'bye') { gone('the signer window logged out or closed'); return; }
    const w = waiting.get(m.id);
    if (!w || w.type !== m.type) return;
    waiting.delete(m.id);
    if (m.error) w.reject(Object.assign(new Error(String(m.error).slice(0, 300)), { code: m.code === 'closed' ? 'closed' : 'refused' }));
    else w.resolve(m);
  });
  const ask = (type, body) => new Promise((resolve, reject) => {
    const id = ++seq;
    const t = setTimeout(() => { if (waiting.delete(id)) reject(new Error('the signer window did not answer')); }, SIGNER_ANSWER_MS);
    waiting.set(id, { type: type === 'hello' ? 'hello' : 'signed', resolve: v => { clearTimeout(t); resolve(v); }, reject: e => { clearTimeout(t); reject(e); } });
    pop.postMessage({ kbs: SIGNER_PROTOCOL, id, type, ...body }, origin);
  });
  const isOpen = () => !!(pop && !pop.closed);
  /** Open (or bring forward) the signer window. Call from a click. */
  function open() {
    if (isOpen()) { try { pop.focus(); } catch { /* fine */ } return; }
    gone('the signer window was closed');
    pop = win.open(u.origin + u.pathname + u.search + '#from=' + encodeURIComponent(win.location.origin), 'kb-signer', features);
    if (!pop) throw new Error('this browser blocked the signer window: allow pop-ups for this page, then try again');
    ready = new Promise((res, rej) => { readyOk = res; setTimeout(() => rej(closed('the signer window did not load')), SIGNER_READY_MS); });
    ready.catch(() => {});
    watch = setInterval(() => { if (!isOpen()) gone('the signer window was closed'); }, 500);
  }
  return {
    kind: 'window', label: 'signer window (' + u.host + ')', origin,
    get address() { return address; },
    /** Open the window and log in there; resolves the address. Call from a click. */
    async connect() {
      open();
      await ready;
      const r = await ask('hello', { network });
      if (typeof r.address !== 'string' || !r.address.startsWith(network === 'mainnet' ? 'kaspa:' : 'kaspatest:')) throw new Error('the signer window gave no address');
      address = r.address;
      return address;
    },
    async signTx(json, meta = {}) {
      if (!isOpen() || !address) throw closed('the signer window is not open');
      await ready;
      const r = await ask('sign', { network, tx: json, app: String(meta.app || ''), lane: String(meta.lane || '') });
      if (typeof r.tx !== 'string') throw new Error('the signer window sent back no transaction');
      return r.tx;
    },
    isOpen: () => isOpen() && !!address,
    focus: () => { if (isOpen()) try { pop.focus(); } catch { /* fine */ } },
    close() { if (isOpen()) pop.close(); gone('closed'); },
  };
}
