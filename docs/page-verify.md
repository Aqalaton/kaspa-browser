# Verifying the page itself

The Kasweave Browser checks everything it opens: app code by SHA-256, lane data by lane proofs, headers by work. The page that does those checks
is not checked by anyone. Whoever serves it can serve another page:
- the Arweave gateway, for a version opened by its id;
- the ArNS name holder, for a version opened by name;
- GitHub Pages, or whoever controls the repository.

That page holds the wallet's key.

This folder makes the page verifiable:

- **A signed release manifest.** Every version gets `release.json`: the list of every file the page loads, each with its SHA-256, signed by
  a **release key**.
- **A browser extension** (`verify/extension/`). It pins that key and checks every response the page gets from its own site against the
  signed list **before the page gets it**. A file that does not match never reaches the page, and the tab is taken to a page that says so.
  The toolbar badge says `OK` (verified), `NO` (blocked), `OFF` (checking stopped), or `OLD` (genuine, but older than a release you
  opened before).
- **A command-line check** (`tools/verify-site.mjs <url>`). It fetches a copy's release and every file it lists, from any gateway, and
  checks them.

Status (1 Dec 2026): built and tested in Chromium on a local server. **Not published** to any store. **No real release key exists yet.**
The extension ships with no key pinned and guards nothing until the owner adds one (see "Open decisions").

## 1. What exists already (research, 1 Dec 2026)

**Meta Code Verify** ([repo](https://github.com/facebookincubator/meta-code-verify)) is an extension for WhatsApp Web, Messenger, Instagram
and Facebook.
- It uses the same code in Chromium (MV3) and Firefox (MV2), with only the `webRequest` and `storage` permissions
  ([v3 manifest](https://github.com/facebookincubator/meta-code-verify/blob/main/config/v3/manifest.json)).
- A `document_start` content script watches script tags. It **fetches each script URL again** and hashes that copy, relying on the HTTP
  cache to return the same bytes. A non-blocking `onResponseStarted` listener flags responses it missed and re-fetches that were not
  served from cache ([content.ts](https://github.com/facebookincubator/meta-code-verify/blob/main/src/js/content.ts),
  [setUpWebRequestsListener.ts](https://github.com/facebookincubator/meta-code-verify/blob/main/src/js/background/setUpWebRequestsListener.ts)).
- The manifest is in the page. Its root hash must equal the one Cloudflare publishes as a third party
  ([getCFRootHash.ts](https://github.com/facebookincubator/meta-code-verify/blob/main/src/js/background/getCFRootHash.ts)).
- It **only warns** (an icon state). It hashes a second fetch, not the bytes that ran, so there is a gap between check and use.

**WEBCAT** (Freedom of the Press Foundation; [repo](https://github.com/freedomofpress/webcat), [book](https://docs.webcat.tech/print.html))
is **Firefox-only**. Its FAQ says the design needs blocking webRequest, which Chromium MV3 removed.
- It holds every response with `webRequest.filterResponseData` and checks its SHA-256 against a signed manifest before releasing the
  bytes ([response.ts](https://github.com/freedomofpress/webcat/blob/main/extension/src/webcat/response.ts)).
- It hooks `WebAssembly.*` to check wasm ([wasm.ts](https://github.com/freedomofpress/webcat/blob/main/extension/src/webcat/hooks/wasm.ts)).
- It requires the manifest's exact CSP on every response, and blocks `Refresh` and `Link` headers.
- Sites enroll through a preload list, voted by a 2/3 validator chain after a cooldown.
- Manifests are signed with a Sigsum threshold policy or a Sigstore identity, and logged.
- On failure it blocks the page and shows an error page.

**Isolated Web Apps / Signed Web Bundles** (Chromium) are the platform answer. An app is a bundle signed with Ed25519 or ECDSA P-256
([integrity-signature.md](https://github.com/WICG/webpackage/blob/main/explainers/integrity-signature.md)). Its origin is
`isolated-app://<base32 of the public key>`, so the key *is* the origin
([Scheme.md](https://github.com/WICG/isolated-web-apps/blob/main/Scheme.md)). IWAs enforce a strict CSP and cross-origin isolation.
Availability is the catch: managed ChromeOS and selected partners, an allowlist for installs from Chrome 143, and a dev-mode flag
elsewhere ([intro](https://developer.chrome.com/docs/iwa/introduction.md.txt), [allowlist](https://developer.chrome.com/docs/iwa/allowlist)).
They are not usable for this today.

**Subresource Integrity** has these limits:
- It covers `<script>` and `<link>` (stylesheet, preload, modulepreload), **never the top-level document**, and the document is what
  carries the hashes. Whoever serves the HTML chooses the hashes
  ([MDN](https://developer.mozilla.org/en-US/docs/Web/Security/Subresource_Integrity)).
- An import map's `integrity` key covers `import()` (Chrome 127; [MDN](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script/type/importmap)).
- `fetch()` has an `integrity` option.
- There is no wasm-specific integrity.

The page already hashes the SDK itself (`src/chain/sdk.js`) against a list served with it, which is the same circular trust.

**ar.io Wayfinder** ([wayfinder-core](https://github.com/ar-io/wayfinder/blob/main/packages/wayfinder-core/README.md)) checks Arweave data from
untrusted gateways, with strategies that trust different things:
- **Remote:** the serving gateway's `x-ar-io-verified` claim.
- **Hash:** compare with `x-ar-io-digest` from *trusted* gateways
  ([hash-verification.ts](https://github.com/ar-io/wayfinder/blob/main/packages/wayfinder-core/src/verification/hash-verification.ts)).
- **Data root:** compare with a trusted gateway's `/tx/<id>/data_root`.
- **Signature:** trustless given the id. For ANS-104 items it range-fetches the item header (located by
  `X-AR-IO-Data-Item-Offset` and similar headers), checks that the item id equals the id asked for, and verifies the signature
  ([signature-verification.ts](https://github.com/ar-io/wayfinder/blob/main/packages/wayfinder-core/src/verification/signature-verification.ts),
  [headers](https://docs.ar.io/build/run-a-gateway/manage/verification-headers/)).

**How an Arweave id commits to its data.**
- **A v2 transaction.** Its id is SHA-256 of its signature. The signature covers a deep hash of the header, including `data_root`,
  the Merkle root over the data's chunks of at most 256 KiB
  ([transaction.ts](https://github.com/ArweaveTeam/arweave-js/blob/master/src/common/lib/transaction.ts),
  [merkle.ts](https://github.com/ArweaveTeam/arweave-js/blob/master/src/common/lib/merkle.ts)). With the header from anywhere, a client
  checks SHA-256(signature) = id and the signature, then rebuilds `data_root` from the bytes or checks `/chunk` proofs. No gateway is
  trusted.
- **An ANS-104 data item** (how this repository publishes: Turbo bundles). Its id is SHA-256 of its signature. The signature covers
  `deepHash(["dataitem", "1", signature type, owner, target, anchor, tag bytes, data])`
  ([ANS-104](https://github.com/ArweaveTeam/arweave-standards/blob/master/ans/ANS-104.md); the reference code includes the signature type:
  [arbundles](https://github.com/Irys-xyz/arbundles/blob/master/src/ar-data-base.ts)). A gateway's `/raw/<id>` gives only the data, so a
  client also needs the item's header bytes.

  `core.js itemProblem(itemBytes, id)` does this check (tested on items made by `src/arweave.js`).

**What MV3 allows.**
- `chrome.debugger` may use the DevTools protocol's **Fetch** domain: pause responses after their headers, read the body, then fulfil or
  fail the request ([debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger),
  [protocol](https://github.com/ChromeDevTools/devtools-protocol/blob/master/json/browser_protocol.json)). The browser shows a
  "started debugging this browser" bar.
- declarativeNetRequest session rules can name tabs (`tabIds`, `excludedTabIds`)
  ([DNR](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest)).
- Extension pages may only run their own packaged scripts (`script-src 'self' 'wasm-unsafe-eval'`, no remote code). Sandboxed extension
  pages get an opaque origin with no storage
  ([CSP](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy),
  [sandbox](https://developer.chrome.com/docs/extensions/reference/manifest/sandbox)).
- Firefox MV3 keeps blocking webRequest and `filterResponseData` (permission `webRequestFilterResponse`, from Firefox 110;
  [MDN](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/webRequest/filterResponseData)).

## 2. The design, and why

**The release (`tools/release-manifest.mjs`, format in `verify/extension/core.js`).**

```json
{ "kaspaBrowserRelease": 1, "payload": "<JSON text>", "signatures": [{ "key": "<Ed25519 public key>", "sig": "..." }] }
payload: { "format": 1, "name": "kaspa-browser", "version", "commit", "seq", "created", "fallback": "index.html", "files": { "<path>": "<sha256>" } }
```

- **What is signed.** The signed bytes are `kaspa-browser-release-v1\n` followed by the exact payload text. The prefix keeps a signature
  made for anything else from counting, and signing the exact text means no JSON canonicalisation is needed.
- **`files`.** Every file in the served layout. For Arweave that is the layout `tools/publish-site.mjs` uploads: with
  `RELEASE_KEY=...`, publish-site signs over the SDK's gzipped pieces and their lists, puts `release.json` into the path manifest, and
  records the release's hash in `site-versions.json`.
- **`fallback`.** The file a page load at a non-file path must be (`/canvas.kaspa` gets the page).
- **`seq`.** Only grows; the build uses the time.
- **Ed25519** because WebCrypto verifies it natively in Chromium, Firefox, Safari and Node, so the extension carries no crypto library.
  A Kaspa Schnorr (secp256k1) key would need one bundled, which is possible later.
- **Several keys and a threshold** (`keys`, `threshold` in `config.json`). For example 2 of 3, so one stolen key cannot sign a release.
  Releases can also be refused below a sequence number (`minSeq`) or by hash (`revoked`).

**Binding to the Arweave id.** `release.json` is a file in the version's path manifest. The manifest id commits to the manifest item,
which names the `release.json` item, which commits to its bytes, which list every file's hash. So one Arweave id pins the whole release,
trustlessly, given item headers (`itemProblem`). The release key adds who made it.

**The extension (Chromium): check the bytes the tab actually gets, before it gets them.**

1. **A gate.** Dynamic declarativeNetRequest rules cover every guarded place. An origin that serves nothing but the release (an Arweave
   sandbox subdomain, an ArNS name's subdomain, a host of its own) is guarded **whole**, because the web's boundary is the origin: an
   unchecked page at another path of the same origin could read the saved wallet and script the page's windows. Such a page is blocked.
   Hosts that serve other things too (the bare gateway hosts, `aqalaton.github.io`: `sharedHosts`) are guarded at the release's prefix
   only. They outlive browser restarts, so the gate is up before the
   extension's worker even starts.
   - They redirect page loads in tabs the extension is not attached to, to `open.html`.
   - They block every other request from such tabs.
   - A session rule lets attached tabs through.

   Nothing from a guarded place reaches a tab the extension cannot check.
2. **`open.html` attaches.** It attaches `chrome.debugger` to the tab, turns on Fetch interception at the response stage for the guarded
   places, disables the HTTP cache, and bypasses service workers (one left by an earlier, unchecked visit cannot answer instead). Then it
   loads the address again.
3. **Every paused response.**
   - On a page load, the extension reads `release.json` from the same place, fresh, and opens it with the pinned keys.
   - It hashes the response body and looks the path up.
   - A match is **fulfilled with the verified bytes and headers the extension chooses**: a `Content-Type` by path, `no-store` and
     `nosniff`. The server's headers (`Refresh`, `Link`, `Set-Cookie`, anything else) never reach the page.
   - A mismatch is **failed**, and the tab goes to `blocked.html`.
   - A path not in the release is refused quietly, because the page probes for optional files such as `kaspa/js.json`.
   - A redirect may only lead to another guarded place.
4. **When checking stops.** If the debugger is detached (the user cancels the bar), the badge says `OFF` and the gate closes again for
   that tab.

**Why not the alternatives.**
- **Code Verify's re-fetch.** It checks a copy, not what ran, and only warns. A gateway can serve different bytes to the second request.
- **A "verified launcher" that runs the page from an extension origin.** MV3 extension pages cannot run inline or blob scripts. The page
  needs both: every app is one inline script in a `srcdoc` frame, and the SDK is imported from a blob. A sandboxed extension page has an
  opaque origin with no `localStorage`, so the wallet could not keep its encrypted vault.

  Running the page there would mean rewriting it. Instead, `open.html` *is* the launcher: the page always runs at its own origin, but
  only on bytes the extension has checked. The command-line `verify-site.mjs` covers "check a copy before opening it".
- **Telling the page it is verified.** A forged page would simply forge the answer or skip the question. The protection is that
  unverified code never runs, and the user sees it in the badge, which the page cannot draw on. A copy that was not checked is never
  vouched for: no `OK`.

**Firefox** (`manifest.firefox.json` copied over `manifest.json`). The same checks run through `webRequest.filterResponseData` and
header replacement in `onHeadersReceived`, which is WEBCAT's route. **Written but not run:** Playwright cannot load Firefox extensions.
Safari has no equivalent.

## 3. What it protects, and what it does not

It protects, once installed:
- **A gateway, ArNS name holder, CDN or network** that serves a changed page, script, style, wasm, JSON or SDK piece, or adds a script:
  blocked before it runs.
- **Hostile headers:** dropped.
- **A release signed by any other key:** refused.
- **An older genuine release** (rollback): shown as `OLD`, refused below `minSeq` or when revoked.

It does not protect:
- **The first install of the extension.** That is the new root of trust: whoever gives you the extension (a store, a zip, this
  repository) gives you the pinned key. Check the key id the popup shows against one the owner publishes in several places.
- **A stolen release key.** The thief can sign a release. A threshold of keys limits this. A public, append-only log of releases would
  make a targeted release visible (WEBCAT logs with Sigsum); one option is the release hash in a Kaspa transaction or on Arweave. **Not
  built.**
- **Key rotation and revocation.** These travel by extension update: a new `config.json`. A store's update channel is then trusted too.
  An unpacked install never updates by itself.
- **Places not in the config.** A new Arweave version is guarded only once its id is in `config.json` (or it is served at a guarded
  prefix).
- **Other pages on a shared origin.** The web's boundary is the **origin**, not a path. On a dedicated origin the extension blocks
  every page outside the release. On GitHub Pages, any other site of the same account (`aqalaton.github.io/*`) shares the origin, so it
  can read the page's storage and script a window it opened, unchecked, and the extension cannot block the account's other sites. Use
  origins that serve nothing else: Arweave sandbox subdomains, an ArNS name's subdomain, or a dedicated domain.
- **Your browser.** A malicious browser, another malicious extension, or malware on the machine.
- **Anything without the extension:** another browser, a phone (no extension), or the extension disabled. The page cannot know, by
  design.
- **What the page then does.** It is the honest page: apps, lanes and the wallet are its own checks (README).
- **Workers.** The page registers no service worker, and others are bypassed. Dedicated workers' requests go through the tab's
  interception, but this has not been tested separately.

## 4. Using it (unpublished)

1. **Make the key (owner).** Run `node tools/release-manifest.mjs --new-key release-key.local.json`. `*.local.json` is git-ignored.
   Keep it offline. Put the printed public key into `verify/extension/config.json` `"keys"`.
2. **Sign each release.**
   - GitHub Pages: `npm run build && RELEASE_KEY=release-key.local.json npm run release-manifest`, which writes `dist/release.json`.
   - Arweave: `RELEASE_KEY=... AR_KEY=... node tools/publish-site.mjs` (`STAGE=<dir>` to try it without uploading).
   - Then add the new manifest id to `config.json` `"arweave.manifests"`, or the prefix to `"prefixes"`.
3. **Install.** Open `chrome://extensions`, turn on Developer mode, choose "Load unpacked", and pick `verify/extension/`. It asks for the
   debugger and for the listed sites. Firefox: copy `manifest.firefox.json` to `manifest.json` and use `about:debugging`; this is
   untested.
4. **Check a copy without a browser:** `node tools/verify-site.mjs https://<gateway>/<id>/`.

## 5. Tests

- **`npm test`** includes `verify/test/core.test.mjs` (33 checks, offline):
  - signatures: a wrong key, a changed hash, a signature moved to another key, a missing domain prefix, threshold 2-of-3, a duplicate
    signature, `minSeq`, revocation;
  - the file list's shape;
  - scopes and paths: query strings, the fallback, unlisted paths, dedicated against shared origins, Arweave sandbox names equal to the
    page's own;
  - the signing tool;
  - an ANS-104 item checked against its id, with one changed byte refused.
- **`npm run test-verify-extension`** (Node 22, `npm i --no-save playwright@1.65.1`, `npm run build` first; `KB_CHROMIUM=<chrome.exe>`
  for another Chromium) loads the unpacked extension into a throwaway Chromium profile. It serves copies of `dist/` on `127.0.0.1` and
  `kb-gw.localhost` (a shared host) and `kb-own.localhost` (a dedicated one), with a throwaway key. All 19 checks passed in 3 runs out of 3
  on 1 Dec 2026:

  | Case | Result |
  |---|---|
  | The honest build | **VERIFIED** (badge `OK`): each of its files checked, the 11 MB wasm checked, an unlisted file refused, an app by path served the fallback |
  | The Arweave layout, staged and signed by publish-site | **VERIFIED**, with each of its 48 gzipped SDK pieces checked |
  | A `Refresh` header on every response | The page never gets it |
  | One changed byte in a JS chunk | **BLOCKED** |
  | A script injected into `index.html` | **BLOCKED**, and it never ran: it would have called the server |
  | The SDK's wasm swapped | **BLOCKED**, and the page is taken away |
  | A release signed by another key | **BLOCKED** |
  | No release | **BLOCKED** |
  | A release on a host of its own | **VERIFIED** |
  | Another page at that origin | **BLOCKED**, and it never ran |
  | Debugger detached | Badge `OFF`, and the tab's next request is blocked, not let through |
  | Control: the injected copy at an unguarded path | The script **runs**, so the probes work |
  | `verify-site.mjs` | Passes the honest copy and flags the changed chunk |

## 6. Open decisions for the owner

1. **Who holds the release key(s), and how many.** Recommended: 2 of 3 Ed25519 keys, offline, held by different people or devices.
   Decide whether one may be a Kaspa key (it would need a secp256k1 verifier bundled).
2. **Publishing the extension.**
   - The Chrome Web Store, Firefox AMO and Edge Add-ons all review `debugger` and broad-host extensions more strictly. The bar the
     debugger shows will worry some users.
   - The store then becomes part of the trust (its update channel can change the pinned key).
   - The alternative is self-distribution, with the key id published in several places.
   - **Nothing has been published.**
3. **Which places to guard.**
   - Arweave versions signed from now on, by id. The versions already in `site-versions.json` have no `release.json` and would be
     blocked, so they are not listed.
   - An ArNS name and a dedicated domain, rather than the shared `aqalaton.github.io` origin.
   - Whether the GitHub Pages workflow should sign. CI would then hold the key; better to sign locally and deploy the signed `dist/`.
4. **A public log of releases** (see section 3), and whether the page should show the release it was built as.
5. **Firefox:** test the written path. **Safari:** no equivalent API; is it out of scope?
