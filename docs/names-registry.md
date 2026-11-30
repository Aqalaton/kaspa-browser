# The `.kaspa` name registry (draft, 29 Nov 2026)

How names that the Kaspa browser opens (`canvas.kaspa`) are registered, kept and moderated. Today the browser reads a fixed list
(`public/names.json`). This registry replaces it: it is itself an app in a Kaspa lane, so anybody can register and publish, and every browser
reads the same names, checked with lane proofs, with no server to trust.

Principles: **the same price for the same thing, for everyone**; money buys a name, never power over anybody else's; the rules are code,
so nobody (the project included) can take or edit someone else's name; the project is funded in the open.

## 1. What a name can be

- 3 to 32 characters: `a`-`z`, `0`-`9` and single hyphens. No hyphen first or last, no `--`.
- ASCII only: no lookalike letters from other alphabets.
- The browser warns when a name is one edit away from a well-known one (`kasla` / `kasia`).
- A name is always shown with its source ("from the .kaspa list", later "from the .kaspa registry"), so it is never confused with KNS (`.kas`)
  names or with dotK (`.k`) names, which the browser reads as a second namespace and labels "from dotK (.k)" (README.md).

## 2. Getting and keeping a name

- **First come, first served.** No auctions: they mostly reward whoever has the most money.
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
| `register` | `name`, `years` | the name is free (or in its owner's grace period), allowed, not reserved; the transaction pays the price for `years` to the treasury |
| `renew` | `name`, `years` | sent by the owner, or anyone in the open (renewing for someone else is allowed); pays the price |
| `publish` | `name`, `arweave`, `sha256`, `caps`, `network`, `lane?` | sent by the owner of an unexpired name |
| `withdraw` | `name`, `version` | sent by the owner |
| `transfer` | `name`, `to` | sent by the owner; `to` is a valid address |
| `claim` | `name`, `proof` | a reserved project name, with a valid signature or website proof; pays the price |

**Needed in the runtime first:** a registry's rules must see the payment, not only the order. Today the browser gives apps each order with its
sender and tick; the registry needs the transaction's outputs to the treasury too. That is a small addition to the lane replayer, and other
apps can then charge fees the same way.

## 7. Moderation and disputes

- **Impersonation, scams, illegal content:** the browser's blocklist (`public/blocklist.json`) applies to names, code hashes and senders.
  The registry entry stays on the chain; this browser does not open it, and says why.
- **Stolen keys:** whoever holds the owner key can transfer the name. That cannot be undone: it is the price of having no central owner.
- **Lost keys:** the name expires when it is not renewed, and is free again after the grace period.
- **Disputes between two claimants:** no judge. First come, first served, except reserved project names (section 4) and clear impersonation
  (the blocklist).

## 8. Reading the registry

- The browser reads the registry's lane like any app's: a lane feed checked with lane proofs, or a node.
- Until the registry has snapshots, the browser starts from a recent signed list of names and reads the lane from there.
- The fixed list (`public/names.json`) stays as a fallback, labelled as such.

## 9. Before mainnet

- Prices (`BASE` and the tiers) at real prices.
- The treasury address: a multi-signature address (section 3a), set before the first registration.
- The browser itself on Arweave under its own hash, signing through a wallet extension, and an outside review of the registry's rules.
