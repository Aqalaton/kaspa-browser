// What the person sees while an app loads and when signing has to wait (src/browser/ux.js): the loading steps read from the page's state, the
// "Almost ready" wait that goes on to the approval once the state clears, its time limit and next step, and what each refusal offers. Run: npm test
import fs from 'node:fs';
const U = await import('../src/browser/ux.js');
const H = await import('../src/browser/host.js');
const RR = await import('../src/lane/readerrules.js');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const byId = steps => Object.fromEntries(steps.map(s => [s.id, s]));

// ---- 1. the loading steps, from the page's state
{
  const start = byId(U.loadSteps({ lane: true, code: {} }));
  ok(start.code.state === 'active' && start.nodes.state === 'active' && start.chain.state === 'pending' && start.history.state === 'pending' && start.ready.state === 'pending',
    'at the start: getting the code and connecting to nodes are under way (they run side by side), the rest waits');
  const mid = byId(U.loadSteps({ lane: true, code: { done: true, source: 'arweave.net' }, first: 'n1.example', witness: null, chain: { state: 'starting' }, phase: 'replaying the lane: 120 blocks' }));
  ok(mid.code.state === 'done' && /arweave\.net/.test(mid.code.note) && mid.nodes.state === 'active' && mid.nodes.note === '1 of 2 connected' && mid.chain.state === 'active'
    && mid.history.state === 'active' && mid.history.note === '120 blocks read' && mid.verify.state === 'pending',
    'while the history is read: code done (from where), one node of two, the work check running, the blocks read so far');
  const checking = byId(U.loadSteps({ lane: true, code: { done: true }, first: 'n1', witness: 'n2', chain: { state: 'verified' }, phase: 'checking the lane against the chain' }));
  ok(checking.nodes.state === 'done' && checking.chain.state === 'done' && checking.history.state === 'done' && checking.verify.state === 'active' && checking.second.state === 'active',
    'checking: two nodes, the chain verified, the history read; the check against the chain and the second node\'s confirmation under way');
  const confirming = byId(U.loadSteps({ lane: true, code: { done: true }, first: 'n1', witness: 'n2', chain: { state: 'verified' }, phase: 'live', events: 0, checked: true, crossChecked: false, hold: 'solo' }));
  ok(confirming.history.note === '0 orders' && confirming.verify.state === 'done' && confirming.second.state === 'active' && confirming.ready.state === 'view' && /Ready to view: signing waits for a second node/.test(confirming.ready.label),
    'live, second node not confirmed yet: "Ready to view: signing waits for a second node to confirm the chain", the order count shown');
  const ready = byId(U.loadSteps({ lane: true, code: { done: true }, first: 'n1', witness: 'n2', chain: { state: 'verified' }, phase: 'live', events: 3, checked: true, crossChecked: true, hold: null }));
  ok(ready.ready.state === 'done' && ready.ready.label === 'Ready: you can use the app' && ready.second.state === 'done' && ready.history.note === '3 orders' && U.stepsDone(Object.values(ready)) === 7,
    'live and confirmed: "Ready: you can use the app", every step done');
  const passing = byId(U.loadSteps({ lane: true, code: { done: true }, first: 'n1', witness: 'n2', chain: { state: 'verified' }, phase: 'live', checked: true, crossChecked: true, hold: 'uncovered' }));
  ok(passing.ready.state === 'done', '...a hold that comes and goes with every new order (the latest changes to confirm) does not flip it (the waiting dialog handles that)');
  const none = byId(U.loadSteps({ lane: true, code: { done: true }, first: 'n1', witness: false, chain: { state: 'unavailable', why: 'no answer' }, phase: 'live', checked: true, crossChecked: false, hold: 'solo' }));
  ok(none.nodes.state === 'warn' && /only one/.test(none.nodes.note) && none.chain.state === 'warn' && /two nodes judge/.test(none.chain.note) && none.second.state === 'warn',
    'no second node found, work check not finished: warnings, not failures (the page goes on, signing waits)');
  const refused = byId(U.loadSteps({ lane: true, code: { done: true }, first: 'n1', witness: 'n2', chain: { state: 'refused' }, phase: 'replaying the lane', stopped: 'Stopped: the nodes\' chain did not pass a check.' }));
  ok(refused.chain.state === 'failed' && refused.ready.state === 'failed' && /did not pass/.test(refused.ready.label) && refused.history.state === 'pending',
    'a chain the work check refused: that step failed, the last row says it stopped, and nothing still shows as working');
  const kasia = U.loadSteps({ lane: false, code: { done: true }, appReady: true });
  ok(kasia.length === 2 && kasia[1].state === 'done', 'an app without a lane: the code, then ready');
  const lie = U.stopText({ lie: 'x', lieBy: 'feed' }), app = U.stopText({ lie: 'x', lieBy: 'app' });
  ok(/safety check/.test(lie) && /Reload/.test(lie) && /own code failed/.test(app), 'a lane that stopped gets one plain sentence, saying what to do');
}

// ---- 2. seconds per step
{
  const c = U.createStepClock(1000);
  c.stamp(U.loadSteps({ lane: true, code: {} }), 1000);
  const a = byId(c.stamp(U.loadSteps({ lane: true, code: { done: true }, first: 'n1', witness: null }), 1400));
  ok(a.code.ms === 400 && U.fmtSecs(a.code.ms) === '0.4 s' && a.nodes.ms === 400, 'the code took 0.4 s (from when loading began); the nodes step is still counting');
  const b = byId(c.stamp(U.loadSteps({ lane: true, code: { done: true }, first: 'n1', witness: 'n2', chain: { state: 'starting' } }), 13400));
  ok(b.code.ms === 400 && b.nodes.ms === 12400 && b.chain.ms === 0 && U.fmtSecs(b.nodes.ms) === '12 s' && U.fmtSecs(65000) === '1 min 5 s', '...a finished step keeps its time; a step that just began counts from now');
}

// ---- 3. a request to sign: go on, wait, or refused
{
  const base = { lane: true, host: true, checked: true, witness: true, crossChecked: true };
  const G = g => U.signGate({ ...base, ...g });
  ok(G({}).kind === 'ok', 'everything holds: go on (to the approval dialog)');
  const w = { starting: G({ host: false, checked: false }), unchecked: G({ checked: false }), looking: G({ witness: null, crossChecked: false }), none: G({ witness: false, crossChecked: false }), confirming: G({ witness: true, crossChecked: false }) };
  ok(Object.entries(w).every(([code, g]) => g.kind === 'wait' && g.code === code && g.text && g.error), 'waits that pass by themselves: still loading, not checked yet, second node looked for, none found yet, second node confirming');
  ok(/second node to confirm/.test(w.confirming.text) && /not cross-checked/.test(w.confirming.error), '...said plainly to the person ("waiting for the second node to confirm"), with the technical reason for the app');
  const r = { halted: G({ halted: true }), appfail: G({ halted: true, haltBy: 'app' }), conflict: G({ halted: true, haltBy: 'conflict' }), pinbroke: G({ pinBroke: 'n9.example' }), hostfail: G({ hostErr: 'the node\'s chain failed the light client' }), nolane: G({ lane: false }) };
  ok(Object.entries(r).every(([code, g]) => g.kind === 'refuse' && g.code === code), 'refusals waiting does not change: a failed check, the app\'s own code, conflicting evidence, a pinned node that disagreed, a host that could not start, no lane');
  ok(G({ halted: true, witness: null, crossChecked: false }).kind === 'refuse', '...a failed check is refused even while the second node is still looked for (no waiting on a stopped lane)');
  const hold = code => G({ hold: { code, text: 'x ' + code } });
  ok(['chain', 'uncovered', 'unconfirmed', 'stale', 'stalled', 'clock', 'view'].every(c => hold(c).kind === 'wait' && hold(c).code === c) && hold('history').kind === 'refuse' && hold('halted').kind === 'refuse'
    && G({ hold: { code: 'chain', text: 'nothing is signed while the chain is not verified: the light client refused the node\'s chain' } }).kind === 'refuse',
    'the signing predicate\'s holds: the work check, the latest changes, the clock, the view hold wait; unproven history and a refused chain do not');
  // the codes are the predicate's own (host.js signingHoldWhy), and its text is what signingHold said before
  const cov = { checked: true, crossChecked: true, laneCheck: { covered: { tip: 't', confirmed: 'h' } }, shownTip: 't' };
  ok(H.signingHoldWhy(cov) === null && H.signingHold(cov) === null && H.signingHoldWhy({ ...cov, crossChecked: false }).code === 'solo' && H.signingHold({ ...cov, crossChecked: false }) === H.signingHoldWhy({ ...cov, crossChecked: false }).text
    && H.signingHoldWhy({ ...cov, shownTip: 'u' }).code === 'uncovered' && H.signingHold({ ...cov, shownTip: 'u' }) === H.NOT_COVERED && H.signingHoldWhy({ ...cov, checked: false }).code === 'unchecked' && H.signingHoldWhy({ halted: true }).code === 'halted',
    'host.js signingHoldWhy names which condition holds; signingHold is its text, unchanged');
}

// ---- 4. the wait: goes on to the approval as soon as the state clears; gives up with a next step; a refusal or Cancel ends it
const clock = () => { let t = 0; return { now: () => t, sleep: async ms => { t += ms; } }; };
{
  // the state as the loader reads it each look: the second node is found at 2 s and confirms the chain at 9 s
  const c = clock(), state = { lane: true, host: true, checked: true, witness: null, crossChecked: false };
  const seen = [];
  const gate = () => { const t = c.now(); if (t >= 2000) state.witness = true; if (t >= 9000) state.crossChecked = true; return U.signGate(state); };
  const r = await U.waitFor({ gate, timeoutMs: 90000, ...c, onWait: g => { if (seen[seen.length - 1] !== g.code) seen.push(g.code); } });
  ok(r.ok === true && seen.join(',') === 'looking,confirming' && c.now() >= 9000 && c.now() < 9600, 'ALMOST READY: waits while the second node is looked for, then confirming, and goes on as soon as it has confirmed (' + c.now() / 1000 + ' s)');
  // what the loader does with { ok }: the same checks as before, then the person's approval (loader.js 'send')
  const src = fs.readFileSync(new URL('../src/browser/loader.js', import.meta.url), 'utf8');
  const at = x => src.indexOf(x);
  const send = at("m.type === 'send'"), pre = at('const pre = await holdUntil(name, () => signGate(gateOf(f, rec))'), why = at("const why = !rec.lane ? 'this app has no lane"), fin = at('const fin = await holdUntil('),
    wait = src.indexOf('await host.waitSignable(LANE_WAIT_MS, { fresh })', fin), confirm = src.indexOf('ok = await confirmOrder(name, rec, order, secret, limit)', fin);
  ok(send > 0 && send < pre && pre < why && why < fin && fin < wait && wait < confirm, '...the loader waits first, then runs every check it ran before (the refusals, the predicate itself), then asks the person to approve');
  ok(/if \(!pre\.ok\) \{ reply\(\{ ok: false, error: pre\.error \}\); return; \}/.test(src) && /if \(!fin\.ok\) \{ reply\(\{ ok: false, error: fin\.error \}\); return; \}/.test(src),
    '...and the app is answered only when the wait ends: approved, refused, timed out or cancelled');
}
{
  const c = clock();
  const r = await U.waitFor({ gate: () => U.signGate({ lane: true, host: true, checked: true, witness: true, crossChecked: false }), timeoutMs: 90000, ...c });
  const a = U.timeoutAdvice(r.timedOut && r.timedOut.code);
  ok(r.timedOut && r.timedOut.code === 'confirming' && c.now() === 90000 && /isn't answering/.test(a.tip) && /Reload/.test(a.try) && a.acts.join() === 'reload,nodes',
    'a second node that never confirms: gives up after 90 s, "The second node isn\'t answering. Try: Reload", with Reload and Pin your own nodes');
  const u = U.timeoutAdvice('unchecked'), k = U.timeoutAdvice('clock');
  ok(u.acts.join() === 'reload' && /date and time/.test(k.try), '...a lane never checked: Reload; a clock that disagrees: check the date and time');
}
{
  const c = clock(), st = { lane: true, host: true, checked: false, witness: true, crossChecked: false };
  const r = await U.waitFor({ gate: () => { if (c.now() >= 3000) st.halted = true; return U.signGate(st); }, ...c });
  ok(r.refused && r.refused.code === 'halted', 'a lane that fails a check during the wait ends it as a refusal (not a timeout)');
  let stop = false; const c2 = clock();
  const r2 = await U.waitFor({ gate: () => U.signGate({ lane: true, host: false }), cancelled: () => stop, ...c2, onWait: (g, ms) => { if (ms >= 4000) stop = true; } });
  ok(r2.cancelled === true && c2.now() < 5000, 'Cancel ends the wait');
}

// ---- 5. permanent refusals: what happened, why it protects you, what to do
{
  const A = (c, t) => U.refusalAdvice(c, t).acts.join();
  ok(A('halted') === 'reload,reset' && A('hostfail') === 'reload,reset' && A('appfail') === 'reload' && A('conflict') === 'reload,nodes' && A('pinbroke') === 'reload,nodes' && A('nolane') === '',
    'a failed check: Reload (or Reset chain checks); the app\'s own code: Reload; conflicting evidence and a pinned node that disagreed: Reload or the Nodes panel; no lane: nothing to do');
  const v1 = H.valueRefusal({ value: true, pins: [], nodes: ['wss://a', 'wss://b'] }), v2 = H.valueRefusal({ value: true, pins: ['wss://p1.one', 'wss://p2.two'], nodes: ['wss://a', 'wss://b'] });
  ok(A('value', v1) === 'nodes' && A('value', v2) === 'reload', 'value without two pins: the Nodes panel; with two pins admitted but not in use: Reload');
  ok(['halted', 'pinbroke', 'value', 'conflict', 'hostfail'].every(c => { const a = U.refusalAdvice(c); return /\.$/.test(a.what) && /\.$/.test(a.why) && a.what.length < 120 && a.why.length < 140; }),
    'each says what happened and why it protects you, in one short sentence each');
}

// ---- 6. warnings that matter: one plain line each, with what it means
{
  const n = U.plainNotes({ nodesFrom: 'both nodes named by one public resolver: not independent (pin your own nodes)', readerRules: RR.readerRulesOf({ readerRules: 3 }) });
  const ind = n.find(x => x.id === 'independent'), old = n.find(x => x.id === 'oldrules');
  ok(ind && ind.act === 'nodes' && /not be independent/.test(ind.text) && /resolver/.test(ind.help.body) && /#known-limits$/.test(ind.help.more), '"not independent": one short line, a Pin nodes button, and what it means');
  ok(old && /older rules/.test(old.text) && /reader rules 3/.test(old.help.body) && old.text.length < 90, '"older reader rules": one short line; the full warning behind "What does this mean?"');
  ok(U.plainNotes({ nodesFrom: 'both nodes are ones you pinned', readerRules: RR.readerRulesOf({ readerRules: 6 }) }).length === 0, 'nothing to say: no lines');
}

// ---- 7. the page: steps panel under the address bar, details folded, one dialog for waits and refusals
{
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  ok(/<div id="prog"[\s\S]*id="p-list"[\s\S]*<div id="status">/.test(page) && /<dialog id="hold"/.test(page) && /<dialog id="help"/.test(page) && !/id="xcheck"/.test(page) && /\[hidden\] \{ display: none !important; \}/.test(page),
    'the steps panel sits under the address bar with the details line after it; one dialog (#hold) for waits and refusals, and a help popup');
}

console.log(fails ? fails + ' FAILED' : 'all ux checks passed');
process.exit(fails ? 1 : 0);
