# Phonon runtime (vendored)

The CPU tier of [blixt/phonon](https://github.com/blixt/phonon) (Apache-2.0), an
independent runtime for Gradium's Phonon 31M text-to-speech model that also
returns the time of every word. Listen's speech worker (`src/tts/worker.ts`)
runs it on the reader's device.

Copied from commit `36e7e5eff820733be38e9df19ccf58ae891bd45c` (2026-11-04).
It is vendored, not a dependency: one author, version 0.1.0. Change it here
and say so below.

What is here:

- `src/`: the TypeScript the CPU tier needs (`checkpoint`, `codec`, `cpu`,
  `engine`, `graph`, `lm`, `pace`, `simd`, `timing`, `tokenizer`) and their
  tests. Left out: the WebGPU tier (`gpu.ts`, `kernels.ts`), the library
  wrapper (`index.ts`), its worker and messaging (`cpu-worker.ts`,
  `remote.ts`) and Cache Storage (`cache.ts`).
- `cpu/`: the Rust kernels the two WebAssembly modules are built from
  (`sh cpu/build.sh`, needs Rust with `wasm32-unknown-unknown` and `rust-src`).
- `wasm/`: those modules as built at that commit. `src/tts/phonon.test.ts`
  checks their sha256 against the commit's:
  - `phonon-cpu-simd.wasm` `ad2f609bf7813350badc6d2ed1b50930ea1323691b0ed36366110eae79992e18`
  - `phonon-cpu-relaxed.wasm` `9604fdad97f4ec980f0f094ad0beb2e29321a9306e577fee3491fe00461fa758`

Local changes:

- `src/files.ts` keeps only Phonon 31M's alignment head. Upstream's also
  lists Gradium's 40M models, which are CC BY-NC 4.0 and must not ship.
- Tests import `bun:test` in place of `node:test`.
- `cpu/build.sh` writes to `wasm/` in place of `dist/cpu/`.

The model's weights, tokenizer and the voice are not here: `scripts/build-tts.ts`
downloads them pinned by sha256 (see `NOTICE` for their licences).
