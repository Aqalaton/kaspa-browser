// The Kaspa browser's runtime, app side: what an app loaded into the browser's sandbox uses to talk to it (README.md).
// The app has no network and never sees a key. It gets its lane's orders (verified by the loader with Kaspa lane proofs) and asks the
// loader to send its own orders; the loader shows the person what it will sign, and signs only into the app's own lane.
//   const kb = connectBrowser({ onReset, onEvents, onTick, onMe, onStatus });
//   kb.send(order) -> Promise<{ txId }>      kb.login()
//
// RULES THE LIBRARY APPLIES (sixteenth review, 1 Dec 2026). An app may instead hand its rules to the library, `rules: { createState(), applyOrder(s,
// addr, o, e), advanceTick(s) }` (protocol.js replayEvents's shape), and read the state in `onState(s, { tick, skipped })`. The library then applies
// the orders one at a time, so it can do what the app's record asks when a rule throws (`onThrow`, sent by the browser with every reset):
//   'halt' (the default)  as A THROW IS A FORK, below: the state stops, the browser halts the app, for everyone, for good (every browser's replay
//                         throws on the same order). One cheap transaction a rule throws on stops the app.
//   'skip'                KaspaVerse's drop semantics: the state comes out as if that order had never been sent (a copy is taken before each
//                         order once one has thrown, structuredClone: the state must be plain data), the order is listed in `skipped`, and the
//                         app goes on. Deterministic as long as the throw is: a RangeError (a stack or size limit, which differ between engines)
//                         still halts. The trade-off: a skipped order may be one the app's author meant to count (a bug now silently drops
//                         orders, alike in every browser) and the author must make rules undo nothing half-done, which the copy guarantees.
// After every reset, batch of orders or tick the library tells the browser how long applying it took ('applied': ms), so the browser's WATCHDOG
// (host.js createWatchdog) can stop an app whose rules loop or crawl, rather than freeze with it.
export const ON_THROW = new Set(['halt', 'skip']);
export function connectBrowser({ onReset = () => {}, onEvents = () => {}, onTick = () => {}, onMe = () => {}, onStatus = () => {}, onHello = () => {},
  onStore = () => {}, onKasia = () => {}, onKasiaGone = () => {}, onKasiaDenied = () => {}, rules = null, onState = () => {} } = {}) {
  const waiting = new Map(); let next = 1;
  const post = m => window.parent.postMessage({ kb: 1, ...m }, '*');     // the loader checks that a message comes from this frame
  const clock = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  // the library's own replay (RULES THE LIBRARY APPLIES, above)
  let state = null, onThrow = 'halt';
  const skipped = [];
  const engineLimit = err => err instanceof RangeError || (err && err.name === 'InternalError');
  function applyAll(evs, from) {
    let careful = false;
    for (let i = 0; i < evs.length; i++) {
      const e = evs[i];
      while (state.tick < e.t) rules.advanceTick(state);
      if (onThrow !== 'skip') { rules.applyOrder(state, e.a, e.o, e); continue; }
      const safe = careful ? structuredClone(state) : null;
      try { rules.applyOrder(state, e.a, e.o, e); }
      catch (err) {
        if (engineLimit(err)) throw err;                               // differs between engines: halts even under 'skip'
        if (!careful) {
          // the first throw of this batch: back to the batch's start, then every order from here on gets a copy taken before it
          careful = true; state = structuredClone(batchStart); i = -1; skippedNow.length = 0; continue;
        }
        state = safe;
        skippedNow.push({ n: from + i, t: e.t, why: String((err && err.message) || err).slice(0, 120) });
      }
    }
  }
  let batchStart = null; const skippedNow = [];
  function batch(evs, from, tick) {
    const t0 = state.tick;
    batchStart = onThrow === 'skip' ? structuredClone(state) : null; skippedNow.length = 0;
    try { applyAll(evs, from); }
    catch (err) { if (batchStart) state = batchStart; throw err; }
    finally { batchStart = null; }
    if (t0 > state.tick) throw new Error('time went back');
    skipped.push(...skippedNow);
    while (state.tick < tick) rules.advanceTick(state);
    onState(state, { tick: state.tick, skipped: skipped.slice() });
    if (skippedNow.length) post({ type: 'skipped', count: skipped.length, last: skippedNow[skippedNow.length - 1] });
  }
  let appliedSoFar = 0;
  const viaRules = {
    reset: (evs, startTick, tick) => { state = rules.createState(); state.tick = startTick; skipped.length = 0; appliedSoFar = 0; batch(evs || [], 0, tick); appliedSoFar = (evs || []).length; },
    events: (from, evs, tick) => { if (!state || from !== appliedSoFar) throw new Error('orders out of step (from ' + from + ', have ' + appliedSoFar + ')'); batch(evs || [], from, tick); appliedSoFar += (evs || []).length; },
    tick: tick => { if (!state) return; while (state.tick < tick) rules.advanceTick(state); onState(state, { tick: state.tick, skipped: skipped.slice() }); },
  };
  // A THROW IS A FORK (eleventh review, 1 Dec 2026). An app's rules run here, in its box, on the orders the browser hands it. If they throw on one
  // batch (a bug, an engine limit, a rule that reads Date or Math.random), this browser's state may now differ from every other browser's, and
  // until now the later batches were still applied on top of it: a silent fork. Now the first throw while applying orders (onReset, onEvents,
  // onTick) stops the app's state where it is: no more orders are applied, and the browser is told ('diverged'), so it halts the app as it halts on a
  // failed lane check (nothing more is signed for it) and says why. A reload replays from the start. An app that wants to survive its own bugs can
  // catch them itself; what it may not do is go on silently from a state other browsers do not share.
  let diverged = null;
  const applying = (what, f, n = 0) => {
    if (diverged) return;
    const t0 = clock();
    try { f(); }
    catch (err) {
      diverged = { what, why: String((err && err.message) || err).slice(0, 200) };
      try { post({ type: 'diverged', what, why: diverged.why }); } catch { /* the page is gone */ }
      try { console.error('the app\'s rules threw while applying ' + what + ': its state is stopped here', err); } catch { /* no console */ }
    }
    try { post({ type: 'applied', n, ms: Math.round(clock() - t0) }); } catch { /* the page is gone */ }   // for the browser's watchdog
  };
  window.addEventListener('message', e => {
    if (e.source !== window.parent) return;
    const m = e.data; if (!m || m.kb !== 1) return;
    const n = m.events ? m.events.length : 0;
    if (m.type === 'hello') onHello(m);
    else if (m.type === 'reset') { if (ON_THROW.has(m.onThrow)) onThrow = m.onThrow; applying('a full list of ' + n + ' orders', () => (rules ? viaRules.reset(m.events, m.startTick, m.tick) : onReset(m.events, m.startTick, m.tick)), n); }
    else if (m.type === 'events') applying(n + ' orders from number ' + m.from, () => (rules ? viaRules.events(m.from, m.events, m.tick) : onEvents(m.from, m.events, m.tick)), n);
    else if (m.type === 'tick') applying('tick ' + m.tick, () => (rules ? viaRules.tick(m.tick) : onTick(m.tick)));
    else if (m.type === 'me') onMe(m.address);
    else if (m.type === 'status') onStatus(m);
    else if (m.type === 'sent') { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); if (m.ok) w.ok({ txId: m.txId }); else w.no(new Error(m.error || 'not sent')); } }
    else if (m.type === 'store') onStore(m.value);
    else if (m.type === 'kasia.msg') onKasia(m.msg);
    else if (m.type === 'kasia.gone') onKasiaGone(m.txIds);
    else if (m.type === 'kasia.denied') onKasiaDenied();
  });
  post({ type: 'ready', acks: 1 });                                     // acks: this library reports 'applied' (the watchdog may wait for it)
  const ask = (type, fields) => new Promise((ok, no) => { const id = next++; waiting.set(id, { ok, no }); post({ type, id, ...fields }); });
  return {
    /** null, or { what, why } once the app's rules threw while applying orders (its state stopped there) */
    get diverged() { return diverged; },
    /** with `rules`: the orders skipped because a rule threw (onThrow 'skip'): [{ n, t, why }] */
    get skipped() { return skipped.slice(); },
    /** with `rules`: the state the library keeps */
    get state() { return state; },
    // { fresh: true }: sign only on the newest state both nodes agree on (a first-come name, a trade): it may wait a few seconds longer
    // { value: true }: the transaction carries value (a payment, a trade): signed only with a node the person pinned, and on a fresh state
    // (host.js VALUE NEEDS NODES YOU CHOSE). Every transaction counts as value-bearing unless its record names it plain: the whole app
    // (`lane.plain: true`) or its kind (`lane.plainKinds`); a `lane.value` list no longer makes the kinds it leaves out plain (host.js
    // VALUE BY DEFAULT, A LIST OF VALUE KINDS NO LONGER OPTS OUT THE REST)
    send: (order, { fresh = false, value = false } = {}) => ask('send', { order, ...(fresh ? { fresh: true } : {}), ...(value ? { value: true } : {}) }),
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
