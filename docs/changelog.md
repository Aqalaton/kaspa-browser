# Changelog

What changed in the Kaspa Browser between drafts of its paper, review round by review round. Commits after `41be657` are not yet on GitHub;
the paper's Appendix B says which claims rest on them. Newest first.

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
