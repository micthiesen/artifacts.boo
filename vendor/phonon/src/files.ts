// Phonon 31M's alignment head. Upstream's files.ts also names download URLs and Gradium's 40M
// models; artifacts.boo ships only Phonon 31M (Apache-2.0), so this copy keeps only what the
// engine reads, and the 40M models, which are CC BY-NC 4.0, cannot be loaded from it.

export interface Align {
  layer: number;
  head: number;
  lag: number;
}

/** The attention head whose scores follow the text as it speaks, and how many frames it reads
 *  ahead of the audio: the word times. Upstream's bench/heads.mjs found both. */
export const PHONON_31M_ALIGN: Align = { layer: 3, head: 0, lag: 3 };
