// Listen's speech worker. Runs on the shell's origin (never in the artifact
// frame, which has no network or workers), downloads the model once (the
// files are immutable static assets, so the browser cache keeps them for
// every workspace on this site), and turns sentences into WAV audio, with
// the time each word is heard, on the reader's device. Nothing is sent
// anywhere, and nothing runs on a server.
//
// The engine runs here, on this one thread: the shell isn't cross-origin
// isolated, so there is no shared memory for more, and a second worker would
// only copy the weights across.
import { simdLevel } from "../../vendor/phonon/src/simd.ts";
import { toWav } from "./dsp.ts";
import { SAMPLE_RATE } from "./plan.ts";
import { Cancelled, createSpeech, type Speech } from "./speech.ts";
import { MAX_SENTENCE, type FromWorker, type TtsAsset, type ToWorker, type TtsManifest } from "./types.ts";

declare const __TTS_MANIFEST__: TtsManifest;
const manifest = __TTS_MANIFEST__;

const scope = self as unknown as { postMessage(msg: FromWorker, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<ToWorker>) => void) | null };
const reply = (msg: FromWorker, transfer: Transferable[] = []) => scope.postMessage(msg, transfer);

/** Where the files live: the apex origin, so every workspace shares one cached copy. */
let base = "";

/**
 * Fetches the files the voice needs, reporting progress against their known sizes (bodies arrive
 * decompressed). A file given as several assets (the weights, too big for one) comes back joined.
 */
async function fetchAll(files: TtsAsset[][]): Promise<Uint8Array[]> {
  const total = files.flat().reduce((n, f) => n + f.bytes, 0);
  let loaded = 0;
  let last = 0;
  const report = () => {
    const now = performance.now();
    if (now - last < 100) return;
    last = now;
    reply({ t: "progress", loaded: Math.min(total, loaded), total });
  };
  // One failed file fails the load; the rest stop downloading rather than finish for nothing.
  const abort = new AbortController();
  return Promise.all(
    files.map(async (parts) => {
      // Each part is written straight into one buffer of the known size, so the file never sits in memory twice.
      const out = new Uint8Array(parts.reduce((n, p) => n + p.bytes, 0));
      let offset = 0;
      const starts = parts.map((p) => ((offset += p.bytes), offset - p.bytes));
      await Promise.all(
        parts.map(async (part, i) => {
          const res = await fetch(base + part.url, { signal: abort.signal });
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
          const reader = res.body.getReader();
          let at = starts[i]!;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (at + value.byteLength > starts[i]! + part.bytes) throw new Error(`${part.url} is longer than expected`);
            out.set(value, at);
            at += value.byteLength;
            loaded += value.byteLength;
            report();
          }
          if (at !== starts[i]! + part.bytes) throw new Error(`${part.url} is shorter than expected`);
        }),
      );
      return out;
    }),
  ).catch((err: unknown) => {
    abort.abort();
    throw err;
  });
}

let engine: Promise<Speech> | null = null;

function load(): Promise<Speech> {
  engine ??= (async () => {
    const level = simdLevel();
    if (!level) throw new Error("This browser has no WebAssembly SIMD.");
    const [weights, tokenizer, voice, wasm] = await fetchAll([manifest.weights, [manifest.tokenizer], [manifest.voice], [manifest.wasm[level]]]);
    const speech = await createSpeech({ weights: weights!, tokenizer: tokenizer!, voice: voice!, wasm: wasm! }, manifest.voice.id);
    reply({ t: "ready" });
    return speech;
  })();
  // A failed download can be retried: the next load starts over.
  engine.catch(() => (engine = null));
  return engine;
}

// One sentence at a time, in the order asked; a jump cancels what was queued before it, and the one being made.
let queue: Promise<void> = Promise.resolve();
let cancelledBefore = 0;

scope.onmessage = (e) => {
  const msg = e.data;
  if (msg.t === "load") {
    base = msg.base;
    load().catch((err: Error) => reply({ t: "error", message: err.message, fatal: true }));
  } else if (msg.t === "cancel") {
    cancelledBefore = Math.max(cancelledBefore, msg.before);
  } else if (msg.t === "synth") {
    queue = queue.then(async () => {
      const cancelled = () => msg.id < cancelledBefore;
      if (cancelled()) return reply({ t: "error", id: msg.id, message: "cancelled" });
      try {
        const { say } = await load();
        const { pcm, words } = await say(msg.text.slice(0, MAX_SENTENCE), cancelled);
        const wav = toWav(pcm, SAMPLE_RATE);
        reply({ t: "audio", id: msg.id, wav, words }, [wav]);
      } catch (err) {
        if (err instanceof Cancelled) return reply({ t: "error", id: msg.id, message: "cancelled" });
        reply({ t: "error", id: msg.id, message: err instanceof Error ? err.message : String(err), fatal: engine === null });
      }
    });
  }
};
