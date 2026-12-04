# Kaspa Browser

Kaspa Browser — a decentralised browser for web apps on Arweave and Kaspa. It is an independent project built on
Arweave and Kaspa.

A web page that opens **server-free apps by name**, in any ordinary browser. Nothing to install.

- The app's **code lives on Arweave**, and the browser runs it only if it matches the SHA-256 in the app's record.
- The app's **data lives in its own Kaspa lane** (a KIP-21 subnetwork). The browser reads the lane and checks it against Kaspa lane proofs.
- The app runs **sealed in a sandbox** with no network and no access to your key. It can only ask you to sign, and you see the order itself.

**Papers:** [the design, for review](docs/kaspa-browser-design.pdf) (9 pages, the direction this project is taking) and
[the technical report](docs/kaspa-browser-technical-report.pdf) (27 pages, the testnet prototype and its security analysis in detail).

**Testnet only** (Kaspa testnet-10, Arweave via ar.io's testnet). Never use a key that holds real money.

Try it: **https://kaspabrowser.github.io/kaspa-browser/canvas.kaspa**, a shared pixel canvas (one cell every 6 seconds per painter).
You can log in there: the `kaspabrowser` GitHub organisation publishes this browser and nothing else, so its web origin is the browser's
own. **Rule:** never publish any other GitHub Pages site from that organisation; it would share the origin, and with it the saved wallet.
(Other `*.github.io` copies, such as the old `aqalaton.github.io/kaspa-browser`, refuse to log in.)

## This browser on Arweave

Every version of the browser itself can be stored on Arweave (`tools/publish-site.mjs`): each file as an item, tied into one site by an
Arweave path manifest, so that version lives at one address that never changes. The versions are listed in `site-versions.json`.

- **Newest on Arweave mainnet:** https://turbo-gateway.com/mKAhyvCKeXWdFan4ZfOeZK8npybDH3AoX9js212gH2E/canvas.kaspa (0cab058, 1 Dec 2026; also at
  `https://arweave.net/<the same id>/`, from where it moves itself to its own subdomain; every version is in `site-versions.json`). It is older
  than the GitHub Pages copy: it still counts a record's nodes as pinned for value (fixed in f76d320) and lacks those of 85c244d (below).
  Uploaded through ArDrive Turbo's free tier (now used up): the SDK is gzipped into pieces under 105 KiB, and a new version uploads only the
  files that changed (`site-items.json`).
- **Do not use versions before 1299f63** (b536d0e/004335c, f6a9d23, 8113e68 twice, fff4124, b4ab9ac; `"unsafe"` in `site-versions.json`).
  Opened at `arweave.net/<id>/`, the address this list gave for the four on mainnet, they run on arweave.net's own origin, which every page
  uploaded to Arweave shares (checked 1 Dec 2026: arweave.net serves them with 200 and no redirect; turbo-gateway.com and ar-io.dev
  redirect every id to its own subdomain, as ar-io.dev did for the two on ar.io's testnet, but any gateway that serves by path is shared, and
  these versions do not move themselves). Those versions save the wallet in that origin's storage (encrypted with
  your password), so any Arweave page opened at arweave.net can copy it and try passwords offline, or open the old version and read your
  phrase or key as you type it: **full key theft**. If you ever logged in on one, treat that key as exposed: it is a testnet key, and if you
  used its recovery phrase anywhere else, move those funds. From 1299f63 the page moves itself to its id's subdomain before anything runs and
  saves no wallet on a shared origin; from 85c244d, in the moment it runs at the shared origin, it also says when an old version left a
  wallet there and offers to remove it (it cannot call back a copy already taken).
- **Apps by path:** an app opens at `<site>/canvas.kaspa`. The manifest's fallback (and GitHub Pages' `404.html`) send any path to the
  browser's page, which opens the app the path names, so one ArNS name for the browser gives every app an address, e.g.
  `https://<name>.ar.io/canvas.kaspa`. Old `#canvas` links still work.
- turbo-gateway.com and ar.io gateways serve each version from its own subdomain, so versions are isolated from each other and from other
  sites. arweave.net serves by path, on one origin for everything; versions from 1299f63 move themselves to their subdomain there.
- The 11 MB Kaspa SDK is stored in pieces (`kaspa/wasm.json`); the browser joins them and checks their SHA-256 before using them.

What this protects, and what it does not:
- A version cannot be changed after it is published: a dishonest or hacked website cannot quietly swap the browser you open by its id.
- The gateway is still trusted to hand over the right bytes for an id. A checking client (for example ar.io's verifying extension) removes
  that; a plain browser tab does not check.
- Being built (`verify/`, `docs/page-verify.md`): a release manifest signed by a release key, and a browser extension that checks every file of the
  page against it before the page gets it, from any gateway. Unpublished, and no real release key exists yet.
- A version's name list and blocklist are frozen in it. A later blocklist entry does not reach an older version (next: signed list updates).
- Older versions are on Arweave's testnet, served only by ar.io's testnet gateway (which some networks refuse). Mainnet versions are served by
  any Arweave gateway.

## How opening `canvas.kaspa` works

1. **The name.** Names end in `.kaspa`. The browser never guesses at names from other Kaspa registries (KNS `.kas`, dotk.name `.k`): it says
   which registry they belong to. Today names come from a fixed list served with the page (`public/names.json`). Next: a name registry that is
   itself a lane app, keeping every version.
2. **The code.** The record names an Arweave item and its SHA-256. The browser fetches the item from any gateway in the record and runs it only
   if the hash matches. A gateway is not trusted (`src/browser/fetch.js`).
3. **The box.** The app runs in an iframe with `sandbox="allow-scripts"` and no `allow-same-origin`: an opaque origin that cannot read the
   browser's page, storage or key. It has no network:
   - in front of the app's HTML the browser puts a Content-Security-Policy with `default-src 'none'` (no fetch, sockets, pictures or frames
     from the network);
   - a policy does not stop WebRTC, so the browser takes WebRTC away before the app's code runs: the app must be **one inline script**, the
     browser puts that removal in front of it, and the policy allows **only that combined script, by its SHA-256**. No other script, new
     script element, event-handler attribute, `eval` or `javascript:` link runs, and a frame the app makes inside the box can only run the
     same script, which takes WebRTC away there too;
   - the browser's page forbids its frames to navigate (`frame-src 'none'`), so an app cannot leave carrying data in a URL;
   - WebKit opens a `<link rel=preconnect>`'s connection whatever the policy says (found by CI on Linux, 1 Dec 2026), so the box lets **no
     `<link>` element** exist: the app's markup may have none, `createElement("link")` and its relatives throw, and HTML written from a string
     goes through the box's own Trusted Types policy, which refuses a link tag. This also stops the DNS lookups such hints made in Chromium.
     For the same reason the box lets no `<a>` or `<area>` exist: Chrome 157 and Edge 134 look up a link's host the moment the pointer is
     pressed on it, inside the box, whatever the policy says (`tools/dns-leaks.mjs` probe anchorPress, 1 Dec 2026).
     WebTransport and WebSocketStream are taken away with WebRTC.

   `test/leaks.html` checks all of this in a real browser with hostile probe apps, against a control (the box before 29 Nov 2026) that leaked
   through WebRTC, a nested frame, a new script and a navigation. Resource hints (prefetch, preload, modulepreload, preconnect, dns-prefetch, in
   markup and from script), deferred requests (fetchLater, sendBeacon), workers (dedicated, shared, an AudioWorklet), WebTransport, a link's
   `ping`, fullscreen and pointer lock are probed too (the box's frame has no `allowfullscreen` and no `allow-pointer-lock`); a third run with no policy at all shows which of them
   reach the logger when nothing stops them. A preconnect sends no request and a dns-prefetch only a DNS lookup: the logger counts connections
   on bare ports for the first (each run, and each way of making a `<link>`, at a port of its own), and nothing here can observe the second
   (`tools/dns-leaks.mjs` reads the browser's own network log instead). Removing WebRTC is a denylist of constructors: a new network API in
   a browser would need adding to it.
4. **The runtime.** The browser reads the app's lane through a lane feed (or a node), and every 10 s checks the lane tip it rebuilt against a
   Kaspa lane proof on a header it verified itself (`src/chain/lanefeed.js`). It also checks the chain's current tip (a feed that stops sending
   new orders is reported within about 30 s), proves each stretch of the lane's history at its last block (after a quiet spell longer than the
   finality depth, about 12 hours, Kaspa restarts a lane's tip, so one proof covers one stretch; the bar says if older stretches are too old to
   prove), and asks a second node, picked separately, to confirm the first node's chain and that it is not lagging. A block the first node proves
   must be one the second node HAS, on its chain (asked a check later; three misses in a row halt), and a block said to have mined an order
   paid from outside the lane must be known to every node that is not its source (both nodes, for a feed's), a node's silence counting as
   "unknown" after about five minutes. Proof headers must link to
   their parent and their target must not be far easier than the second node's. The app sees its orders only after the first checks pass, and a
   failed check HALTS it: no more orders, nothing more signed, and on reload the feed that failed is skipped for an hour. A feed cannot relabel an
   order's sender: only senders the browser checked count. `src/lane/replay.js` keeps every order in the lane with the tick
   it landed on, and undoes reorganisations (a deeper one than the 4,000 blocks it remembers halts the app; a reload replays from the feeds and
   archives). The app gets that list and replays it with its own rules, and replaying them the same way everywhere is the app's job: the box
   leaves `Math.random`, `Date` and the transcendental `Math` functions in place.

   **Signing waits for a check that covers what the app shows.** Activity the chain does not show halts the app only after three checks in a
   row (a block can be seconds from reaching a node), so an app could run on added orders for about 30 s. Nothing is signed for it then: a
   request to sign waits (up to 30 s, starting a check at once) until the latest check proved the very lane entry the app's state reflects,
   or proved the lane quiet, with no suspicion pending, and the second node has, as a block of its chain, a block at which a proof showed
   that entry, asked in that same check (before, the second node was asked only at the next check, so a first node's private block could be
   signed on for up to ten seconds). The whole condition is one function, `maySign` (`src/browser/host.js` signingHold): no halt, a check
   that agreed, a second node that confirmed the chain, no unproven history unless allowed, the light client where it is required, a moving
   chain, the clock, the covering check, that confirmation, and freshness where asked. On a lane that moves faster than a check takes,
   signing may wait.

   **Fresh orders.** A clean check says what the app shows is on the chain, not that it is the newest: the second node may be up to about a
   minute ahead, and a feed holding orders back is halted only after about 30 s. An order whose kind the record lists in `lane.fresh` (a
   first-come name, a trade), or that the app sends with `kb.send(order, { fresh: true })`, waits for a check at most 15 s old that found both
   nodes' verified tips within about 10 s of each other and neither showing the lane further than the page has it.

   **Value needs nodes you chose.** Every order counts as value-bearing unless the app's record names it plain: `lane.plain: true` (nothing its
   orders do carries value) or `lane.plainKinds`, a list of the kinds that carry none. `lane.value` may list kinds that do, but a kind it does
   not list is still value-bearing unless named plain (until 85c244d a `lane.value` list made every kind it left out plain, so a kind added
   later signed on the resolver's nodes; an empty list opted out entirely). An app may still mark one
   order with `kb.send(order, { value: true })`. A value-bearing order is fresh as above and, until both nodes the tab uses are nodes you
   pinned and that are admitted (otherwise at least one is named by the public resolver, whose operator could show you a false state),
   refused with a message pointing to the pin panel (the **Nodes** button) and asking for two nodes run by different operators (the page can
   only check that they are on different hosts). Nodes an app's record names never count for value, even when the record ships in the page:
   they serve reading only, and two admitted pins of your own replace them. The nodes are connected once a tab, so pins admitted later count
   after a reload, which the message says. Orders the record says carry no value still sign, with the bar's warning. The canvas record says
   `lane.plain: true`. Until 6181a9d one pin was enough; until b93ef35 two admitted pins were enough even if the tab still used a node from the
   resolver; until b8a41d3 an order nobody marked counted as plain; until f76d320 a record's nodes counted as pinned for value. "Different
   hosts" means different host names: two names pointing at one machine count as two, so the check is only that you were not handed one node
   twice.

   **Re-entry.** Under reader rules 4 and later only an order whose first input spends a coin in every reader's set of lane coins has a sender
   for the app's state rules. The page holds the same set, so it knows when the wallet's coin is not in it (never made in the lane, expired
   after 12 hours, or evicted by a flood under 6): before a value-bearing order it first sends a re-entry, a lane transaction with an empty
   payload (no app sees it) whose change the order then spends; before any other order it says so on the bar. With an outside signer it does
   not re-enter by itself (the signer signs only orders): send any other order first.

   **A throw is a fork.** If an app's rules throw while applying a batch of orders, its state may now differ from other browsers'. `client.js`
   then stops applying orders and tells the browser (`diverged`), which halts the app like a failed check: nothing more is signed for it.
   (Apps built before 1 Dec 2026, the canvas on Arweave among them, use the older client and still go on. The canvas's rules cannot throw on
   any order a reader hands them, rules 1 or 2, by a 20,000-order fuzz test, so its record stays on the default, halt: `onThrow: "skip"`
   would change nothing for it, and the published build would ignore it anyway.) An app may instead hand the library
   its rules (`connectBrowser({ rules, onState })`): the library then applies orders one at a time, and a record saying `"onThrow": "skip"` gets
   an order its rules throw on dropped exactly, as if never sent (a RangeError, an engine limit, still halts). The library also tells the browser
   how long each batch took (`applied`), and the browser halts an app that has not finished a batch within max(10 s, 50 ms an order) and
   closes its frame (`src/browser/host.js` createWatchdog).

   **Signing dialogs cannot be clicked through.** Sign, Allow and Seal are held until 600 ms after the dialog appears and after the pointer
   last came onto it (or the window regained focus), and until the pointer has moved on it (or Tab was pressed): a click or a double-click
   meant for the app cannot approve (`src/browser/arm.js`). "Don't ask again" takes a second, separate button, held the same way. The signer
   window does the same for Sign and its checkbox, and no longer focuses Sign (a Space typed into the app signed).

   **Single-node mode signs nothing.** Until a second node has confirmed the first node's chain (it is still being looked for, none was found,
   or it has not confirmed yet), the page signs no order, Kasia message or anything else for an app: it says why, that signing will be possible
   once a second node confirms the chain, and offers to look again. Reading still works. Each build also ships a recent header of the chain
   (`public/reference-header.json`, written by `npm run build` from a node; its hash and proof of work are checked by the page): until the second
   node's tip is known, and always after, neither node nor both together can claim a difficulty easier than that header's, made generous
   (16 times in the header's first 30 days, 32 times up to 60: Kaspa's difficulty follows the hash rate), so a branch of their own must still
   be mined at a real fraction of the chain's work (`src/chain/reference.js`). With a second node, a node's tip counts toward the chain's
   difficulty only once the other node has that header too, and of the tips that count the easier is taken: one node cannot raise the
   difficulty with a header it mined at an inflated target (which would make the real chain look too easy and halt the app). Once the page has
   verified a tip both nodes know it keeps the newest difficulty it has seen (browser storage, per network) and uses that instead of the
   shipped header when newer, loosening no faster than an ageing header would and hardening no faster than double a day, so the 60 days run
   from your last visit, not from the build. A first visit with a build whose header is more than 60 days
   old reads no lanes: it says "this version is too old to verify difficulty". Headers are checked one at a time, not as a chain, so that
   fraction is all a branch costs, per header the page asks for; each node's tips must stay consistent (blue work never falls), and signing
   waits while the verified chain tip has not moved for a minute. Past a minute the page also stops showing the app's state as current: when
   the verified tip has not moved for 60 s, or the tip has been held by the clock check for 60 s, or the work check this device needs has not
   verified for 60 s, the app is dimmed behind a banner saying what it shows may be false (the view hold), until the chain is current again.
5. **The wallet.** Logging in opens a wallet panel on the right, under the Log in button, and dims the rest of the page. A wallet is a
   standard 24-word secret phrase (BIP39; it asks 3 words back to be sure you wrote it down), and the address is the first one on the standard
   Kaspa path m/44'/111111'/0'/0/0, so the same words open the same wallet in Kaspium, Kasware or Kaspa NG (checked against rusty-kaspa's own
   test vector, test/seed.test.mjs). If you want no words, "Create with a private key only" makes a random 64-character key instead (shown
   once, its last 6 characters typed back, then saved like a pasted key; nothing can recover it but the key itself).
   You can also open a wallet with 12 or 24 words, or a bare private key; each field says what is wrong as you
   type (which word is misspelt, how many words, a phrase that does not check out). The words and key stay in the browser's page (saved only if
   you choose, encrypted with your password). An app asks to send an order; the
   browser refuses anything that is not a short plain app order, shows you the order exactly as it will be signed, and signs it only into
   that app's own lane.

## Apps

| Name | What it is | Abilities it may ask for |
|---|---|---|
| `canvas.kaspa` | a shared pixel canvas in its own Kaspa lane | none (lane orders only) |
| `kasia.kaspa` | encrypted messages, compatible with the [Kasia](https://github.com/K-Kluster/Kasia) messenger | `kasia`, `store` |

An app's record lists the abilities it may ask for (`caps`); an app cannot ask for more. The person is asked once per tab, in one prompt naming
all of them. An app learns the person's address only after they log in for it, allow it, or approve one of its orders.

**Orders are public.** An app has no network, but anything the person signs for it goes into its lane, where anyone can read it; an app could
write what it has seen into an order. So every order is shown as it will be signed, and an app holding an ability never gets "don't ask again".

**"Don't ask again" is a grant with limits** (`src/browser/grant.js`; the idea is Warda Protocol's
allowances: a budget, a rate, allowed payees and an expiry, enforced so that a spend outside them cannot happen). Ticking it for an app's
order kind lets that app's orders be signed unseen only:
- for **30 minutes** (then the next order is shown again);
- up to **0.5 test KAS of network fees** in all, counted from the fee each order actually paid; an order is let through only if even the
  highest fee it could pay (0.05) still fits, and orders on their way hold that much until their fee is known;
- **10 orders a minute and 200 in all**;
- up to **512 bytes of order text** in all (the orders' JSON as signed). An app can write into an order whatever it has seen, including what
  the person typed into an imitation of the wallet drawn in its box, and no secret check survives an encoding of the app's own. The byte
  budget bounds how much leaves unseen per look (about fifteen canvas paints); it does not stop a short secret: a key is 32 bytes. Ticking
  again after it runs out allows another 512 bytes, each time after seeing an order;
- **paying nobody**: an order goes only into the app's own lane, and its one output is the change back to the wallet (`src/chain/sender.js`
  refuses anything else), so the fee is all it costs.

When a limit is reached, the next order is shown, saying which limit. Before this, the worst case was 10 KAS of fees signed unseen in one tab.

- **`kasia`**: the browser follows the chain for Kasia messages, opens the ones sealed for the person's key (the key never leaves the
  browser's page), and streams them to the app; it seals and sends the app's handshakes and messages after showing the person the recipient
  and the text. The app sees the text of its user's own messages, and has no network to pass it on (until 1 Dec 2026 it had DNS lookups through resource
  hints in Chromium; engines without Trusted Types still may: see "DNS" below). Kasia is still OFF for apps unless the person turns it on for one
  app, after a warning (kept per app version on the device): any transaction it asks for can carry a few bits of what it read.
- **`store`**: what the app keeps between visits (a sealed app has no storage of its own), kept by the browser per app and per address.

### Kasia, compatibly

- The cipher is Kasia's: the recipient's x-only key from their Schnorr address, ECDH with a random ephemeral key, HKDF-SHA256, ChaCha20-Poly1305;
  `nonce(12) || ephemeral key(33) || ciphertext || tag(16)`. It was checked both ways against Kasia's own cipher code compiled natively, and
  messages sealed by Kasia's code are the test fixtures (`test/fixtures/kasia-vectors.json`).
- Payloads, handshakes (aliases, `isResponse`), the 0.2 KAS paid with a handshake and the "first payment is the recipient" rule follow Kasia's
  `staging` branch. Tried live on testnet-10: a handshake, its acceptance and messages both ways, in about 7 seconds.
- **No indexer.** Messages are read from the chain while the page is open, and since the last visit if that was within 20 minutes. Kasia's
  public indexers did not answer on 29 Nov 2026; an indexer (Kasia's, or one you run) would add older history, labelled as not verified.
- **Who talks to whom is public**: the contents are sealed, the addresses on the transactions are not.
- Kasia's own app now defaults to testnet-12; this browser is on testnet-10.

## The protocol between the browser and an app

Messages are `postMessage`s carrying `kb: 1`. An app uses `src/browser/client.js` (`connectBrowser`).

| From | Type | Fields |
|---|---|---|
| app | `ready` | (the browser answers with `reset`) |
| app | `send` | `id`, `order`, `fresh?` (sign only on the newest state both nodes agree on), `value?` (marks this order value-bearing: refused unless both nodes in use are admitted pins; fresh) |
| app | `diverged` | `what`, `why` (the app's rules threw applying orders: the browser halts it) |
| app | `applied` | `n`, `ms` (how long the last reset, batch or tick took: the watchdog) |
| app | `skipped` | `count`, `last` (orders skipped under `onThrow: "skip"`) |
| app | `login` | |
| browser | `reset` | `events: [{t, a, o, p, c?}]` (tick, sender, order, proof level, lane-intrinsic sender), `startTick`, `tick`, `onThrow` |
| browser | `events` | `from`, `events`, `tick` (new orders, appended) |
| browser | `tick` | `tick` |
| browser | `me` | `address` |
| browser | `sent` | `id`, `ok`, `txId` or `error` |
| app | `store.load`, `store.save` | `value` (with the `store` ability) |
| browser | `store` | `value` |
| app | `kasia.start`; `kasia.send` | `id`, `kind` (`handshake`/`comm`), `to`, `alias`, `theirAlias?`, `text?` (with the `kasia` ability) |
| browser | `kasia.msg`; `kasia.gone`; `kasia.denied` | `msg: {txId, time, kind, from or to, text?, alias?, mine or sent}`; `txIds` |

Replaying the events (advance your state to `e.t`, then apply `e.o` as sent by `e.a`) gives the same state on every machine. After a
reorganisation the app gets a new `reset`.

**Proof levels.** `e.p` says how the browser proved who sent an order, strongest first:

| `p` | The sender's coin was proven by |
|---|---|
| `chained` | being made by an earlier lane transaction (its id, and so its outputs, are covered by the lane proofs) |
| `prev` | the transaction that made it, which hashes to the id the order's input names (`src/chain/lanefeed.js` coinFromPrev) |
| `linked` | the feed naming it, with the order's signatures proven mined in a block that is in the past of the chain block that accepted the order: a path of verified headers through parents (`parentPathProblem`) |
| `node` | the node naming it, the signatures proven mined and linked the same way (read from a node, not a feed) |
| `mined` | the feed naming it, the signatures proven mined by the mining header's own work only. Only an app whose record says `"senders": "work"` gets these; for any other the feed is not believed for that block |
| `unproven` | nothing: the order is in a stretch of the lane's history that no node could prove (older than nodes keep, before a quiet spell longer than the finality window), so its source could have made the whole stretch up |

A re-signed copy of an order (someone else's signature for a coin they claim, under the same transaction id) is refused at `chained` and `prev`;
at `linked` it needs a block the network accepted, or a private chain block forged for each lane block it touches; at `node` the node's word (and
the second node's check); at `mined` one private header; at `unproven` nothing. An app that grants anything by sender (a name, an item, a vote)
must not use `p` for that at all (below); a drawing can ignore it.

**Rules may use only what the lane itself fixes.** `p` depends on the reader and on time: `prev` exists only while a source still keeps the
transaction that made the coin (a feed's node keeps about thirty hours; the game's feed sends them for coins made within about two hours), a node
gives `node`, and a stretch nodes no longer keep turns `unproven`. Two browsers replaying the same lane can see different `p` for the same order,
and one browser sees it change a day later. So `e.c` is set (to 1) when the sender's coin was made by an earlier lane transaction **of the same
stretch**: that is committed to by the stretch's own lane tip, so every reader that proves the stretch decides it the same way, from a feed, an
archive or a node, now or in a year (`src/lane/replay.js`, LANE-INTRINSIC SENDERS and SAME STRETCH; `p` is then `chained` everywhere). A coin
made in an earlier stretch does not count: a stretch older than nodes keep can be left out or added by a feed for free, which would change `c`
for later, fully proven orders (ninth review). For orders in a stretch no node can prove any more, `c` rests on the source, like everything else there. An app's state rules that grant anything by sender (a name, an item, a vote) take the sender from
`ruleSender(e)` (`src/browser/protocol.js`: `e.a` when `e.c` is 1, else null), and may show `p` to people but never let it change state. A weaker
proof could count only if frozen once at a checked snapshot that records each order's level, after which replay uses the recorded level; no
snapshot is built. The name registry's draft counts a reveal only at `c` (`docs/names-registry.md`).

## Making an app

1. Write the rules with no imports (see `src/apps/canvas/core.js`), a page (`app.html` with `<script>/*APP*/</script>`) and `app.js`.
   The page may have **one** inline script (the bundle), no event-handler attributes (`onclick="..."`; use `addEventListener` or
   `element.onclick = ...` in the script) and no `<link>`, `<a>` or `<area>` element (it could load or open nothing anyway; use a button). The
   browser refuses anything else.
2. `npm run build-app -- NAME` bundles it into one HTML file (`dist-apps/NAME.html`) and prints its SHA-256.
3. Give it a lane: a fresh subnetwork id and a start block (`src/apps/canvas/lane.json` shows the fields), and a lane feed that serves it.
4. `AR_KEY=<arweave key file> node tools/publish-app.mjs NAME` uploads it to Arweave (ar.io's free testnet), reads it back, checks the hash,
   and writes its record into `public/names.json`.
5. Say in the record whether its orders carry value. By default every order does, and is refused until both nodes in use are nodes the
   person pinned; `"lane": { "plain": true }` says none does (the canvas), `"lane": { "plainKinds": ["paint", "say"] }` names the kinds that
   carry none (every other kind is value-bearing; `"value": [...]` may list some of those explicitly, and wins over `plainKinds`).

## Run it yourself

```bash
npm install
npm test
npm run dev
```

## Content policy

Nothing on Kaspa or Arweave can be deleted, so this browser moderates **what it opens and shows**, not the data:

- **`public/blocklist.json`** is the default blocklist. A blocked **name** is not opened; code with a blocked **SHA-256** is not run under any
  name; the orders of a blocked **sender** are hidden from apps (they stay on the chain, unshown). Every entry carries its reason and date,
  and the file's history is public. If the list cannot be read, the browser opens nothing.
- Hiding a sender's orders changes what an app replays, so copies with different lists compute different states. An app whose state others
  must agree on (the name registry, a shared world) says `"replay": "all"` in its record: it is handed every order, a blocked sender's
  marked `h: 1` to hide when displaying, and every copy computes the same state. The name registry, when built, is replayed that way: the
  blocklist never decides who owns a name (`docs/names-registry.md`).
- **The name list** (`public/names.json`) is curated: an app can be unlisted.
- **What this site hosts** (copies of apps under `public/apps/`, the page itself) is removed on a valid report.
- **To report** an app or something in it, use the **Report** button in the browser's bar, or open an issue here. Never post illegal material
  or links to it. For child sexual abuse material: report it to the authorities (in the US, NCMEC: https://report.cybertip.org) and tell us
  privately through **Security > Report a vulnerability**.

Anybody may run their own copy of the browser with another list; this one keeps the copy people use free of illegal content.

## Known limits

- **The page you open from a website** could be changed by whoever serves it. Each version is also on Arweave under its own id (above);
  next: signing through a wallet extension instead of a key in the page.
- The name list is fixed and served with the page. The registry that replaces it is drafted in `docs/names-registry.md`.
- An app replays its lane from its start, on every load: each order costs 7 to 10 ms (nearly all of it a Schnorr verify in JavaScript), so
  one order a second adds 10 to 14 minutes a day to every later first load. Signatures this page already checked are remembered (by a hash
  of the message, key and signature, in this site's IndexedDB: `src/browser/sigmemo.js`), which makes those checks some 25 times faster on a
  reload, but not on a first load, and does not skip fetching the blocks. Busy apps will need checkpoints or snapshots the browser can verify; there are none.
- **The light client** (built, not deployed): on a device that verified the chain before, nothing is signed until it verifies again, however
  long ago that was. After more than about a day away nodes may no longer keep the blocks it starts from; the page then says so, and Reset
  chain checks is the deliberate way back to the weaker two-node check.
- **Data availability.** Nodes keep about thirty hours of blocks, so an app whose start is older can be rebuilt only from a source that kept its
  whole history: a lane feed that has run since the start, or a **lane archive** that the record lists (`lane.archives`; `src/chain/lanearchive.js`,
  the reader of KaspaVerse's archive format, read after the feeds and checked exactly as a feed). An archive is on Arweave
  (`{ gateway, by: [Kaspa addresses] }`) or in a public git repository read through raw.githubusercontent.com, the only GitHub host the page
  reads (`{ index: "https://raw.githubusercontent.com/<owner>/<repo>/<branch>/lanes/<subnetwork id>/index.json", by: [...] }`; the free one is
  [kaspabrowser/lane-archive](https://github.com/kaspabrowser/lane-archive), written by `tools/archive-github.mjs`, which only adds items). Items
  whose blocks no node kept any more when they were written carry no lane proof (`end: null`): their history rests on the archive alone and is
  marked unproven, as a feed's would be. The retired first canvas lane (`73fac52e…`, 16 paints) is kept there that way.
- Items on Arweave's testnet may not be kept for ever.
- **Quiet lanes split into stretches.** A lane quiet for more than about 12 hours starts a new stretch, and a stretch older than nodes keep is
  `unproven`. `tools/keepalive.mjs` sends a minimal `{ t: 'keepalive' }` order into a lane every 6 hours (at most 11) so it stays one stretch. It
  spends test KAS from a key the lane's owner provides (`KB_KEEPALIVE_KEY_FILE`), so it is the owner's to run; it is not running for the canvas.
- **Both nodes come from one resolver** unless you pin two (the **Nodes** button on the bar): the bar then says "not independent", because
  whoever runs the resolver could name both.
- **Pins and the basis are per origin.** Pins, their sightings, the difficulty basis and the light client's anchor live in this page's browser
  storage. Every version of the browser on Arweave is an origin of its own (its sandbox subdomain), so a new version starts with none: the pin
  panel exports your pins as one line (`kaspa-pins <network> <addresses>`) to paste into the next version, where they wait a day again (such a
  line is text anyone could write, so it carries no admission). The GitHub Pages copy keeps one origin across updates.
- **Not in another page's frame.** The page's policy is a meta tag, which cannot carry `frame-ancestors`, and neither GitHub Pages nor an Arweave
  gateway lets it send `X-Frame-Options` or a policy header. So the page checks for itself (`src/browser/frameguard.js`): inside any frame it
  shows only a link that opens it directly, and builds no wallet, bar or app. The signer window does the same.
- **Not in a window another page opened.** A page that opens this one with `window.open()` keeps a handle to the window and can send it to a
  lookalike at any moment, say after you logged in, where it asks for your recovery phrase; once the window has moved, nothing of this page
  is left to warn you. So in a window whose `window.opener` is set the page nulls it and builds no wallet, login or app, saying to open it
  from an address you typed or bookmarked (`refuseOpened`, since b8a41d3). Links on other sites open it without an opener, as every current
  engine does for `target="_blank"`. The signer window, which this page opens on purpose, keeps its opener and answers only it.
  **This stops a naive `window.open()` only** (`tools/opener-probe.mjs`, 1 Dec 2026). An opener can cut `window.opener` before sending the
  window here: the guard then sees nothing, and Firefox still lets the opener send the running page to a lookalike later (Chromium and WebKit
  refuse that navigation). And in every engine a page that opens a popup and then sends its own tab here leaves the popup holding that tab,
  which it can send anywhere at any time. The fix is a `Cross-Origin-Opener-Policy` header, which GitHub Pages and Arweave gateways do not
  let this page send. Open the browser in a fresh tab, from an address you typed or bookmarked, and never type your recovery phrase into a tab
  another site led you to.
- **Older reader rules are said on the bar.** A record pinning reader rules 1, 2 or 3 gets a warning on the bar (senders may be forged; readers'
  memory unbounded): S3 holds for an app's own rules only from version 4. The canvas pins 3, so its bar says so.
- **A feed may send its blocks' own headers and lane proof** (`end` on a block, as an archive item ends). When such a feed and the nodes disagree
  and the feed's evidence holds (headers at no less than the reference's work, a proof matching its blocks) while the nodes' chain cannot hold
  that block, the app halts on CONFLICTING EVIDENCE with both shown, and the feed is not skipped. A feed without them is skipped as before.
- **Every verified chain tip must fit the clock**: dated within 162 s of this device's clock (Kaspa allows 132 s ahead), or nothing is signed;
  at a DAA score ten a second from the build's shipped header (within 2%), or it is a lie.
- **Reset chain checks** (home page, and wherever a lane stops) forgets the difficulty basis, the light client's anchor and skipped feeds this
  page saved, never the wallet: the next check starts from this version's built-in header.
- **DNS.** A `dns-prefetch` or `preconnect` link in an app made Chromium look a name up even though the box's policy refuses the connection, so
  an app could send a few hundred bytes a lookup to a DNS server its author runs (`tools/dns-leaks.mjs`, which reads the browser's own network
  log). Turning DNS prefetching off stopped it in Firefox 161, not in Chromium. Since 1 Dec 2026 the box lets no `<link>` exist, and the same tool
  saw no lookup from the box in Edge 134 (Windows) or Chrome for Testing 159 (Linux). Other ways to make an engine look a name up are not known
  to us (since 1 Dec 2026 also no `<a>`: pressing a link made Chrome 157 and Edge 134 look its host up from the box), and WebKit's lookups are
  not measured. The string sinks are covered only where the engine has Trusted Types, so the page takes DNS to
  leak from the box in Firefox before 148, Safari before 26 and engines it does not recognise (`engine.js` boxLeaksDns), and closed elsewhere.

- **Trusted Types, by engine.** The page's policy allows inline scripts (a `srcdoc` frame inherits it) and requires Trusted Types. Enforced in
  Chromium 83 and later, Safari 26 and later and Firefox 148 and later (tested: Chromium 159, WebKit 27.2 and Firefox 161 refuse a string written
  to `innerHTML`, 1 Dec 2026); missing in Firefox before 148 (ESR 140 included) and Safari before 26 (iOS 18 and earlier). Where they are
  enforced, no HTML sink takes a string: the page's two policies write either escaped markup or the one sealed app. Everywhere, inline handlers
  are forbidden (`script-src-attr 'none'`), markup inserted as HTML runs no `<script>`, and the page's own writes pass the same filter
  (`pageMarkup`: no frame, script, handler or script link), called directly where Trusted Types are missing. There, one string written to a
  sink outside that filter could still make a `srcdoc` frame that runs script beside the key: the defence is the code review, not the engine.
- **The box and the key may share a process.** Desktop Chromium (from version 127) runs a sandboxed frame without `allow-same-origin` in a process
  of its own; Firefox and Safari (WebKit, every browser on iPhone and iPad) run it in the page's process, which holds the key, and Chrome on Android
  may. There the wallet stays, with a warning in the wallet panel (before any login or unlock) and in every signing dialog: a hostile app could try
  hardware timing attacks; use a desktop Chromium browser for anything valuable. The engine is told by feature tests (`src/browser/engine.js`:
  `navigator.userAgentData` exists only in Chromium, `window.mozInnerScreenX` only in Gecko), and anything not shown to be desktop Chromium 127 or
  later is warned. The long-term fix is a key outside the page: a wallet extension, or a signer on a site of its own.
  Where they share a process, **no order is signed unseen**: "don't ask again" is not offered there and no grant is honoured (an app that read
  the key through a side channel could otherwise send it out in orders nobody sees), and the signer window does the same where it may share
  one (WebKit, Android). And the **watchdog cannot stop a looping app** there: the box runs on the page's own thread, so the timer that would
  halt it never fires (a batch that crawls and then finishes is still caught). The wallet panel says both before login. Running the app's
  rules in a Worker, or the box in a frame of another site (its own process in desktop Firefox, not in WebKit), would fix it; neither is built.
- The box is tested automatically in Chromium, Firefox and WebKit on every change and every week (`tools/leak-ci.mjs`,
  `.github/workflows/leaks.yml`), and was tested by hand in Chrome, Firefox 161 and WebKit (29 Nov 2026). 28 probes (form submission, meta
  refresh, WebSocket, EventSource, speculation rules and CSS `url()` added 1 Dec 2026); a probe counts only if it reached the logger with no
  policy in that engine: the box held 22 of 22 such probes in Chromium 159, 20 of 20 in Firefox 161 and 17 of 17 in Playwright's WebKit,
  which has no WebRTC (so its removal is not tested in WebKit). Not in Safari itself: run
  `test/leaks.html` there before trusting it (`npm run dev`, `node tools/leak-logger.mjs` behind a public address passed as `?log=`, then
  `/test/leaks.html` and `/test/leaks.html?control`).
- The page itself is the root of trust: whoever serves it (GitHub Pages, an Arweave gateway) could serve another one, and the SDK pieces are
  checked against a list served with it. On GitHub Pages the page, and its saved wallet, share an origin with every other Pages site of the account.
- Kasia messages are read from one node's data, without a lane proof or a signature check: a dishonest node could hide one or forge its sender.
  An app granted `kasia` gets your whole inbox: the text of EVERY message opened for you, from anyone, not only its own conversations; the prompt
  says so. Scoping it to the conversations an app opened is not built: `kasia.kaspa` learns of a new conversation only from the handshake it is
  shown, so it would need a new version of the app and a prompt for each new contact.
- **Who sent an order paid from a coin outside the lane**: Kaspa's transaction ids do not cover signatures, so a re-signed copy (someone else's
  signature, for a coin they claim) has the same id. The feed sends the **previous transaction**, the one that made the coin: its id covers its
  outputs, and the order names that id, so the browser reads the coin's real script and amount from it and checks the signature against that coin
  (`src/chain/lanefeed.js` coinFromPrev). A re-signed copy fails, even one a miner mined. When the previous transaction is too old for the feed's
  node, and always when reading from a node (which cannot be asked for a transaction by id), the browser falls back to checking that the
  signatures were MINED: the mining block's header and the merkle path to the order's full hash (`src/chain/txproof.js`), at the chain's real
  difficulty. There a miner who mines a real block holding a re-signed copy (never accepted) could still mislead. Every other signature the
  browser did not check itself (an input it cannot resolve, a garbled signature script) also needs that mining proof; a feed that sends none
  is not believed for that block, and the page reads its node.
  The mining block must also be in the past of the chain block that accepted the order (a short path of headers through parents, 1 to 4 hops
  on testnet-10): the feed or archive sends it, or the page asks a node while nodes keep those blocks. Without one only an app whose record says
  `"lane": { "senders": "work" }` takes the order, marked `p: "mined"` (until the twentieth review the canvas said so; its published rules
  start a cooldown by sender, so its record now takes the strict default). Each order carries how its
  sender was proven (`p`, above).
- Lane history older than the nodes keep cannot be proven (the bar says so): such a stretch is still replayed and shown, its orders marked
  `p: "unproven"`; a source could have made it up. While one feeds an app's state, NOTHING is signed for it, unless its record says
  `"lane": { "unprovenHistory": "tolerate" }` (the canvas) or the person, warned, says to go on for that opening of the app. Whether a block nodes
  cannot prove is too old for them is decided by its age in DAA score against the verified tip (Kaspa's 30-hour pruning depth), or either node's
  pruning point if that is older: one node cannot relabel a made-up recent stretch as merely old.
- **Reader rules are versioned** (`src/lane/readerrules.js`): which transactions are orders, their limits and the lane-intrinsic rule `c`. A record
  pins the version it expects (`"readerRules": 3`); the browser applies that version (1: `c` over the whole lane; 2: within one stretch; 3: as 2,
  with a bounded coin set; 4: as 3, and an order whose sender is not lane-intrinsic reaches the app with `a: null` and no `p`, the sender as
  proven and how in `seen`, for display only; 5: as 4, and a coin older than the finality depth leaves the set; 6: as 5, and
  every ten minutes of blue score a set of more than 50,000 coins loses its oldest down to 37,500, so a busy or flooded lane cannot fill a
  reader's memory, at the price that whoever makes 50,000 coins can evict honest wallets' coins, whose next order is then `c = 0`; 7, the current one: as 6, and an app is handed only orders the page would sign, 2,000 bytes at most for
  every kind, where 1 to 6 let `back` orders of any size and `batch` of 4,000 bytes through) or refuses to
  open the app. A record that pins none is refused, however old (version 1 lets a feed forge lane-intrinsic senders, so no record gets it
  without asking for it; until the seventeenth review an unpinned record made before 1 Dec 2026 was read under 1). The published canvas pins 3; its
  rebuilt rules (canvas rules 2, not yet published) read a painter only when `c` is 1.
- **Every stretch accounted for.** A proof at a stretch's last block says nothing of a stretch left out before it. The quiet spell before each
  stretch is read from a node while it keeps the blocks (its chain blocks listed, the lane proved at blocks no more than the finality depth
  apart); one no node can read holds signing as unproven history does. Two browsers agree on an app's orders only under the same version. A transaction every reader refuses as an order costs no
  signature check: refusals come first. An archive item's end header is checked only for its own work against the reference. A proof
  at a later block covers older history only when no quiet spell longer than the finality window comes between: then it is one stretch, proven.
- **The two nodes come from one resolver.** Kaspa's public resolver (one service, whose hosts are under kaspa.blue, kaspa.green, kaspa.red and
  kaspa.stream) names both nodes, over https, and the page connects to them over wss (TLS; a page served over https cannot open an unencrypted
  socket). So a network attacker without a valid certificate for those names cannot hand out nodes, but whoever runs the resolver, or holds such
  a certificate, can hand out two nodes of one attacker: then only the shipped difficulty floor stands. A record may pin its own nodes
  (`"nodes": ["wss://..."]`), and so may you, with the **Nodes** button (never by pasting anything into the browser's console: the panel warns
  that this is how wallets are stolen). A node you pin is used only a day after the page first sees it, and only if it showed as a chain block
  (with `verboseData`, not a bare header) a chain tip the light client verified through another node, or one another node in use also has
  (so a pin never vouches for a tip it served itself); against an operator who runs both your pins, the day is the guard. It is asked again at every lane check, and one that says no three checks in a row is never used again (if it
  was one of the two nodes in use, nothing more is signed until a reload);
  the bar names it all day, with a warning: "pin these nodes" is what an attacker would tell you. A record's nodes are used for reading at
  once only while the record came in the page's own name list (`public/names.json`); a record from anywhere else (the registry, once built) has
  its nodes wait in the same way. For value they never count (value needs two of your own admitted pins, on different hosts); the bar says
  whether the nodes in use are the record's or yours.
  With two or more of your own admitted, both nodes come from them; with one, the second still comes from the record or the resolver. Only `wss://` counts (or `ws://` to
  your own machine). Headers are not yet checked as a full light client would (difficulty and total work).
- **No engine here is fit for value** while the key lives in the page: whoever serves the page, a renderer bug or a timing attack from a box
  in the same process can reach it. Before real money, the key must leave the page, to a wallet extension or a separate signer. Both are built
  (`docs/signer.md`): a signer window on a site of its own (`signer/`), and KasWare; the signer window is not published yet, and on
  Safari it shares the page's process. Kastle is built but not offered at login (it relays any frame's wallet requests as the page's): only a
  developer's device with `localStorage['kb.dev.kastle'] = '1'` lists it.

## Licence

Apache License 2.0: see `LICENSE` and `NOTICE`. You may use, change and share the code, including commercially, as long as you
keep the licence and notices; it also grants a licence to any patents the contributors hold on their contributions. Parts made by
others keep their own licences (see Notes).

## Notes

`src/chain/lanefeed.js`, `sigcheck.js`, `headers.js` and `sender.js` come from the engine of a larger project; some of their comments mention
files that are not in this repository. The Kasia compatibility follows Kasia's protocol (K-Kluster/Kasia, ISC licence, copyright the Kasia authors); its cipher is reimplemented here
with `@noble`, and its test fixtures were made with Kasia's own cipher code. `public/kaspa/` is a build of the Kaspa WASM SDK (ISC licence, see `public/kaspa/LICENSE`) that
includes the lane-proof functions of rusty-kaspa pull request 1178, built from the pull request's public head (ac49c50) in a clean checkout; two
builds gave identical bytes (`docs/sdk-build.md` has the command, toolchain and hashes).
