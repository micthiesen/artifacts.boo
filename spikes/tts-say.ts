// Says some text with Listen's voice, outside the browser, through the speech worker's own code.
//
//   bun spikes/tts-say.ts "text" [--out x.wav] [--words] [--wasm simd|relaxed]
//
// Needs bun scripts/build-tts.ts first.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { simdLevel } from "../vendor/phonon/src/simd.ts";
import { toWav } from "../src/tts/dsp.ts";
import { SAMPLE_RATE } from "../src/tts/plan.ts";
import { createSpeech } from "../src/tts/speech.ts";
import type { TtsManifest } from "../src/tts/types.ts";

const ROOT = join(import.meta.dir, "..");
const OUT = join(ROOT, "node_modules/.cache/tts/out");
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const outPath = flag("--out") ?? "/tmp/tts-say.wav";
const level = (flag("--wasm") ?? simdLevel() ?? "simd") as "simd" | "relaxed";
const showWords = args.includes("--words");
const text = args.filter((a) => a !== "--words").join(" ");
if (!text) throw new Error('usage: bun spikes/tts-say.ts "text" [--out x.wav] [--words] [--wasm simd|relaxed]');

const manifest = JSON.parse(readFileSync(join(ROOT, "node_modules/.cache/tts/manifest.json"), "utf8")) as TtsManifest;
const file = (name: string) => new Uint8Array(readFileSync(join(OUT, name)));
let t = performance.now();
const speech = await createSpeech(
  {
    weights: new Uint8Array(Buffer.concat(manifest.weights.map((_, i) => file(`phonon-31m-en.int8.part${i + 1}.bin`)))),
    tokenizer: file("tokenizer.json"),
    voice: file(`voice-${manifest.voice.name}.safetensors`),
    wasm: file(`phonon-cpu-${level}.wasm`),
  },
  manifest.voice.id,
);
const loadMs = performance.now() - t;

// Sentence by sentence, as the reader does.
const pieces: Float32Array[] = [];
let offset = 0;
t = performance.now();
for (const sentence of text.split(/(?<=[.!?])\s+/)) {
  const { pcm, words } = await speech.say(sentence);
  if (showWords) for (const w of words) console.log(`  ${(offset + w.t0).toFixed(2).padStart(6)} ${(offset + w.t1).toFixed(2).padStart(6)}  ${sentence.slice(w.s, w.e)}`);
  pieces.push(pcm);
  offset += pcm.length / SAMPLE_RATE;
}
const synthMs = performance.now() - t;
const total = new Float32Array(pieces.reduce((n, p) => n + p.length, 0));
let at = 0;
for (const p of pieces) {
  total.set(p, at);
  at += p.length;
}
writeFileSync(outPath, new Uint8Array(toWav(total, SAMPLE_RATE)));
console.log(`${outPath}: ${offset.toFixed(2)} s of audio in ${synthMs.toFixed(0)} ms (${level}); load ${loadMs.toFixed(0)} ms, tuning ${speech.tuneMs.toFixed(0)} ms`);
