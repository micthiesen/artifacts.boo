// Comment anchoring inside the frame. The shell owns threads and the drawer;
// this module only turns a selection (or a block) into an anchor, finds where
// each thread's anchor is on the current page, draws highlights and margin
// markers, and reports clicks. Highlights use the CSS Custom Highlight API,
// so the artifact's DOM is never modified around the selected text.
import type { Anchor, AnchorKind, AnchorStatus, FrameMessage } from "../shared/protocol.ts";
import { bestPassage, flatten, similarity, type Passage } from "./similar.ts";
import { setComments } from "./store.ts";

type ThreadRef = { id: string; anchor: Anchor | null; active?: boolean };
type Placed = { id: string; status: AnchorStatus; range: Range | null; el: Element | null; label?: string };

/** An item the artifact's own code marked as a comment target (Commentable, useCommentTarget). */
export const TARGET_ATTR = "data-comment-target";
export const TARGET_LABEL_ATTR = "data-comment-label";
const TARGET = `[${TARGET_ATTR}]`;
/** Items of a list or rows of a table, whoever drew them: each takes comments of its own, with nothing for the page's author to mark. */
const ITEM = "li, tbody tr, [role='listitem'], [role='row']";
const CONTROLS = "button, select, input, textarea, [role='button'], [role='combobox']";

const CONTEXT = 32;
const MAX_QUOTE = 1000;

let send: (m: FrameMessage) => void = () => {};
let root: HTMLElement;
let threads: ThreadRef[] = [];
let canComment = false;
let placed: Placed[] = [];
let lastReport = "";
let button: HTMLButtonElement | null = null;
let markerLayer: HTMLDivElement | null = null;
let blockButton: HTMLButtonElement | null = null;
let hoveredBlock: Element | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshDeadline = 0;
let changedBlocks: string[] = [];

const highlights = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
const HighlightCtor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;

export function installAnnotations(rootEl: HTMLElement, transport: (m: FrameMessage) => void) {
  root = rootEl;
  send = transport;
  document.addEventListener("selectionchange", () => scheduleSelectionButton());
  document.addEventListener("pointerup", () => scheduleSelectionButton(), true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("resize", () => scheduleRefresh(50));
  // Layout shifts (images, fonts, charts sizing) move anchors without DOM mutations.
  new ResizeObserver(() => scheduleRefresh(100)).observe(rootEl);
  // Re-anchor when the artifact re-renders (data loads, charts mount, shared state changes).
  new MutationObserver((records) => {
    if (records.some((r) => r.type !== "attributes" && !isOurs(r.target))) scheduleRefresh(250);
    // A component that rewrites its item's class (a done style) takes our mark off with it; put it back.
    else if (records.some((r) => r.type === "attributes" && placed.some((p) => p.el === r.target && !p.range && !p.el?.classList.contains("art-commented")))) scheduleRefresh(50);
  }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
}

export function setThreads(next: ThreadRef[], comment: boolean) {
  threads = next;
  canComment = comment;
  const counts: Record<string, number> = {};
  for (const t of next) if (t.anchor?.target) counts[t.anchor.target] = (counts[t.anchor.target] ?? 0) + 1;
  setComments({ counts, canComment });
  refresh();
}

export function focusThread(id: string) {
  const p = placed.find((x) => x.id === id);
  threads = threads.map((t) => ({ ...t, active: t.id === id }));
  paint();
  const target = p?.range ?? p?.el;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const top = rect.top + window.scrollY - window.innerHeight / 3;
  window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  const el = p?.el ?? (p?.range?.commonAncestorContainer instanceof Element ? p.range.commonAncestorContainer : p?.range?.commonAncestorContainer.parentElement);
  if (el) {
    el.classList.remove("art-flash");
    void (el as HTMLElement).offsetWidth;
    el.classList.add("art-flash");
  }
}

/** Whether this viewer may start a comment. */
export function commentAllowed(): boolean {
  return canComment;
}

/** Each placed thread with the element its anchor starts in, in page order (for the keys' ]t and [t). */
export function threadNodes(): { id: string; node: Element }[] {
  const out: { id: string; node: Element }[] = [];
  for (const p of placed) {
    const start = p.range?.startContainer;
    const node = start ? (start instanceof Element ? start : start.parentElement) : p.el;
    if (node?.isConnected) out.push({ id: p.id, node });
  }
  return out;
}

export function markChanged(blocks: string[]) {
  changedBlocks = blocks;
  applyChanged();
}

function applyChanged() {
  const want = new Set(changedBlocks);
  for (const el of document.querySelectorAll(".art-changed")) if (!want.has(el.getAttribute("data-b") ?? "")) el.classList.remove("art-changed");
  for (const id of changedBlocks) document.querySelector(`[data-b="${cssEscape(id)}"]`)?.classList.add("art-changed");
}

// ---- anchoring ----------------------------------------------------------------

/** Debounced, but never postponed more than a second, so busy pages still re-anchor. */
function scheduleRefresh(ms: number) {
  const now = Date.now();
  if (!refreshTimer) refreshDeadline = now + 1000;
  else clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, Math.max(0, Math.min(ms, refreshDeadline - now)));
}

function refresh() {
  refreshTimer = null;
  page = threads.some((t) => t.anchor?.quote) ? readPage() : null;
  placed = threads.map((t) => {
    const at = locate(t.anchor);
    // What the item is called now: the drawer shows this rather than the label saved with the thread.
    return { id: t.id, ...at, ...(t.anchor?.target && at.el ? { label: targetLabel(at.el) } : {}) };
  });
  page = null;
  // Searches for quotes whose thread has gone, or which are found as written again, aren't kept.
  const lost = new Set(threads.filter((t) => t.anchor?.quote && placed.find((p) => p.id === t.id)?.status !== "anchored").map((t) => flatten(t.anchor!.quote!.exact).text.trim()));
  searched = new Map([...searched].filter(([quote, seen]) => lost.has(quote) && seen.size < 5000));
  // Document order: by the start of the range or element.
  placed.sort((a, b) => compareNodes(startNode(a), startNode(b)));
  paint();
  // Re-rendered blocks lose their change marks; put them back.
  applyChanged();
  const out = placed.map((p) => ({ id: p.id, status: p.status, ...(p.label ? { label: p.label } : {}) }));
  const report = JSON.stringify(out);
  if (report !== lastReport) {
    lastReport = report;
    send({ t: "anchors", placed: out });
  }
}

function startNode(p: Placed): Node | null {
  return p.range?.startContainer ?? p.el ?? null;
}

function compareNodes(a: Node | null, b: Node | null): number {
  if (!a || !b) return a ? -1 : b ? 1 : 0;
  if (a === b) return 0;
  return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

/** Find an anchor on the current page. */
export function locate(anchor: Anchor | null): { status: AnchorStatus; range: Range | null; el: Element | null } {
  if (!anchor) return { status: "anchored", range: null, el: null };
  if (anchor.target) {
    // By id alone: the item may have moved to another block or been reworded, and the thread goes with it.
    const el = targetEl(anchor.target);
    if (!el) return { status: "orphaned", range: null, el: null };
    if (!anchor.quote) return { status: "anchored", range: null, el };
    const range = findQuote(el, anchor.quote);
    return range ? { status: "anchored", range, el } : { status: "outdated", range: findReworded(anchor, el), el };
  }
  let scope: Element | null = anchor.block ? root.querySelector(`[data-b="${cssEscape(anchor.block)}"]`) : null;
  if (scope && anchor.row) scope = scope.querySelector(`tr[data-row="${cssEscape(anchor.row)}"]`) ?? scope;
  if (anchor.quote) {
    const range = (scope && findQuote(scope, anchor.quote)) ?? findQuote(root, anchor.quote);
    if (range) return { status: "anchored", range, el: scope };
    const reworded = findReworded(anchor);
    if (reworded) return { status: "outdated", range: reworded, el: reworded.startContainer.parentElement?.closest("[data-b]") ?? scope };
    return { status: scope ? "outdated" : "orphaned", range: null, el: scope };
  }
  const moved = anchor.block && !anchor.row ? findBlock(anchor, scope) : null;
  if (moved) return { ...moved, range: null };
  if (anchor.block) return scope ? { status: "anchored", range: null, el: scope } : { status: "orphaned", range: null, el: null };
  if (anchor.row) {
    const row = root.querySelector(`tr[data-row="${cssEscape(anchor.row)}"]`);
    return row ? { status: "anchored", range: null, el: row } : { status: "orphaned", range: null, el: null };
  }
  return { status: "anchored", range: null, el: null };
}

export type TextIndex = { text: string; nodes: { node: Text; start: number }[] };

export function textIndex(scope: Node): TextIndex {
  const nodes: { node: Text; start: number }[] = [];
  let text = "";
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (isOurs(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push({ node: n as Text, start: text.length });
    text += (n as Text).data;
  }
  return { text, nodes };
}

export function rangeAt(index: TextIndex, start: number, end: number): Range | null {
  const range = document.createRange();
  const pos = (offset: number, preferEnd: boolean) => {
    for (let i = 0; i < index.nodes.length; i++) {
      const { node, start: s } = index.nodes[i];
      const e = s + node.data.length;
      if (offset < e || (preferEnd && offset === e) || i === index.nodes.length - 1) return { node, offset: Math.min(offset - s, node.data.length) };
    }
    return null;
  };
  const a = pos(start, false);
  const b = pos(end, true);
  if (!a || !b) return null;
  range.setStart(a.node, Math.max(0, a.offset));
  range.setEnd(b.node, Math.max(0, b.offset));
  return range;
}

/** Exact match first (scored by prefix/suffix when it occurs more than once), then a whitespace-insensitive match. */
function findQuote(scope: Element, quote: NonNullable<Anchor["quote"]>): Range | null {
  const index = textIndex(scope);
  const hits: number[] = [];
  for (let i = index.text.indexOf(quote.exact); i !== -1 && hits.length < 50; i = index.text.indexOf(quote.exact, i + 1)) hits.push(i);
  if (hits.length) {
    let best = hits[0];
    let bestScore = -1;
    for (const h of hits) {
      const before = index.text.slice(Math.max(0, h - quote.prefix.length), h);
      const after = index.text.slice(h + quote.exact.length, h + quote.exact.length + quote.suffix.length);
      const score = commonSuffix(before, quote.prefix) + commonPrefix(after, quote.suffix);
      if (score > bestScore) [best, bestScore] = [h, score];
    }
    return rangeAt(index, best, best + quote.exact.length);
  }
  // Whitespace differences (line wrapping in the source, collapsed spaces).
  const target = flatten(quote.exact).text.trim();
  if (!target) return null;
  const flat = flatten(index.text);
  const at = flat.text.indexOf(target);
  return at === -1 ? null : rangeAt(index, flat.at[at], flat.at[at + target.length - 1] + 1);
}

// ---- reworded text ----------------------------------------------------------------
// When the words a comment is about are no longer there as written, plain string similarity (similar.ts) looks for
// what became of them. A comment on the wrong words is worse than one that says its text changed, so a match
// needs more than a score: it must be clearly closer than anything else on the page is now, and was when the
// comment was made (`rival`; "Review the plan with Ana" and "... with Ben" are alike, not the same line reworded).
// Threads from before `rival` was recorded are only found as written. A match found this way is reported as
// outdated, so the drawer shows the original words and says they changed.

/** Below this, two texts aren't the same words edited. */
const ALIKE = 0.6;
/** How far a match must be ahead of any other passage, on the page now or when the comment was made. */
const AHEAD = 0.1;
/** What is kept of a search: enough to see a second passage close behind. */
const FLOOR = ALIKE - AHEAD - 0.1;
/** Quotes shorter than this are only ever found as written; with the text around them unchanged, a little shorter will do. */
const REWORDED_MIN = 24;
const SLOT_MIN = 12;
/** A run of text longer than this (a long code listing) isn't searched. */
const UNIT_MAX = 5000;

const INLINE = "a, abbr, b, bdi, br, cite, code, del, em, i, ins, kbd, mark, q, s, samp, small, span, strong, sub, sup, time, u, var";

/** A comment on a heading never moves to a paragraph, nor one on a cell to code. */
function kindOf(el: Element | null): AnchorKind {
  const near = el?.closest("h1, h2, h3, h4, h5, h6, td, th, pre");
  return !near ? "text" : near.matches("pre") ? "code" : near.matches("td, th") ? "cell" : "heading";
}

type Unit = { start: number; end: number; kind: AnchorKind };

/** The runs of text that read as one: a paragraph, an item, a cell. A passage never spans two. */
function units(index: TextIndex): Unit[] {
  const out: Unit[] = [];
  let last: Element | null = null;
  for (const { node, start } of index.nodes) {
    let el = node.parentElement;
    while (el && el !== root && el.matches(INLINE) && !el.matches("pre code")) el = el.parentElement;
    const end = start + node.data.length;
    if (el && el === last) out[out.length - 1].end = end;
    else out.push({ start, end, kind: kindOf(el) });
    last = el;
  }
  return out;
}

/** The page's text, read once for all the threads a refresh places. */
let page: { index: TextIndex; units: Unit[] } | null = null;
/** What each quote's best passage was in each run of text, so a page that changes a little is searched a little. */
let searched = new Map<string, Map<string, Passage | null>>();

function readPage(within?: Element): { index: TextIndex; units: Unit[] } {
  if (!within && page) return page;
  const index = textIndex(within ?? root);
  return { index, units: units(index) };
}

/** The passages most like `quote`, one per unit (and either side of `skip`, a stretch of the text to leave out). */
function passages(on: { index: TextIndex; units: Unit[] }, quote: string, kind: AnchorKind, floor: number, skip?: { start: number; end: number }): Passage[] {
  const out: Passage[] = [];
  const { index } = on;
  const seen = searched.get(quote) ?? new Map<string, Passage | null>();
  if (page) searched.set(quote, seen);
  for (const u of on.units) {
    if (u.kind !== kind) continue;
    const parts = skip && skip.start < u.end && skip.end > u.start ? [[u.start, skip.start], [skip.end, u.end]] : [[u.start, u.end]];
    for (const [from, to] of parts) {
      if (to - from < quote.length / 2 || to - from > UNIT_MAX) continue;
      const text = index.text.slice(from, to);
      let p = seen.get(text);
      if (p === undefined) {
        const flat = flatten(text);
        const best = bestPassage(quote, flat.text, FLOOR);
        p = best && { start: flat.at[best.start], end: flat.at[best.end - 1] + 1, score: best.score };
        seen.set(text, p);
      }
      if (p && p.score >= floor) out.push({ start: from + p.start, end: from + p.end, score: p.score });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

/** What now stands between the words that stood either side of the quote, when it is still like the quote. */
function findSlot(scopes: Element[], quote: NonNullable<Anchor["quote"]>, kind: AnchorKind, floor: number): Range | null {
  const was = flatten(quote.exact).text.trim();
  const before = flatten(quote.prefix).text.trim();
  const after = flatten(quote.suffix).text.trim();
  // An end of the block counts as a neighbour, but not both ends, and not a word or two.
  if (was.length < SLOT_MIN || !(before || after) || (before && before.length < SLOT_MIN) || (after && after.length < SLOT_MIN)) return null;
  const found: { range: Range; score: number }[] = [];
  for (const scope of scopes) {
    const index = textIndex(scope);
    const { text, at } = flatten(index.text);
    for (let i = before ? text.indexOf(before) : 0; i !== -1; i = before ? text.indexOf(before, i + 1) : -1) {
      let start = i + before.length;
      let end = after ? text.indexOf(after, start) : text.length;
      if (end === -1) break;
      while (text[start] === " ") start++;
      while (text[end - 1] === " ") end--;
      if (end - start < was.length / 2 || end - start > was.length * 2) continue;
      const score = similarity(was, text.slice(start, end));
      const range = score >= ALIKE ? rangeAt(index, at[start], at[end - 1] + 1) : null;
      if (range && kindOf(range.startContainer.parentElement) === kind) found.push({ range, score });
    }
  }
  found.sort((a, b) => b.score - a.score);
  return found.length && found[0].score >= floor && !(found[1] && found[1].score > found[0].score - AHEAD) ? found[0].range : null;
}

/** Where a quote's words went when they were reworded, or null when that isn't clear. */
function findReworded(anchor: Anchor, within?: Element): Range | null {
  const quote = anchor.quote!;
  if (anchor.rival === undefined || !anchor.kind) return null;
  const floor = Math.max(ALIKE, anchor.rival + AHEAD);
  const blocks = within ? [within] : [...root.querySelectorAll("[data-b]")];
  const slot = findSlot(blocks.length ? blocks : [root], quote, anchor.kind, floor);
  if (slot) return slot;
  const was = flatten(quote.exact).text.trim();
  if (was.length < REWORDED_MIN) return null;
  const on = readPage(within);
  const [best] = passages(on, was, anchor.kind, floor);
  if (!best) return null;
  const [next] = passages(on, was, anchor.kind, ALIKE - AHEAD, best);
  return next && next.score > best.score - AHEAD ? null : rangeAt(on.index, best.start, best.end);
}

/** How like `quote` the nearest other passage on the page is, as the comment is made. */
function rivalOf(quote: string, range: Range, kind: AnchorKind): number {
  const was = flatten(quote).text.trim();
  const before = document.createRange();
  before.setStart(root, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return passages(readPage(), was, kind, FLOOR, { start, end: start + quote.length })[0]?.score ?? 0;
}

/** Labels that name an element rather than quote it. */
const NAMED = new Set(["Chart", "Image", "Block"]);

/**
 * Where a comment on a whole block belongs now. Block ids count from the section's heading, so a paragraph put
 * in above, or a renamed heading, gives this block's id to another or to none; the label has its first words.
 */
function findBlock(anchor: Anchor, at: Element | null): { status: AnchorStatus; el: Element } | null {
  const label = anchor.label;
  if (!label || NAMED.has(label) || label.length < SLOT_MIN) return null;
  const now = at ? blockAnchor(at).label! : "";
  if (now === label) return null;
  const others = [...root.querySelectorAll("[data-b]")]
    .filter((el) => el !== at && (!anchor.kind || kindOfBlock(el) === anchor.kind))
    .map((el) => ({ el, label: blockAnchor(el).label! }));
  const exact = others.filter((o) => o.label === label);
  if (exact.length) return exact.length === 1 && !(anchor.rival === 1) ? { status: "anchored", el: exact[0].el } : null;
  // Edited where it was.
  if (at && similarity(label, now) >= ALIKE) return null;
  if (label.length < REWORDED_MIN || anchor.rival === undefined) return null;
  const [best, next] = others.map((o) => ({ el: o.el, score: similarity(label, o.label) })).sort((a, b) => b.score - a.score);
  if (!best || best.score < Math.max(ALIKE, anchor.rival + AHEAD) || (next && next.score > best.score - AHEAD)) return null;
  return { status: "outdated", el: best.el };
}

/** A block is what its own element is, or for a component or a list the plain "text" of a page. */
function kindOfBlock(el: Element): AnchorKind {
  return el.matches("table") ? "cell" : kindOf(el);
}

function commonPrefix(a: string, b: string) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

function commonSuffix(a: string, b: string) {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

// ---- painting -------------------------------------------------------------------

function paint() {
  const active = new Set(threads.filter((t) => t.active).map((t) => t.id));
  if (highlights && HighlightCtor) {
    const normal = placed.filter((p) => p.range && !active.has(p.id)).map((p) => p.range!);
    const hot = placed.filter((p) => p.range && active.has(p.id)).map((p) => p.range!);
    highlights.set("art-comment", new HighlightCtor(...normal));
    highlights.set("art-comment-active", new HighlightCtor(...hot));
  }
  for (const el of root.querySelectorAll(".art-commented")) el.classList.remove("art-commented");
  for (const p of placed) if (!p.range && p.el) p.el.classList.add("art-commented");
  drawMarkers(active);
}

/** A small count bubble in the right margin beside each anchored thread. */
function drawMarkers(active: Set<string>) {
  if (!markerLayer) {
    markerLayer = document.createElement("div");
    markerLayer.className = "art-markers";
    markerLayer.setAttribute("data-print", "hide");
    document.body.append(markerLayer);
  }
  const rows = new Map<number, { ids: string[]; top: number }>();
  const column = root.querySelector(".art-page") ?? root.firstElementChild ?? root;
  const right = column.getBoundingClientRect().right;
  // On narrow screens there's no margin: highlighted text is tapped directly,
  // and only element comments (which have no highlight) get a bubble.
  const roomy = right + 34 <= window.innerWidth;
  for (const p of placed) {
    const target = p.range ?? p.el;
    if (!target || (!roomy && p.range)) continue;
    const rect = target.getBoundingClientRect();
    if (!rect.height && !rect.width) continue;
    const top = Math.round(rect.top + window.scrollY);
    // Threads within a line of each other share one bubble.
    const key = [...rows.keys()].find((k) => Math.abs(k - top) < 20) ?? top;
    const row = rows.get(key) ?? { ids: [], top };
    row.ids.push(p.id);
    rows.set(key, row);
  }
  markerLayer.replaceChildren(
    ...[...rows.values()].map(({ ids, top }) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `art-marker${ids.some((id) => active.has(id)) ? " is-active" : ""}`;
      b.style.top = `${top}px`;
      b.style.left = `${Math.min(right + 8, window.innerWidth - 36)}px`;
      b.title = ids.length === 1 ? "Open comment" : `${ids.length} comments`;
      b.setAttribute("aria-label", b.title);
      b.textContent = String(ids.length);
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        send({ t: "comment:open", thread: ids[0] });
      });
      return b;
    }),
  );
}

function isOurs(node: Node): boolean {
  const el = node instanceof Element ? node : node.parentElement;
  return Boolean(el?.closest(".art-markers, .art-comment-button, .art-block-comment"));
}

// ---- creating comments --------------------------------------------------------

let selectionTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSelectionButton() {
  if (selectionTimer) clearTimeout(selectionTimer);
  selectionTimer = setTimeout(updateSelectionButton, 120);
}

function currentSelectionRange(): Range | null {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer) || isOurs(range.commonAncestorContainer)) return null;
  const text = range.toString();
  if (!text.trim() || text.length > MAX_QUOTE) return null;
  const el = range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  if (el?.closest("input, textarea, [contenteditable=''], [contenteditable='true']")) return null;
  return range;
}

function updateSelectionButton() {
  const range = canComment ? currentSelectionRange() : null;
  if (!range) {
    button?.remove();
    button = null;
    return;
  }
  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "art-comment-button";
    button.textContent = "Comment";
    button.setAttribute("data-print", "hide");
    // Keep the selection when the button takes the press.
    button.addEventListener("pointerdown", (e) => e.preventDefault());
    button.addEventListener("click", (e) => {
      e.stopPropagation();
      const r = currentSelectionRange();
      if (r) send({ t: "comment:new", anchor: anchorFromRange(r) });
      // The new thread's highlight replaces the selection.
      document.getSelection()?.removeAllRanges();
      button?.remove();
      button = null;
    });
    document.body.append(button);
  }
  const rect = range.getBoundingClientRect();
  const top = rect.top + window.scrollY - 40;
  button.style.top = `${top < window.scrollY + 4 ? rect.bottom + window.scrollY + 8 : top}px`;
  button.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - 42, window.innerWidth - 100))}px`;
}

export function anchorFromRange(range: Range): Anchor {
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const inTarget = start?.closest(TARGET);
  // A selection that runs out of the item isn't a comment on the item.
  const target = inTarget?.contains(range.endContainer) ? inTarget : null;
  const block = target ? null : start?.closest("[data-b]");
  const row = target ? null : start?.closest("tr[data-row]");
  const scope = target ?? block ?? root;
  const index = textIndex(scope);
  const before = document.createRange();
  before.setStart(scope, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const offset = before.toString().length;
  const exact = range.toString();
  const kind = kindOf(start);
  return {
    // Of use only to a quote long enough to look for reworded.
    ...(flatten(exact).text.trim().length >= SLOT_MIN ? { kind, rival: rivalOf(exact, range, kind) } : {}),
    ...(target ? targetAnchor(target) : {}),
    ...(block ? { block: block.getAttribute("data-b")! } : {}),
    ...(row ? { row: row.getAttribute("data-row")! } : {}),
    quote: {
      exact,
      prefix: index.text.slice(Math.max(0, offset - CONTEXT), offset),
      suffix: index.text.slice(offset + exact.length, offset + exact.length + CONTEXT),
    },
  };
}

/** On hover, a small "comment on this block" button beside the block (pointer devices only). */
function onPointerMove(e: PointerEvent) {
  if (!canComment || e.pointerType !== "mouse") return;
  const target = e.target as Element | null;
  if (target?.closest(".art-block-comment")) return;
  // The smallest thing first: a marked item, then a list item or table row, then the block they are in.
  const block = target?.closest?.(TARGET) ?? itemOf(target) ?? target?.closest?.("[data-b]") ?? null;
  if (block === hoveredBlock) return;
  // An item's button sits out in the gutter, past the rest of the block the item is in; keep it on the way there.
  if (hoveredBlock && !hoveredBlock.hasAttribute("data-b") && (!block || block.contains(hoveredBlock)) && inButtonCorridor(e, hoveredBlock)) return;
  // Leaving a block toward its button crosses the gutter, which is no block; keep the button.
  if (!block && hoveredBlock && inButtonCorridor(e, hoveredBlock)) return;
  hoveredBlock = block;
  if (!block) {
    blockButton?.remove();
    blockButton = null;
    return;
  }
  if (!blockButton) {
    blockButton = document.createElement("button");
    blockButton.type = "button";
    blockButton.className = "art-block-comment";
    blockButton.setAttribute("data-print", "hide");
    blockButton.title = "Comment on this";
    blockButton.setAttribute("aria-label", "Comment on this");
    // A drawn plus, not the "+" glyph, so it sits in the exact middle of the circle.
    blockButton.innerHTML = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    blockButton.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (hoveredBlock) send({ t: "comment:new", anchor: anchorFor(hoveredBlock) });
    });
    document.body.append(blockButton);
  }
  const rect = block.getBoundingClientRect();
  const column = (root.querySelector(".art-page") ?? root.firstElementChild ?? root).getBoundingClientRect();
  blockButton.style.top = `${rect.top + window.scrollY + 2}px`;
  blockButton.style.left = `${Math.max(4, column.left - 30)}px`;
}

/** The band from the block's button across the gutter to the block, at the block's height. */
function inButtonCorridor(e: PointerEvent, block: Element): boolean {
  if (!blockButton) return false;
  const rect = block.getBoundingClientRect();
  const button = blockButton.getBoundingClientRect();
  const slack = 8;
  return (
    e.clientX >= button.left - slack &&
    e.clientX <= rect.right &&
    e.clientY >= Math.min(rect.top, button.top) - slack &&
    e.clientY <= Math.max(rect.bottom, button.bottom) + slack
  );
}

/** A new comment on a whole block, with how like it the page's other blocks are. */
export function newBlockAnchor(block: Element): Anchor {
  const anchor = blockAnchor(block);
  if (NAMED.has(anchor.label!)) return anchor;
  const kind = kindOfBlock(block);
  const others = [...root.querySelectorAll("[data-b]")].filter((el) => el !== block && kindOfBlock(el) === kind);
  return { ...anchor, kind, rival: Math.max(0, ...others.map((el) => similarity(anchor.label!, blockAnchor(el).label!))) };
}

export function blockAnchor(block: Element): Anchor {
  const id = block.getAttribute("data-b")!;
  // Charts' text is axis ticks run together; name the element instead.
  if (block.querySelector(".recharts-wrapper, canvas")) return { block: id, label: "Chart" };
  const text = (block.textContent ?? "").replace(/\s+/g, " ").trim();
  if (!text && block.querySelector("img")) return { block: id, label: "Image" };
  return { block: id, label: text ? (text.length > 60 ? `${text.slice(0, 59)}…` : text) : "Block" };
}

/** The list item or table row `node` is in, when it has words to point at. */
function itemOf(node: Element | null): Element | null {
  const el = node?.closest?.(ITEM) ?? null;
  return el && root.contains(el) && !isOurs(el) && itemRange(el) ? el : null;
}

/**
 * What an item is called: its first run of words outside its controls (a task's title, a row's first cell).
 * The comment quotes only that, so ticking the item or changing its status doesn't cut the thread loose.
 */
function itemRange(el: Element): Range | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(CONTROLS) || isOurs(n) || !(n as Text).data.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const first = walker.nextNode();
  if (!first) return null;
  const range = document.createRange();
  const parent = first.parentElement;
  // The whole title when it has its own element (words with a link or code in them), else just this run.
  if (parent && parent !== el && el.contains(parent) && !parent.querySelector(`${CONTROLS}, ${ITEM}`) && (parent.textContent ?? "").length <= 300) range.selectNodeContents(parent);
  else range.selectNodeContents(first);
  const text = range.toString();
  return text.trim() && text.length <= MAX_QUOTE ? range : null;
}

/** The anchor for what the hover button is on: a marked item, a block, or a list item or table row. */
export function anchorFor(el: Element): Anchor {
  if (el.matches(TARGET)) return targetAnchor(el);
  if (el.hasAttribute("data-b")) return newBlockAnchor(el);
  const range = itemRange(el);
  if (range) return anchorFromRange(range);
  const block = el.closest("[data-b]");
  return block ? newBlockAnchor(block) : {};
}

function targetEl(id: string): Element | null {
  return (root ?? document).querySelector(`[${TARGET_ATTR}="${cssEscape(id)}"]`);
}

function targetLabel(el: Element): string {
  const text = (el.getAttribute(TARGET_LABEL_ATTR) ?? ownText(el)).replace(/\s+/g, " ").trim();
  return text ? (text.length > 60 ? `${text.slice(0, 59)}…` : text) : "Item";
}

/** An item's words without its controls: a row's "Comment" button or status select is not its name. */
function ownText(el: Element): string {
  let text = "";
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest("button, select, input, textarea, [role='button'], [role='combobox']") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) text += `${(n as Text).data} `;
  return text;
}

export function targetAnchor(el: Element): Anchor {
  return { target: el.getAttribute(TARGET_ATTR)!, label: targetLabel(el) };
}

/** The comment target `node` is in, if any (the keys comment on the whole item). */
export function targetOf(node: Element | null): Element | null {
  return node?.closest(TARGET) ?? null;
}

/** For an item's own button (useCommentTarget): open its thread, or start one when it has none. */
export function commentOnTarget(id: string) {
  const open = placed.find((p) => threads.find((t) => t.id === p.id)?.anchor?.target === id) ?? threads.find((t) => t.anchor?.target === id);
  if (open) return send({ t: "comment:open", thread: open.id });
  if (!canComment) return;
  const el = targetEl(id);
  send({ t: "comment:new", anchor: el ? targetAnchor(el) : { target: id } });
}

/** Clicking highlighted text opens its thread. */
function onClick(e: MouseEvent) {
  if (!placed.some((p) => p.range)) return;
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  const pos = doc.caretPositionFromPoint?.(e.clientX, e.clientY);
  if (pos) [node, offset] = [pos.offsetNode, pos.offset];
  else {
    const r = doc.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (r) [node, offset] = [r.startContainer, r.startOffset];
  }
  if (!node || document.getSelection()?.isCollapsed === false) return;
  for (const p of placed) {
    if (!p.range) continue;
    try {
      if (p.range.isPointInRange(node, offset) && !(p.range.endContainer === node && p.range.endOffset === offset)) {
        send({ t: "comment:open", thread: p.id });
        return;
      }
    } catch {
      // node in another document or detached
    }
  }
}

function cssEscape(s: string): string {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, "\\$&");
}
