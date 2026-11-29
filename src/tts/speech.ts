// Phonon 31M (vendor/phonon's CPU tier) saying one sentence at a time, with the
// time each of the page's words is heard. Runs wherever it is loaded: Listen's
// speech worker (worker.ts), and Bun for the checks in spikes/tts-check.ts.
import { readVoice, unpackModel, withoutWeights } from "../../vendor/phonon/src/checkpoint.ts";
import { CpuGraph, instantiate } from "../../vendor/phonon/src/cpu.ts";
import { PhononEngine, TEXT_MAX } from "../../vendor/phonon/src/engine.ts";
import { PHONON_31M_ALIGN } from "../../vendor/phonon/src/files.ts";
import { paceForSpeed } from "../../vendor/phonon/src/pace.ts";
import { WordTimes } from "../../vendor/phonon/src/timing.ts";
import { Tokenizer } from "../../vendor/phonon/src/tokenizer.ts";
import { speechBounds } from "./dsp.ts";
import { assignTimes, plan, SAMPLE_RATE, splitText, type HeardWord } from "./plan.ts";
import type { TimedWord } from "./types.ts";

/**
 * Listen's 1x, as the model's speed (its pace condition, so the pitch is unchanged): Delia then takes
 * about as long as Bruno (Kitten TTS) did over src/tts/test-sentences.ts's HELD_OUT. The reader's speed
 * control scales playback on top.
 */
export const SPEED = 1;
/** Silence kept before the first sound and after the last: Kitten's clips left about this much, so sentences keep their rhythm. */
const LEAD_KEEP = Math.round(0.1 * SAMPLE_RATE);
const TAIL_KEEP = Math.round(0.2 * SAMPLE_RATE);
/** Working memory the engine lays out beyond its weights (caches, activations, scratch). */
const WORKSPACE = 64 * 2 ** 20;

export class Cancelled extends Error {
  constructor() {
    super("cancelled");
  }
}

export type SpeechFiles = { weights: Uint8Array; tokenizer: Uint8Array; voice: Uint8Array; wasm: Uint8Array };
export type Speech = Awaited<ReturnType<typeof createSpeech>>;

const own = (b: Uint8Array): ArrayBuffer =>
  b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? (b.buffer as ArrayBuffer) : (b.slice().buffer as ArrayBuffer);

function join(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Loads the model into its WebAssembly memory (the downloaded weights can be dropped afterwards). */
export async function createSpeech(files: SpeechFiles, voiceId: string) {
  // The vendored kernels read this build-time flag; esbuild defines it for the worker, Bun needs it set.
  (globalThis as { __PROFILE__?: boolean }).__PROFILE__ ??= false;
  const model = unpackModel(own(files.weights));
  const { exports: x } = await instantiate(files.wasm.slice() as Uint8Array<ArrayBuffer>, false, model.blob.byteLength + WORKSPACE);
  const graph = new CpuGraph(x, model, { threads: 1, heap: Math.ceil((x.__heap_base.value as number) / 64) * 64 });
  const tuneStart = performance.now();
  graph.tune({ tile: graph.fastestTile(), gemv: "int16" });
  const tuneMs = performance.now() - tuneStart;
  const engine = new PhononEngine(graph, withoutWeights(model), PHONON_31M_ALIGN);
  await engine.ready();
  const tokenizer = new Tokenizer(JSON.parse(new TextDecoder().decode(files.tokenizer)));
  const latents = readVoice(own(files.voice));
  const count = (s: string) => tokenizer.encode(s).length;
  const pace = paceForSpeed(SPEED);

  /** One sentence (raw, as on the page): its audio, and when each of its words is heard. */
  async function say(text: string, cancelled: () => boolean = () => false): Promise<{ pcm: Float32Array; words: TimedWord[] }> {
    const p = plan(text);
    const heard: HeardWord[] = [];
    const pieces: Float32Array[] = [];
    let offset = 0;
    // A sentence longer than the model's text window is said in parts, back to back.
    for (const [i, r] of splitText(p.spoken, count, TEXT_MAX).entries()) {
      const part = p.spoken.slice(r.from, r.to);
      const ids = tokenizer.encode(part);
      if (!ids.length) continue;
      const times = new WordTimes(
        ids.map((id) => tokenizer.pieces[id]!),
        PHONON_31M_ALIGN.lag,
      );
      const out = await engine.synthesize(ids, voiceId, {
        // Each part its own seed, as the runtime's library does: the same text always sounds the same.
        seed: 1 + i,
        words: part.split(/\s+/).filter(Boolean).length,
        pace,
        latents,
        cancelled,
        onRows: (rows) => times.addRows(rows),
        onChunk: (chunk) => times.addAudio(chunk),
      });
      if (!out) throw new Cancelled();
      const pcm = join(out.chunks);
      const [s0, s1] = speechBounds(pcm, SAMPLE_RATE);
      if (s1 <= s0) continue;
      const cut = Math.max(0, s0 - LEAD_KEEP);
      const kept = pcm.subarray(cut, Math.min(pcm.length, s1 + TAIL_KEEP));
      const seconds = kept.length / SAMPLE_RATE;
      const at = (t: number) => offset + Math.max(0, Math.min(seconds, t - cut / SAMPLE_RATE));
      for (const w of times.finish().words) heard.push({ text: w.text, start: at(w.start), end: at(w.end) });
      pieces.push(kept);
      offset += seconds;
    }
    return { pcm: join(pieces), words: assignTimes(p, heard) };
  }

  return { say, tuneMs, memoryBytes: () => x.memory.buffer.byteLength };
}
