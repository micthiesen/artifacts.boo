// Finding a comment's words again after they were reworded, by comparing strings: the Dice coefficient over
// character trigrams (twice the trigrams two texts share, over all they have), 1 for the same text and 0 for
// nothing in common. The approach, same kind of element only, a floor under which nothing is trusted, and the
// thread otherwise kept with its original quote, follows ArtifactKit's anchor binding
// (github.com/lefthookhq/artifactkit).

/** Text with runs of whitespace as one space and none at the start, and where each character came from. */
export type Flat = { text: string; at: number[] };

export function flatten(text: string): Flat {
  const at: number[] = [];
  let out = "";
  let space = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (!space && out.length) {
        out += " ";
        at.push(i);
      }
      space = true;
    } else {
      out += ch;
      at.push(i);
      space = false;
    }
  }
  return { text: out, at };
}

/** Lower case, one character for each. */
function fold(s: string): string {
  const low = s.toLowerCase();
  return low.length === s.length ? low : Array.from(s, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join("");
}

export function grams(folded: string): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i + 3 <= folded.length; i++) {
    const g = folded.slice(i, i + 3);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

export function similarity(a: string, b: string): number {
  const [x, y] = [fold(flatten(a).text.trim()), fold(flatten(b).text.trim())];
  if (x === y) return 1;
  if (x.length < 3 || y.length < 3) return 0;
  const other = grams(y);
  let shared = 0;
  for (const [g, n] of grams(x)) shared += Math.min(n, other.get(g) ?? 0);
  return (2 * shared) / (x.length - 2 + (y.length - 2));
}

export type Passage = { start: number; end: number; score: number };

/**
 * The run of whole words in `text` (flat) most like `quote` (flat), when it scores at least `floor`. Only runs
 * between half and twice the quote's length are tried.
 */
export function bestPassage(quote: string, text: string, floor: number): Passage | null {
  const q = fold(quote);
  const t = fold(text);
  const want = grams(q);
  const size = q.length - 2;
  if (size < 1 || t.length < 3) return null;
  // What the whole text shares with the quote bounds what any run in it can.
  let most = 0;
  const all = grams(t);
  for (const [g, n] of want) most += Math.min(n, all.get(g) ?? 0);
  if ((2 * most) / (size + most) < floor) return null;
  let best: Passage | null = null;
  for (const word of t.matchAll(/\S+/g)) {
    const start = word.index;
    const seen = new Map<string, number>();
    let shared = 0;
    const last = Math.min(t.length, start + q.length * 2);
    for (let end = start + 3; end <= last; end++) {
      const g = t.slice(end - 3, end);
      const n = (seen.get(g) ?? 0) + 1;
      seen.set(g, n);
      if (n <= (want.get(g) ?? 0)) shared++;
      if ((end < t.length && t[end] !== " ") || end - start < q.length / 2) continue;
      const score = (2 * shared) / (size + end - start - 2);
      if (score >= floor && score > (best?.score ?? 0)) best = { start, end, score };
    }
  }
  return best;
}
