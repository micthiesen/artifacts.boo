// What to say for one sentence, which words of the page it says, and when each
// is heard, so the reader can follow the word being spoken.
//
//   const p = plan(sentence);                               // the text to say, and its words
//   for (const r of splitText(p.spoken, count, TEXT_MAX))   // each within the model's text window
//     heard.push(...wordsOf(p.spoken.slice(r.from, r.to))); // the model's word times (speech.ts), in sentence time
//   const times = assignTimes(p, heard);                    // page ranges with times
//
// The model (vendor/phonon) times its own words; assignTimes lines them up with
// the plan's by their letters and digits, which its tokenizer never changes
// beyond accents and case.

import { normalizeWithSpans } from "./normalize.ts";
import type { TimedWord } from "./types.ts";

export const SAMPLE_RATE = 24000;

/**
 * One word of the page: `src` is a half-open UTF-16 range of the original
 * text, `spoken` the range of the plan's normalised text that says it.
 */
export type PlannedWord = { src: [number, number]; spoken: [number, number] };

export type Plan = {
  /** The normalised text to say. */
  spoken: string;
  words: PlannedWord[];
};

/** Runs of text between the places a word ends: spaces, and what the model's tokenizer turns into spaces. */
const TOKEN = /[^\s–—•‣◦·←-↓➡➜\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]+/gu;
const SPEAKABLE = /[\p{L}\p{N}]/u;
const OPENERS = /[\s"'“”‘’([{]/;
const CLOSERS = /[\s,;:!?…"'“”‘’)\]}]/;

/**
 * Plans one sentence (raw, as on the page). Words come in order and never
 * overlap in `src`. An expansion ("$420", "2026-10-21") is one word covering
 * everything that says it. Punctuation, the spaces between words, and anything
 * unspeakable (emoji, symbols) belong to no word. Never throws for a string argument.
 */
export function plan(text: string): Plan {
  const norm = normalizeWithSpans(text);
  const words: PlannedWord[] = [];
  for (const m of norm.text.matchAll(TOKEN)) {
    if (!SPEAKABLE.test(m[0])) continue;
    // The word without the quotes, brackets and sentence punctuation around it, in the spoken text too:
    // "dev." at a sentence's end maps its full stop back to the page's.
    let a = m.index;
    let b = a + m[0].length;
    const t = norm.text;
    while (a < b && OPENERS.test(t[a]!)) a++;
    while (b > a && (CLOSERS.test(t[b - 1]!) || (t[b - 1] === "." && !t.slice(a, b - 1).includes(".")))) b--;
    if (b <= a) continue;
    // Where in the source this word came from.
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = a; i < b; i++) {
      lo = Math.min(lo, norm.start[i]!);
      hi = Math.max(hi, norm.end[i]!);
    }
    if (lo === Infinity) continue;
    // Without surrounding spaces, quotes and brackets or the sentence's own punctuation (a rewrite can
    // take a full stop along: "3:30pm."), but keeping an abbreviation's dots ("U.S.").
    while (lo < hi && OPENERS.test(text[lo]!)) lo++;
    while (hi > lo && (CLOSERS.test(text[hi - 1]!) || (text[hi - 1] === "." && !text.slice(lo, hi - 1).includes(".")))) hi--;
    if (hi <= lo) hi = Math.min(text.length, lo + 1);
    const prev = words[words.length - 1];
    // Words made from overlapping or touching source are one word: "Oct 21, 2026" ->
    // "October twenty-first, ...", "R2-D2's" -> "R two-D two's", "R&D" -> "R and D".
    if (prev && lo <= prev.src[1]) {
      prev.src = [Math.min(prev.src[0], lo), Math.max(prev.src[1], hi)];
      prev.spoken = [prev.spoken[0], b];
      continue;
    }
    words.push({ src: [lo, hi], spoken: [a, b] });
  }
  return { spoken: norm.text, words };
}

/**
 * Ranges of `text` that each count (in the model's tokens) at most `max`: the
 * whole text when it fits, else broken between words, after punctuation where
 * that keeps a part at least half full, and inside a word only when one word is
 * too long by itself.
 */
export function splitText(text: string, count: (s: string) => number, max: number): { from: number; to: number }[] {
  const end = text.trimEnd().length;
  let start = text.length - text.trimStart().length;
  if (start >= end) return [];
  if (count(text.slice(start, end)) <= max) return [{ from: start, to: end }];
  // Places a part may end: after each word.
  const breaks: { at: number; pause: boolean }[] = [];
  for (const m of text.slice(0, end).matchAll(/\S+/g)) breaks.push({ at: m.index + m[0].length, pause: /[.,;:!?…]$/.test(m[0]) });
  const parts: { from: number; to: number }[] = [];
  while (start < end) {
    const fits = breaks.filter((b) => b.at > start && count(text.slice(start, b.at)) <= max);
    let to: number;
    if (!fits.length) {
      // One word too long for a part: cut it, 32 characters at a time, as far as fits.
      to = start;
      while (to < end && !/\s/.test(text[to]!) && count(text.slice(start, Math.min(end, to + 32))) <= max) to = Math.min(end, to + 32);
      if (to === start) to = Math.min(end, start + 32);
    } else {
      const last = fits[fits.length - 1]!;
      const pause = [...fits].reverse().find((b) => b.pause && count(text.slice(start, b.at)) * 2 >= max);
      to = (pause ?? last).at;
    }
    parts.push({ from: start, to });
    start = to;
    while (start < end && /\s/.test(text[start]!)) start++;
  }
  return parts;
}

/** A word as the model heard it: its text (the tokenizer's pieces) and seconds into the sentence's audio. */
export type HeardWord = { text: string; start: number; end: number };

/** Letters and digits only, without accents, in lower case: what the tokenizer keeps of a word. */
function keyChars(s: string): string {
  return s
    .replace(/<0x[0-9A-F]{2}>/g, "")
    .normalize("NFD")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();
}

/** How far ahead in the plan's letters a heard letter is looked for, past ones the model left out. */
const LOOKAHEAD = 12;

/**
 * The plan's words with times, from the model's own words (`heard`, in order,
 * from every part of the sentence). Each heard word is matched to the plan's
 * words by its letters and digits, in order; a plan word takes the start of
 * the first heard word matched to it and the end of the last. Plan words
 * nothing was matched to are left out (the reader's light floats there), and
 * times never go backwards.
 */
export function assignTimes(p: Plan, heard: HeardWord[]): TimedWord[] {
  // The plan's letters, each with the word it belongs to.
  const chars: string[] = [];
  const owner: number[] = [];
  p.words.forEach((w, k) => {
    for (const c of keyChars(p.spoken.slice(...w.spoken))) {
      chars.push(c);
      owner.push(k);
    }
  });
  const t0 = new Float64Array(p.words.length).fill(Infinity);
  const t1 = new Float64Array(p.words.length).fill(-Infinity);
  const stream = chars.join("");
  let at = 0;
  for (const h of heard) {
    const key = keyChars(h.text);
    // The whole word where it is next found, near where the last one ended.
    const whole = key ? stream.indexOf(key, at) : -1;
    if (whole >= 0 && whole <= at + LOOKAHEAD) {
      for (let i = whole; i < whole + key.length; i++) {
        const k = owner[i]!;
        t0[k] = Math.min(t0[k]!, h.start);
        t1[k] = Math.max(t1[k]!, h.end);
      }
      at = whole + key.length;
      continue;
    }
    // Else letter by letter: the tokenizer changed some (an accent it spells another way).
    for (const c of key) {
      let i = at;
      while (i < chars.length && i < at + LOOKAHEAD && chars[i] !== c) i++;
      if (i >= chars.length || chars[i] !== c) continue;
      const k = owner[i]!;
      t0[k] = Math.min(t0[k]!, h.start);
      t1[k] = Math.max(t1[k]!, h.end);
      at = i + 1;
    }
  }
  const out: TimedWord[] = [];
  let last = 0;
  p.words.forEach((w, k) => {
    if (t0[k] === Infinity) return;
    const start = Math.max(last, t0[k]!);
    out.push({ s: w.src[0], e: w.src[1], t0: start, t1: Math.max(start, t1[k]!) });
    last = start;
  });
  return out;
}
