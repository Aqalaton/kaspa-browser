# Kaspa Browser

A web page that opens **server-free apps by name**, in any ordinary browser. Nothing to install.

- The app's **code lives on Arweave**, and the browser runs it only if it matches the SHA-256 in the app's record.
- The app's **data lives in its own Kaspa lane** (a KIP-21 subnetwork). The browser reads the lane and checks it against Kaspa lane proofs.
- The app runs **sealed in a sandbox** with no network and no access to your key. It can only ask you to sign, and you see the order itself.

**Testnet only** (Kaspa testnet-10, Arweave via ar.io's testnet). Never use a key that holds real money.

Try it: **https://aqalaton.github.io/kaspa-browser/#canvas**, a shared pixel canvas (one cell every 6 seconds per painter).

## How opening `canvas.kaspa` works

1. **The name.** Names end in `.kaspa`. The browser never guesses at names from other Kaspa registries (KNS `.kas`, dotk.name `.k`): it says
   which registry they belong to. Today names come from a fixed list served with the page (`public/names.json`). Next: a name registry that is
   itself a lane app, keeping every version.
2. **The code.** The record names an Arweave item and its SHA-256. The browser fetches the item from any gateway in the record and runs it only
   if the hash matches. A gateway is not trusted (`src/browser/fetch.js`).
3. **The box.** The app runs in an iframe with `sandbox="allow-scripts"` and no `allow-same-origin`: an opaque origin that cannot read the
   browser's page, storage or key. In front of the app's HTML the browser puts a Content-Security-Policy with `default-src 'none'`, so the
   app has no network at all.
4. **The runtime.** The browser reads the app's lane through a lane feed (or a node), and every 10 s checks the lane tip it rebuilt against a
   Kaspa lane proof on a header it verified itself (`src/chain/lanefeed.js`). `src/lane/replay.js` keeps every order in the lane with the tick
   it landed on, and undoes reorganisations. The app gets that list and replays it with its own rules.
5. **The wallet.** The key stays in the browser's page (encrypted with your password in this browser). An app asks to send an order; the
   browser refuses anything that is not a short plain app order, shows you the order exactly as it will be signed, and signs it only into
   that app's own lane.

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

Replaying the events (advance your state to `e.t`, then apply `e.o` as sent by `e.a`) gives the same state on every machine. After a
reorganisation the app gets a new `reset`.

## Making an app

1. Write the rules with no imports (see `src/apps/canvas/core.js`), a page (`app.html` with `<script>/*APP*/</script>`) and `app.js`.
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

- **The page itself is served by a website,** and whoever serves it could change it. Next: the browser itself on Arweave under its own
  hash, kept small enough to read, and signing through a wallet extension instead of a key in the page.
- The name list is fixed and served with the page.
- An app replays its lane from its start: fine for small apps; busy apps will need snapshots.
- The canvas's lane feed is a quick tunnel from one machine; when it is down, the browser reads every block from a node (slower).
- Items on Arweave's testnet may not be kept for ever.

## Notes

`src/chain/lanefeed.js`, `sigcheck.js`, `headers.js` and `sender.js` come from the engine of a larger project; some of their comments mention
files that are not in this repository. `public/kaspa/` is a build of the Kaspa WASM SDK (ISC licence, see `public/kaspa/LICENSE`) that
includes the lane-proof functions of rusty-kaspa pull request 1178.
