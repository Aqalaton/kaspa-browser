# The `.kaspa` name registry (draft, 29 Nov 2026; commit-reveal and paid commits 30 Nov)

How names that the Kasweave Browser opens (`canvas.kaspa`) are registered, kept and moderated. Today the browser reads a fixed list
(`public/names.json`). This registry replaces it: it is itself an app in a Kaspa lane, so anybody can register and publish, and every browser
reads the same names, checked with lane proofs, with no server to trust.

Principles: **the same price for the same thing, for everyone**; money buys a name, never power over anybody else's; the rules are code,
so nobody (the project included) can take or edit someone else's name; the project is funded in the open.

## 1. What a name can be

- 3 to 32 characters: `a`-`z`, `0`-`9` and single hyphens. No hyphen first or last, no `--`.
- ASCII only: no lookalike letters from other alphabets.
- The browser warns when a name is one edit away from a well-known one (`kasla` / `kasia`).
- A name is always shown with its source ("from the .kaspa registry"), so it is never confused with KNS (`.kas`) or dotk.name (`.k`) names.

## 2. Getting and keeping a name

- **First come, first served.** No auctions: they mostly reward whoever has the most money. "First" means the first **commit**
  (section 2a), so nobody can take a name by watching someone else register it.
- **Rented by the year.** A name is paid for one or more years at a time. It can be renewed any time before it runs out.
- **Grace period:** 30 days after expiry only the owner may renew it. After that it is free for anybody.
- **Price by length** (set before mainnet; on testnet the fees are test coins):

  | Length | Price per year |
  |---|---|
  | 5 to 32 characters | `BASE` |
  | 4 characters | `4 x BASE` (to be set) |
  | 3 characters | `20 x BASE` (to be set) |

  Short names are scarce, so they cost more, as in most name systems. Everyone pays the same price for the same length.
- Holding many names costs many fees every year, whichever wallets hold them: hoarding does not pay.

## 2a. Registering without being front-run: commit, then reveal

A registration that names the name in the open can be copied: someone who sees it on its way (or in the lane) sends the same registration
from their own address with a higher fee, and theirs may land first. So registering takes two orders:

1. **Commit.** `commit { c, len }`, where `c = SHA-256(JSON ["kaspa-name", name, owner, salt])`: the name, the address that will own it, and a
   salt of 32 random bytes (hex) that only the registrant knows, and `len`, the name's price class (`3`, `4` or `5+` characters). The commit
   shows nothing of the name but its price class (the salt stops anyone trying every short name against it). **It pays one year's price for
   its class to the treasury**, in the same transaction (section 2b says why). The commit's place in the lane (tick, then position) is its time.
   Who sent the commit does not matter: only the hash does.
2. **Reveal.** `register { name, years, salt }`, sent by the owner, between `MIN_AGE` (10 minutes) and `REVEAL_WINDOW` (11 hours) after the
   commit (under Kaspa's finality window of about twelve hours, so that the commit and its reveal are always in one stretch of the lane: section 2c). It counts only if some commit hashes to the name, **the reveal's sender** and the salt, with the name's price class, and the name
   is free. The commit's payment counts as the first year; a reveal for more years pays the rest.

**The first valid commit wins.** When two valid reveals claim the same name, the one whose commit is earlier gets it, as long as it is revealed
before the name **settles**, `MIN_AGE` after the first valid reveal for it. After that the name is registered and a later reveal for it
counts for nothing (it is still recorded, and its fee is not taken by the rules, though the network fee is spent).

Why this stops front-running:
- A commit hides the name, so there is nothing to copy before the reveal.
- A reveal shows the name, but a copier's commit can only be made after seeing it: it is later, so it loses, and it cannot be revealed for
  `MIN_AGE`, by which time the name has settled.
- The owner is inside the hash: copying someone's reveal (name and salt) from another address matches no commit.

**Timeouts.** A commit not revealed within `REVEAL_WINDOW` expires and counts for nothing, and **its payment is not returned** (the rules
cannot send money back; they can only count it). Committing again pays again. A commit that is revealed in time but loses to an earlier
commit for the same name is credited to its revealer: that address's next commit of the same class within a year needs no payment. The
browser does both steps for the person: it makes the salt, keeps it with the wallet (encrypted when the wallet is saved), shows the time
left, and reveals by itself after `MIN_AGE` while the page is open, or on the next visit within the window. A lost salt, or a reveal missed
for a day, costs the year's price paid with the commit: the browser says so before the commit is signed.

What it does not stop: someone who learned the name elsewhere (it was announced) and committed first, which is simply first come; and anyone
who can keep a reveal out of the chain for longer than the window, which is censorship, not front-running.

## 2b. Why a commit pays: rolling commits

With free commits (only the network fee), an attacker could commit, from many addresses, to every name in a dictionary, commit again to each
before the last commit expires, and reveal only when somebody else reveals one of those names: its commit is older, so it wins. The earliest
commit, not the first registration, would decide every name in the dictionary, for a network fee every window per name.

A commit that pays a year's price, and is lost when it expires, sets that cost where it should be: holding a commit for one name for a year
costs about 800 years of that name's price (one commit every 11 hours), while registering the name outright costs one. Rolling commits never pays better than registering,
which anyone may do in the open. What remains:

- An attacker may still pay to hold commits for a few names it expects someone to want soon (a name announced, or a project's own word).
  Every 11 hours costs it a year's price per name; that is first come, at a price, not front-running.
- `len` shows a name's price class. Most names are in `5+`, so it says little, but a commit for a three-letter name is visible as such.
- A delay of a reveal within the window (censorship) still lets an older commit win, as before.
- The prices of section 2 are what make this work: if `BASE` is tiny, so is the cost of rolling commits.

## 2c. Senders the browser could not prove

The browser proves an order's sender by the coin its first input spends. When that coin is not an output of an earlier order in the lane, the
browser needs the transaction that made it; when a feed or node does not send that transaction, the sender rests on a weaker test (paper,
section 6.2), and a miner of one block can make browsers reading its own feed credit the order to another key. The game's feed sends those
transactions only for coins made within about two hours, and the canvas's feed sent none for its older orders, so the weaker test is still a live
path. A wallet's first order in a lane is the usual case, and in the
registry that is usually a commit. The rules are drafted so that a misattributed order cannot take a name:

- **Commit:** its sender is ignored (only the hash and the payment count, and the payment is in the transaction's outputs, which its id
  covers). A commit credited to the wrong key changes nothing.
- **Reveal:** its sender is the owner inside the hash. The browser pays each reveal from the change of its own commit, a coin made by an
  order in the lane, so its sender is proven the strong way. A reveal counts only if its sender is **lane-intrinsic**: its event has `c: 1`
  (the coin it spends was made by an earlier lane transaction of the same stretch; README, "Rules may use only what the lane itself fixes"; the
  rules read it with `ruleSender(e)`). That is why `REVEAL_WINDOW` is 11 hours, not 24 (ninth review, 1 Dec 2026): a reveal after a quiet spell
  longer than the finality window would be in a new stretch and not count. Not the proof level `p`: `prev` exists only while a source still keeps the transaction that made the coin, a node says `node`,
  and a stretch nodes no longer keep turns `unproven`, so a rule reading `p` would give two browsers different registries, and one browser a
  different registry a day later. (Until 1 Dec 2026 this draft counted `chained` or `prev`: an outside review showed it was not deterministic.)
  A weaker proof could count only if frozen at a checked snapshot that records each order's level once; none is built.
- **Owner-only orders** (`publish`, `withdraw`, `transfer`, `renew` by the owner), at any level: credited to another key, they fail, since that
  key owns nothing. As seen through the attacker's feed, the owner's order is lost, not taken.

Under the first draft (a reveal had to come from the commit's sender), a misattributed commit was a stolen name as seen through that feed: the
owner's own reveal matched no commit of theirs, and the attacker could then register the name itself.

## 3. Where the fees go

- To the **project treasury**, one address named in the registry's rules. A registration or renewal counts only if its transaction pays at
  least the price to that address.
- The treasury address and what the money is spent on are published. Anyone can see every payment on the chain.
- Paying the treasury buys a name, nothing else: the rules give the treasury no power over names.

## 3a. Changing the prices or the treasury

The price list and the treasury address are settings in the registry's rules, and they can change, in the open:

- **A change is a new version of the registry's rules with a start time** at least `NOTICE` ahead (30 days). Every browser shows pending
  changes during the notice. From the start time, browsers apply the new rules; before it, the old ones. Everyone replays the registry the
  same way, so everyone agrees on who owns what across the change.
- **Never retroactive.** Time already paid for stays paid. A new price applies to registrations and renewals made after the start time, so
  anyone may renew at the old price during the notice.
- **Public.** The current and pending prices and treasury address are in the published rules, each change with its date.
- **The fork rule still holds** (as for every rules change): people who think a change is unfair can keep the old rules.
- **Prices are in KAS**, whose value moves, so they are reviewed a few times a year. A dollar price would need an outside price feed, which
  would be a new party to trust.

**The treasury should be a multi-signature address from the start** (for example 2 of 3 keys kept in different places): a lost or stolen
key then does not force a change of address, and one stolen key cannot take the funds.

## 4. Reserved names

- **Protocol words**, never registrable: `kaspa`, `kas`, `www`, `admin`, `registry`, `names`, `browser`, `wallet`, `official`, `support`,
  `help`, `security` (the list is part of the rules).
- **Existing projects**, held back for the first year: `kasia`, `kasware`, `kns`, `kaspium`, known exchanges and wallets (the list is part of
  the rules). The project itself claims its name by either:
  - signing the claim from an address it already publishes, or
  - putting a proof file on its own website (`/.well-known/kaspa-name.txt` with the claiming address).
  A claim pays the normal price. Unclaimed after a year, the name is released.

## 5. What a name holds

- **Owner**: a Kaspa address. The owner may transfer the name to another address.
- **Versions**: each update adds one, never replacing the ones before: `{ arweave, sha256, caps, lane?, network, at }`.
  - The browser opens the newest version; `canvas.kaspa@3` opens version 3.
  - The owner may **withdraw** a version: it is hidden by default and still on record.
- **Abilities** (`caps`) are part of each version, so a new version asking for more abilities is visible as such, and the browser asks again.

## 6. Orders (in the registry's lane)

| Order | Fields | Counts if |
|---|---|---|
| `commit` | `c` (32-byte hash, hex), `len` (`3`, `4`, `5+`) | the transaction pays one year's price for `len` to the treasury (or the sender holds a credit, section 2a); expires after `REVEAL_WINDOW`, its payment kept; the sender is otherwise ignored |
| `register` | `name`, `years`, `salt` | a commit hashes to `name`, the reveal's sender and `salt`, with `name`'s price class, made `MIN_AGE` to `REVEAL_WINDOW` before; the reveal's sender is lane-intrinsic (`c: 1`, section 2c); the name is free (or in its owner's grace period), allowed, not reserved, and no earlier commit for it is revealed before it settles (section 2a); the transaction pays the price for the years beyond the first to the treasury |
| `renew` | `name`, `years` | sent by the owner, or anyone in the open (renewing for someone else is allowed); pays the price |
| `publish` | `name`, `arweave`, `sha256`, `caps`, `network`, `lane?` | sent by the owner of an unexpired name |
| `withdraw` | `name`, `version` | sent by the owner |
| `transfer` | `name`, `to` | sent by the owner; `to` is a valid address |
| `claim` | `name`, `proof` | a reserved project name, with a valid signature or website proof; pays the price (no commit: only its project can claim it) |

**Needed in the runtime first:** a registry's rules must see the payment, not only the order. Today the browser gives apps each order with its
sender and tick; the registry needs the transaction's outputs to the treasury too. That is a small addition to the lane replayer, and other
apps can then charge fees the same way.

## 7. Moderation and disputes

- **Impersonation, scams, illegal content:** the browser's blocklist (`public/blocklist.json`) applies to names, code hashes and senders.
  The registry entry stays on the chain; this browser does not open it, and says why.
- **The blocklist never changes who owns a name.** The registry is replayed with every order in its lane, a blocked sender's included;
  the blocklist acts only on what the browser opens and shows. Otherwise two copies of the browser with different blocklists would compute
  different owners for the same name (a blocked sender's registration left out lets a later one win), and a name would mean different
  things in different places. The same holds for any app whose state others must agree on: its record says `"replay": "all"`, and the
  browser hands it every order, a blocked sender's marked to hide when displaying (`src/browser/blocklist.js` appEvents).
- **Stolen keys:** whoever holds the owner key can transfer the name. That cannot be undone: it is the price of having no central owner.
- **Lost keys:** the name expires when it is not renewed, and is free again after the grace period.
- **Disputes between two claimants:** no judge. First come, first served, except reserved project names (section 4) and clear impersonation
  (the blocklist).

## 8. Reading the registry

- The browser reads the registry's lane like any app's: a lane feed checked with lane proofs, or a node.
- Until the registry has snapshots, the browser starts from a recent signed list of names and reads the lane from there.
- The fixed list (`public/names.json`) stays as a fallback, labelled as such.
- **Quiet spells.** A lane proof covers a lane's history back to its last quiet spell of more than Kaspa's finality depth (about twelve hours).
  A registry can be quiet that long, and a feed that leaves out a stretch of its history before such a spell is not caught once nodes no longer
  keep those blocks (about thirty hours): a registration, transfer or new version in that stretch could be erased, as seen through that feed,
  undetected. The registry is meant to be the root from which every name's code hash is read, so this matters more here than in any other app.
  Checked snapshots, or a periodic order that keeps the lane from going quiet (so its history stays one stretch), are needed before the
  registry replaces the fixed list. Neither is built.

## 9. Before mainnet

- Prices (`BASE` and the tiers) at real prices.
- The treasury address: a multi-signature address (section 3a), set before the first registration.
- The browser itself on Arweave under its own hash, signing through a wallet extension, and an outside review of the registry's rules.
