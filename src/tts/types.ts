// Messages between the shell's Listen player and the speech worker, and the
// asset manifest scripts/build-tts.ts writes.

/** A static file under /kit/v1/tts/ and its size, so the first download can show real progress. */
export type TtsAsset = { url: string; bytes: number };

export type TtsManifest = {
  /** Phonon 31M's weights, in parts (each within the static asset limit), to be joined in order. */
  weights: TtsAsset[];
  tokenizer: TtsAsset;
  /** The one voice (Delia): its catalogue name and id. */
  voice: TtsAsset & { name: string; id: string };
  /** The runtime's CPU kernels, for WebAssembly SIMD and for relaxed SIMD. */
  wasm: { simd: TtsAsset; relaxed: TtsAsset };
  notices: string;
};

/** A spoken word: [s, e) in the sentence's text, and when it is heard, in seconds of audio. */
export type TimedWord = { s: number; e: number; t0: number; t1: number };

/** The longest sentence the worker will say; the shell splits text well under this. */
export const MAX_SENTENCE = 1000;

export type ToWorker =
  /**
   * Start downloading everything before the first sentence is asked for, from `base` (the apex origin):
   * browsers cache by URL, so one origin for every workspace means one download for all of them.
   */
  | { t: "load"; base: string }
  /** At most MAX_SENTENCE characters; longer text is cut. */
  | { t: "synth"; id: number; text: string }
  /** Drop queued sentences with an id below this (the reader jumped), and stop the one being made. */
  | { t: "cancel"; before: number };

export type FromWorker =
  | { t: "progress"; loaded: number; total: number }
  | { t: "ready" }
  /** A WAV file of one sentence, and when each word is heard. */
  | { t: "audio"; id: number; wav: ArrayBuffer; words: TimedWord[] }
  | { t: "error"; id?: number; message: string; fatal?: boolean };
