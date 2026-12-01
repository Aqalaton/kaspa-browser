# Rebuilding the Kaspa SDK the page ships

`public/kaspa/kaspa_bg.wasm` (11,484,133 bytes) and `public/kaspa/kaspa.js` are the Kaspa WASM SDK with the lane-proof functions of
rusty-kaspa pull request 1178. The page runs them, so they are part of what the paper's A8 trusts. This file says what is known of where
they came from and how to try to reproduce them. **The recipe below has not been run**: no reproducible build ties these bytes to source yet.

## What is known (checked 1 December 2026)

| | |
|---|---|
| `kaspa_bg.wasm` SHA-256 | `f9bdb54cc55a29099db89b79dedada2be35cb650be48a7747eb53b345bbf0a42` |
| `kaspa.js` SHA-256 | `ceefb470612bec5cee66f98edbfbfa7c55c236f46c8f156f797795699c1f35c3` |
| Made | the author's local `wasm/build-web --sdk` output of 24 Nov 2026, 22:14 UTC (byte-identical to `wasm/web/kaspa/` in that checkout) |
| Source | the PR branch `wasm-seq-commit-lane-proof` **at 00db3af** (24 Nov 2026, 20:55 UTC), not ac49c50 (25 Nov, 14:17 UTC): the binary still holds the string "the response header does not hash to the block hash", a check ac49c50 removed. Whether the working tree had uncommitted changes then is not recorded. |
| Toolchain | rustc 1.100.0 (`0ef1bc386059`, the hash the binary embeds), wasm-pack 0.13.1, wasm-bindgen 0.2.126 (pinned in `Cargo.toml`), wasm-opt version 117 (wasm-pack's download `wasm-opt-cdcb9e877b68d02e`), Windows x86-64, LLVM 23.1.6 clang for the C parts (secp256k1) |
| Paths | the binary embeds absolute paths of crate sources (`C:\Users\Main\.cargo\registry\src\index.crates.io-1949cf8c6b...\`) in panic messages |

The page's code calls `verifySeqCommitLaneProof` with `blockHash`, `seqCommit` and `parentSeqCommit`, as 00db3af's SDK takes them
(`src/chain/lanefeed.js`). Moving to ac49c50's SDK would change that call (ac49c50 takes `seqCommit` from the caller and no header).

## Recipe (Windows, Git Bash; a cold build takes about 15 to 30 minutes)

1. Toolchain: `rustup toolchain install 1.100.0 --target wasm32-unknown-unknown`; `npm i -g wasm-pack@0.13.1`; LLVM/clang 23 on `PATH`
   with `LIBCLANG_PATH` set (secp256k1 does not build for wasm32 without clang).
2. Source: `git clone https://github.com/kaspanet/rusty-kaspa && cd rusty-kaspa && git fetch origin pull/1178/head:pr1178 && git checkout 00db3af`
   (the commit must be reachable from the PR's history; the author's fork, `Aqalaton/rusty-kaspa`, branch `wasm-seq-commit-lane-proof`, has it).
3. Same paths: the embedded registry paths change the bytes. Either build as a user whose `CARGO_HOME` is `C:\Users\Main\.cargo`, or set
   `RUSTFLAGS="--remap-path-prefix=$CARGO_HOME=/cargo --remap-path-prefix=$PWD=/src"` and accept that the result can then match only a build
   made the same way (not the shipped one).
4. Build: `cd wasm && cargo +1.100.0 fetch --locked && ./build-web --sdk` (runs `wasm-pack build --weak-refs --target web --out-name kaspa
   --out-dir web/kaspa --features wasm32-sdk`). wasm-pack downloads wasm-opt itself; check `wasm-opt --version` says 117.
5. Compare: `sha256sum web/kaspa/kaspa_bg.wasm web/kaspa/kaspa.js` against the table above, or `cmp` against `public/kaspa/`.

## What may still differ

- wasm-opt's version and flags, and `wasm-bindgen`'s generated glue, if wasm-pack picks other versions.
- Absolute paths (step 3), the host (Windows vs Linux paths in messages), and `CARGO_HOME`.
- Uncommitted changes in the author's tree on 24 November, if there were any. If no build from 00db3af matches, the honest statement is the
  paper's: the binary is the author's, trusted under A8.

A next step that removes the question: rebuild from a tagged commit in CI (a GitHub workflow with pinned toolchain and remapped paths),
publish the hashes it prints, and ship that binary instead.
