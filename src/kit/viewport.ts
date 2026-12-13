// What part of the page the reader can see, and how to move it.
//
// Usually the frame is the screen: it scrolls itself, and the visible band is its own window. On a site's
// published page the frame is instead as tall as what it shows and the page around it scrolls (so a phone's
// browser bars shrink, a tap on the status bar goes to the top, and going back lands where you were). There
// the frame's window covers the whole article and says nothing about what's on screen: the shell tells the
// frame which band of it is visible ({t: "viewport"}), and the frame asks the shell to scroll
// ({t: "page:scroll"}). Code that keeps something in view, scrolls by keys or places something on screen goes
// through here, so it works the same both ways.
import type { FrameMessage } from "../shared/protocol.ts";

export type Band = { top: number; height: number };

/** The visible band in the frame's own coordinates when the page around it scrolls; null while the frame scrolls itself. */
let band: Band | null = null;
let send: ((msg: FrameMessage) => void) | null = null;
/** When the shell last saw the reader move the page themselves (a wheel, swipe, key or scrollbar outside the frame). */
let userAt = 0;

/** The shell's page scrolls and the frame is as tall as its content. */
export const pageScrolls = () => band !== null;

/** The part of the frame on screen, in client coordinates (what getBoundingClientRect returns). */
export function view(): { top: number; bottom: number; height: number } {
  if (!band) return { top: 0, bottom: innerHeight, height: innerHeight };
  return { top: band.top, bottom: band.top + band.height, height: band.height };
}

/** When the reader last scrolled the page by hand outside the frame (0 when the frame scrolls itself). */
export const pageUserAt = () => userAt;

export function connectViewport(post: (msg: FrameMessage) => void) {
  send = post;
}

/**
 * The shell says which band of the frame is on screen. Fixed overlays read it from CSS (--art-vt, --art-vh,
 * --art-vb: the band's top, its height, and how far its bottom is from the frame's bottom), and anything that
 * listens for scrolling hears a scroll, as it would when the frame scrolls itself.
 */
export function setViewport(next: Band, user: boolean) {
  band = { top: Math.max(0, next.top), height: Math.max(1, next.height) };
  if (user) userAt = Date.now();
  const s = document.documentElement.style;
  s.setProperty("--art-vt", `${band.top}px`);
  s.setProperty("--art-vh", `${band.height}px`);
  s.setProperty("--art-vb", `${Math.max(0, innerHeight - band.top - band.height)}px`);
  dispatchEvent(new Event("scroll"));
}

/**
 * Back to the frame scrolling itself, as at load. A page never switches back, so only tests call this: Bun
 * can share this module between test files, and a band one file leaves set changes another's geometry.
 */
export function resetViewport() {
  band = null;
  userAt = 0;
  const s = document.documentElement.style;
  for (const p of ["--art-vt", "--art-vh", "--art-vb"]) s.removeProperty(p);
}

/** Scroll the page by `by` px (down is positive). */
export function scrollPage(by: number, behavior: ScrollBehavior = "instant") {
  if (!band) return scrollBy({ top: by, behavior });
  send?.({ t: "page:scroll", by, smooth: behavior === "smooth" });
}

/** Scroll so that client y `y` sits at the top of what's visible. Asking twice lands in the same place. */
export function scrollPageTo(y: number, behavior: ScrollBehavior = "instant") {
  if (!band) return scrollTo({ top: scrollY + y, behavior });
  send?.({ t: "page:scroll", to: y, smooth: behavior === "smooth" });
}

/** The very top or bottom of the page. */
export function scrollPageEnd(dir: 1 | -1) {
  if (!band) return scrollTo({ top: dir < 0 ? 0 : document.documentElement.scrollHeight, behavior: "instant" });
  send?.({ t: "page:scroll", by: dir * 1e9 });
}

/** Element.scrollIntoView for the page: the block at the top, in the middle, or just brought into view. */
export function revealInPage(el: Element, block: "start" | "center" | "nearest" = "start", behavior: ScrollBehavior = "instant") {
  if (!band) return el.scrollIntoView({ block, behavior });
  const r = el.getBoundingClientRect();
  const v = view();
  if (block === "start") return scrollPageTo(r.top - (parseFloat(getComputedStyle(el).scrollMarginTop) || 0), behavior);
  if (block === "center") return scrollPageTo(r.top + r.height / 2 - v.height / 2, behavior);
  if (r.top < v.top) scrollPageTo(r.top, behavior);
  else if (r.bottom > v.bottom) scrollPageTo(Math.min(r.top, r.bottom - v.height), behavior);
}

/** The frame's content height, which the shell sizes the frame to. Reported again whenever it changes. */
export function reportHeight(root: HTMLElement) {
  let last = -1;
  const measure = () => {
    const h = Math.ceil(root.getBoundingClientRect().height);
    if (h === last) return;
    last = h;
    send?.({ t: "page:height", px: h });
  };
  new ResizeObserver(measure).observe(root);
  measure();
}
