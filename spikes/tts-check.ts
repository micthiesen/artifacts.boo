// Listen's speech engine outside the browser: says src/tts/test-sentences.ts's HELD_OUT through the same
// code the speech worker runs (src/tts/speech.ts), checks the shape of every sentence's word times, and
// writes each sentence's WAV and times for scoring against a speech recogniser.
//
//   bun spikes/tts-check.ts [--wasm simd|relaxed] [--out dir] [--limit n]
//   bun build spikes/tts-check.ts --target=node --outfile /tmp/tts-check.mjs
//   node /tmp/tts-check.mjs --root . ...                       (V8, as Chrome; same flags)
//
// Needs bun scripts/build-tts.ts first. bench.json's rows ({ i, text, seconds, ms, words: [{ w, t0, t1 }] })
// are what the oracle's score_sentences.py reads.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { simdLevel } from "../vendor/phonon/src/simd.ts";
import { toWav } from "../src/tts/dsp.ts";
import { plan, SAMPLE_RATE } from "../src/tts/plan.ts";
import { createSpeech, SPEED } from "../src/tts/speech.ts";
import { HELD_OUT } from "../src/tts/test-sentences.ts";
import type { TtsManifest } from "../src/tts/types.ts";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => (args.includes(name) ? args[args.indexOf(name) + 1]! : fallback);
// --root for a bundled copy run from elsewhere (Node: bun build spikes/tts-check.ts --target=node).
const ROOT = flag("--root", join(import.meta.dirname, ".."));
const OUT = join(ROOT, "node_modules/.cache/tts/out");
const level = flag("--wasm", simdLevel() ?? "simd") as "simd" | "relaxed";
const outDir = flag("--out", "/tmp/tts-check");
const limit = Number(flag("--limit", String(HELD_OUT.length)));
mkdirSync(outDir, { recursive: true });

const manifest = JSON.parse(readFileSync(join(ROOT, "node_modules/.cache/tts/manifest.json"), "utf8")) as TtsManifest;
const file = (name: string) => new Uint8Array(readFileSync(join(OUT, name)));
const weights = Buffer.concat(manifest.weights.map((_, i) => file(`phonon-31m-en.int8.part${i + 1}.bin`)));

let t = performance.now();
const speech = await createSpeech(
  { weights: new Uint8Array(weights), tokenizer: file("tokenizer.json"), voice: file(`voice-${manifest.voice.name}.safetensors`), wasm: file(`phonon-cpu-${level}.wasm`) },
  manifest.voice.id,
);
const loadMs = performance.now() - t;

const problems: string[] = [];
const rows = [];
for (let i = 0; i < Math.min(limit, HELD_OUT.length); i++) {
  const text = HELD_OUT[i]!;
  t = performance.now();
  const { pcm, words } = await speech.say(text);
  const ms = performance.now() - t;
  const seconds = pcm.length / SAMPLE_RATE;
  writeFileSync(join(outDir, `s${String(i).padStart(2, "0")}.wav`), new Uint8Array(toWav(pcm, SAMPLE_RATE)));
  const planned = plan(text).words.length;
  if (words.length !== planned) problems.push(`${i}: ${words.length} timed words of ${planned}`);
  words.forEach((w, k) => {
    if (w.t1 < w.t0 || w.t0 < 0 || w.t1 > seconds + 1e-6) problems.push(`${i}: word ${k} at ${w.t0}-${w.t1} of ${seconds}`);
    if (k && w.t0 < words[k - 1]!.t0) problems.push(`${i}: word ${k} starts before word ${k - 1}`);
  });
  rows.push({ i, text, seconds, ms, words: words.map((w) => ({ w: text.slice(w.s, w.e), t0: +w.t0.toFixed(3), t1: +w.t1.toFixed(3) })) });
  console.log(`${i} ${seconds.toFixed(2)} s in ${ms.toFixed(0)} ms, ${words.length} words`);
}
const audio = rows.reduce((n, r) => n + r.seconds, 0);
const synthMs = rows.reduce((n, r) => n + r.ms, 0);
const summary = {
  runtime: typeof Bun === "object" ? `bun ${Bun.version} (JavaScriptCore)` : `node ${process.version} (V8)`,
  wasm: level,
  speed: SPEED,
  loadMs: Math.round(loadMs),
  tuneMs: Math.round(speech.tuneMs),
  memoryMB: +(speech.memoryBytes() / 2 ** 20).toFixed(1),
  sentences: rows.length,
  audioSeconds: +audio.toFixed(2),
  xRealtime: +(audio / (synthMs / 1000)).toFixed(2),
  problems,
};
writeFileSync(join(outDir, "bench.json"), JSON.stringify({ summary, rows }, null, 1));
console.log(JSON.stringify(summary, null, 1));
process.exit(problems.length ? 1 : 0);
