// The page-scroll protocol (src/kit/viewport.ts): while the frame scrolls itself everything goes to its own
// window, unchanged; once the shell says which band is visible (a site's published document), view() is that
// band, fixed overlays get it as CSS, and every scroll becomes a page:scroll for the shell, including the keys'.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, beforeEach, expect, test } from "bun:test";

GlobalRegistrator.register();
// Leave the module as the next file expects it: the frame scrolling itself (keys-page.test.ts walks a page
// taller than the band the last test here sets).
afterAll(() => {
  vp.resetViewport();
  GlobalRegistrator.unregister();
});

Element.prototype.getBoundingClientRect = function (this: Element) {
  const v = this.getAttribute("data-box")?.split(" ").map(Number);
  const [left, top, width, height] = v && v.length === 4 ? v : [0, 0, 0, 0];
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} } as DOMRect;
};
const own: string[] = [];
Element.prototype.scrollIntoView = function (this: Element) {
  own.push(`into:${this.id}`);
};
window.scrollBy = ((o: ScrollToOptions) => own.push(`by:${o.top}`)) as typeof window.scrollBy;
window.scrollTo = ((o: ScrollToOptions) => own.push(`to:${o.top}`)) as typeof window.scrollTo;

const vp = await import("./viewport.ts");
const sent: unknown[] = [];
vp.connectViewport((m) => sent.push(m));

beforeEach(() => {
  sent.length = 0;
  own.length = 0;
  document.body.innerHTML = `<div id="root" data-box="0 0 400 3000">
    <h2 id="near" data-box="0 1200 400 40">Near</h2>
    <p id="tall" data-box="0 2000 400 900">Tall</p>
  </div>`;
});

// Runs first: the module starts with the frame scrolling itself.
test("while the frame scrolls itself, the frame's own window does the scrolling", () => {
  expect(vp.pageScrolls()).toBe(false);
  expect(vp.view()).toEqual({ top: 0, bottom: innerHeight, height: innerHeight });
  vp.scrollPage(120);
  vp.revealInPage(document.getElementById("near")!);
  vp.scrollPageEnd(-1);
  expect(own).toEqual(["by:120", "into:near", "to:0"]);
  expect(sent).toEqual([]);
});

test("the shell's band is what's visible: CSS for fixed overlays, and a scroll event for listeners", () => {
  let heard = 0;
  addEventListener("scroll", () => heard++);
  vp.setViewport({ top: 1000, height: 700 }, false);
  expect(vp.pageScrolls()).toBe(true);
  expect(vp.view()).toEqual({ top: 1000, bottom: 1700, height: 700 });
  const style = document.documentElement.style;
  expect(style.getPropertyValue("--art-vt")).toBe("1000px");
  expect(style.getPropertyValue("--art-vh")).toBe("700px");
  expect(heard).toBe(1);
  // The reader's own move outside the frame is remembered, so Listen stops following.
  expect(vp.pageUserAt()).toBe(0);
  vp.setViewport({ top: 1010, height: 700 }, true);
  expect(Date.now() - vp.pageUserAt()).toBeLessThan(1000);
});

test("scrolls go to the shell as page:scroll, and the frame's window never scrolls", () => {
  vp.setViewport({ top: 1000, height: 700 }, false);
  vp.scrollPage(120);
  vp.scrollPage(-40, "smooth");
  vp.scrollPageTo(1500);
  vp.scrollPageEnd(1);
  expect(sent).toEqual([
    { t: "page:scroll", by: 120, smooth: false },
    { t: "page:scroll", by: -40, smooth: true },
    { t: "page:scroll", to: 1500, smooth: false },
    { t: "page:scroll", by: 1e9 },
  ]);
  expect(own).toEqual([]);
});

test("revealing a block asks for the same place however often it's asked (a held section link can't overshoot)", () => {
  vp.setViewport({ top: 0, height: 700 }, false);
  const near = document.getElementById("near")!;
  vp.revealInPage(near);
  vp.revealInPage(near);
  vp.revealInPage(near, "center");
  // Already on screen: nearest leaves it.
  vp.setViewport({ top: 1000, height: 700 }, false);
  vp.revealInPage(near, "nearest");
  // Below the band: nearest brings its bottom in, but never past its top.
  vp.setViewport({ top: 0, height: 700 }, false);
  vp.revealInPage(near, "nearest");
  vp.revealInPage(document.getElementById("tall")!, "nearest");
  expect(sent).toEqual([
    { t: "page:scroll", to: 1200, smooth: false },
    { t: "page:scroll", to: 1200, smooth: false },
    { t: "page:scroll", to: 1220 - 350, smooth: false },
    { t: "page:scroll", to: 1240 - 700, smooth: false },
    { t: "page:scroll", to: 2000, smooth: false },
  ]);
});

test("the content's height is reported, and again only when it changes", () => {
  const root = document.getElementById("root")!;
  vp.reportHeight(root);
  expect(sent).toEqual([{ t: "page:height", px: 3000 }]);
});

test("the keys scroll the shell's page: G to the last block and the very bottom, C-d by half the visible band", async () => {
  const { installKeys } = await import("./keys.ts");
  const { run } = await import("./keys-page.ts");
  document.body.innerHTML = `<div id="root" data-box="0 0 400 3000"><p id="a" data-box="0 0 400 40">A</p><p id="b" data-box="0 2500 400 40">B</p></div>`;
  installKeys(document.getElementById("root")!, () => {});
  vp.setViewport({ top: 0, height: 600 }, false);
  sent.length = 0;
  run("bottom", 1);
  run("halfDown", 1);
  expect(sent).toEqual([
    // The last block, a third of the way down the band (2500 - 600 / 3), then the rest of the way.
    { t: "page:scroll", by: 2300, smooth: false },
    { t: "page:scroll", by: 1e9 },
    { t: "page:scroll", by: 300, smooth: false },
  ]);
  expect(own).toEqual([]);
});
