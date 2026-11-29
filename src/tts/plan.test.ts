import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Tokenizer } from "../../vendor/phonon/src/tokenizer.ts";
import { wordRanges } from "../../vendor/phonon/src/timing.ts";
import { TEXT_MAX } from "../../vendor/phonon/src/lm.ts";
import { assignTimes, type HeardWord, type Plan, plan, splitText } from "./plan.ts";
import { HELD_OUT, TUNING } from "./test-sentences.ts";

const SENTENCES = [...TUNING, ...HELD_OUT];

/** Words are in order, non-overlapping in source and in spoken text, and inside both. */
function checkShape(text: string, p: Plan) {
  let lastSrc = 0;
  let lastSpoken = 0;
  for (const w of p.words) {
    expect(w.src[0]).toBeGreaterThanOrEqual(lastSrc);
    expect(w.src[1]).toBeGreaterThan(w.src[0]);
    expect(w.src[1]).toBeLessThanOrEqual(text.length);
    expect(w.spoken[0]).toBeGreaterThanOrEqual(lastSpoken);
    expect(w.spoken[1]).toBeGreaterThan(w.spoken[0]);
    expect(w.spoken[1]).toBeLessThanOrEqual(p.spoken.length);
    lastSrc = w.src[1];
    lastSpoken = w.spoken[1];
  }
}

const said = (text: string, p: Plan) => p.words.map((w) => text.slice(...w.src));

/** Arbitrary text: every script, symbol and edge the page might hold. */
function fuzzTexts(): string[] {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pools = [
    "abcdefghijklmnopqrstuvwxyz ", "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "0123456789",
    " .,;:!?-—–…'\"()[]{}$€£%&@#/\\*+=~<>|_^`×°", "éüñçøßİı", "日本語中文한국어가", "😀👍🏽🇨🇦‍",
    "̩́​ \n\t\r ", "ـًٌٍَُِّْ", "𐏿\ud83d",
  ];
  const texts: string[] = [];
  for (let i = 0; i < 300; i++) {
    let s = "";
    const n = Math.floor(rnd() * 120);
    for (let j = 0; j < n; j++) {
      const pool = pools[Math.floor(rnd() * pools.length)]!;
      s += pool[Math.floor(rnd() * pool.length)];
    }
    texts.push(s);
  }
  texts.push(
    "the quick brown fox ".repeat(50), "1".repeat(1000), `${"1".repeat(400)}st`, `${"a.".repeat(500)}com`,
    `https://${"a".repeat(1000)}`, "x".repeat(1000), "a-".repeat(500), " ".repeat(1000), "😀".repeat(500),
    `e${"́".repeat(500)}`, "$1,000,000.5% 12:30pm v1.2.3 ".repeat(30), `$${"9".repeat(30)}M`,
    "100000000000000000000th", "2026-13-45 9999-99-99", "", " ", ".", "'", "-", "—",
  );
  return texts;
}

describe("plan", () => {
  test("words cover every letter and digit of the sentences, in order", () => {
    for (const s of SENTENCES) {
      const p = plan(s);
      checkShape(s, p);
      const covered = new Uint8Array(s.length);
      for (const w of p.words) covered.fill(1, ...w.src);
      for (let i = 0; i < s.length; i++) if (/[\p{L}\p{N}]/u.test(s[i]!)) expect(`${s}@${i}:${covered[i]}`).toBe(`${s}@${i}:1`);
    }
  });

  test("hand cases", () => {
    const cases: [string, string[]][] = [
      ["Hello, world.", ["Hello", "world"]],
      ["It costs $420 — that's 15% off!", ["It", "costs", "$420", "that's", "15%", "off"]],
      ["See https://github.com/foo/bar?x=1 or mail michael@thiesen.dev.", ["See", "https://github.com/foo/bar?x=1", "or", "mail", "michael@thiesen.dev"]],
      ["Michael's MCP server isn't month-over-month 😀 ready.", ["Michael's", "MCP", "server", "isn't", "month-over-month", "ready"]],
      ["We met on Oct 21, 2026 at 3:30pm.", ["We", "met", "on", "Oct 21, 2026", "at", "3:30pm"]],
      ["The build took 6m 10s (v1.2.3).", ["The", "build", "took", "6m", "10s", "v1.2.3"]],
      ["“Quoted” words… and ★ stars ☃!", ["Quoted", "words", "and", "stars"]],
      ["Our R&D team uses M3 chips.", ["Our", "R&D", "team", "uses", "M3", "chips"]],
      ["Costs $5-10/mo, <2% fees.", ["Costs", "$5-10/mo", "<2%", "fees"]],
      ["GPT-4 & R2-D2's 1920×1080 screen", ["GPT-4", "&", "R2-D2's", "1920×1080", "screen"]],
    ];
    for (const [text, words] of cases) {
      const p = plan(text);
      checkShape(text, p);
      expect(said(text, p)).toEqual(words);
    }
  });

  test("never throws, and stays fast, on arbitrary text", () => {
    const t0 = performance.now();
    for (const text of fuzzTexts()) checkShape(text, plan(text));
    expect(performance.now() - t0).toBeLessThan(5_000);
  }, 30_000);
});

describe("splitText", () => {
  const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

  test("a text that fits is one part, trimmed", () => {
    expect(splitText("  Hello there.  ", words, 10)).toEqual([{ from: 2, to: 14 }]);
    expect(splitText("   ", words, 10)).toEqual([]);
  });

  test("parts fit, cover every word once in order, and break after punctuation when that keeps them half full", () => {
    const text = "One two three, four five six seven. Eight nine ten eleven twelve, thirteen fourteen.";
    const parts = splitText(text, words, 6);
    for (const r of parts) expect(words(text.slice(r.from, r.to))).toBeLessThanOrEqual(6);
    expect(parts.map((r) => text.slice(r.from, r.to)).join(" ")).toBe(text);
    expect(text.slice(parts[0]!.from, parts[0]!.to)).toBe("One two three,");
  });

  test("a word too long for a part is cut", () => {
    const chars = (s: string) => s.length;
    const text = `a ${"x".repeat(100)} b`;
    const parts = splitText(text, chars, 40);
    for (const r of parts) expect(r.to - r.from).toBeLessThanOrEqual(40);
    expect(parts.map((r) => text.slice(r.from, r.to)).join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", ""));
  });
});

describe("assignTimes", () => {
  const heardFrom = (spoken: string): HeardWord[] =>
    spoken.split(/\s+/).filter(Boolean).map((text, i) => ({ text, start: i, end: i + 0.5 }));

  test("an expansion takes the times of every word that says it", () => {
    const text = "Pay $420 now.";
    const p = plan(text);
    const times = assignTimes(p, heardFrom(p.spoken));
    expect(times.map((w) => text.slice(w.s, w.e))).toEqual(["Pay", "$420", "now"]);
    const money = times[1]!;
    const said = p.spoken.split(/\s+/).filter(Boolean);
    expect(money.t0).toBe(1);
    expect(money.t1).toBe(said.length - 2 + 0.5);
  });

  test("matches through accents, case and punctuation the tokenizer changed", () => {
    const p = plan("Café owners, “REALLY” happy.");
    const times = assignTimes(p, [
      { text: "cafe", start: 0, end: 0.4 },
      { text: "owners,", start: 0.4, end: 0.8 },
      { text: '"really"', start: 0.9, end: 1.3 },
      { text: "happy.", start: 1.3, end: 1.8 },
    ]);
    expect(times.map((w) => [w.t0, w.t1])).toEqual([[0, 0.4], [0.4, 0.8], [0.9, 1.3], [1.3, 1.8]]);
  });

  test("words the model left out get no time, and times never go backwards", () => {
    const p = plan("one two three four");
    const times = assignTimes(p, [
      { text: "one", start: 0.5, end: 0.7 },
      { text: "three", start: 0.2, end: 1.2 },
      { text: "four", start: 1.2, end: 1.6 },
    ]);
    expect(times.map((w) => w.s)).toEqual([0, 8, 14]);
    for (let k = 1; k < times.length; k++) expect(times[k]!.t0).toBeGreaterThanOrEqual(times[k - 1]!.t0);
  });

  const tokenizerPath = join(import.meta.dir, "../../node_modules/.cache/tts/out/tokenizer.json");
  test.skipIf(!existsSync(tokenizerPath))("with the model's own words, every planned word is timed (needs bun scripts/build-tts.ts)", () => {
    const tokenizer = new Tokenizer(JSON.parse(readFileSync(tokenizerPath, "utf8")));
    const heard = (part: string, from: number): HeardWord[] =>
      wordRanges(tokenizer.encode(part).map((id) => tokenizer.pieces[id]!)).map((w, i) => ({ text: w.text, start: from + i, end: from + i + 1 }));
    const count = (s: string) => tokenizer.encode(s).length;
    for (const text of SENTENCES) {
      const p = plan(text);
      const words = splitText(p.spoken, count, TEXT_MAX).flatMap((r, i) => heard(p.spoken.slice(r.from, r.to), i * 1000));
      expect(`${text}: ${assignTimes(p, words).length}`).toBe(`${text}: ${p.words.length}`);
    }
    for (const text of fuzzTexts()) {
      const p = plan(text);
      for (const r of splitText(p.spoken, count, TEXT_MAX)) expect(count(p.spoken.slice(r.from, r.to))).toBeLessThanOrEqual(TEXT_MAX);
    }
  }, 60_000);
});
