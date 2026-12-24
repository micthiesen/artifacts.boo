// How alike two texts are, on made-up pairs: an edit of the same words must score over the floor annotate.ts
// uses (0.6), and other words under it. Lines from one template score over it too, which is why a score alone
// never moves a comment.
import { expect, test } from "bun:test";
import { bestPassage, flatten, similarity } from "./similar.ts";

const edits: [string, string][] = [
  ["The import runs every night and takes about two hours.", "The import runs every night and now takes about 40 minutes."],
  ["We keep backups for thirty days before deleting them.", "Backups are kept for thirty days before we delete them."],
  ["Readers can comment on any paragraph, table row or heading.", "Readers can comment on any paragraph, list item, table row or heading."],
  ["The old parser fails on nested quotes, so we replaced it.", "The old parser failed on nested quotes, so it was replaced."],
  ["Move the service to the new region in March", "Move the service to the new region in early April"],
];
const others: [string, string][] = [
  ["The import runs every night and takes about two hours.", "The export is started by hand when someone asks for it."],
  ["We keep backups for thirty days before deleting them.", "We send the invoice on the first day of the month."],
  ["Readers can comment on any paragraph, table row or heading.", "Readers are counted once a day without cookies."],
  ["The old parser fails on nested quotes, so we replaced it.", "The new design makes room for quotes from customers."],
];

test("edits of a line score over the floor, other lines under it", () => {
  for (const [a, b] of edits) expect([similarity(a, b) >= 0.6, a]).toEqual([true, a]);
  for (const [a, b] of others) expect([similarity(a, b) < 0.5, a]).toEqual([true, a]);
  expect(similarity("Same  words\n here", "same words here")).toBe(1);
  expect(similarity("ab", "cd")).toBe(0);
  expect(similarity("Review the rollout plan with Ana", "Review the rollout plan with Ben")).toBeGreaterThan(0.8);
});

test("the best passage is a run of whole words inside a longer text", () => {
  const text = "First, some background. The import runs every night and now takes about 40 minutes. Then it mails a report.";
  const p = bestPassage("The import runs every night and takes about two hours.", text, 0.6)!;
  expect(text.slice(p.start, p.end)).toStartWith("The import runs every night and now takes");
  expect(text.slice(p.start, p.end)).not.toContain("background");
  expect(bestPassage("The import runs every night and takes about two hours.", "Nothing like that is written here at all.", 0.6)).toBeNull();
});

test("flatten keeps where each character came from", () => {
  const f = flatten("  a \n b");
  expect(f.text).toBe("a b");
  expect(f.at).toEqual([2, 3, 6]);
});
