# Changelog

What changed in the Kaspa Browser between drafts of its paper, review round by review round. Commits after `41be657` are not yet on GitHub;
the paper's Appendix B says which claims rest on them. Newest first.

## Lane archive on GitHub (2 Dec 2026)

- **Archives in a git repository** (`lanearchive.js` createGithubArchiveReader, `tools/archive-github.mjs`): a record may list
  `{ index: "https://raw.githubusercontent.com/<owner>/<repo>/<branch>/lanes/<subnetwork id>/index.json", by: [...] }` in `lane.archives`.
  Only raw.githubusercontent.com is read (the page's policy sets no connect-src, so nothing else changes there). The index only lists items;
  each is opened and checked as one from Arweave, and its file must hash to the id the index gives. Its `seen` block is passed on as a feed
  passes on its newest chain block, so a lane with only an archive reads on from a block nodes keep. The Arweave and GitHub readers share one core.
- **Unproven items** (`end: null`): for blocks no node keeps any more no lane proof can be had; such an item is read with its blocks
  checked as a feed's and nothing more, and the lane checks mark its history unproven.
- The free archive is github.com/kaspabrowser/lane-archive (no Pages). It holds the retired first canvas lane's 16 paints.
- Tests (`test/archive.test.mjs`, on that real history): a GitHub-served archive is read, a tampered item is refused (file, index, key), and
  a lane whose feed is down and whose start nodes no longer keep opens from the archive alone with its history marked unproven.

## Round 25 (1 Dec 2026): `85c244d` and the commit adding this entry

A code-checked final review ("close, not ready") with one blocking disclosure.
- **Old Arweave copies share one origin with every Arweave upload** (disclosure; `site-versions.json`, README). Checked 1 Dec 2026: the
  four mainnet copies before 1299f63 (8113e68 twice, fff4124, b4ab9ac) are served by arweave.net at `arweave.net/<id>/` with 200 and no
  redirect, so they run on arweave.net's origin; turbo-gateway.com and ar-io.dev redirect every id to its own subdomain. Their code has
  neither the move to a sandbox subdomain nor the refusal to save on a shared origin (both from 1299f63), and saves the wallet in that
  origin's storage: any Arweave page opened at arweave.net can copy it and try passwords offline, or open the old copy and read the phrase
  as it is typed, which is full key theft. All six versions before 1299f63 (the two on ar.io's testnet too: their code does not protect
  itself) are marked `"unsafe"`; README says not to use them and to treat a key used on one as exposed.
- **An old wallet on a shared origin is flagged** (`login.js` oldSharedVault, `loader.js`): the only moment newer code is on that origin is
  when it is opened by path, before it moves. There it now looks for a wallet an old version saved, says the key is exposed, and offers to
  remove the copy so later pages cannot take it. A copy already taken cannot be called back.
- **A value list fails closed** (`host.js` isValueOrder): `lane.value: ["pay"]` made every other kind plain, so a kind added later signed on
  the resolver's nodes. Now a kind is plain only if the record names it so (`lane.plain: true`, or `lane.plainKinds`); `lane.value` can only
  add. No shipped record used a value list (the canvas says `lane.plain: true`).
- **The opener guard stops a naive `window.open()` only** (`tools/opener-probe.mjs`, Chromium, WebKit, Firefox 161): an opener can cut
  `window.opener` before sending the window here (the guard sees nothing; Firefox then still lets the opener navigate the running page, Chromium
  and WebKit refuse), and in every engine a popup opened before its opener's tab went to the browser can send that tab anywhere. No sound
  check exists in the page (referrer, `window.name` and history length are the attacker's to set); the fix is a COOP header, which neither host
  lets the page send. `frameguard.js` and README say so.
- **SDK build outside this machine** (`.github/workflows/sdk-build.yml`, run by hand only, not run yet): builds ac49c50 on Ubuntu with the
  pinned toolchain and prints its hashes next to the shipped ones; `docs/sdk-build.md` says a byte-identical result is not expected across
  hosts.
- Paper: the abstract leads with "in practice, run or trust your own node"; the summary box replaced by a one-page plain threat model; the
  version table cut to status by version, the commit-by-commit list moved to an appendix; the attack table split into safety and liveness;
  old copies called full key theft; one route for the coin-set cost; the opener claim narrowed; the watchdog not armed for the deployed
  canvas; "different hosts" means different names; wall-clock and DAA checks stop only headers mined long ahead.
- Tests: two new "fails on the old code" claims (86 in all, `tools/old-code-check.mjs`).

## Round 24 (1 Dec 2026): `f76d320`, `1837490` and the commit adding this entry

A code-checked final review ("close to ready") with two blocking items.
- **Record nodes serve reading only** (`host.js` valuePins, pinnedNodes, nodeSourceNote, valueRefusal; `loader.js`): a record's nodes,
  shipped in the page or admitted from elsewhere, counted as pinned for value, so a shipped record naming two nodes of one operator enabled
  value signing with no action by the person, no day's wait, no agreement check, and the bar read "both nodes pinned". Now the value gate is
  given only the person's own admitted pins, the two nodes in use must be on different hosts (one host at two ports or paths is one node),
  two admitted pins of the person's own replace the record's nodes for the connection, and the bar and the Nodes panel tell the record's
  nodes ("used for reading; value needs two nodes you pinned") from the person's.
- **The SDK built from the public PR head** (`docs/sdk-build.md`): `public/kaspa/` was an unreproduced local build of `00db3af`. It is now
  built from `ac49c50`, the head of rusty-kaspa PR 1178, in a clean LF checkout with remapped paths (no builder path embedded); two builds in
  different directories were byte-identical (`kaspa_bg.wasm` `903b030d...`, `kaspa.js` `7e7d3b47...`). `checkProof` (`lanefeed.js`) takes
  ac49c50's form: `seqCommit` from the header the page verified, no `blockHash`; a call without a verified seq commit is refused.
  `test/lane.test.mjs` verifies a real proof from a released testnet-10 node (`test/fixtures/lane-proof-tn10.json`) and three tampered ones.
  The staged mainnet layout (SDK in 100 KB gzip pieces) opened `canvas.kaspa` live with lane proofs ok in Chromium; every host Chromium's
  net log saw in that session was the resolver's, the feed's, arweave.net or the local server.
- Paper: A8 rewritten (commit, toolchain, hashes); the record-nodes rule in the abstract, the box, 6.4 and 7; one halt bound, worst case
  included (30 s, a minute, six minutes; the view hold's first minute; up to 45 s for the work check); no deployment exercises S2 or S3 yet;
  the conclusion says A2 is out of reach in practice; the deployed key shares a site with every Arweave page in every engine; the 32 probes
  a lower bound; the unit W renamed BW; grants cap bytes per grant, not per tab; footnote and glyph fixes.
- Tests: three new "fails on the old code" claims (84 in all, `tools/old-code-check.mjs`).

## Round 23 (1 Dec 2026): `b8a41d3` and the commit adding this entry

A review that checked the paper against the code found two blocking holes and called the paper very hard to read.
- **Not in a window another page opened** (`frameguard.js` refuseOpened, called by `loader.js` right after the frame guard): a page that
  `window.open()`s the genuine copy keeps a handle to its window and can send it to a lookalike asking for the phrase after the person
  logged in; once the window has moved nothing of the page is left to warn. Now, in a window whose `window.opener` is set, the page nulls
  it and builds no wallet, login or app, saying to open it from an address typed or bookmarked. Links on other sites open it with no opener
  (`target="_blank"` implies `noopener` in every current engine). The signer window keeps its opener: it answers only that window.
- **Value by default** (`host.js` isValueOrder): an unmarked transaction counted as plain, so an app that moves value but did not say so
  signed on the resolver's nodes. Now every transaction counts as value-bearing unless the record opts out, `lane.plain: true` or
  `lane.value` listing the kinds that do (an empty list: none). The canvas record says `lane.plain: true` (it grants nothing of value), so
  it still paints without pins; `tools/publish-app.mjs` keeps a record's lane policy (`plain`, `value`, `fresh`, `unprovenHistory`) when
  it republishes. The refusal asks for two nodes run by different operators, saying the page can only check they are different addresses.
- Stale comments: `headers.js` and `sigcheck.js` named game orders, `witness.js` and `online.js`, none of which exist here.
- Paper: the guarantees stated once, in one box that defines S1 to S5 (S5 now says which half holds by default), with the plain-words
  overview inside it listing the three cases where what the page shows may be false; the abstract rewritten for a newcomer, commit ids
  moved out of the abstract, the box, Table 1 and the body into Table 2 and Appendix B; A9 (timing) added, and "a prefix of those the chain
  accepted" defined under reorganisations; the worked attack under the new default; the work check's 9,000 W an hour set beside what a pool
  above a quarter of the hash rate pays; the one-transaction halt said to be general (the canvas's rules never throw); quick-tunnel
  restarts force a new version and a phrase retyped; Trusted Types' `default` policy explained; SVG links covered, pasted links open;
  the terms table and Table 1 re-set.
- Tests: four new "fails on the old code" claims (81 in all, `tools/old-code-check.mjs`). Local leak run (Windows, Playwright 1.65.1,
  Node 22): Chromium 23 of 23 held.

## Round 22 (1 Dec 2026): `f0cc739` and the commit adding this entry

The last fix round before publishing: a review that checked the paper against the code found one blocking item.
- **The view hold** (`host.js` createViewGuard, VIEW_GRACE_MS; `lanefeed.js` stats.movedAt; `loader.js` showViewHold; `index.html`
  `#viewheld`): a chain that stopped moving, a tip held by the wall clock and a required work check that could not verify held signing
  only, and the app went on showing its last state as current. Two nodes of one attacker could mine the few headers a false lane needs once,
  stop, and show it for as long as anyone looked; one such branch served every visitor they eclipsed. Now, past 60 s of any of the three, the
  app's frame is dimmed and inert behind a banner ("what this app shows may be false"), the bar says NOT CURRENT, and nothing is signed;
  the last state shows only behind the banner. Judged every second on its own timer, on the page's clock, so a check that hangs counts too.
- **Value fails closed** (`host.js` valueRefusal): two admitted pins but no list of the nodes in use now refuses, never judges the count.
- **No link to press in the box** (`fetch.js` LINKS THE POINTER PRESSES): Chrome 157 and Edge 134 looked a link's host up on pointerdown
  from inside the box (`tools/dns-leaks.mjs` anchorPress: LEAKED; a capture listener removing the href came too late). The box now lets no
  `<a>` or `<area>` exist, as no `<link>`: the seal, createElement, the string sinks and `execCommand("createLink")` refuse them. Resting the
  pointer on a link made no lookup from a frame. `test/leaks.html` has hover and press probes (ports 5300-5308) and `leak-ci.mjs` moves
  the pointer; Playwright's headless Chromium makes no such lookups at all, so only `dns-leaks.mjs` with a real Chrome or Edge shows them.
- Paper: an hour's price now buys a branch kept moving past the checks; a frozen one is shown a minute a load for one header mined once,
  then dimmed (abstract, guarantee box, Table 1, 6.3, 6.4's table, 6.6, the worked attack, 16.1, the conclusion, Table 2's new row);
  pinned is not independent (A2: two addresses, not two operators; the day protects nothing against one operator who runs both); the
  attacker chooses the version (front matter, abstract); S2's caveats at S2; the resolver's sixteen hosts (`Resolvers.toml`) and the
  fee floor (`mining/src/mempool/config.rs` line 20, set by Toccata) cited; commit ids moved from the front matter to Table 2 and
  Appendix B; W defined before use; links in section 4 and Appendix A.
- Tests: seven new "fails on the old code" claims (77 in all, `tools/old-code-check.mjs`). Local leak run (Windows, Playwright 1.65.1,
  Node 22): Chromium 23 of 23 held, the two anchor probes no signal there; `dns-leaks.mjs` in Chrome 157 and Edge 134: the press leaked
  from 339f86a's sandbox, held in f0cc739's.

## Round 21 (1 Dec 2026): `b93ef35` and the commit adding this entry

A review that checked the paper's claims against the code. Not in any Arweave copy yet (the newest, cf3d149, lacks it).
- **Two pins for value means the two nodes in use** (`host.js` valueRefusal `nodes`, THE NODES IN USE; `loader.js` nodesInUse): the count
  of admitted pins was read at signing time, but the nodes are connected once a tab, and with fewer than two pins `connectWitness` takes the
  second from the resolver. A tab opened with one admitted pin signed value once a second pin's day passed, still checked against the
  resolver's node. Now both nodes in use must be admitted pins, and two different nodes (`sameNode`); otherwise the refusal says to reload,
  and the bar says so too. The check runs again right before signing.
- **A pin's agreement is not its own word** (`host.js` pinVerdict, pinAnswer; `lightclient.js` status().tip.from; `loader.js` checkPins):
  a bare header counted as "yes"; now only a block whose `verboseData.isChainBlock` is true. And once both nodes in use are pins, the light
  client's tip came from them: a pin's "yes" now counts only for a tip verified through another node, or one another node in use also holds
  (each node asked once a round). Against an operator who runs both pins the day's wait stays the main guard; the paper says so.
- **Reader rules 7** (`readerrules.js`, current; `replay.js`): an app is handed only orders the page would sign, at most 2,000 bytes for every
  kind, a kind of the page's form, none of the kinds the page refuses (`APP_REFUSED_KINDS`, now shared with `protocol.js`). Under 1 to 6 a
  `back` order had no size cap and `batch` 4,000 bytes. 6 stays selectable; the canvas stays on 3. The lane feed still checks senders of the
  larger superset (costs only).
- Paper: costs given once per kind of visitor (a device whose work check is required pays 15 W an hour between checks, 9,000 past one;
  0.94 W an hour stays the worst case, a first visit to a build in its second month); old Arweave copies listed, 1299f63 included, and a
  Table 1 row for a link to one; S4 says "no network but the lane"; Safari's DNS inferred, not measured; one site for every upload on a
  gateway; what readers can read (ac49c50) versus the shipped binary (00db3af); a plain-language overview; the worked attack's lesson;
  footnote 2's settling experiment; commit ids instead of round numbers.
- Tests: four new "fails on the old code" claims (70 in all, `tools/old-code-check.mjs`). Local leak run (Windows, Playwright 1.65.1, Node
  22): Chromium 23 of 23 held.

## Round 20 (1 Dec 2026): `6181a9d` and the commit adding this entry

The first neutral review that could read the public code.
- **A pin panel** (`host.js` THE PIN PANEL, pinRows, addPin, removePin; `loader.js` showNodes; the **Nodes** button): pins are added and
  removed in the page and shown waiting (with the day's countdown), admitted, or failed with the reason; the panel warns never to paste
  anything into the console. Before, the value refusal told people to edit `kb.nodes.<network>` in the developer tools: the very script a
  phisher would hand out. The refusal and the bar now point to the panel.
- **Export and import of pins** (`host.js` exportPins, parsePins, importPins): one line, `kaspa-pins <network> <addresses>`. Pins and the
  difficulty basis live in per-origin storage, and every Arweave version is an origin of its own, so they are lost at each new version; the
  panel says so. An import takes addresses only, so imported pins wait a day again.
- **Two pins for value** (`host.js` VALUE_PINS): with one admitted pin the second node still came from the resolver.
- **A pin is checked at every lane check** (`host.js` recheckPins, pinVerdict, PIN_STRIKES; `loader.js` checkPins): every pin, waiting or
  admitted, is asked whether it has the light client's verified tip of the round before as a chain block; three "no"s in a row fail it for
  good, and if it was one of the two nodes in use nothing more is signed until a reload. Before: asked once a page load, a "yes" for good.
- **Frame guard** (`frameguard.js`): inside any frame the page shows only a link that opens it directly. The page's policy is a meta tag,
  which cannot carry `frame-ancestors`, and GitHub Pages and Arweave gateways let it set no headers.
- **Older reader rules said on the bar** (`readerrules.js` oldRulesWarning): a record pinning 1 to 3 gets a warning (senders may be forged,
  memory unbounded); S3 needs 4 or later. The canvas shows it.
- **Canvas record** (`public/names.json`): `senders: "work"` removed; reader rules stay 3. Its rules 2 build is not in `dist-apps/`
  (`dist-apps/canvas.html` is the 29 Nov build, `ebb77b43`) and a record must name an Arweave id, so moving it to reader rules 4 needs an
  upload. Residual: its published cooldown still reads the sender of every paint, so a re-signed copy proven at the linked or node level
  can name another painter (S3 for the canvas holds only under A5).
- **DNS by Trusted Types** (`engine.js` boxLeaksDns, processRisk `trustedTypes`): false where the engine has them (no `<link>` can exist in
  the box since `8db0022`; `tools/dns-leaks.mjs` saw no lookup from the box in Edge 134 and Chrome for Testing 159), true without them
  (Firefox before 148, Safari before 26) and in engines not recognised. Kasia stays off by default (transactions carry bits).
- **Kasia sends threw** (`loader.js`): `kasia.send` called `kasiaDnsOk`, removed in `7e4bd19`; it now checks `kasiaOn`.
- **SDK provenance** (`docs/sdk-build.md`): the shipped `kaspa_bg.wasm` matches a local build of PR 1178 at `00db3af` (24 Nov), not
  `ac49c50`; a rebuild recipe is written down, not run.
- Tests: nine new "fails on the old code" claims (66 in all, `tools/old-code-check.mjs`). Local leak runs (Windows, Playwright 1.65.1):
  Chromium 23 of 23 held, WebKit 18 of 18; Playwright's Firefox does not start on this machine.

## CI leak tests (1 Dec 2026): `8db0022` and the commit adding this entry

- **No `<link>` in the box** (`fetch.js` NO_HINTS, LINK_TAG, appCsp): the leak tests in CI (runs 46543235539 and 46659547594, Playwright's
  Linux builds) found WebKit 27.2 opening the TCP connection of a `<link rel=preconnect>` from the box, past the policy; reproduced in WSL
  by the markup, by script and by seven other ways of making a link. The seal refuses a link tag; `createElement`, `createElementNS` and
  `DOMImplementation.createDocument` refuse the name; HTMLLinkElement and XSLTProcessor are deleted; the app's policy requires Trusted Types
  and allows only the box's "default" policy, which refuses link tags (also namespaced ones and XML entity declarations); `execCommand`
  insertHTML and `setHTML` / `parseHTML` are wrapped. It also stops the DNS lookups such hints made in Chromium (`tools/dns-leaks.mjs`:
  none from the box in Edge 134 or Chrome for Testing 159 on Linux, all four before).
- **WebTransport and WebSocketStream deleted.** CI's Firefox "LEAKED webTransport" was the no-policy run's QUIC datagrams, which Firefox
  resends after the frame is gone, counted at the one UDP port all three runs shared; each run now has its own block of ports
  (`leak-logger.mjs` 5260-5289), and with them neither the old box nor the new one sends any.
- New probes: preconnectMarkup, preconnectPaths, hoistHints, cssLink (32 in all). Not yet confirmed by CI (unpushed).

## Round 19 (1 Dec 2026): `8f025d4` and the commit adding this entry

- **Value needs a node you chose** (`host.js` isValueOrder, valueRefusal; `loader.js`; `client.js` `send(o, { value: true })`): a
  transaction whose kind the record lists in `lane.value`, or that the app sends as value-bearing, is refused while no node is pinned (both
  nodes from the public resolver, whose operator can show a chosen visitor a false state for at worst 0.94 W an hour), with a message to pin
  one. It also waits for a fresh state. Plain transactions still sign, under the bar's warning.
- **Record nodes admitted unless shipped in the page** (`host.js` recordPins, waitingPins, RECORD_PINS_SEEN_KEY; `loader.js` SHIPPED): a
  record's nodes count at once only when the record came in the page's own `names.json`; a record from anywhere else (the registry, once
  built) has its nodes wait a day and agree with the chain the work check verified, as the person's pins do. The bar names them meanwhile.
- **Re-entry** (`host.js` reentryNeed; `replay.js` hasCoin; `sender.js` reenter, coin): under reader rules 4 and later the page sees when its
  wallet's coin is not in the lane's coin set (never made in the lane, expired, or evicted), so its next transaction would count for nobody.
  Before a value-bearing transaction it first sends a lane transaction with an empty payload (no app sees it) whose change the transaction
  then spends; before any other it says so on the bar. With an outside signer it asks the person to send another transaction first.
- **Masses checked against rusty-kaspa v2.1.0** (01b532e8; `readerrules.js` comment): a lane transaction making four 0.1 KAS coins from
  one input has a compute mass of 3,374 grams (0.0034 KAS at the minimum fee) but a KIP-9 storage mass of about 400,000, four-fifths of a
  block's 500,000 storage limit: nodes take it (their only per-transaction limits are the block limits; the 100,000 standard limit is the
  SDK generator's at that tag, 500,000 since), one a block, last in line. Spending the four outside the lane: 4,978 grams (0.0050 KAS).
  Four inputs to four outputs avoid the storage mass (6,622 + 6,214 grams). Eviction now costs some 105 KAS to fill the set, 26 KAS a wave
  (was "about 40 KAS": the out-of-lane spends were left out).
- The paper: one "What is guaranteed" box after the abstract (by default, worst case a first visit to a build in its second month, W/64
  headers, 0.94 W an hour, 0.15 KAS a five-minute session; with a pinned node; with the page check); false confirmations of the user's own
  transactions under an eclipse; viewing never waits; section 6.6 as an informal security argument with what is not modelled; guarantees by
  deployed version (Table 2); S5 split from S4; the phrase retyped per version as its own section; the covert channel's rate; related work
  (privilege separation, ReDoS, WebAssembly determinism); no facts taken from the private KaspaVerse draft.
- `tools/old-code-check.mjs`: the four claims of `8f025d4` (57 in all).

## Round 18 (1 Dec 2026): `ff7fad9` and the commit adding this entry

- **No unseen signing where the sandbox shares the key's process** (`engine.js` unseenAllowed; `loader.js`, `signer/main.js`): in Firefox,
  WebKit, Chrome on Android, Chromium before 127 and engines not recognised, "don't ask again" is not offered and no grant is honoured, so
  every signature needs the person's approval. A key read through a side channel could otherwise leave in up to 200 unseen orders of 512
  bytes. The signer window does the same where it may share a process (WebKit, Android).
- **The watchdog's limit, said** (`engine.js` watchdogCanFire, processWarning): in those engines the sandbox runs on the page's thread, so an
  app that loops for ever blocks the watchdog's own timer and freezes the tab. The wallet panel and the signing dialogs say so. A Worker for
  the app's rules, or the sandbox in a frame of another site (a process of its own in desktop Firefox only), would fix it; not built.
- **Reader rules 6, the current version** (`readerrules.js` COIN_CAP, capEvictions; `replay.js`): at the first lane block of every 6,000 blue
  scores the coin set is swept and, past 50,000 coins, loses its oldest (blue score, then outpoint) down to 37,500. Measured: 300 to 420
  bytes a coin, 15 MB at 50,000, one eviction 32 to 43 ms. The price: some 12,500 transactions (about 40 KAS) evict every honest wallet's
  lane coin, whose next order is then not lane-intrinsic. 5 stays selectable; the canvas pins 3.
- **Five more leak probes** (`test/leaks.html`, `tools/leak-logger.mjs`, `tools/leak-ci.mjs`): form submission, meta refresh, WebSocket,
  EventSource, speculation rules (by script, and in the markup, which the seal refuses) and CSS `url()`. 28 probes: the box held 22 of 22
  in Chromium 159, 20 of 20 in Firefox 161 and 17 of 17 in Playwright's WebKit (no WebRTC there, so its removal is untested in WebKit);
  speculation rules fired from a frame in no engine; the control now leaks by meta refresh too.
- **Floor margins from data** (`reference.js` FLOOR_STEPS): x2 under a day, x4 under a week, x8 under 30 days, x16 up to 60 (were x4, x8,
  x16, x32). The explorers' difficulty history (api.kaspa.org, api-tn10.kaspa.org, read 1 Dec 2026) shows at most a 2.94-fold fall in any
  window up to 60 days on mainnet since June 2022 outside Crescendo's rule change, and 1.71-fold in the nine days testnet-10's explorer
  keeps; an honest chain is now refused past 8, 16, 32 or 64-fold. A branch costs a daily visitor's page W/8 a header (was W/16); a
  lockout of that page, 14 W over three days (was 30 W over four). EASY_FACTOR stays 4: a 4.35-fold rise within 36 hours (June 2022).
- The paper: the lane proof specified (KIP-21 layout, what a proof holds, what the verifier checks, from PR 1178 at ac49c50); reader rules 3
  can change the published canvas's state; the work check runs by default in this commit, unpublished; the eclipse in W an hour.
- `tools/old-code-check.mjs`: the four claims of `ff7fad9` (53 in all).

## Round 17 (1 Dec 2026): `0cd5836` and the commit adding this entry

- **One signing predicate** (`host.js` signingHold, maySign; `lanefeed.js` covered.confirmed): the exact condition every signature waits
  for is one function. It now also needs the second node to hold, as a block of its chain, a block at which a lane proof showed the very lane
  tip the state reflects, asked in the same check. Before, the second node was asked about the first node's block only at the next check, so a
  private block proven at check N could be signed on until check N+1 (about ten seconds). The loader's refusal messages come from it too.
- **No silent reader rules 1** (`readerRulesOf`): a lane record that pins no version is refused, however old. Round 16 read an old one under
  version 1, whose `c` rule lets a feed forge lane-intrinsic senders. Nothing live changes: the canvas pins 3, Kasia has no lane.
- **The page's markup filter in every engine** (`protocol.js` pageWriter): Trusted Types are enforced in Chromium 83+, Safari 26+ and
  Firefox 148+ (tested in Chromium 159, WebKit 27.2 and Firefox 161), missing in older Firefox (ESR 140 included) and Safari. There the page
  wrote its strings as they were; now they pass `pageMarkup`, called directly.
- **The canvas keeps onThrow "halt"**: its rules (1, published, and 2, rebuilt) threw on none of 20,000 random orders, so "skip" would change
  nothing, and the published build predates `onThrow` anyway. No rebuild.
- `tools/old-code-check.mjs`: the three claims of `0cd5836` (49 in all).

## Round 16 (1 Dec 2026): `fcbc5ee` and the commit adding this entry

- **Every stretch accounted for** (`lanefeed.js` checkStretches, `replay.js` stretches `from`/`prev`/`first`, `host.js` historyHold): a
  proof at a stretch's last block covers that stretch only, and a new stretch's first tip restarts from the chain's commitment, so nothing
  showed a stretch left out between two served ones (stretches at hours 0, 14 and 28; the feed omits 14). Now the quiet spell before each
  stretch is accounted for: within the finality depth of the start, read from a node's full data by the replay, or read by the lane check
  from a node (its chain blocks listed, the lane proved at blocks no more than the finality depth apart; about one proof per 12 hours of quiet
  and some 65 bytes a chain block listed, once per quiet spell). A stretch left out shows in the next proof: the app halts and the feed is
  blamed. A quiet spell no node can read any more is unproven and holds signing as an unproven stretch does.
- **One transaction no longer has to kill an app silently** (`client.js` rules mode and `onThrow`, `host.js` createWatchdog, `loader.js`):
  the library applies orders one at a time when the app hands it its rules; a record may say `onThrow: "skip"` (an order a rule throws on is
  dropped exactly, as if never sent; a RangeError still halts), the default stays halt. The library reports how long each batch took; the
  browser halts an app that has not finished a batch within max(10 s, 50 ms an order) and closes its frame. A loop every device runs on one
  order still stops the app everywhere: a watchdog is a stop, not a step budget.
- **Reader rules 5** (`readerrules.js`, `replay.js`), the current version: a coin older than the finality depth (blue score, between the lane
  blocks that made and spend it) leaves the set. Every version already removed a coin a lane transaction spends; a coin spent outside the
  lane stayed until its stretch ended, which a kept-alive lane never does. 3 and 4 stay selectable.
- **Mandatory pinning** (`readerRulesOf`): a record with no `readerRules` made before 1 Dec 2026 is read under version 1, a meaning no later
  browser changes, with a warning on the bar; a newer or undated one is refused. Before, it got whatever version the browser had.
- **Canvas rules 2** (`src/apps/canvas/core.js`): the cooldown counts only lane-intrinsic painters (c = 1); a paint from an outside coin
  always counts and starts none. S3 now holds for the canvas without A5. Rebuilt locally (`dist-apps/canvas.html`, sha256 8fcf8b58...);
  not published: the live record still names the old build, on reader rules 3.
- **Away without a reset** (`host.js` chainHoldsSigning, awayNote): a device whose every anchor is older than nodes keep, by its own clock,
  signs under the two-node reference, as a first visit does, and the bar says why. Before, it signed nothing until the person pressed Reset.
- **Pins checked by the work check** (`host.js` pinCheckTip, `loader.js`): a waiting pin must hold the light client's verified tip, not a tip
  the lane check proved through the resolver's nodes; without a verified light client, pins keep waiting.
- **A conflict is not a lasting veto** (`host.js` usableFeeds, conflictEvidence; `loader.js`): the conflict halt shows its evidence and offers
  to go on without that feed for the tab.
- `tools/old-code-check.mjs`: the nine claims of `fcbc5ee` (46 in all, all reproduced).

## Round 15 (1 Dec 2026): `c9bafce` and the commit adding this entry

- **A feed's own evidence** (`lanefeed.js` feedConflict, `host.js` judgeFeed, `loader.js`): a feed may send, with a block, its header, its
  selected parent's and the lane proof there (`end`, the shape an archive item ends on; archives now pass theirs on). Before a feed is blamed,
  its newest four such blocks are weighed. If the evidence holds (headers at no less than the reference's work, a proof matching the lane
  rebuilt from the feed) and the nodes' chain cannot hold the block (neither node has it on its chain, or the first node's verified tip shows
  the lane where no chain through it could), the app halts on CONFLICTING EVIDENCE with both shown, and the feed is not skipped. Before, the
  nodes' word decided: with two nodes of one attacker the honest feed was dropped. The canvas's feed sends no headers yet.
- **The wall clock** (`lanefeed.js` tipClockProblem): every verified chain tip must be dated within 162 s of the device's clock (Kaspa allows
  132 s ahead), or nothing is signed, and carry a DAA score ten a second from the shipped header's (2%, at least 3,000), or it is a lie.
  Measured 1 Dec 2026: 10.002 a second since the shipped header, 9.998 and 9.996 over 39 and 35 hours (testnet-10, mainnet).
- **The floor's margin by the basis's age** (`reference.js` FLOOR_STEPS): x4 under a day, x8 under a week, x16 under 30 days, x32 to 60
  (was x16 from the start). Against a daily visitor a branch costs 3.75 W an hour (was 0.94 W); a lockout now needs a 16-fold raise (four
  days, headers up to 16 W), and an unverified honest fall over 16-fold within a day of the basis halts lanes.
- **Pins wait** (`host.js` ownPins, notePinCheck, pinWarning; `loader.js`): a node the person pins is used only a day after the page first
  sees it, and only if it had on its chain a tip this page's lane check proved; the bar names waiting pins' hosts with a warning that
  "pin these nodes" is what an attacker would say. A record's nodes count at once.
- **Reader rules 4** (`readerrules.js`, `protocol.js` stateView), the current version: an order whose sender is not lane-intrinsic reaches
  state rules with `a: null` and no `p`; the proven sender and how come apart as `seen`, for display. The canvas stays on 3 (its cooldown
  reads every paint's sender, so S3 covers it only under A5).
- **An archive writer** (`lanearchive.js` writeArchiveItem, `tools/archive-write.mjs`): the format no longer depends on KaspaVerse's writer;
  it signs, gzips and tags an item, and uploads nothing.
- **Nested frames measured** (`tools/nested-frames.mjs`): a blank, about:blank, srcdoc or javascript: frame nested in the box reaches no
  WebRTC and runs no code in Chromium 159, WebKit and Firefox 161 (a blank frame gets an opaque origin of its own); the unsandboxed control
  leaked through each (STUN reached in Chromium and Firefox). No fix was needed.
- `tools/old-code-check.mjs`: the six claims of `c9bafce` (37 in all, all reproduced).
- The paper: the claim under A1, A2 and A8; S2 as a prefix with a staleness bound; the race probability derived; prices by the basis's age;
  W as a miner's opportunity cost; the panel's dimming a cue, not a boundary; ENS and Namecoin commit-reveal cited; the canvas's S3
  assumption stated next to A7; one signature-check figure (7 to 10 ms on an i5-8250U); the archive writer described here.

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
