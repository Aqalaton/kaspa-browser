# Changelog

What changed in the Kaspa Browser between drafts of its paper, review round by review round. Commits after `41be657` are not yet on GitHub;
the paper's Appendix B says which claims rest on them. Newest first.

## Round 14 (1 Dec 2026): `7e4bd19` and the commit adding this entry

- **Reader rules 3, a bounded coin set** (`src/lane/readerrules.js` coinOutputs, `replay.js`): an output joins the set of lane coins only if
  it is a plain Schnorr key worth at least 0.1 KAS, among the first four that qualify in its transaction, and the set empties when a new
  stretch begins (KaspaVerse's rule). Under 1 and 2 every plain output of every lane transaction joined for good, up to some 1,270 a
  transaction. A reader now holds at most four coins (about 370 bytes each) per lane transaction of the current stretch. Version 3 is the
  current one; 2 stays selectable. The canvas pins 3: its rules read t, a and o only, and a does not depend on the version.
- **Kasia off by default in every engine** (`engine.js` kasiaWarning, `loader.js` kasiaAllowed): Firefox's closed DNS does not stop an app
  that holds the inbox from carrying it out a few bits at a time in transactions. On per app (that version of its code) after a warning.
- **A reset is what an attacker wants** (`reference.js` lockoutEvidence, resetForEvidence, scheduleReset, applyDueReset; `host.js`
  onLockout; `loader.js`): Reset chain checks resets at once only on evidence the page checks itself (an anchor older than nodes keep, by the
  device's clock: forgets the anchor only; tips both nodes know more than four times easier than the floor, seen within the hour: forgets
  the basis only), and otherwise schedules a full reset a day later, cancellable from the bar. The dialog shows the evidence and says that a
  reset is what an attacker would want; the bar shows what was reset, when and why.
- **The signature check stays** for orders whose coin the lane fixes: it is redundant only under A2, and by default two nodes of one attacker
  can show a branch whose tips commit to transactions no honest node validated (comment in `lanefeed.js`). Replay and flood figures unchanged.
- `tools/old-code-check.mjs`: the six claims of `7e4bd19` (31 in all).
- The paper: the default-configuration guarantee leads, in KAS (block rewards of 1 Dec 2026 from the public indexers); the flood priced in
  bytes; a worked attack; exact KaspaVerse comparisons (throws, branch prices, reset, shared code); the separate-origin loader as the design's
  direction; Van Acker et al.'s catalogue mapped to the leak probes.

## Round 13 (1 Dec 2026): `d1093d2`, `eac31d4`

- **No signing on unproven history.** `host.js` historyHold: while a stretch no node could prove feeds an app's state, nothing is signed for
  it, unless its record says `lane.unprovenHistory: "tolerate"` (the canvas, whose rules grant nothing by sender) or the user confirms a held
  warning for that opening of the app (`index.html` #warn). Before, S4's "a state a clean check covers" ignored older stretches, which a feed
  can drop or invent, with c = 1 orders signed by its own keys.
- **Reader rules versioned** (`src/lane/readerrules.js`): the order refusals, limits and c rule are a set with a version; a record pins
  `readerRules` (canvas: 2). Version 1 (c over the whole lane) stays selectable; an unknown version is refused before the app runs; an unpinned
  record gets the current one, marked in the bar. S3 now holds between browsers applying the same version.
- **Kasia off where DNS leaks** (`engine.js` boxLeaksDns): Chromium, and WebKit (not measured); the user can turn it on per app version after a
  warning. On in Firefox. **Kastle no longer offered** at login (`extsigner.js` offeredExtensions; developer flag `kb.dev.kastle`).
- **Refusals first**: a lane transaction no reader takes as an order (not an order, too long, an engine kind) is passed on without a signature
  check, previous transaction or mining proof (`lanefeed.js` checkTx, `replay.js`): junk costs a reader its id (0.14 ms), not a check (7 ms).
- **Who says a block is pruned** (`lanefeed.js` provenAt): by its DAA score against the verified tip and Kaspa's 30-hour pruning depth, or
  either node's pruning point if older. A lying first node naming a recent block as its pruning point turned a made-up recent stretch from a
  halt into "unproven".
- **WebAssembly verifier measured** (`tools/sigcheck-bench.mjs`): the SDK's Schnorr verify is about 11 times faster (0.67 ms against 7.2 ms)
  but verifies only messages it hashes itself, not a transaction's signature hash: not usable as shipped, not switched.
- `tools/old-code-check.mjs`: seven new claims; all 25 reproduced.
- **Paper.** New title (no "by name": the names are a fixed list); a 220-word abstract in standard terms (user, sandbox, transaction; a
  glossary for the rest); the archive forgery is one private header, W/4, not W/2 (the parent header is checked only for its own work, so it
  can be a real block); the archive format described in full (section 6.1); DNS leads the leak results; the page's `'unsafe-inline'` and the
  separate-origin alternative; the sandbox-to-page message interface; replay named the central cost (sections 5, 15); W priced as about one
  block reward; section 16.1 renamed a header-chain work check, with default-setting costs first (W/4 a block between checks; 15 W an hour
  between checks, 9,000 W an hour through one); Daian et al. [70] for front-running; why KaspaVerse drops a throwing order and the browser halts.

## Round 12 (1 Dec 2026): paper only, no code change

- **What is guaranteed, and when.** The abstract now says what holds with no assumptions (nothing beyond what Kaspa gives someone reading
  their own node), under A1, and under A1 and A2; by default the page's server and the resolver are trusted, and a false state costs 0.94 W an
  hour (17 ASIC-minutes an hour on mainnet).
- **Old history.** S3, the claim and the abstract are limited to stretches whose last block nodes still keep; two readers on different feeds can
  disagree about older stretches unawares; the registry's fallback start list makes its signer trusted.
- **The flood, priced.** Kaspa's minimum relay fee is 100 sompi a gram (rusty-kaspa mempool default). A minimal lane order, `{"t":"a"}` with one
  input, its change and compute budget 10, has a mass of 1,640 g (SDK `calculateTransactionMass`, testnet-10 and mainnet alike): 0.00164 KAS.
  At about 10 ms a signature check, each 360,000 orders, about 590 KAS and two minutes of full blocks, add an hour to every later first load.
  The flood joins the key in the page and A2 as a mainnet blocker. A canvas order (1,764 g) pays 196,400 sompi at the minimum rate with the
  sender's 20,000 margin, about 0.018 KAS at the cap of ten times the minimum.
- **Confinement.** DNS in Chromium is an open channel, and an app holding `kasia` or `store` can send what they hold at once; no engine gives
  both closed DNS and a separate process.
- **Precision.** An app's order pays only the person's wallet; the registry, which would need paying orders, is designed, not built. W is one
  block's work at the chain's measured difficulty. Section 6.6 states its model (two nodes, one honest; the 30 s, 60 s and 6 min bounds; a node
  "knows" a header when it returns it) and its step (ii) per honest node. Re-signing orders over a day old costs W/4 for the mining block plus
  W/4 per lane block touched. A source naming another coin: a feed's own check drops it; in the replay the order is not played, the app halts,
  a feed is blamed and skipped on reload (untested). New: a terms table, a status table (section 16), a privacy section, and ordering is not
  fairness (section 7). Sections 13 to 16 renumbered 14 to 17.

## Round 11 (1 Dec 2026)

- **A throw is a fork.** `src/browser/client.js`: the first throw while an app's rules apply orders stops its state and tells the browser
  (`diverged`); `host.js` halts the app as on a failed check, signing nothing more for it. Apps built before this (the canvas on Arweave) still
  go on after a throw.
- **Fresh orders.** `src/chain/lanefeed.js` FRESHNESS, `host.js` `waitSignable({ fresh })`: an order whose kind the record lists in `lane.fresh`,
  or that the app sends with `{ fresh: true }`, waits for a check at most 15 s old with both nodes' verified tips within 100 DAA (about 10 s)
  and nothing newer in the lane. A clean check alone tolerated the second node a minute ahead, and a withholding feed for about 30 s.
- **Signing dialogs cannot be clicked through** (`src/browser/arm.js`): Sign, Allow and Seal, and the signer window's Sign and checkbox, are
  held until 600 ms after the dialog appears and after the pointer last came onto it (or the window regained focus), and until the pointer has
  moved on it or Tab was pressed. "Don't ask again" takes a second, separate button. The signer window no longer focuses Sign.
- **The light client stays required once verified on this device** (`lightclient.js` EVER VERIFIED): before, an anchor over a day old made it
  optional, so two nodes of one attacker could serve too little work and bring the two-node reference back for signing. Reset chain checks is
  the deliberate way back.
- **All grants together** (`grant.js`): one total per tab and per signer window over every "don't ask again" grant (10 a minute, 200, 1 test
  KAS of fees). The signer window's grants are per lane, kinds sharing one budget, as the page's are per app.
- **Checked signatures remembered** (`sigcheck.js`, `src/browser/sigmemo.js`): a reload does not verify again a signature it verified before
  (keyed by a hash of message, key and signature, in IndexedDB), about 25 times faster for those checks; answers never change.
- A feed that credits an order to a coin other than the lane output it spends is now blamed as the feed (skipped for an hour on reload).
- `tools/canvas-determinism.mjs`: the canvas's rules give the same state in Node 22, Chromium 159, WebKit and Firefox 161.
- DNS from the box re-measured in Chrome for Testing 159.0.8154.6 (built-in and system resolver): all four hints still look names up.
- The paper's title now says the browser checks orders, not state; the default setup's trust is stated first.

## Round 10 (1 Dec 2026): `a8179f8`, `d4c413d`, `edd40d4`

- Too little work since the anchor makes the light client unavailable, not refused (an honest fall in hash rate looks the same); a fall it
  verified moves the basis at once.
- Reset chain checks: removes the basis, the light client's anchor and skipped feeds, never the wallet.
- The bar marks nodes named by the public resolver as not independent.
- The box turns DNS prefetching off (stops lookups in Firefox 161, not in Chromium).
- `tools/keepalive.mjs` (built, not run), `tools/old-code-check.mjs`, `tools/sigcheck-bench.mjs`.

## Round 9 (1 Dec 2026): `4370fcf`, `8232d43`, `a632d63`, `60a5b87`

- `c` (lane-intrinsic) counts only coins made in the same stretch: a feed dropping an old stretch had changed it for recent orders.
- A silent first node no longer switches the light client off (it asks the second node), and signing waits while it could verify.
- The basis hardens at most double a day however often it is updated: a 64-fold lockout takes six days.
- Kastle offered last, marked not recommended, behind a warning and a second click; the Firefox leak run in `tools/ff-leaks.mjs`.

## Round 8 and earlier (30 Nov to 1 Dec 2026): `f377701`, `1d0733f`, and the published `113f182` and before

- Senders: every unverified input needs a mining proof, with the parent path and proof levels; every signature hash type and push form.
- State rules grant only by `c` (`ruleSender`); `p` is for showing people.
- The published check: every node but the source is asked whether a mining block was published, silence counting after five minutes.
- The second node must hold the block proven a check before (step 1b).
- Tips count toward the reference only if both nodes know them (one node can no longer raise it with an inflated header).
- A reorganisation deeper than remembered halts; the floor stops at sixty days, with a basis kept.
- Built since and not deployed: the header light client, the signer window and extensions, the page check (`docs/light-client.md`,
  `docs/signer.md`, `docs/page-verify.md`).
