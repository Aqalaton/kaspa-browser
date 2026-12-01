# Building the Kaspa SDK the page ships

`public/kaspa/kaspa_bg.wasm` and `public/kaspa/kaspa.js` are the Kaspa WASM SDK (web target) with the lane-proof functions of rusty-kaspa
pull request 1178. The page runs them, so they are part of what the paper's A8 trusts. Since the twenty-fourth review (1 Dec 2026) they are
built from the pull request's **public head** in a clean checkout, and the build was run twice, in two directories, with identical results.

## What ships (built 1 December 2026)

| File | Bytes | SHA-256 |
|---|---|---|
| `kaspa_bg.wasm` | 11,461,300 | `903b030d2a18244245e68509f1f96668308d6c96a844b20b64749f6414594218` |
| `kaspa.js` | 573,390 | `7e7d3b479639b41c444af7f2a87d05bc88cbd30dc86645548c80b452889808ae` |
| `package.json` | 434 | `5e0b3f15c04fb5a8dcd21f385e0924d7c4cdea1201891c0cd740c0c83baa1dbd` |
| `LICENSE` | 749 | `fb06b99a835c4cdade7f2f180fd87c0198d552cf1e0cd14c34716411b009a92f` |

wasm-pack also writes three files the page does not ship; their hashes, for comparing a whole build:
`kaspa.d.ts` `5ece60e03c53fa17172bedf458c9d96ef1eb2c55e81feecc7ce59ba0b769c0db`, `kaspa_bg.wasm.d.ts`
`4a442b58d203d288de919a98e7ece2e5be800a99010e28d8d45d701d3826bc45`, `README.md` `1de8298e80ff6ac1e3b1549f6e5e01534ad624722f273c0ce6302ee5b20db7fd`.

## Source

- Repository `github.com/Aqalaton/rusty-kaspa`, branch `wasm-seq-commit-lane-proof`, commit **`ac49c500e3dea3eba286042d81423cc0552c414f`**:
  the head of kaspanet/rusty-kaspa pull request 1178 on 1 December 2026 (`gh pr view 1178 -R kaspanet/rusty-kaspa` lists it as `headRefOid`),
  so `git fetch https://github.com/kaspanet/rusty-kaspa pull/1178/head` reaches it too.
- A clean tree: a fresh `git worktree add --detach <dir> ac49c50`, checked out with `core.autocrlf=false` (the repository's own LF bytes, as a
  Linux checkout has them); `git status` empty before and after the build. `Cargo.lock` as committed (wasm-bindgen `=0.2.126`).

## Toolchain (Windows 11, x86-64, Git Bash)

| | |
|---|---|
| rustc | 1.100.0 (`0ef1bc386059596dada8fb65b50425aab2ea637a`, 2026-11-09), LLVM 23.1.5; target `wasm32-unknown-unknown` |
| cargo | 1.100.0 (`3acc79c0c`, 2026-11-05) |
| wasm-pack | 0.13.1 |
| wasm-bindgen CLI | 0.2.126 (wasm-pack's download, matching `Cargo.lock`) |
| wasm-opt | version 117 (wasm-pack's download; flags from `wasm/Cargo.toml`: `-O --enable-bulk-memory --enable-reference-types`) |
| C compiler | clang 23.1.6 (official LLVM release, `5b10d2d7`), for secp256k1; `LIBCLANG_PATH` set |

## Command

From `wasm/` in the clean tree (the lines that matter; the script also puts cargo, clang and Node 22 on `PATH` and sets `LIBCLANG_PATH` and `PROTOC`):

```sh
CH='C:\Users\Main\.cargo'; WT='<the worktree, as a Windows path>'
export RUSTFLAGS="--cfg getrandom_backend=\"wasm_js\" -Ctarget-cpu=mvp -Ctarget-feature=+reference-types --remap-path-prefix=$CH=/cargo --remap-path-prefix=$WT=/src"
export CFLAGS_wasm32_unknown_unknown="-ffile-prefix-map=$CH=/cargo -ffile-prefix-map=$WT=/src"
export SOURCE_DATE_EPOCH=1764080251
wasm-pack build --weak-refs --target web --out-name kaspa --out-dir web/kaspa --features wasm32-sdk
```

This is the repository's own `./build-web --sdk` (the same `wasm-pack` line) with three additions:
- `RUSTFLAGS` repeats the workspace's wasm32 flags from `.cargo/config.toml` (a `RUSTFLAGS` variable replaces them) and adds two
  `--remap-path-prefix`es, so no path of the builder's machine (`CARGO_HOME`, the checkout) is embedded: the binary names crate sources as
  `/cargo/registry/...` and the standard library as `/rustc/<hash>/...` (rustc's own remapping). `grep -a 'C:.Users'` finds nothing in it.
- `CFLAGS_wasm32_unknown_unknown` does the same for the C parts (secp256k1).
- `SOURCE_DATE_EPOCH` (ac49c50's commit time), in case any step stamps a date; nothing in the output was seen to depend on it.

Then `cp web/kaspa/kaspa.js web/kaspa/kaspa_bg.wasm <kaspa-browser>/public/kaspa/` (the `LICENSE` and `package.json` it writes are
byte-identical to the ones already shipped).

## Reproducibility

Built twice on 1 December 2026, in two clean worktrees at different paths (`...\rk-sdk-a` and `...\rk-sdk-b`, separate `target/`
directories, one shared cargo registry), started together: **all seven output files byte-identical** (the hashes above). What this does and
does not show:
- It shows the build is deterministic on this machine and independent of the checkout's path.
- It does not yet show that another machine, another `CARGO_HOME` layout, or Linux gives the same bytes. The remaps should make `CARGO_HOME`
  and the checkout's path irrelevant; the registry's directory name (`index.crates.io-<hash>`, appearing as `/cargo/registry/<hash>/...`)
  depends on cargo's version, and the wasm-opt and wasm-bindgen downloads on wasm-pack's. Nobody else has reproduced it yet.
- `.github/workflows/sdk-build.yml` (twenty-fifth review) runs the same command on a GitHub Ubuntu runner with the toolchain pinned as above
  (rustc 1.100.0, wasm-pack 0.13.1, clang 23 from apt.llvm.org), its paths remapped the same way, and prints its hashes next to the shipped
  ones. It runs only when started by hand and has not been run yet. A byte-identical result is **not expected**: rustc and LLVM are built
  separately for each host, clang 23 from apt.llvm.org is not the Windows release binary, wasm-opt and wasm-bindgen are different downloads,
  and the standard library's own path prefix differs by host; any of these can change code generation or embedded strings. A match would be
  strong evidence; a mismatch says only that the hosts differ, and the next check would then be a Windows runner, or two Linux runs against
  each other (which would make the Linux build, not this machine's, the reference anyone can repeat).

## The API change against the binary shipped before

Until the twenty-fourth review the page shipped the author's local build of `00db3af` (24 Nov 2026, the commit before ac49c50; SHA-256
`f9bdb54cc55a29099db89b79dedada2be35cb650be48a7747eb53b345bbf0a42`, never reproduced; whether that tree was clean was not recorded). Its
`verifySeqCommitLaneProof` also took `blockHash` and checked a header the node could send with the proof. ac49c50 dropped both: the response
is back to its released shape (released nodes never sent a header) and `seqCommit`, required, comes from the caller. The page already took
`seqCommit` from a header it verified itself (`src/chain/headers.js`), so the change in `src/chain/lanefeed.js` checkProof is to stop passing
`blockHash` and to refuse a call without a verified `seqCommit`. `test/lane.test.mjs` verifies a real proof from a released testnet-10 node
(`test/fixtures/lane-proof-tn10.json`) with the shipped SDK, and checks that another seq commit, parent commitment or a changed proof fail.
