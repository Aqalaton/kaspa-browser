// WHAT THE PERSON SEES WHILE AN APP LOADS, AND WHEN SIGNING HAS TO WAIT (2 Dec 2026). Presentation only: every step, wait and refusal here is
// read from state the page already keeps (loader.js, host.js signingHoldWhy); nothing here decides whether anything may be signed. The loader
// still runs every check it ran before, after a wait as before it.
//   loadSteps    the loading steps, in plain words, each done / working / waiting / failed, from the page's state
//   createStepClock  how long each step took (seconds, from when the page first saw it start)
//   plainNotes   the warnings that matter to a person, one short line each, with a longer "what does this mean?"
//   signGate     a request to sign: go on, wait (it passes by itself), or refused (it will not pass by waiting), and what to do
//   waitFor      wait for signGate to say go on, with a time limit, a cancel and a tick for the dialog

export const HOLD_WAIT_MS = 90000;     // how long a request to sign waits in the "Almost ready" dialog before giving up with a next step
export const HOLD_QUIET_MS = 1500;    // a wait shorter than this shows no dialog (3 Dec 2026: the lane check catching up on a paint's block takes ~0.5 s, and the dialog flashed every minute or two)

/** Seconds as a person reads them: "0.4 s", "12 s", "1 min 5 s". */
export function fmtSecs(ms) {
  const s = Math.max(0, Number(ms) || 0) / 1000;
  if (s < 10) return s.toFixed(1) + ' s';
  if (s < 60) return Math.round(s) + ' s';
  const m = Math.floor(s / 60), r = Math.round(s - m * 60);
  return m + ' min' + (r ? ' ' + r + ' s' : '');
}

// what signing still waits for, once the app can be viewed (the conditions that last: the per-request ones, a newer state to confirm, are the
// waiting dialog's)
const READY_NEEDS = {
  unchecked: 'the app\'s data to be checked',
  solo: 'a second node to confirm the chain',
  history: 'your OK: part of its history could not be proven',
  chain: 'the chain\'s proof of work to be checked',
  stalled: 'the chain to move again',
  clock: 'this device\'s clock to match the chain',
  view: 'the chain to be current again',
};

/**
 * The loading steps, from a snapshot of the page's state (loader.js progress()):
 *   lane         the app reads a Kaspa lane (false: Kasia and the like: only the code step and ready)
 *   code         { done, failed, source }       the app's code from Arweave, checked against its record
 *   first        the first node's host, or null  witness: undefined/null while looked for, false when none was found, or the second node's host
 *   chain        the light client's status ({ state: 'starting' | 'verified' | 'unavailable' | 'refused', why }) or null; away: judged by two nodes
 *   phase        the lane host's last phase (host.js onStatus): 'finding a second node', 'replaying the lane[: n blocks]', 'checking the lane
 *                against the chain', 'live'
 *   shown        the app's state is shown (host.js SHOWN FIRST): from then until the checks finish, the last row says "Showing, still checking"
 *   events       orders the app was sent           checked: a lane proof agreed    crossChecked: the second node confirmed the chain
 *   hold         the signing hold's code (host.js signingHoldWhy) once live, or null    appReady: an app without a lane said it is ready
 *   stopped      a plain sentence when loading or the lane stopped, or null
 * Returns [{ id, label, state: 'done' | 'active' | 'pending' | 'warn' | 'failed' | 'view', note }].
 */
export function loadSteps(p = {}) {
  const steps = [];
  const add = (id, label, state, note = '') => steps.push({ id, label, state, note });
  const code = p.code || {};
  add('code', 'Getting the app\'s code', code.failed ? 'failed' : code.done ? 'done' : 'active', code.failed ? code.failed : code.done && code.source ? 'from ' + code.source + ', checked' : '');
  if (!p.lane) {
    if (p.stopped) add('ready', p.stopped, 'failed');
    else add('ready', p.appReady ? 'Ready: you can use the app' : 'Starting the app', p.appReady ? 'done' : code.done ? 'active' : 'pending');
    return steps;
  }
  const phase = String(p.phase || ''), live = phase === 'live';
  const checking = phase === 'checking the lane against the chain';
  const second = typeof p.witness === 'string' && p.witness ? p.witness : null;
  // two nodes: the first from the race, the second found beside it (host.js connectNode, connectWitness)
  const nodesState = p.first && second ? 'done' : p.witness === false ? 'warn' : code.failed ? 'pending' : 'active';
  add('nodes', 'Connecting to two Kaspa nodes', nodesState, p.first && second ? '' : p.witness === false ? 'only one found so far' : p.first ? '1 of 2 connected' : '');
  // the work check (the light client): it runs beside the rest; a check that could not be made leaves the two nodes' agreement to judge
  const ch = p.chain;
  const chainState = !ch ? 'pending' : ch.state === 'verified' ? 'done' : ch.state === 'refused' ? 'failed' : ch.state === 'starting' ? 'active' : 'warn';
  add('chain', 'Checking the chain\'s proof of work', chainState,
    !ch ? '' : ch.state === 'refused' ? 'the nodes\' chain broke Kaspa\'s rules' : ch.state === 'starting' ? (p.shown ? 'the app is shown meanwhile' : '') : ch.state === 'verified' ? '' : p.away ? 'this device was away too long: the two nodes judge it for now' : 'not finished yet: the two nodes judge it meanwhile');
  const replaying = /^replaying the lane/.test(phase), blocks = (phase.match(/: (\d+) blocks/) || [])[1];
  const historyDone = checking || live || !!p.checked;
  // (it begins once the code and the nodes are past: the lane host first fetches the nodes' tips, then replays; the work check runs alongside)
  const historyNext = !!code.done && nodesState !== 'active';
  add('history', 'Reading the app\'s history', historyDone ? 'done' : replaying || historyNext ? 'active' : 'pending',
    historyDone && live && Number.isFinite(p.events) ? p.events + ' order' + (p.events === 1 ? '' : 's') : replaying && blocks ? blocks + ' blocks read' : '');
  add('verify', 'Checking the history against the chain', p.checked ? 'done' : checking || live ? 'active' : 'pending');
  add('second', 'Second node confirming', p.crossChecked ? 'done' : p.witness === false && (checking || live) ? 'warn' : (checking || live || p.checked) ? 'active' : 'pending',
    p.crossChecked || p.witness !== false ? '' : 'no second node found yet');
  if (p.stopped || code.failed) {
    for (const s of steps) if (s.state === 'active') s.state = 'pending';
    add('ready', p.stopped || 'Stopped: the app\'s code could not be loaded.', 'failed');
  } else if (p.shown && steps.some(s => (s.id === 'chain' || s.id === 'verify' || s.id === 'second') && s.state === 'active')) {
    // SHOWN FIRST (host.js): the app's state is on show while the checks run; nothing is signed until they pass, and a check that fails stops it
    add('ready', 'Showing \u2014 still checking', 'view', 'nothing is signed until the checks pass');
  } else if (live) {
    const needs = p.hold && READY_NEEDS[p.hold];
    add('ready', needs ? 'Ready to view: signing waits for ' + needs : 'Ready: you can use the app', needs ? 'view' : 'done');
  } else add('ready', 'Ready', 'pending');
  return steps;
}

/** How far along loading is: steps done (a warning counts: it does not hold the view) out of all. */
export const stepsDone = steps => steps.filter(s => s.state === 'done' || s.state === 'warn' || s.state === 'view').length;

/**
 * Seconds per step: a step's time runs from when the page first saw it working (or done, if it was never seen working: then no time is shown)
 * to when it first saw it finished. `since`: when loading began, for the first step (its fetch began then).
 */
export function createStepClock(since = Date.now()) {
  const start = new Map(), end = new Map();
  return {
    stamp(steps, now = Date.now()) {
      for (const s of steps) {
        const fin = s.state === 'done' || s.state === 'warn' || s.state === 'failed' || s.state === 'view';
        if (s.state === 'active' && !start.has(s.id)) start.set(s.id, s.id === 'code' ? since : now);
        if (fin && !end.has(s.id)) { end.set(s.id, now); if (!start.has(s.id)) start.set(s.id, s.id === 'code' ? since : now); }
        if (!fin) end.delete(s.id);                                    // (a step that goes back to working, as the second node after a miss)
        const a = start.get(s.id), b = end.has(s.id) ? end.get(s.id) : now;
        s.ms = a !== undefined && (s.state === 'active' || (fin && b - a >= 50)) && s.id !== 'ready' ? b - a : null;   // (none on a step stopped half way)
      }
      return steps;
    },
  };
}

// ---- warnings, one plain line each
const README = 'https://github.com/kaspabrowser/kaspa-browser#known-limits';
/**
 * The warnings that matter to a person, from the bar's state: { nodesFrom (host.js nodeSourceNote), readerRules ({ old, pinned, warn }), pinsText,
 * pinBroke, away (host.js awayNote), unproven (signing held on unproven history), tolerated, resetAt }. Each: { id, text, help: { title, body },
 * act: 'nodes' | 'reload' | null }. The long technical text stays in the Details line.
 */
export function plainNotes(x = {}) {
  const out = [];
  const note = (id, text, title, body, act = null) => out.push({ id, text, help: { title, body, more: README }, act });
  if (x.pinBroke) note('pinbroke', 'A node you pinned disagreed with the chain. Nothing more is signed in this tab: reload.', 'A pinned node disagreed',
    'This page checks each node you pinned against the chain it verified itself. ' + x.pinBroke + ' showed a different chain, so it is never used again, and nothing more is signed in this tab. Reloading connects to other nodes.', 'reload');
  const nf = String(x.nodesFrom || '');
  if (/not independent/.test(nf)) note('independent', 'Both nodes were picked by one public service, so they may not be independent.', 'Nodes not independent',
    'This page reads the app\'s data from two Kaspa nodes and checks one against the other. Unless you pin nodes yourself, both are picked by Kaspa\'s public resolver, so whoever runs it could pick two nodes of their own and show you a false state. Viewing and ordinary orders still work; orders that carry value need two nodes you pinned. To pin nodes you run or trust, use the Nodes button. Anyone urging you to pin their nodes may be the attacker.', 'nodes');
  else if (/named by the app's record/.test(nf)) note('recordnodes', 'The nodes were chosen by the app\'s record, not by you: fine for viewing.', 'Nodes from the app\'s record',
    'The app\'s record names the nodes this page reads from. That is fine for viewing and ordinary orders; orders that carry value need two nodes you pinned yourself (the Nodes button).', 'nodes');
  const rr = x.readerRules || null;
  if (rr && rr.old) note('oldrules', 'This app reads its data under older rules: who sent an order can be faked.', 'Older reader rules',
    'Every browser rebuilds the app\'s state from its Kaspa lane under "reader rules" that the app\'s record picks. This app picks an older version: ' + rr.old + '. Its author can move it to newer rules; until then, do not rely on who an order says it is from.');
  if (rr && rr.pinned === false) note('unpinned', 'This app\'s record does not say which reader rules it uses.', 'Reader rules not pinned',
    (rr.warn ? rr.warn.charAt(0).toUpperCase() + rr.warn.slice(1) + '. ' : '') + 'The rules used to read its data were picked by this browser, and another browser could read it differently.');
  if (x.pinsText && !x.pinBroke) note('pins', 'Some nodes you pinned are not used yet.', 'Pinned nodes waiting', x.pinsText.charAt(0).toUpperCase() + x.pinsText.slice(1) + '.', 'nodes');
  if (x.away) note('away', 'This device was away a while: for now the chain is checked by the two nodes only.', 'Checked by the two nodes',
    'This page normally checks the chain\'s proof of work itself, starting from a block it saw before. ' + x.away.charAt(0).toUpperCase() + x.away.slice(1) + '.');
  if (x.unproven) note('unproven', x.tolerated ? 'Part of this app\'s history could not be proven (its record allows that).' : 'Part of this app\'s history could not be proven: you will be asked before signing.',
    'History not proven', 'Kaspa nodes keep about thirty hours of blocks. Older parts of this app\'s history came from its feed or archive and could not be checked against the chain, so they could have been made up. They are shown, marked unproven.');
  if (x.resetAt) note('reset', 'A reset of chain checks is scheduled for ' + x.resetAt + ' (cancel it under Details).', 'Reset scheduled',
    'You asked this page to forget what it saved to judge the chain. It happens at your first visit after that time; until then you can cancel it under Details. A reset is what an attacker would want you to do.');
  return out;
}

// ---- a request to sign: go on, wait, or refused
const RELOAD = 'reload', NODES = 'nodes', RESET = 'reset';
// waits that pass by themselves, as the "Almost ready" dialog says them, and what to try when they do not pass in time
const WAITS = {
  starting: { text: 'the app is still loading', tip: 'The app did not finish loading in time.', try: 'Reload \u2014 the browser will pick other nodes.', acts: [RELOAD] },
  unchecked: { text: 'checking the app\'s data against the chain', tip: 'The app\'s data could not be checked against the chain in time.', try: 'Reload \u2014 the browser will pick other nodes.', acts: [RELOAD] },
  looking: { text: 'looking for a second Kaspa node', tip: 'No second node answered.', try: 'Reload \u2014 the browser will pick other nodes. Or pin nodes you trust.', acts: [RELOAD, NODES] },
  none: { text: 'no second node found yet; looking again', tip: 'No second node answered.', try: 'Reload \u2014 the browser will pick other nodes. Or pin nodes you trust.', acts: [RELOAD, NODES] },
  confirming: { text: 'waiting for the second node to confirm the chain', tip: 'The second node isn\'t answering.', try: 'Reload \u2014 the browser will pick other nodes. Or pin nodes you trust.', acts: [RELOAD, NODES] },
  solo: { text: 'waiting for the second node to confirm the chain', tip: 'The second node isn\'t answering.', try: 'Reload \u2014 the browser will pick other nodes. Or pin nodes you trust.', acts: [RELOAD, NODES] },
  chain: { text: 'checking the chain\'s proof of work', tip: 'The chain\'s proof of work could not be checked in time.', try: 'Reload \u2014 the browser will pick other nodes.', acts: [RELOAD] },
  uncovered: { text: 'confirming the latest changes against the chain', tip: 'The latest changes could not be confirmed in time.', try: 'Try again in a moment, or reload.', acts: [RELOAD] },
  unconfirmed: { text: 'waiting for the second node to confirm the latest block', tip: 'The second node did not confirm the latest block in time.', try: 'Try again in a moment, or reload to pick other nodes.', acts: [RELOAD] },
  stale: { text: 'waiting for the newest state of the app', tip: 'The newest state could not be confirmed in time.', try: 'Try again in a moment, or reload.', acts: [RELOAD] },
  stalled: { text: 'the chain has not moved for a minute; waiting for it to move', tip: 'The chain these nodes show has stopped moving.', try: 'Reload \u2014 the browser will pick other nodes.', acts: [RELOAD] },
  clock: { text: 'this device\'s clock and the chain disagree; waiting', tip: 'This device\'s clock and the chain still disagree.', try: 'Check this device\'s date and time, then reload.', acts: [RELOAD] },
  view: { text: 'the chain is not current; waiting for it to catch up', tip: 'The chain did not become current in time.', try: 'Reload \u2014 the browser will pick other nodes.', acts: [RELOAD] },
};
// refusals that waiting does not change: what happened, why that protects the person, what to do
const REFUSALS = {
  nolane: { what: 'This app has no Kaspa lane, so there is nothing for it to sign.', why: 'Apps can only ask to sign orders into their own lane.', acts: [] },
  hostfail: { what: 'Loading this app\'s data stopped: the nodes\' chain did not pass a check.', why: 'Signing on a chain that failed a check could make you act on a false state of the app.', acts: [RELOAD, RESET] },
  halted: { what: 'This app\'s data failed a safety check, so it was stopped.', why: 'Signing on data that may be false could make you act on a fake state of the app.', acts: [RELOAD, RESET] },
  appfail: { what: 'This app\'s own code failed on one of its orders, so it was stopped.', why: 'Its state may now differ from what other people see, so nothing more is signed for it.', acts: [RELOAD] },
  conflict: { what: 'The app\'s data source and the Kaspa nodes disagree, and this page cannot tell which is right.', why: 'One of them is showing a false picture; signing now could act on it.', acts: [RELOAD, NODES] },
  pinbroke: { what: 'A node you pinned disagreed with the chain this page checked.', why: 'A node that disagrees may be showing a false chain, so nothing more is signed in this tab.', acts: [RELOAD, NODES] },
  value: { what: 'This order carries value, and value needs two nodes you chose yourself.', why: 'Nodes picked for you by one public service could together show you a false state; two nodes you pinned make that much harder.', acts: [NODES] },
  valuereload: { what: 'This order carries value, and this tab is not using the two nodes you pinned yet.', why: 'Value is signed only on nodes you chose yourself, so a public service cannot show you a false state.', acts: [RELOAD] },
  history: { what: 'Part of this app\'s history could not be proven, and its record does not allow that.', why: 'An order signed now could act on a state other people do not see.', acts: [RELOAD] },
};
export const waitText = code => (WAITS[code] || WAITS.uncovered).text;
/** A wait that ran out: { tip, try, acts } (acts: 'reload' | 'nodes' | 'reset'). */
export const timeoutAdvice = code => { const w = WAITS[code] || WAITS.uncovered; return { tip: w.tip, try: w.try, acts: w.acts.slice() }; };
/** A refusal waiting does not change: { what, why, acts }; `text` (the technical reason) decides between the two value refusals. */
export function refusalAdvice(code, text = '') {
  const k = code === 'value' && /reload this page/i.test(String(text)) ? 'valuereload' : code;
  const r = REFUSALS[k] || REFUSALS.halted;
  return { what: r.what, why: r.why, acts: r.acts.slice() };
}

/**
 * Where a request to sign stands. `g`, from the loader: { lane, hostErr, host (the lane host exists), halted, haltBy ('app' | 'conflict' | ...),
 * pinBroke, checked, witness (null/undefined: looked for; false: none found; true: there), crossChecked, hold (host.js signingHoldWhy, or
 * undefined before the final stage) }. Returns { kind: 'ok' } | { kind: 'wait', code, text } | { kind: 'refuse', code, error }, where `error` is
 * what the app is told (as before: the technical reason). The order is the loader's: these are the conditions it checked, in the order it did.
 */
export function signGate(g = {}) {
  const refuse = (code, error) => ({ kind: 'refuse', code, error });
  const wait = (code, error) => ({ kind: 'wait', code, text: waitText(code), error });
  if (!g.lane) return refuse('nolane', 'this app has no lane to send orders into');
  if (g.hostErr) return refuse('hostfail', 'this app\'s lane could not be read: ' + g.hostErr);
  if (g.pinBroke) return refuse('pinbroke', 'the pinned node ' + g.pinBroke + ' disagreed with the chain this page verified: nothing more is signed here until you reload');
  if (g.halted) return refuse(g.haltBy === 'app' ? 'appfail' : g.haltBy === 'conflict' ? 'conflict' : 'halted', 'this app\'s lane failed a check: nothing is signed for it until it is read again');
  if (!g.host) return wait('starting', 'this app\'s lane has not been checked against the chain yet: nothing is signed for it until it has');
  if (!g.checked) return wait('unchecked', 'this app\'s lane has not been checked against the chain yet: nothing is signed for it until it has');
  if (!g.crossChecked) return g.witness === false ? wait('none', 'not cross-checked: no second node was found') : g.witness ? wait('confirming', 'not cross-checked: the second node is confirming the chain') : wait('looking', 'not cross-checked: the second node is still being looked for');
  const h = g.hold;
  if (!h) return { kind: 'ok' };
  if (h.code === 'halted') return refuse('halted', h.text);
  if (h.code === 'history') return refuse('history', h.text);
  if (h.code === 'chain' && /refused/.test(h.text)) return refuse('halted', h.text);
  return wait(WAITS[h.code] ? h.code : 'uncovered', h.text);
}

/**
 * Wait until `gate()` (signGate) says go on, or refuses, or `timeoutMs` passes, or `cancelled()`. `onWait(g, elapsedMs)` on every look while
 * waiting. Resolves { ok: true } | { refused: g } | { timedOut: g } (the last wait) | { cancelled: true }. `now` and `sleep` for tests.
 */
export async function waitFor({ gate, timeoutMs = HOLD_WAIT_MS, every = 250, cancelled = () => false, onWait = () => {}, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const t0 = now();
  let last = null;
  for (;;) {
    if (cancelled()) return { cancelled: true };
    const g = gate();
    if (g.kind === 'ok') return { ok: true };
    if (g.kind === 'refuse') return { refused: g };
    last = g;
    const el = now() - t0;
    if (el >= timeoutMs) return { timedOut: last };
    onWait(g, el);
    await sleep(every);
  }
}

/** Plain sentences for a lane that stopped (host.js onStatus `lie`, `lieBy`, `stuck`), for the steps' last row. */
export function stopText(s = {}) {
  if (s.chainRefused) return 'Stopped: the nodes\' chain failed the proof-of-work check. Reload to try other nodes.';
  if (s.lieBy === 'app' && s.stuck) return 'Stopped: the app froze while working through its orders. Reload to try again.';
  if (s.lieBy === 'app') return 'Stopped: the app\'s own code failed on one of its orders. Reload to try again.';
  if (s.lieBy === 'conflict') return 'Stopped: the app\'s data source and the nodes disagree. See Details.';
  return 'Stopped: the app\'s data failed a safety check. Reload to read it again.';
}
