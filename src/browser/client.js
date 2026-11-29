// The Kaspa browser's runtime, app side: what an app loaded into the browser's sandbox uses to talk to it (README.md).
// The app has no network and never sees a key. It gets its lane's orders (verified by the loader with Kaspa lane proofs) and asks the
// loader to send its own orders; the loader shows the person what it will sign, and signs only into the app's own lane.
//   const kb = connectBrowser({ onReset, onEvents, onTick, onMe, onStatus });
//   kb.send(order) -> Promise<{ txId }>      kb.login()
export function connectBrowser({ onReset = () => {}, onEvents = () => {}, onTick = () => {}, onMe = () => {}, onStatus = () => {}, onHello = () => {},
  onStore = () => {}, onKasia = () => {}, onKasiaGone = () => {}, onKasiaDenied = () => {} } = {}) {
  const waiting = new Map(); let next = 1;
  const post = m => window.parent.postMessage({ kb: 1, ...m }, '*');     // the loader checks that a message comes from this frame
  window.addEventListener('message', e => {
    if (e.source !== window.parent) return;
    const m = e.data; if (!m || m.kb !== 1) return;
    if (m.type === 'hello') onHello(m);
    else if (m.type === 'reset') onReset(m.events, m.startTick, m.tick);
    else if (m.type === 'events') onEvents(m.from, m.events, m.tick);
    else if (m.type === 'tick') onTick(m.tick);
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
    send: order => ask('send', { order }),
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
