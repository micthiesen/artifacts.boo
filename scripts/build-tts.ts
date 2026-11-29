// Builds the speech engine's assets for the "Listen" reader:
//
//   node_modules/.cache/tts/src/   pinned downloads, checked against sha256
//   node_modules/.cache/tts/out/   the files below, under plain names
//   dist/kit/kit/v1/tts/           the same files with content hashes in their names
//   node_modules/.cache/tts/manifest.json   their URLs and sizes; scripts/build.ts hands it to
//                                           the speech worker as an esbuild define
//
// Assets:
//   phonon-31m-en.int8.partN.bin   Phonon 31M (Apache-2.0, Gradium), converted for blixt/phonon's
//                                  runtime, cut into parts (Workers static assets are at most
//                                  25 MiB each); the worker joins them
//   tokenizer.json                 its tokenizer (tokenizer.5.0.0.json)
//   voice-Delia.safetensors        the voice's speaker latents (gradium/phonon-voices, Apache-2.0)
//   phonon-cpu-simd.wasm           the runtime's CPU kernels (vendor/phonon), for browsers with
//   phonon-cpu-relaxed.wasm        WebAssembly SIMD, and with relaxed SIMD
//   NOTICES.txt                    licences for all of the above
//
// Only Phonon 31M and its Apache-2.0 voices may ship. Gradium's Phonon 40M models (every
// non-English one too) are CC BY-NC 4.0: never add them here.
//
// Idempotent and deterministic: downloads are cached, outputs are rewritten
// from them. scripts/build-kit.ts wipes dist/kit, so run this after it.

import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import type { TtsAsset, TtsManifest } from "../src/tts/types.ts";

const ROOT = join(import.meta.dir, "..");
const CACHE = join(ROOT, "node_modules/.cache/tts");
const SRC = join(CACHE, "src");
const OUT = join(CACHE, "out");
const DIST = join(ROOT, "dist/kit/kit/v1/tts");
const VENDOR = join(ROOT, "vendor/phonon");
const URL_BASE = "/kit/v1/tts";

// Pinned revisions: blixt's conversion of gradium/phonon-31m-en at 92741c5 (rebuild it with the
// vendored checkpoint.ts from Gradium's model.safetensors; same sha256), Gradium's tokenizer at
// that revision, and the voice catalogue at the revision the runtime was tested with.
const WEIGHTS = "https://huggingface.co/blixt/phonon-31m-en-webgpu/resolve/f4635a6dddaa6072451e0155c03c97fbe889b6ec";
const MODEL = "https://huggingface.co/gradium/phonon-31m-en/resolve/92741c5b07d085ff840e26fea8ce43110b87852f";
const VOICES = "https://huggingface.co/gradium/phonon-voices/resolve/0ee17205f254b5abc43b266c8a0f215565c352f7";

/** The one voice Listen ships: Delia (en-us), from Gradium's catalogue. */
export const VOICE = { name: "Delia", id: "nGzMHMPAWGaJFHOo" } as const;

const SOURCES = {
  weights: { url: `${WEIGHTS}/phonon-31m-en.int8.bin`, sha256: "94f9899fe623251260f30892db8356c7293da09196dc9df9c3c4bb1ddc4f5a85" },
  tokenizer: { url: `${MODEL}/tokenizer.5.0.0.json`, sha256: "28161547feed30fa70e9ce6da0b791835db9c9720683d87f17e0327f01687cc5" },
  voice: { url: `${VOICES}/voices/${VOICE.id}.safetensors`, sha256: "a0c3dcb91b2247eca56536be9ae8e8becc1c807b1136c5fe101552d6a155b24a" },
} as const;

/** The vendored runtime's WebAssembly, as built at the pinned commit (vendor/phonon/README.md). */
export const WASM_SHA256 = {
  simd: "ad2f609bf7813350badc6d2ed1b50930ea1323691b0ed36366110eae79992e18",
  relaxed: "9604fdad97f4ec980f0f094ad0beb2e29321a9306e577fee3491fe00461fa758",
} as const;

/** Workers static assets refuse files over 25 MiB at deploy time. */
export const ASSET_LIMIT = 25 * 1024 * 1024;
/** Parts of a file too big for one asset: at most this, so a slightly bigger model still fits. */
export const PART_LIMIT = 24 * 1024 * 1024;

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

async function fetchPinned(name: keyof typeof SOURCES): Promise<Uint8Array> {
  const { url, sha256: want } = SOURCES[name];
  const path = join(SRC, url.split("/").pop()!);
  if (existsSync(path)) {
    const cached = new Uint8Array(await readFile(path));
    if (sha256(cached) === want) return cached;
  }
  // A cold cache downloads from Hugging Face: don't hang on a slow response, and ride out a blip.
  let data: Uint8Array | null = null;
  for (let attempt = 1; !data; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      if (attempt >= 3) throw new Error(`${url}: ${(err as Error).message} after ${attempt} tries`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  const got = sha256(data);
  if (got !== want) throw new Error(`${url}: sha256 ${got}, expected ${want}`);
  await mkdir(SRC, { recursive: true });
  await writeFile(path, data);
  return data;
}

/** `data` in order, in as few parts as keep each within `limit` bytes, of near-equal size. */
export function splitParts(data: Uint8Array, limit = PART_LIMIT): Uint8Array[] {
  const count = Math.max(1, Math.ceil(data.byteLength / limit));
  const size = Math.ceil(data.byteLength / count);
  const parts: Uint8Array[] = [];
  for (let at = 0; at < data.byteLength || parts.length === 0; at += size) parts.push(data.subarray(at, Math.min(data.byteLength, at + size)));
  return parts;
}

function notices(runtimeNotice: string, apache: string): string {
  return `Third-party components of the artifacts.boo speech engine
========================================================

Phonon 31M text-to-speech model (phonon-31m-en.int8.part*.bin, tokenizer.json)
  Copyright Gradium (https://gradium.ai). Licensed under the Apache License, Version 2.0.
  https://huggingface.co/gradium/phonon-31m-en
  Weights converted for blixt/phonon (int8 matrices, reordered tensors), as published at
  https://huggingface.co/blixt/phonon-31m-en-webgpu, and cut into parts.
  Phonon builds on Pocket TTS and the Mimi codec by Kyutai (https://kyutai.org).

Voice Delia (voice-Delia.safetensors)
  Copyright Gradium. Licensed under the Apache License, Version 2.0.
  https://huggingface.co/gradium/phonon-voices (voice id ${VOICE.id}); unmodified.

blixt/phonon runtime (tts-worker.js, phonon-cpu-simd.wasm, phonon-cpu-relaxed.wasm)
  Licensed under the Apache License, Version 2.0. https://github.com/blixt/phonon
  Its NOTICE:

${runtimeNotice.trim().replace(/^/gm, "  ")}

Parts of the text normaliser follow KittenTTS's preprocess.py
  Copyright KittenML. Licensed under the Apache License, Version 2.0.
  https://github.com/KittenML/KittenTTS

------------------------------------------------------------------------
Apache License, Version 2.0 (applies to all of the above)
------------------------------------------------------------------------

${apache.trim()}
`;
}

const shortHash = (data: Uint8Array) => sha256(data).slice(0, 12);

export async function buildTts(): Promise<TtsManifest> {
  const t0 = performance.now();
  const [weights, tokenizer, voice] = await Promise.all([fetchPinned("weights"), fetchPinned("tokenizer"), fetchPinned("voice")]);
  const wasm = {
    simd: new Uint8Array(await readFile(join(VENDOR, "wasm/phonon-cpu-simd.wasm"))),
    relaxed: new Uint8Array(await readFile(join(VENDOR, "wasm/phonon-cpu-relaxed.wasm"))),
  };
  for (const level of ["simd", "relaxed"] as const) {
    if (sha256(wasm[level]) !== WASM_SHA256[level]) throw new Error(`vendor/phonon/wasm/phonon-cpu-${level}.wasm is not the pinned build`);
  }
  const runtimeNotice = await readFile(join(VENDOR, "NOTICE"), "utf8");
  const apache = await readFile(join(VENDOR, "LICENSE"), "utf8");

  const outputs = new Map<string, Uint8Array>();
  const parts = splitParts(weights);
  parts.forEach((part, i) => outputs.set(`phonon-31m-en.int8.part${i + 1}.bin`, part));
  outputs.set("tokenizer.json", tokenizer);
  outputs.set(`voice-${VOICE.name}.safetensors`, voice);
  outputs.set("phonon-cpu-simd.wasm", wasm.simd);
  outputs.set("phonon-cpu-relaxed.wasm", wasm.relaxed);
  outputs.set("NOTICES.txt", new TextEncoder().encode(notices(runtimeNotice, apache)));

  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });
  const assets = new Map<string, TtsAsset>();
  for (const [name, data] of outputs) {
    if (data.byteLength > ASSET_LIMIT) throw new Error(`${name} is ${data.byteLength} bytes, over the 25 MiB static asset limit`);
    await writeFile(join(OUT, name), data);
    const dot = name.lastIndexOf(".");
    const hashed = `${name.slice(0, dot)}.${shortHash(data)}${name.slice(dot)}`;
    await writeFile(join(DIST, hashed), data);
    assets.set(name, { url: `${URL_BASE}/${hashed}`, bytes: data.byteLength });
  }
  // Downloads no source names any more (an older engine's) go.
  const wanted = new Set(Object.values(SOURCES).map((s) => s.url.split("/").pop()!));
  for (const file of await readdir(SRC)) if (!wanted.has(file)) await rm(join(SRC, file), { force: true });

  const manifest: TtsManifest = {
    weights: parts.map((_, i) => assets.get(`phonon-31m-en.int8.part${i + 1}.bin`)!),
    tokenizer: assets.get("tokenizer.json")!,
    voice: { ...assets.get(`voice-${VOICE.name}.safetensors`)!, ...VOICE },
    wasm: { simd: assets.get("phonon-cpu-simd.wasm")!, relaxed: assets.get("phonon-cpu-relaxed.wasm")! },
    notices: assets.get("NOTICES.txt")!.url,
  };
  await writeFile(join(CACHE, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const count = (await readdir(DIST)).length;
  console.log(`tts built in ${(performance.now() - t0).toFixed(0)} ms -> ${relative(ROOT, DIST)} (${count} files)`);
  return manifest;
}

if (import.meta.main) await buildTts();
