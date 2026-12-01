// The Kaspa browser's runtime, app side: what an app loaded into the browser's sandbox uses to talk to it (README.md).
// The app has no network and never sees a key. It gets its lane's orders (verified by the loader with Kaspa lane proofs) and asks the
// loader to send its own orders; the loader shows the person what it will sign, and signs only into the app's own lane.
//   const kb = connectBrowser({ onReset, onEvents, onTick, onMe, onStatus });
//   kb.send(order) -> Promise<{ txId }>      kb.login()
export function connectBrowser({ onReset = () => {}, onEvents = () => {}, onTick = () => {}, onMe = () => {}, onStatus = () => {}, onHello = () => {},
  onStore = () => {}, onKasia = () => {}, onKasiaGone = () => {}, onKasiaDenied = () => {} } = {}) {
  const waiting = new Map(); let next = 1;
  const post = m => window.parent.postMessage({ kb: 1, ...m }, '*');     // the loader checks that a message comes from this frame
  // A THROW IS A FORK (eleventh review, 1 Dec 2026). An app's rules run here, in its box, on the orders the browser hands it. If they throw on one
  // batch (a bug, an engine limit, a rule that reads Date or Math.random), this browser's state may now differ from every other browser's, and
  // until now the later batches were still applied on top of it: a silent fork. Now the first throw while applying orders (onReset, onEvents,
  // onTick) stops the app's state where it is: no more orders are applied, and the browser is told ('diverged'), so it halts the app as it halts on a
  // failed lane check (nothing more is signed for it) and says why. A reload replays from the start. An app that wants to survive its own bugs can
  // catch them itself; what it may not do is go on silently from a state other browsers do not share.
  let diverged = null;
  const applying = (what, f) => {
    if (diverged) return;
    try { f(); }
    catch (err) {
      diverged = { what, why: String((err && err.message) || err).slice(0, 200) };
      try { post({ type: 'diverged', what, why: diverged.why }); } catch { /* the page is gone */ }
      try { console.error('the app\'s rules threw while applying ' + what + ': its state is stopped here', err); } catch { /* no console */ }
    }
  };
  window.addEventListener('message', e => {
    if (e.source !== window.parent) return;
    const m = e.data; if (!m || m.kb !== 1) return;
    if (m.type === 'hello') onHello(m);
    else if (m.type === 'reset') applying('a full list of ' + (m.events ? m.events.length : 0) + ' orders', () => onReset(m.events, m.startTick, m.tick));
    else if (m.type === 'events') applying((m.events ? m.events.length : 0) + ' orders from number ' + m.from, () => onEvents(m.from, m.events, m.tick));
    else if (m.type === 'tick') applying('tick ' + m.tick, () => onTick(m.tick));
    else if (m.type === 'me') onMe(m.address);
    else if (m.type === 'status') onStatus(m);
    else if (m.type === 'sent') { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); if (m.ok) w.ok({ txId: m.txId }); else w.no(new Error(m.error || 'not sent')); } }
    else if (m.type === 'store') onStore(m.value);
    else if (m.type === 'kasia.msg') onKasia(m.msg);
    else if (m.type === 'kasia.gone') onKasiaGone(m.txIds);
    else if (m.type === 'kasia.denied') onKasiaDenied();
  });
  post({ type: 'ready' });
  const ask = (type, fields) => new Promise((ok, no) => { const id = next++; waiting.set(id, { ok, no }); post({ type, id, ...fields }); });
  return {
    /** null, or { what, why } once the app's rules threw while applying orders (its state stopped there) */
    get diverged() { return diverged; },
    // { fresh: true }: sign only on the newest state both nodes agree on (a first-come name, a trade): it may wait a few seconds longer
    send: (order, { fresh = false } = {}) => ask('send', fresh ? { order, fresh: true } : { order }),
    login: () => post({ type: 'login' }),
    // `store` (if the app's record lists it): what the app keeps between visits, per address; the answer comes to onStore
    store: { load: () => post({ type: 'store.load' }), save: value => post({ type: 'store.save', value }) },
    // `kasia` (if the app's record lists it): the person's Kasia messages come to onKasia; sending shows them what goes to whom first
    kasia: {
      start: () => post({ type: 'kasia.start' }),
      handshake: (to, alias, theirAlias = null) => ask('kasia.send', { kind: 'handshake', to, alias, theirAlias }),
      message: (to, alias, text) => ask('kasia.send', { kind: 'comm', to, alias, text }),
    },
  };
}
