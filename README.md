# Kaspa Browser

A web page that opens **server-free apps by name**, in any ordinary browser. Nothing to install.

- The app's **code lives on Arweave**, and the browser runs it only if it matches the SHA-256 in the app's record.
- The app's **data lives in its own Kaspa lane** (a KIP-21 subnetwork). The browser reads the lane and checks it against Kaspa lane proofs.
- The app runs **sealed in a sandbox** with no network and no access to your key. It can only ask you to sign, and you see the order itself.

**Testnet only** (Kaspa testnet-10, Arweave via ar.io's testnet). Never use a key that holds real money.

Try it: **https://aqalaton.github.io/kaspa-browser/canvas.kaspa**, a shared pixel canvas (one cell every 6 seconds per painter).

## This browser on Arweave

Every version of the browser itself can be stored on Arweave (`tools/publish-site.mjs`): each file as an item, tied into one site by an
Arweave path manifest, so that version lives at one address that never changes. The versions are listed in `site-versions.json`.

- **Newest on Arweave mainnet:** https://turbo-gateway.com/2Tlah3U569bjmwW7ZAQcj_GRuZXH0cT-O7CoUYUF6DA/canvas.kaspa (also at
  `https://arweave.net/<the same id>/` once arweave.net has indexed it; every version is in `site-versions.json`). Uploaded through ArDrive
  Turbo's free tier: the SDK is gzipped into pieces under 105 KiB, and a new version uploads only the files that changed (`site-items.json`).
- **Apps by path:** an app opens at `<site>/canvas.kaspa`. The manifest's fallback (and GitHub Pages' `404.html`) send any path to the
  browser's page, which opens the app the path names, so one ArNS name for the browser gives every app an address, e.g.
  `https://<name>.ar.io/canvas.kaspa`. Old `#canvas` links still work.
- The gateway serves each version from its own sub-domain, so versions are isolated from each other and from other sites.
- The 11 MB Kaspa SDK is stored in pieces (`kaspa/wasm.json`); the browser joins them and checks their SHA-256 before using them.

What this protects, and what it does not:
- A version cannot be changed after it is published: a dishonest or hacked website cannot quietly swap the browser you open by its id.
- The gateway is still trusted to hand over the right bytes for an id. A checking client (for example ar.io's verifying extension) removes
  that; a plain browser tab does not check.
- A version's name list and blocklist are frozen in it. A later blocklist entry does not reach an older version (next: signed list updates).
- Older versions are on Arweave's testnet, served only by ar.io's testnet gateway (which some networks refuse). Mainnet versions are served by
  any Arweave gateway.

## How opening `canvas.kaspa` works

1. **The name.** The browser's own names end in `.kaspa`, from a fixed list served with the page (`public/names.json`; next: a name registry
   that is itself a lane app, keeping every version). Names ending in `.k` come from **dotK**, a second namespace (below). The bar always says
   which: "name from the .kaspa list" or "name from dotK (.k)". KNS `.kas` names are not read: the browser says which registry they belong to.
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
   - the browser's page forbids its frames to navigate (`frame-src 'none'`), so an app cannot leave carrying data in a URL.

   `test/leaks.html` checks all of this in a real browser with hostile probe apps, against a control (the box before 29 Nov 2026) that leaked
   through WebRTC, a nested frame, a new script and a navigation.
4. **The runtime.** The browser reads the app's lane through a lane feed (or a node), and every 10 s checks the lane tip it rebuilt against a
   Kaspa lane proof on a header it verified itself (`src/chain/lanefeed.js`). It also checks the chain's current tip (a feed that stops sending
   new orders is reported within about 30 s), proves each stretch of the lane's history at its last block (after a quiet spell longer than the
   finality depth, about 12 hours, Kaspa restarts a lane's tip, so one proof covers one stretch; the bar says if older stretches are too old to
   prove), and asks a second node, picked separately, to confirm the first node's chain and that it is not lagging. Proof headers must link to
   their parent and their target must not be far easier than the second node's. The app sees its orders only after the first checks pass, and a
   failed check HALTS it: no more orders, nothing more signed, and on reload the feed that failed is skipped for an hour. A feed cannot relabel an
   order's sender: only senders the browser checked count. `src/lane/replay.js` keeps every order in the lane with the tick
   it landed on, and undoes reorganisations. The app gets that list and replays it with its own rules.
5. **The wallet.** Logging in opens a wallet panel on the right, under the Log in button, and dims the rest of the page. A wallet is a
   standard 24-word secret phrase (BIP39; it asks 3 words back to be sure you wrote it down), and the address is the first one on the standard
   Kaspa path m/44'/111111'/0'/0/0, so the same words open the same wallet in Kaspium, Kasware or Kaspa NG (checked against rusty-kaspa's own
   test vector, test/seed.test.mjs). You can also open a wallet with 12 or 24 words, or a bare private key; each field says what is wrong as you
   type (which word is misspelt, how many words, a phrase that does not check out). The words and key stay in the browser's page (saved only if
   you choose, encrypted with your password). An app asks to send an order; the
   browser refuses anything that is not a short plain app order, shows you the order exactly as it will be signed, and signs it only into
   that app's own lane.

### `.k` names (dotK, testnet-10)

[dotK](https://github.com/supertypo/dotk-covenants) keeps names on Kaspa itself: each name is a covenant "deed" UTXO (one per name, enforced by
consensus), and its records are a "card", a P2SH output at output 1 of the transaction that made the deed's current UTXO, committing to the hash of
a CBOR record map. A `.k` name opens an app when its records hold **`kb.app`**: a text record holding a JSON app record with the same fields as a
`names.json` record (`arweave`, `sha256`, `network` = `testnet-10`, optional `title`, `about`, `caps`, `gateways`, and `lane` with `subnetworkId`,
`start`, `feeds`, plus `startHash` and `startDaa`). The app is then opened exactly as a listed one: its code is checked by its SHA-256.

How a `.k` name is checked (`src/browser/dotk.js`):
- dotK's API (`api-tn10.dotk.name`) is only asked where to look. The browser re-derives the deed's address from the name and owner (with the deed
  covenant's own bytes, checked against their pinned template hash) and the card's address from the record blob's hash, and refuses an answer
  for another registry, another name, or one that disagrees with itself.
- Then the browser's own node must hold the deed under dotK's registry covenant id (`4a4ca31e...442c`) and the card as output 1 of the deed's
  own transaction (the dotK SDK's reader rules). An API that lies about the owner or the records points at addresses that hold nothing, and the
  name is not opened. The bar says "its deed and card checked on the node".
- A node that cannot say (no UTXO index, no covenant ids) leaves the name on the API's word: the bar says **"unverified (dotK API)"**, and the
  API's answer must still agree with itself (the blob must hash to its card).
- A name held by a covenant (escrow), a subname (`bob.alice.k`) or a name without a `kb.app` record opens nothing, and the bar says why.
- `.k` and `.kaspa` names never share anything: `canvas.k` is not `canvas.kaspa`, and the blocklist blocks them separately (`"name": "canvas.k"`).
- The browser only reads dotK: it never registers a name or spends anything there. To publish an app under a `.k` name, its owner sets the
  `kb.app` record with a dotK wallet.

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
- **paying nobody**: an order goes only into the app's own lane, and its one output is the change back to the wallet (`src/chain/sender.js`
  refuses anything else), so the fee is all it costs.

When a limit is reached, the next order is shown, saying which limit. Before this, the worst case was 10 KAS of fees signed unseen in one tab.

- **`kasia`**: the browser follows the chain for Kasia messages, opens the ones sealed for the person's key (the key never leaves the
  browser's page), and streams them to the app; it seals and sends the app's handshakes and messages after showing the person the recipient
  and the text. The app sees the text of its user's own messages, and has no network to pass it on.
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
| app | `send` | `id`, `order` |
| app | `login` | |
| browser | `reset` | `events: [{t, a, o}]` (tick, sender, order), `startTick`, `tick` |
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

## Making an app

1. Write the rules with no imports (see `src/apps/canvas/core.js`), a page (`app.html` with `<script>/*APP*/</script>`) and `app.js`.
   The page may have **one** inline script (the bundle) and no event-handler attributes (`onclick="..."`): use `addEventListener` or
   `element.onclick = ...` in the script. The browser refuses anything else.
2. `npm run build-app -- NAME` bundles it into one HTML file (`dist-apps/NAME.html`) and prints its SHA-256.
3. Give it a lane: a fresh subnetwork id and a start block (`src/apps/canvas/lane.json` shows the fields), and a lane feed that serves it.
4. `AR_KEY=<arweave key file> node tools/publish-app.mjs NAME` uploads it to Arweave (ar.io's free testnet), reads it back, checks the hash,
   and writes its record into `public/names.json`.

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
- A `.k` name is checked against one node's UTXO set (not yet the second node), and the deed covenant's bytes come with the page. No `.k` name
  held a `kb.app` record when this was written (30 Nov 2026), so opening an app by a `.k` name is tested with recorded dotK and node answers
  (`test/fixtures/dotk-live.json`) and made-up chain state; `node tools/k-live.mjs <name>` checks a real name in a headless browser.
- An app replays its lane from its start: fine for small apps; busy apps will need snapshots.
- The canvas's lane feed is a quick tunnel from one machine; when it is down, the browser reads every block from a node (slower).
- Items on Arweave's testnet may not be kept for ever.

- The box is tested automatically in Chromium, Firefox and WebKit on every change and every week (`tools/leak-ci.mjs`,
  `.github/workflows/leaks.yml`), and was tested by hand in Chrome, Firefox 161 and WebKit (29 Nov 2026). Not in Safari itself: run
  `test/leaks.html` there before trusting it (`npm run dev`, `node tools/leak-logger.mjs` behind a public address passed as `?log=`, then
  `/test/leaks.html` and `/test/leaks.html?control`).
- The page itself is the root of trust: whoever serves it (GitHub Pages, an Arweave gateway) could serve another one, and the SDK pieces are
  checked against a list served with it. On GitHub Pages the page, and its saved wallet, share an origin with every other Pages site of the account.
- Kasia messages are read from one node's data, without a lane proof or a signature check: a dishonest node could hide one or forge its sender.
- **Who sent an order paid from a coin outside the lane**: Kaspa's transaction ids do not cover signatures, so the browser also checks that the
  signatures were MINED: the feed sends the mining block's header and the merkle path to the order's full hash (`src/chain/txproof.js`); reading
  from a node, the browser fetches that block itself. The header must meet the chain's real difficulty. What remains: a miner who mines a real
  block holding a re-signed copy (never accepted) could still mislead; Kaspa does not record which copy was accepted.
- Lane history older than the nodes keep cannot be proven (the bar says so). The two nodes come from one public list, and headers are not yet
  checked as a full light client would (difficulty and total work).

## Notes

`src/chain/lanefeed.js`, `sigcheck.js`, `headers.js` and `sender.js` come from the engine of a larger project; some of their comments mention
files that are not in this repository. The Kasia compatibility follows Kasia's protocol (K-Kluster/Kasia, ISC licence, copyright the Kasia authors); its cipher is reimplemented here
with `@noble`, and its test fixtures were made with Kasia's own cipher code. `public/kaspa/` is a build of the Kaspa WASM SDK (ISC licence, see `public/kaspa/LICENSE`) that
includes the lane-proof functions of rusty-kaspa pull request 1178. `src/browser/dotk-deed.js` (the dotK deed covenant's bytes) and
`test/fixtures/dotk-vectors.json` come from the dotK SDK (supertypo/dotk-sdk, MIT licence); `src/browser/dotk.js` follows its address and
card rules.
