// "FAILS ON THE OLD CODE", REPRODUCIBLY. The paper and the tests say of several fixes that their test fails on the code before the fix. This
// checks each claim: for every fix below it takes the commit's PARENT (the old code), puts the fix commit's test/ folder over it, runs the test,
// and requires the named check to FAIL there (a "FAIL" line matching it, or the test stopping before it because the old code lacks what it
// calls); then it takes the fix commit itself and requires the same check to pass ("ok" line). Nothing is changed in the repository: each tree is
// unpacked with `git archive` into .oldcode/ (git-ignored, inside the repository so that the tests find node_modules), and removed afterwards.
//   node tools/old-code-check.mjs              every fix (a few minutes: the light-client test replays a recording)
//   node tools/old-code-check.mjs 4370fcf      one fix (an id, or the start of one)
//   node tools/old-code-check.mjs --list       the list, with the commands to do the same by hand
// By hand, for a fix F and its test T:  git worktree add ../old F^  &&  git -C ../old checkout F -- test  &&  (cd ../old && npm ci && node T)
// shows the check FAIL; the same at F passes. (Remove that worktree's node_modules before removing the worktree.)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// each fix: the commit that made it, what it fixed (as the paper says it), the test file, and the check that must fail before and pass after
export const FIXES = [
  { commit: '113f182', what: 'one node can no longer raise the reference with a header it mined at an inflated target', test: 'test/lane.test.mjs', check: /one node showing an inflated header: it does not count/ },
  { commit: 'f377701', what: 'a silent node no longer keeps a feed\'s private mining block pending for ever (silence counts after five minutes)', test: 'test/senders.test.mjs', check: /THE ATTACK: a second node that never answers no longer keeps/ },
  { commit: 'f377701', what: 'a block the first node proves must be one the second node has, on its chain (step 1b)', test: 'test/lane.test.mjs', check: /THE ATTACK: a block the first node proves but the second node never saw/ },
  { commit: '1d0733f', what: 'state rules grant only by lane-intrinsic senders (c): one registry from a feed, a node and a day later', test: 'test/senders.test.mjs', check: /THE FIX: a registry granting by ruleSender/ },
  { commit: '4370fcf', what: 'only coins of the same stretch are lane-intrinsic: a dropped old stretch no longer changes c', test: 'test/senders.test.mjs', check: /a coin made in an earlier stretch is not lane-intrinsic/ },
  { commit: '8232d43', what: 'a silent first node no longer switches the light client off: it verifies through the second node', test: 'test/lightclient.test.mjs', check: /THE FIX \(fails on the old code\): a silent first node/ },
  { commit: '8232d43', what: 'signing waits while the light client could verify but has not', test: 'test/lightclient.test.mjs', check: /THE FIX: with no node answering, a light client that could verify/ },
  { commit: 'a632d63', what: 'the basis hardens at most double a day however often it is updated', test: 'test/lane.test.mjs', check: /harden the basis at most double/ },
  { commit: 'a8179f8', what: 'too little work since the anchor makes the light client unavailable, not refused (an honest fall in hash rate)', test: 'test/lightclient.test.mjs', check: /light client is UNAVAILABLE, not refused/ },
  { commit: 'a8179f8', what: 'a fall in difficulty the light client verified moves the basis at once', test: 'test/lane.test.mjs', check: /100-fold honest fall verified by the light client/ },
  { commit: 'a8179f8', what: 'resetting chain checks keeps the wallet', test: 'test/lane.test.mjs', check: /resetting chain checks removes the basis/ },
  { commit: 'a8179f8', what: 'the bar marks nodes named by the resolver as not independent', test: 'test/browser.test.mjs', check: /marks nodes named by the resolver as not independent/ },
  { commit: '74fa6b9', what: 'an app whose rules throw stops applying orders and tells the browser, which halts it', test: 'test/browser.test.mjs', check: /rules throw on a batch applies nothing after it/ },
  { commit: '74fa6b9', what: 'signing buttons are held until the pointer has moved onto the dialog and 600 ms have passed', test: 'test/browser.test.mjs', check: /second half, 120 ms after the dialog appears, cannot approve/ },
  { commit: '74fa6b9', what: 'grants for several apps are bounded together (one total per tab and per signer window)', test: 'test/browser.test.mjs', check: /grants together sign at most/ },
  { commit: '74fa6b9', what: 'a device that verified before keeps the light client required however old its anchor', test: 'test/lightclient.test.mjs', check: /THE FIX: a device that verified before/ },
  { commit: '74fa6b9', what: 'an order that asks for a fresh state waits while the second node is ahead', test: 'test/lane.test.mjs', check: /not fresh, so a first-come or trade order waits/ },
  { commit: '74fa6b9', what: 'a reload reuses signatures it checked before, and the memo never changes an answer', test: 'test/senders.test.mjs', check: /second replay of 300 orders reuses the checked signatures/ },
  { commit: 'd1093d2', what: 'nothing is signed while unproven history feeds an app\'s state, unless its record tolerates it', test: 'test/browser.test.mjs', check: /THE FIX: nothing is signed for an app while a stretch no node could prove/ },
  { commit: 'd1093d2', what: 'a record pins its reader-rules version, and version 1 keeps the old c rule', test: 'test/senders.test.mjs', check: /THE FIX: a record pinning reader rules 1/ },
  { commit: 'd1093d2', what: 'a record asking for unknown reader rules is refused', test: 'test/senders.test.mjs', check: /THE FIX: a record asking for reader rules this browser does not have/ },
  { commit: 'd1093d2', what: 'the kasia ability is off where DNS leaks from the box', test: 'test/browser.test.mjs', check: /THE FIX: the kasia ability is off in Chromium/ },
  { commit: 'd1093d2', what: 'Kastle is not offered at login', test: 'test/browser.test.mjs', check: /THE FIX: the login does not offer Kastle/ },
  { commit: 'd1093d2', what: 'a transaction no reader takes as an order costs no signature check', test: 'test/browser.test.mjs', check: /THE FIX \(refusals first\)/ },
  { commit: 'd1093d2', what: 'one node cannot relabel a made-up recent stretch as too old to prove', test: 'test/lane.test.mjs', check: /THE FIX: a made-up stretch ending minutes ago/ },
  { commit: '7e4bd19', what: 'reader rules 3 count only plain Schnorr coins of 0.1 KAS or more, the first four a transaction', test: 'test/senders.test.mjs', check: /THE FIX \(bounded coin set\): reader rules 3 count only/ },
  { commit: '7e4bd19', what: 'under reader rules 3 a new stretch empties the coin set', test: 'test/senders.test.mjs', check: /THE FIX \(bounded coin set\): under reader rules 3 a new stretch/ },
  { commit: '7e4bd19', what: 'the kasia ability is off by default in every engine, Firefox included', test: 'test/browser.test.mjs', check: /THE FIX: the kasia ability is off by default in every engine/ },
  { commit: '7e4bd19', what: 'without evidence of a lockout, a reset of chain checks is only scheduled, a day later', test: 'test/lane.test.mjs', check: /THE FIX: with no evidence of a lockout/ },
  { commit: '7e4bd19', what: 'an anchor older than nodes keep is evidence, and that reset forgets the anchor only', test: 'test/lane.test.mjs', check: /THE FIX: an anchor older than nodes keep is evidence/ },
  { commit: '7e4bd19', what: 'easy tips both nodes know are evidence, and that reset forgets the basis only', test: 'test/lane.test.mjs', check: /THE FIX: tips both nodes know far easier than the floor/ },
  { commit: 'c9bafce', what: 'a feed whose own headers and lane proof hold, at a block the nodes cannot hold, halts on conflicting evidence instead of being dropped', test: 'test/lane.test.mjs', check: /THE FIX \(a feed.s own evidence\)/ },
  { commit: 'c9bafce', what: 'a chain tip dated far from the clock of the device is not vouched for', test: 'test/lane.test.mjs', check: /THE FIX \(wall clock\): a chain tip dated ten minutes/ },
  { commit: 'c9bafce', what: 'a chain tip whose DAA score does not fit the time since the shipped header is a lie', test: 'test/lane.test.mjs', check: /THE FIX \(wall clock\): a tip whose DAA score/ },
  { commit: 'c9bafce', what: 'the margin of the floor is x4 for a basis under a day old, x8 under a week', test: 'test/lane.test.mjs', check: /THE FIX \(margin by age\)/ },
  { commit: 'c9bafce', what: 'a node the person pins is not used for a day, nor unless it agreed with the verified chain', test: 'test/browser.test.mjs', check: /THE FIX: a node the person pins now/ },
  { commit: 'c9bafce', what: 'under reader rules 4 state rules get no sender for an order that is not lane-intrinsic, and no proof level', test: 'test/senders.test.mjs', check: /THE FIX \(reader rules 4\)/ },
  { commit: 'fcbc5ee', what: 'a stretch left out between two served ones is caught by reading the quiet spell from a node', test: 'test/lane.test.mjs', check: /THE FIX \(every stretch accounted for\)/ },
  { commit: 'fcbc5ee', what: 'an app whose rules do not finish a batch in time is halted by a watchdog', test: 'test/browser.test.mjs', check: /THE FIX \(watchdog\)/ },
  { commit: 'fcbc5ee', what: 'a record asking for onThrow skip gets orders its rules throw on dropped exactly', test: 'test/browser.test.mjs', check: /THE FIX \(onThrow skip\)/ },
  { commit: 'fcbc5ee', what: 'the canvas cooldown reads only lane-intrinsic painters (canvas rules 2)', test: 'test/browser.test.mjs', check: /THE FIX \(canvas rules 2\)/ },
  { commit: 'fcbc5ee', what: 'a waiting pin is checked against the light client\'s verified tip', test: 'test/browser.test.mjs', check: /THE FIX \(pins\)/ },
  { commit: 'fcbc5ee', what: 'a feed may be left out for the session after a conflict halt', test: 'test/browser.test.mjs', check: /THE FIX \(conflict veto\)/ },
  { commit: 'fcbc5ee', what: 'under reader rules 5 a coin older than the finality depth leaves the set', test: 'test/senders.test.mjs', check: /THE FIX \(coins expire, reader rules 5\)/ },
  { commit: 'fcbc5ee', what: 'a record that pins no reader rules is read under version 1 if old, refused if new', test: 'test/senders.test.mjs', check: /THE FIX \(mandatory pinning\)/ },
  { commit: 'fcbc5ee', what: 'a device away more than a day signs under the two-node reference without a reset', test: 'test/lightclient.test.mjs', check: /THE FIX \(away recovers\)/ },
  { commit: '0cd5836', what: 'a private block the first node proves is not signed on before the second node confirms it (one signing predicate)', test: 'test/lane.test.mjs', check: /THE FIX \(signing predicate\)/ },
  { commit: '0cd5836', what: 'a record that pins no reader rules is refused however old, never read under version 1', test: 'test/senders.test.mjs', check: /THE FIX \(no silent version 1\)/ },
  { commit: '0cd5836', what: 'without Trusted Types the page writes through the same markup filter', test: 'test/browser.test.mjs', check: /THE FIX \(markup without Trusted Types\)/ },
  { commit: 'ff7fad9', what: "where the box shares the key's process, no order is signed unseen (no 'don't ask again'), in the page and the signer window", test: 'test/browser.test.mjs', check: /THE FIX \(no unseen signing in a shared process\)/ },
  { commit: 'ff7fad9', what: 'where the watchdog cannot stop a looping app (a shared thread), the login warning says so', test: 'test/browser.test.mjs', check: /THE FIX \(watchdog risk said\)/ },
  { commit: 'ff7fad9', what: 'under reader rules 6 a coin set over its cap loses its oldest coins at a ten-minute sweep', test: 'test/senders.test.mjs', check: /THE FIX \(coin cap, reader rules 6\)/ },
  { commit: 'ff7fad9', what: 'the floor margins (x2 / x4 / x8 / x16) refuse an honest chain only past 8 / 16 / 32 / 64-fold falls, 2.7 times the worst in the data', test: 'test/lane.test.mjs', check: /THE FIX \(margins from data\)/ },
  { commit: '8f025d4', what: 'a transaction an app marks as value-bearing is refused while both nodes come from the public resolver; a plain one still signs', test: 'test/browser.test.mjs', check: /THE FIX \(value on resolver nodes\)/ },
  { commit: '8f025d4', what: "a record's nodes count at once only if the record shipped in the page; any other record's wait like the person's pins", test: 'test/browser.test.mjs', check: /THE FIX \(record nodes\)/ },
  { commit: '8f025d4', what: "the page tells when its wallet's coin is not in the lane's coin set, and whether it can re-enter", test: 'test/browser.test.mjs', check: /THE FIX \(re-entry\): under reader rules 4 and later/ },
  { commit: '8f025d4', what: 'under reader rules 6 an evicted coin is seen as gone, and a re-entry makes the next order lane-intrinsic again', test: 'test/senders.test.mjs', check: /THE FIX \(re-entry\): under reader rules 6/ },
  { commit: '6181a9d', what: 'a value-bearing transaction needs two admitted pins, and the refusal points to the pin panel, not browser storage', test: 'test/browser.test.mjs', check: /THE FIX \(two pins\)/ },
  { commit: '6181a9d', what: 'an admitted pin is asked again at every lane check and dropped after three "no"s in a row', test: 'test/browser.test.mjs', check: /THE FIX \(pin re-check\)/ },
  { commit: '6181a9d', what: 'the page adds and shows pins in a panel (waiting with a countdown, admitted, failed)', test: 'test/browser.test.mjs', check: /THE FIX \(pin panel\)/ },
  { commit: '6181a9d', what: 'pins export as one line and import elsewhere, waiting a day again', test: 'test/browser.test.mjs', check: /THE FIX \(pin export\)/ },
  { commit: '6181a9d', what: 'inside another page\'s frame the page shows only a link that opens it directly', test: 'test/browser.test.mjs', check: /THE FIX \(frame guard\)/ },
  { commit: '6181a9d', what: 'a record pinning reader rules 3 or older gets a warning for the bar', test: 'test/browser.test.mjs', check: /THE FIX \(older reader rules\)/ },
  { commit: '6181a9d', what: 'the canvas record takes the strict default for senders (no "work")', test: 'test/browser.test.mjs', check: /THE FIX \(canvas record\)/ },
  { commit: '6181a9d', what: 'DNS from the box is taken as closed where the engine has Trusted Types, as leaking without them', test: 'test/browser.test.mjs', check: /THE FIX \(DNS by Trusted Types\)/ },
  { commit: '6181a9d', what: 'every kasia function the loader calls is defined (a Kasia send no longer throws)', test: 'test/browser.test.mjs', check: /THE FIX \(kasia send\)/ },
  { commit: 'b93ef35', what: 'value signs only when both nodes in use are admitted pins: a tab that connected with one pin (its second node from the resolver) refuses value after a second pin is admitted, and says to reload', test: 'test/browser.test.mjs', check: /THE FIX \(value on the nodes in use\)/ },
  { commit: 'b93ef35', what: 'a pin that returns a header without verboseData proving a chain block is not agreeing', test: 'test/browser.test.mjs', check: /THE FIX \(pin proof\)/ },
  { commit: 'b93ef35', what: 'a pin\'s "yes" counts only for a tip verified through another node, or one another node in use also has', test: 'test/browser.test.mjs', check: /THE FIX \(not its own word\)/ },
  { commit: 'b93ef35', what: 'under reader rules 7 an app is handed only orders the page would sign (2,000 bytes for every kind, no back or batch)', test: 'test/browser.test.mjs', check: /THE FIX \(reader rules 7\)/ },
  { commit: 'f0cc739', what: 'a chain tip frozen past the grace (60 s) holds the view (dimmed as possibly false), not only signing, with checks running or hung', test: 'test/lane.test.mjs', check: /THE FIX \(view hold\): a frozen tip/ },
  { commit: 'f0cc739', what: 'a work check required here and unavailable past the grace holds the view', test: 'test/lightclient.test.mjs', check: /THE FIX \(view hold\): the work check required/ },
  { commit: 'f0cc739', what: 'in the running app (hostLane), a frozen chain past the grace sets the view hold the page dims the app by', test: 'test/pruned.test.mjs', check: /THE FIX \(view hold, running app\): a chain frozen/ },
  { commit: 'f0cc739', what: 'in the running app, a required work check unavailable past the grace sets the view hold', test: 'test/pruned.test.mjs', check: /THE FIX \(view hold, running app\): a work check/ },
  { commit: 'f0cc739', what: 'the page dims a held app behind a banner (the loader and index.html)', test: 'test/browser.test.mjs', check: /THE FIX \(view hold, page\)/ },
  { commit: 'f0cc739', what: 'value is refused when two pins are admitted but the nodes in use are not given as a list (fails closed)', test: 'test/browser.test.mjs', check: /THE FIX \(value fails closed\)/ },
  { commit: 'f0cc739', what: 'the box lets no <a> or <area> exist (pressing a link made Chromium look its host up)', test: 'test/browser.test.mjs', check: /THE FIX \(links the pointer presses\)/ },
  { commit: 'b8a41d3', what: 'in a window another page opened, the page nulls the opener and builds no wallet, login or app', test: 'test/browser.test.mjs', check: /THE FIX \(opener guard\)/ },
  { commit: 'b8a41d3', what: 'a transaction its record does not mark counts as value-bearing unless the record opts out (lane.plain, or lane.value listing kinds)', test: 'test/browser.test.mjs', check: /THE FIX \(value by default\)/ },
  { commit: 'b8a41d3', what: 'the canvas record opts out of value explicitly (it grants nothing of value)', test: 'test/browser.test.mjs', check: /canvas record opts out explicitly/ },
  { commit: 'b8a41d3', what: 'the value refusal asks for two nodes run by different operators', test: 'test/browser.test.mjs', check: /run by different operators, saying the page/ },
  { commit: 'f76d320', what: 'the nodes of a shipped record serve reading only: value on two of them is refused and the bar does not call them pinned', test: 'test/browser.test.mjs', check: /THE FIX \(record nodes are for reading\)/ },
  { commit: 'f76d320', what: 'the nodes of a record admitted after their day still never count for value', test: 'test/browser.test.mjs', check: /THE FIX \(admitted record nodes are for reading too\)/ },
  { commit: 'f76d320', what: 'two pins on one host do not count as two nodes for value', test: 'test/browser.test.mjs', check: /THE FIX \(distinct hosts\)/ },
  { commit: '85c244d', what: 'a lane.value list no longer makes the kinds it leaves out plain: only lane.plain or lane.plainKinds does', test: 'test/browser.test.mjs', check: /THE FIX \(a value list fails closed\)/ },
  { commit: '85c244d', what: 'run by path at a gateway, the page flags a wallet an old version saved on that shared origin and offers to remove it', test: 'test/browser.test.mjs', check: /THE FIX \(old wallet on a shared origin\)/ },
];

const git = (args, opts = {}) => { const r = spawnSync('git', args, { cwd: ROOT, maxBuffer: 1 << 30, ...opts }); if (r.status) throw new Error('git ' + args.join(' ') + ': ' + String(r.stderr)); return r.stdout; };
/** Unpacks `rev` (or only `paths` of it) into `dir`, over whatever is there. */
function unpack(rev, dir, paths = []) {
  fs.mkdirSync(dir, { recursive: true });
  const tar = git(['archive', '--format=tar', rev, ...paths]);
  const r = spawnSync('tar', ['-x', '-f', '-'], { cwd: dir, input: tar, maxBuffer: 1 << 26 });   // no path argument: GNU tar reads "C:" as a host
  if (r.status) throw new Error('tar: ' + String(r.stderr));
}
/** Runs `test` in `dir`; returns { ok, fail, stopped, out } for the lines matching `check`. */
function run(dir, test, check) {
  const r = spawnSync(process.execPath, [test], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 15 * 60000 });
  const lines = String(r.stdout || '').split(/\r?\n/).filter(l => check.test(l));
  return { ok: lines.some(l => l.startsWith('ok')), fail: lines.some(l => l.startsWith('FAIL')), stopped: !lines.length, err: String(r.stderr || '').trim().split(/\r?\n/).find(l => /Error/.test(l)) || '' };
}

function main() {
  const want = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const fixes = FIXES.filter(f => !want.length || want.some(w => f.commit.startsWith(w)));
  if (process.argv.includes('--list')) {
    for (const f of fixes) console.log(f.commit + '  ' + f.test.padEnd(26) + f.what + '\n         old: git worktree add ../old ' + f.commit + '^ && git -C ../old checkout ' + f.commit + ' -- test && node ' + f.test + '   (the check ' + f.check.source.slice(0, 60) + ' FAILS)');
    return 0;
  }
  const base = path.join(ROOT, '.oldcode');
  let bad = 0;
  try {
    for (const f of fixes) {
      const full = String(git(['rev-parse', f.commit])).trim(), parent = String(git(['rev-parse', f.commit + '^'])).trim();
      const oldDir = path.join(base, full.slice(0, 7) + '-old'), newDir = path.join(base, full.slice(0, 7) + '-fix');
      if (!fs.existsSync(oldDir)) { unpack(parent, oldDir); unpack(full, oldDir, ['test']); }   // the old code, with the fix's tests
      if (!fs.existsSync(newDir)) unpack(full, newDir);
      const before = run(oldDir, f.test, f.check), after = run(newDir, f.test, f.check);
      const failedBefore = before.fail || (before.stopped && !before.ok);
      const pass = failedBefore && after.ok && !after.fail;
      if (!pass) bad++;
      console.log((pass ? 'ok   ' : 'FAIL ') + f.commit + ' ' + f.what + ': on ' + parent.slice(0, 7) + ' (its parent) '
        + (before.fail ? 'the check FAILS' : before.stopped ? 'the test stops before the check' + (before.err ? ' (' + before.err.slice(0, 100) + ')' : '') : 'the check PASSES (not a regression test)')
        + '; on ' + f.commit + ' ' + (after.ok && !after.fail ? 'it passes' : 'it does NOT pass'));
    }
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
  console.log(bad ? bad + ' claim(s) not reproduced' : 'every "fails on the old code" claim reproduced (' + fixes.length + ')');
  return bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
