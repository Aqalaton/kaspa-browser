# The key outside the page

Until now the Kasweave Browser kept the wallet key in the page that also hosts every app's sandboxed frame. The sandbox keeps an app out of the page by
the browser's rules, but on Firefox and Safari the app's frame runs in the **same operating-system process** as the page (`src/browser/engine.js`),
so a timing attack or a renderer bug could read the key. This change moves the key out of that page, to one of two places:

1. **A signer window**: a small page on **another site** (another registrable domain), opened as a pop-up (`signer/`, built with
   `npm run build-signer`).
2. **A wallet extension**: Kastle or KasWare (`src/browser/extsigner.js`).

The key stays in the page only if the person chooses it, or if this build has no signer window and no extension is installed.

## What moved

| | before | now (signer window or extension) |
|---|---|---|
| where the key is typed and kept | the browser's page | the signer window's page, or the extension |
| who builds the order's transaction | the page | the page (it has the node and the coins) |
| who shows the order before signing | the page's dialog | the signer window, from the transaction itself (the extension shows its own approval) |
| "don't ask again" | the page | the signer window (per lane and order kind, with the same limits: `src/browser/grant.js`) |
| what the page gets back | nothing (it signs itself) | the address, and signatures |

The protocol:

1. The page builds the transaction with `createSender({ address, sign })` (`src/chain/sender.js`).
2. The page sends it unsigned, as the Kaspa SDK's safe JSON. Each input carries the coin it spends.
3. The signer decides what to sign:
   - It reads the order out of the transaction's payload (`src/signer/txcheck.js` `readLaneTx`).
   - It signs only a **version-1 transaction in a lane** (never the native subnetwork).
   - Every input must spend **its own plain coins**.
   - The **one output** must be the change back to itself.
   - The fee must be at most 0.05 KAS.
   - The order must be one the browser would accept from an app.
4. If the page lies about a coin's amount, the result is an invalid signature, not a bigger fee. A Kaspa signature commits to the amount of the
   coin it spends, and every input is the signer's own (tested).
5. The page takes back **only the signature scripts** (`takeSignatures`, then `withSignatures` in `src/browser/outside.js`). It does this only after
   checking three things:
   - the signed transaction is, field for field, the one it sent;
   - each signature is SIGHASH_ALL, so the outputs cannot be changed after signing;
   - each signature checks against its coin (`src/chain/sigcheck.js`).

   This means an extension can sign, but cannot change what goes out.

**Messages between the page and the signer window** (`src/browser/popsigner.js`, `signer/main.js`, every message tagged `kbs: 1`):

- The page opens the window from a click (pop-up blockers allow nothing else), at `<signer>#from=<page origin>`.
- The signer accepts messages only when both hold:
  - they come from `window.opener`;
  - their origin is the one named in `#from`, and that origin is on the signer's list (`signer/allow.json`, fixed at build time).
- The signer posts only to that origin. A page at another origin that opens the signer with someone else's `#from` gets nothing.
- The page accepts messages only from the window it opened, at the signer's origin, and posts only to that origin.
- The page refuses a signer on its own **site**, not only its own origin (`src/browser/site.js`, below).
- The signer refuses to run inside a frame. A meta policy cannot set `frame-ancestors`, and gateways cannot be asked for headers.
- The signer loads only its own files and connects nowhere else (`connect-src 'self'`).
- Closing the signer window, or logging out there, logs the page out.

## What an app (or a page taken over by one) can and cannot do now

- **It cannot read the key.** It is not in the page's memory. In Chromium, the page's JavaScript heap was searched for the key after logging in
  through the signer window and signing: not found. A same-site page that held the same characters as a string was found by the same search, which
  shows the search works.
- **It can still ask for signatures.** Each order is shown in the signer window, read from the transaction itself, with:
  - its lane and its exact fee;
  - the origin that asked for it.

  An order is signed without being shown only under a "don't ask again" grant the person gave in the signer window. Such a grant covers one lane
  and one order kind, and is limited in time, count, bytes and fees.
- **It cannot make an order pay anyone.** The signer refuses any output but the change, any coin but its own, and any fee above 0.05 KAS.
- **It cannot sign into another lane** unless the person approves an order shown with that lane's id.
- **The app name the signer shows is the page's word.** The signer says so. What it can check is the lane and the order.
- **With Kastle, an app can make Kastle ask you.** Kastle's content script forwards every wallet-shaped message posted to the browser's window to
  the wallet as the browser's own request. It does not check which window posted it. Kastle then shows its approval for that request, and an app's
  frame can post such messages.
  - Nothing in the page can stop this. A listener in the capture phase that calls `stopImmediatePropagation` does not stop an extension's content
    script, which runs in its own world (measured in Edge 134; `tools/ext-frames.mjs`, with a mock extension built like Kastle's content script).
  - KasWare is not exposed this way. Its page script and content script talk over a BroadcastChannel with a random name, which the app's
    opaque-origin frame cannot join, even under the right name (same test).
  - Such a request bypasses the browser's own limits on signing (the "don't ask again" grant, the order checks, the secret check): only Kastle's
    approval stands between an app and a signature. So the login offers Kastle last, as "not recommended", with that warning, and uses it only
    after a second click (ninth review, 1 Dec 2026). The relay works whenever Kastle has been connected to the browser's origin, whether or not
    the person logged in with it here: the browser cannot stop it, only not set it up.
  - Kastle could close this by checking `event.source === window`.
- **An app's frame does not get the extension's object.** KasWare's content script runs in all frames but without `match_about_blank`, and
  Kastle's runs in the top frame only, so neither reaches the sandboxed srcdoc frame (same test).

## Which browsers are protected

The signer window is a pop-up of another site, opened **with an opener** so the two pages can talk. Whether it gets a process of its own is up to the
browser:

| browser | signer window in a process of its own? | source |
|---|---|---|
| desktop Chrome, Edge, Brave (site isolation) | **yes** | measured: the renderer count rose by one when the signer window opened; a same-site pop-up did not add one (`tools/signer-e2e.mjs`; Playwright's headless shell needs `--site-per-process`, which desktop Chrome has by default) |
| desktop Firefox (Fission, the default since Firefox 95) | **yes**, as documented: Fission puts each site in its own process, pop-ups included | not measured here: Playwright's Firefox does not start on this machine |
| Safari, and every browser on iPhone and iPad (WebKit) | **no** | WebKit source at 92124e55 (1 Dec 2026): `WebPageProxy::createNewPage` (`Source/WebKit/UIProcess/WebPageProxy.cpp`, around line 13409) gives a pop-up opened with an opener the opener's process; `SiteIsolationEnabled` is `unstable`, default false (`UnifiedWebPreferences.yaml` line 6124). Measured with Playwright's WebKit: the signer window added no process; a cross-site pop-up opened with `noopener` did |
| Chrome on Android | only for sites it isolates (sites where a password was typed, among others) | Chrome's partial site isolation; not measured |
| Firefox for Android | no (no Fission) | not measured |

- **On WebKit**, the signer window keeps the key away from apps by the browser's rules, but not from timing attacks. The login choice says so
  (`signerWindowWarning`, `src/browser/engine.js`).
- **A wallet extension** keeps the key in the extension's own process in every browser that runs one. But Kastle and KasWare are Chromium
  extensions, so there is none for Safari.
- **What would protect Safari** (designed, not built): a signer window opened with `noopener`. WebKit gives a cross-site `noopener` pop-up its own
  process (measured). It would work like this:
  - The unsigned transaction goes in the window's address fragment, because there is no message channel without an opener.
  - The signer signs and submits the transaction to a node itself.
  - The page watches for the transaction id, which it knows in advance: Kaspa's transaction ids exclude signatures.
  - The cost: one window, and one unlock, for every order.

## The person's side (UX)

1. **Log in.** When this build has a signer window (`signer.json`) or an extension is installed, Log in asks where the key should be:
   - Signer window (first);
   - KasWare;
   - Kastle;
   - Key in this page. Where the page shares a process with apps, this option carries the existing warning.
2. **Signer window:** it opens on the click, and the person logs in there with the same wallet panel as before. The words or key are typed only
   there, and a saved wallet is kept in the signer's own storage. The bar shows the address and "(signer)". Clicking the bar again brings the window
   forward.
3. **An order:** it is shown in the signer window, with Sign / Cancel and "don't ask again". The page shows no dialog of its own. The window lists
   what it signed, including orders signed without asking.
4. **Closing the window** logs out. The next order says to log in again.
5. **Extension:** the page's own dialog shows the decoded order first, then the extension shows its approval. There is no "don't ask again": the
   extension asks every time.
6. **Kasia** (reading and sending encrypted messages) still needs the key in the page, to open messages. With the signer window or an extension, it
   says so and is not started.

## Wallet extensions (research, 30 Nov 2026)

All findings below come from reading source. None of these extensions was installed or run.

- **Kastle** (`forbole/kastle` 556f094, extension 2.63.2):
  - API: `window.kastle.connect()`, `getAccount()`, `getNetwork()`, `switchNetwork('testnet-10')`.
  - Signing: `signTx(networkId, safeJson)`, which returns signed safe JSON without broadcasting (`api/browser.ts` line 213).
  - Networks: mainnet and testnet-10.
  - Its popup deserializes and signs the transaction as given, so version, subnetwork, payload and compute budget survive. A version-1
    transaction passes its covenant check when every input is the wallet's own plain coin.
  - A Ledger account refuses anything outside the native subnetwork.
  - **Expected to sign our lane orders.**
- **KasWare** (`kasware-wallet/extension` 14fc4e66, 0.8.50.3):
  - API: `window.kasware.requestAccounts()`, `getNetwork()`, `switchNetwork('kaspa_testnet_10')`.
  - Signing: `signPskt({ txJsonString })`, which returns signed safe JSON without broadcasting.
  - Networks: testnet-10, 11 and 12.
  - It signs the deserialized transaction, but its bundled Kaspa SDK is not in its public source (`link:src/kaspaweb`, git-ignored), so whether
    it keeps a version-1 lane transaction intact is **unverified**. The page checks what comes back either way.
  - `sendKaspa` only builds native transactions.
- **Kaspire** (0.5.34): its signing core refuses any subnetwork but the native one (`crates/kaspa_secure_core/src/pskt.rs` lines 324-327).
  **Cannot sign lane orders**, so it is not offered.
- **OKX, Bitget:** no Kaspa provider documentation found.
- There is no Kaspa wallet-provider standard (KIP). KasWare's `signPskt({ txJsonString })` is the shape others copy.
- **Not run against the real extensions.** Building or installing them would run third-party code. The adapters are tested against mock
  providers of the same shape, including one that changes the output while signing, which is caught (`test/signer.test.mjs`).

## Where the signer window can be hosted

The signer must be on **another site** than the browser, meaning another registrable domain ("eTLD+1" by the Public Suffix List). The page refuses
a signer on its own site (`src/browser/popsigner.js`, with `src/browser/site.js`). If it were not refused:

- browsers may put the two pages in one process (the same-site pop-up in `tools/signer-e2e.mjs` shared the page's process);
- the browser's isolation does not separate them.

Checked against the Public Suffix List on 1 Dec 2026:

- **`ar.io`, `arweave.net` and `turbo-gateway.com` are NOT public suffixes.** Every `<name>.ar.io` is one site, and so is every sandbox subdomain of
  a gateway.
- **`github.io`, `pages.dev`, `netlify.app`, `vercel.app`, `gitlab.io` and `codeberg.page` ARE public suffixes.** Each project's subdomain is its
  own site.

The page's check (`site.js`) bundles only those six suffixes, not the whole list. Any other host falls back to the list's default rule: its last
label is the suffix. A missing entry can only make two different sites look like one, never one site look like two. So when unsure, the check says
"same site" and refuses: `a.co.uk` and `b.co.uk` are refused, though the list would allow them. An IP address is its own site, so a page on
`localhost` and a signer on `127.0.0.1` are two sites, as the end-to-end test uses them. Before 1 Dec 2026 only the page's own origin was refused,
so a signer at another `<name>.ar.io` passed.

Options, if the browser lives at an ArNS name such as `https://kaspa.ar.io`:

1. **On Arweave, under an ArNS name, on another gateway's domain**: e.g. `https://<signer name>.arweave.net`, or an undername
   `https://signer_kaspa.arweave.net` (undernames come with the name). (recommended)
   - Different site from `kaspa.ar.io`. Each version is fixed; the name points at the newest; the origin stays the same, so a saved wallet
     carries over.
   - The same name also answers on `ar.io`. The browser opens only the address in its `signer.json`, and the signer serves only the browser
     origins on its list, so a copy opened elsewhere is refused.
   - Other Arweave content on the same gateway is same-site with the signer, but cross-origin. That is a process-sharing risk only, not a way to
     reach its storage.
   - Needs the signer's own manifest and SDK pieces on Arweave: `tools/publish-site.mjs` publishes the browser's `dist`, and pointing it at
     `dist-signer` is the next step.
   - The owner said earlier: one ArNS name, no undernames. This needs a second name or an undername: **owner's decision**.
2. **A raw sandbox subdomain of another gateway**, e.g. `https://<52 letters>.turbo-gateway.com/`. Works, but every new version is a new origin,
   which loses the saved wallet.
3. **Cloudflare Pages** (`<project>.pages.dev`, its own site by the Public Suffix List). A stable origin, but changeable by whoever holds the
   account, which is weaker than an Arweave version. Ties the signer to a Cloudflare account: check the pseudonym first.
4. **A domain of its own.** Costs money, and needs registering under the pseudonym.
5. **Not acceptable:**
   - GitHub Pages under the browser's account (`aqalaton.github.io`): the same origin as the browser's GitHub copy;
   - a second account: ruled out by the owner;
   - another `*.ar.io` name while the browser is on `ar.io`: the same site.

The signer's list (`signer/allow.json`) must name the browser's fixed origin(s), and the browser's `public/signer.json` must name the signer's URL.
Both are `null` or dev-only today, so nothing changes for users until the owner publishes a signer.

## Our own extension (path C)

Not built. Path A (Kastle; KasWare likely) and path B (the signer window) both work for Chromium and Firefox, and an extension of our own would not
help Safari without App Store packaging.

## Tests

- `npm test`, including `test/signer.test.mjs`. It covers:
  - the signer's refusals;
  - the page's checks of what comes back;
  - a lie about a coin's amount;
  - the sender through an outside wallet: no retry after Cancel, the coin chain kept;
  - the Kastle and KasWare adapters against mock providers;
  - the signer window's origin checks from the page's side;
  - the per-engine warning.
- `node tools/signer-e2e.mjs` (Node 22, `npm i --no-save playwright@1.65.1`) runs Chromium (`kb.test` and `signer.test` via
  `--host-resolver-rules`) and WebKit (`localhost` and `127.0.0.1`), using the real signer build and the real browser page:
  - log in by typing a throwaway key into the signer window;
  - sign, use "don't ask again", refuse a paying order, Cancel;
  - close the window to log out;
  - search the heap and count processes;
  - log in from the browser's own Log in.

  Nothing is broadcast: the coins are made up.
- `node tools/ext-frames.mjs` loads a mock wallet extension (`test/mock-wallet-ext`) into a throwaway Edge profile and checks:
  - the app's frame does not get the extension's object;
  - a Kastle-like relay does see an app's wallet request;
  - a KasWare-like channel cannot be reached.

## What remains

- **Publish the signer** on a site of its own (above).
- **Set `signer.json` and `signer/allow.json`** to the published addresses.
- **Run once with Kastle, and with KasWare**, on testnet-10, with a funded throwaway key. This would confirm:
  - that each signs a version-1 lane order unchanged;
  - how it shows one;
  - for KasWare, its bundled SDK.
- **Safari:** the `noopener` signer (above), or accept the warning.
- **Kasia** through the signer window: the signer would open messages for the page, which means sharing what it decrypts with the page.
- **Report the content-script issue to Kastle:** `event.source` is not checked. Posting an issue is the owner's call.
- **Firefox:** run `tools/signer-e2e.mjs` against Firefox through the puppeteer setup that works on this machine, to measure Fission rather than
  cite it.
