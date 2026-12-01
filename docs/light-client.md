# A header light client for the Kasweave Browser

In `main` since 1 Dec 2026 (merged from branch `light-client`), wired into the lane check (`host.js`, `loader.js`). Not yet deployed: the live site
runs an earlier build.

Until now the browser trusted a node's chain like this: it sampled a header now and then, checked its hash and proof of work, and refused it only if its target was more than 4 times easier than a reference. That reference was never easier than the build's shipped header, made 16 to 32 times more generous for age. So a node that lied had to mine one header at 1/64 of the difficulty. On testnet-10 that is about 43,000 kHeavyHash evaluations, a fraction of a second on one CPU.

`src/chain/lightclient.js` replaces that with checks under Kaspa's own consensus rules. A node that lies now has to **out-mine a quarter of the network for the whole time since the page's anchor**, and **mine every forged chain block at the real difficulty**.

## 1. What consensus requires of a header (rusty-kaspa `ac49c50`)

| Rule | Where | Can a light client check it? |
|---|---|---|
| Hash. kHeavyHash PoW meets `bits`. The timestamp is part of the PoW input. | `consensus/pow/src/lib.rs:31-33`, `header_processor/pre_ghostdag_validation.rs:102` | **Yes.** Uses the SDK's `Header`/`PoW`, about 0.1-0.6 ms per header. |
| Block level = `max_block_level - bitlen(pow)`. This is 250 on testnet and 225 on mainnet. | `pow/src/lib.rs:74`, `config/params.rs:642,698` | **Yes.** Every testnet-10 block is level 15 or higher. |
| Timestamp ≤ now + 132 s | `pre_ghostdag_validation.rs:38-44`, `constants.rs:23` | **Yes**, against the page's clock. |
| Timestamp > past median time. The PMT is the mean of the middle 11 of 27 samples. Samples are taken every 100 DAA (10 s at 10 BPS). | `post_pow_validation.rs:19-27`, `past_median_time.rs:18-38`, `constants.rs:26-30`, `bps.rs:113` | **Estimated** from the chain blocks covering the sample positions. The check is active once about 270 s of chain is held. |
| `bits` = DAA of the sampled window. A block's merge set, in consensus order (selected parent first), assigns DAA positions. Position `p` is a sample when `p % 40 == 0`. The window is the 661 samples with the most blue work. new target = mean target (less the earliest sample) × (max_ts − min_ts) / (100 ms × 40 × 660). | `pre_pow_validation.rs:26-39`, `difficulty.rs:166-198`, `window.rs:139-232,297-322`, `constants.rs:54-63`, `bps.rs:118` | **Partly** (below). |
| `daa_score` = selected parent's + merge set − non-DAA blocks | `difficulty.rs:27-30,144-160` | **Bounded:** 1 ≤ Δ ≤ merge-set size (from the node's merge set) ≤ 248. |
| `blue_score` = selected parent's + number of blues. `blue_work` = selected parent's + Σ work(bits) of the blues. | `ghostdag/protocol.rs:153-163`, `post_pow_validation.rs:39-53` | **Exact** for blue score, given the node's colouring. **Bounded** for blue work: at least the selected parent's work, and each blue within ±25%. The colouring itself needs GHOSTDAG over the whole DAG. |
| Merge set ≤ 248, merge depth, indirect parents | `post_pow_validation.rs:29-36,55-90` | No. These need the DAG. |
| Pruning proof (new nodes): per level, ≥ 2m (m = 1000) headers of that level, compared by level work | `pruning_proof/build.rs:149`, `validate.rs:325-420`, `mod.rs:374` | This is p2p only. The wRPC has no `getPruningPointProof`, and `GetHeaders` returns `NotImplemented` (`rpc/service/src/service.rs:1266`). |

### Difficulty from the chain alone

The exact DAA needs the window: every chain block's merge set over 44 minutes, plus the off-chain samples' headers. That is about 13.7k chain headers, roughly **55 MB**. Two consequences of the rule can still be checked from chain blocks alone:

- **Exact rule.** Suppose the DAA range (selected parent's score, own score] of a chain block holds no multiple of 40. Then it adds no sample, so its window *is* its selected parent's window, and **its bits must equal its selected parent's bits**. On the recording, 1949 of 2047 steps were like this, and every one kept its bits exactly.
- **Bound.** When j samples enter, the average moves by at most j/660 of the targets' spread. The duration grows only as far as the newest timestamp, and consensus keeps that within 132 s of real time. So from a base block B: `target(C) ≤ target(B) × (1 + 0.2·j/660) × (1 + (newest chain ts + 132 s − (ts(B) − 10 s)) / 1320 s)`. Difficulty cannot fall faster than claimed time passes, and claimed time cannot outrun the page's clock.
  - Assumption: B's own window lasted at least half the expected 2640 s, which is true of an honest window.
  - On the real chain, sample steps moved the target by at most 0.17%.

## 2. What is built

Everything runs from an **anchor**: the chain block this page verified on its last visit (saved in `kb.lc.<network>`), or the build's reference header.

1. **Work proof (sparse), anchor → tip** (`proveWork`). Every header names its nearest ancestors at every PoW level. The walk follows level-μ parents from the tip back toward the anchor. μ is chosen so that 40-80 level-μ blocks are expected in the gap. Every header met is checked for hash, PoW, and level ≥ the level it was named at.
   - The walk keeps 4 of a level's blocks above the anchor, then drops a level. Near the anchor it follows selected parents, and if the anchor later left the chain it does a small search of direct parents. It must reach the anchor by hash.
   - Each counted block stands for `2^256 / min(target+1, 2^(L−μ))` hashes. The total must be ≥ ¼ of what the network at the anchor's difficulty makes in the time since the anchor, by the page's clock (`WORK_SLACK = 4`). This is the light-client form of the pruning proof's per-level comparison. On real data the counts came to 90-112% of expected, over 1-7.5 h gaps.
   - A gap under about 2 minutes (a reload soon after the last visit) has no level sparse enough to count. For gaps up to 5 min (`SHORT_GAP_MS`) whose walk counted nothing, it follows selected parents from the tip all the way to the anchor and counts their chain work instead. That chain work must be ≥ ¼ of what the anchor-era network puts on the selected chain in the gap, the same rule as the tip stretch. Before 1 Dec 2026 nothing was counted there, so an honest node was refused for "0.00%".
2. **Tip stretch (dense)** (`verifyStretch`, `createChainRun`).
   - It fetches the last 60 s of the selected chain (about 330 blocks). It uses one `getVirtualChainFromBlock` from a level parent of the tip, then fetches the blocks in parallel.
   - Every chain step must satisfy `stepProblem`: it names the previous block as a parent and as its selected parent; the DAA, blue score and blue work steps are consistent with its merge set; the exact bits rule holds; and the timestamp is ≤ clock + 132 s. The difficulty bound and the estimated PMT are then checked.
   - The stretch must also carry ≥ 1/8 of the anchor-era network's work rate: 50% chain share ÷ 4. The tip must be under 180 s old.
3. **Following.** By default the client does **not** follow every block. Every 10 minutes it **re-checks** (a "pass"): a work proof from the last pass to the node's tip, plus the last 60 s of chain, about 2 MB, so **about 12 MB an hour**. Live following is opt-in (browser storage `kb.lc.follow = 1`, `follow: true`) because it costs 60-110 MB an hour. When on (`follow`, every 10 s): new chain blocks are checked the same way. A reorganisation is followed back to the fork point if that point is among the kept blocks. The rolling 60 s must keep its work, and the saved anchor moves forward (a block a minute deep). Section 2a says exactly what each mode checks.
   - A re-check starts only from what this page verified: the last pass's chain block 20 s below its tip (`RECHECK_DEPTH_MS`), else the saved anchor 60 s below it. The build's header is not tried again, so a chain that does not descend from the last pass is refused, not taken because it descends from something older.
   - Before 1 Dec 2026 a re-check that failed changed nothing: the client stayed `verified` on its old chain, even when the re-check found a broken rule. In live following, an `unavailable` client stayed so until a reload.
4. **States.**
   - `verified`.
   - `refused`: a rule was broken, at the first check or at any later one. The node lies, so the lane halts with the reason. This is final: nothing is tried again; a reload picks other nodes.
   - `unavailable`: the node did not answer, does not keep the anchor's blocks any more, or its tip stands still. The lane falls back to the two-node reference (below), and the status bar says so. The client tries again after 30 s, then 1, 2, 4 and 8 min, then every 10 min (`RETRY_MS`, doubling up to the re-check interval), from the last block it verified. It is `verified` again as soon as a try passes.
5. **Lane check** (`lanefeed.js createLaneCheck`, `host.js hostLane`, `loader.js`).
   - A lane proof at a block the light client places **off** the verified chain (inside its DAA range, not on it) is a lie.
   - A block it cannot place is judged against the **verified** target × 4 instead of the build's floor (×16 to ×32, then ×4).
   - Mining blocks (`targetOk`) also use the verified target.
   - Without a verified light client, difficulty is judged as before the light client: by the two-node reference (`reference.js`). That is the easier of the two nodes' verified tips that the other node also knows, never easier than the build's floor. With no second node it is the node's own tip, never easier than the floor. The floor alone judges only while no tip counts yet, or when the floor is the stricter.
   - `stats.difficulty` says which judges: `light client`, `two-node reference`, `one-node reference`, `floor` (or `none` before anything can judge). The status bar shows "chain verified (light client, from …)", or "chain not verified (why; checking again within N s): difficulty judged by the two nodes' verified tips (never easier than the build's floor)", or "… by the build's floor". Until 1 Dec 2026 it said "floor" whatever judged.

### 2a. What default mode checks, and what live following adds

| | Default: a pass every 10 min | Live following (opt-in) |
|---|---|---|
| Between the anchor (or the last pass) and the tip | The work proof: about 60-150 sparse headers (hash, PoW, level, links by level), ≥ ¼ of the network's hashes over the gap. Under 5 min: every selected-chain block, its chain work ≥ ¼ of the chain's share | Every chain block, step by step, as it arrives |
| The last 60 s of each pass | Every chain block: links, scores, the exact bits rule and the bound, timestamps, the past median time. The minute carries ≥ ⅛ of the network's rate | The same, over every rolling minute |
| Chain blocks **placed** (`onChain` says `yes`, and `no` for any other block in range) | Each pass's minute, up to the anchor the next pass started from (its oldest ~40 s once the next pass links it), kept 24 h (`HISTORY_MS`, at most 500k hashes); and the current pass's whole minute. About 40 s of every 10 min, about 7% | Every chain block since the client started, up to 500k (about a day) |
| Not placed (`unknown`) | The ~9 min between two passes, and every block newer than the last pass. That includes the chain tip a lane check proves at. Linking every block between passes would mean fetching every chain block, which is live following | Only blocks newer than the last 10 s step (a lane check follows first) |
| An `unknown` block is judged by | The verified target × 4 | The same |

So **"12.5% of the network's hash rate in real time" holds only under live following**, where every rolling minute is checked. In default mode the same ⅛ is required only of the last minute before each pass. Showing a fork *at a pass* needs ≥ ¼ of the network's hashes over the gap as well, about 10 min. But a lane proof at a block newer than the last pass, or between passes, is never placed. One forged header there, mined at ≥ ¼ of the verified difficulty, is all the light client asks: about 0.7M hashes on testnet-10, against 43k before the light client. (The second node's checks in `lanefeed.js` still apply to it.)

A block placed in an earlier pass stays placed because the next pass's work proof starts inside that pass, 20 s below its tip, and blocks 20 s deep do not reorganise on an honest chain. If that anchor is not on the node's chain, the pass falls back to the 60 s anchor.

## 3. What an attacker must now do

Testnet-10 numbers: target ≈ 2^235, so about 2.76M hashes per block and about 27.6 MH/s for the whole network. The ratios carry over to mainnet unchanged.

| Attack | Before | Now |
|---|---|---|
| A fake lane block on a private branch | One header (plus its parent) at 1/64 of the difficulty: about 43k hashes | **Live following:** every forged chain block obeys the exact bits rule or the bound. That means at least about 1/1.15 of the real difficulty, so about 2.4M or more hashes **per block**, roughly 55× more. The rolling 60 s needs ≥ 1/8 of the network rate, so a sustained fork needs **≥ 12.5% of the network's hash rate in real time**. **Default mode:** a block the client has not placed (newer than the last pass, or between passes) needs one header at ≥ ¼ of the verified difficulty, about 0.7M hashes (16× more than before). A fork shown at a pass needs ≥ ¼ of the network's hashes since the last pass (section 2a). |
| Long-range branch from the anchor (or any point near it), stamped up to now | The same few cheap headers | **≥ ¼ of all the network's hashes over the whole gap.** For a 1 h gap that is 2.5·10^10 hashes, or 9000 full blocks. A 1/4096-difficulty branch scored 0.00% (test). |
| Restamp real headers (time-warp) | Not checked | The timestamp is in the PoW input, so restamping means re-mining. Timestamps more than 132 s ahead are refused. Easing is bounded by elapsed time. |
| Show a branch off the chain, or skip blocks | Sampled at random | Every link is checked, and an off-chain block inside the verified range is refused. |
| A node that withholds the chain (old tip) | Stall detector | The work proof fails: the same chain shown 10 h later has 11% of the work it needs. A tip over 180 s old makes the client unavailable. |

Still assumed or trusted:

- The anchor, and the page's clock.
- Honest hash rate not falling below ¼ of the anchor's while the page was away.
- The node's merge-set colouring. This is used only as bounds on blue score and blue work.
- Off-chain samples' bits. Their effect is bounded by the 0.2 spread over j/660.

A node can also make the client `unavailable` (fail to answer), which returns the page to the two-node reference, bounded by the floor, until a retry passes. Only *refusal* is fatal. Pinning nodes or a second node narrows this.

## 4. Bandwidth and latency

Measured 1 Dec 2026, testnet-10, public resolver nodes, Node 22. Wire bytes are borsh wRPC; one header is about **3.9-4.1 KB** (61 levels of parents). Raw results are in `docs/light-client-bench.json`.

| Task | Headers | Bytes | Time |
|---|---|---|---|
| Verify from the shipped header, 0.9-1.4 h old (proof + 60 s stretch) | 435-554 | 1.7-2.1 MB | 7-17 s (proof 4-6 s, sequential at about 40 ms per hop; stretch 2-12 s, depending on how fast the node serves) |
| Work proof alone, 1.5-1.9 h gap | 64-95 | 0.25-0.38 MB | 2.4-3.0 s |
| Work proof alone, 7.1-7.5 h gap | 86-89 | 0.33-0.34 MB | 2.9-3.1 s |
| Following the chain live (opt-in; the default re-verify every 10 min is about 12 MB/h) | ≈ 5-7 chain blocks/s | 17-30 KB/s (≈ 60-110 MB/h) | about 0.1-0.6 ms CPU per header |
| Dense catch-up (every chain block) | ≈ 17.8k per hour of chain | ≈ 70 MB per hour; ≈ 1.7 GB per day | ≈ 30 headers/s from one node for blocks older than a minute (served one at a time): 10 min per hour of chain, 4 h per day |

The work proof's cost grows with the logarithm of the gap, not the gap itself.

A **month** of dense headers (about 50 GB) is infeasible, and so is a day. The work proof covers any gap the node still holds headers for. On testnet-10 that is about **30-32 h**, the pruning depth (`PRUNING_DURATION = 108000` s, `constants.rs:73`). Below the pruning point `getBlock` answers "some data is missing".

An anchor older than that is out of reach. The page then reports the client `unavailable` and uses the two-node reference, bounded by the floor. This is why the page saves a fresh anchor on every visit: a person who visits at least once every 30 h always gets the light client.

**Gaps beyond the pruning point need one of these:**

1. **Header RPC for proof headers.** Nodes keep the pruning proof's headers (≥ 2000 per level). An RPC serving headers the node keeps would let the same walk continue below the pruning point at the same cost (about 100 headers). That could be the unimplemented `GetHeaders`, or a `getPruningPointProof` like PR #1178 added for lane proofs.
2. **Checkpoint chains on Arweave.** Lane archives would also store a level-μ header chain (about 100 headers, 0.4 MB per month). The page verifies those exactly as above: PoW, level and links are self-certifying, so the archive needs no trust.
3. **An exact-DAA bootstrap.** This costs about 55 MB once: 44 min of chain blocks plus merge sets plus sample headers. After that, following adds only about 0.2 headers/s. It is also feasible for free after 44 minutes of live following, since the follower already holds every chain block. It is not built yet.

## 5. Tests

`test/lightclient.test.mjs` is part of `npm test`. Its fixture is `test/fixtures/lightclient-tn10.json.gz`, about 0.4 MB, recorded read-only by `node tools/lightclient-bench.mjs --follow 330 --record …`. Hashes are stored once, and parents are stored as indexes.

- **Real stretch.** It verifies from the build's header and is followed block by block, with every step checked. A real off-chain block is placed "no".
- **Numbers.** Compact bits round-trip on every recorded difficulty. Also `calc_work`, `calc_level_from_pow`, and the sample positions.
- **Attacks.** Each one fails, while the real data passes:
  - a real block re-mined at 1/64 difficulty, both where no sample entered (exact rule) and where one did (bound);
  - a 1/4096 branch (refused at its first block);
  - a block whose selected parent is not the previous one;
  - timestamps 200 s ahead, and 5 min before the PMT;
  - a long-range 1/4096 branch from the anchor (work proof, so the client is `refused`);
  - the real chain judged 10 h later (11% of the needed work);
  - a chain not descending from the anchor;
  - a silent node (`unavailable`, not `refused`);
  - in the lane check: on-chain counts, off-chain is a lie, an unplaced block is judged against the verified difficulty, and an unavailable client falls back to the nodes' tips, labelled `one-node reference`, `two-node reference` or `floor` by what bounds them.
- **Short gap.** A work proof over a 65 s gap counts the selected chain's work and passes (it was refused before).
- **Re-checks** (fake timers, a node that stops answering, then answers again):
  - a re-check the node does not answer makes the client `unavailable`, retried after 30 s, 1, 2, 4, 8 and then every 10 min;
  - once the node answers, the client is `verified` again from the last block it verified;
  - the first pass stays placed: its chain blocks say `yes`, a real off-chain block inside it says `no`, and a block between the passes says `unknown`;
  - a re-check that meets a tip failing its proof of work is `refused` for good, with no retry.

## 6. What remains for a full light client

- **Exact DAA.** Build the sampled window from followed chain blocks' merge sets plus the off-chain samples' headers, ordered by blue work. Then check `bits` equality on every chain block, not only the steps with no sample. The same window with 100/27 sampling gives the exact past median time.
- **GHOSTDAG colouring.** Needed to make blue score and blue work exact rather than bounded. That requires the full DAG of headers (about 41 KB/s); it can be done but is heavy.
- **Anchors beyond the pruning point.** Section 4, options 1-2.
- **Reaching the light client through a second, independent node**, so that a node making it `unavailable` cannot force the fallback (the two-node reference, bounded by the floor). Also an option to refuse lanes when unavailable.
- **Following without fetching every chain block** (about 60-100 MB/h today). Lane checks could verify only the path from the verified tip to the block they need.
- **Mainnet:** `max_block_level` is 225, and `CHAIN_SHARE` should be measured there.
