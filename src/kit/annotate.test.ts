import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, beforeEach, expect, test } from "bun:test";

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { anchorFor, anchorFromRange, installAnnotations, locate, setThreads } = await import("./annotate.ts");

let root: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = `<div id="root"><div class="art-page">
    <h2 data-b="costs">Costs</h2>
    <p data-b="costs-1">We pay $10 a month, and $10 more for support.</p>
    <table data-b="costs-2"><tbody><tr data-row="Forgejo"><td>Forgejo</td><td>$0</td></tr></tbody></table>
  </div></div>`;
  root = document.getElementById("root")!;
  installAnnotations(root, () => {});
});

function select(el: Element, text: string, nth = 0) {
  const node = el.firstChild as Text;
  let at = -1;
  for (let i = 0; i <= nth; i++) at = node.data.indexOf(text, at + 1);
  const r = document.createRange();
  r.setStart(node, at);
  r.setEnd(node, at + text.length);
  return r;
}

test("anchor from a selection carries block, quote and context", () => {
  const p = root.querySelector('[data-b="costs-1"]')!;
  const a = anchorFromRange(select(p, "$10", 1));
  expect(a).toMatchObject({ block: "costs-1", quote: { exact: "$10", prefix: "We pay $10 a month, and ", suffix: " more for support." } });
});

test("locate prefers the occurrence whose context matches", () => {
  const p = root.querySelector('[data-b="costs-1"]')!;
  const a = anchorFromRange(select(p, "$10", 1));
  const found = locate(a);
  expect(found.status).toBe("anchored");
  const before = document.createRange();
  before.setStart(p.firstChild!, 0);
  before.setEnd(found.range!.startContainer, found.range!.startOffset);
  expect(before.toString()).toBe("We pay $10 a month, and ");
});

test("changed text is outdated, a removed block is orphaned, rows anchor by key", () => {
  const p = root.querySelector('[data-b="costs-1"]')!;
  const a = anchorFromRange(select(p, "a month"));
  p.textContent = "We pay $12 per year.";
  expect(locate(a).status).toBe("outdated");
  p.remove();
  expect(locate(a).status).toBe("orphaned");
  const row = locate({ block: "costs-2", row: "Forgejo" });
  expect(row.status).toBe("anchored");
  expect(row.el?.getAttribute("data-row")).toBe("Forgejo");
});

test("whitespace differences still match", () => {
  const p = root.querySelector('[data-b="costs-1"]')!;
  p.textContent = "We pay $10   a\nmonth, and more.";
  expect(locate({ block: "costs-1", quote: { exact: "$10 a month", prefix: "", suffix: "" } }).status).toBe("anchored");
});

// ---- comment targets: items a component marked with an id of its own ----------------

function tracker(tasks: [id: string, title: string][]) {
  root.querySelector(".art-page")!.insertAdjacentHTML(
    "beforeend",
    `<ul data-b="tasks">${tasks.map(([id, title]) => `<li data-comment-target="task/${id}" data-comment-label="${title}"><span>${title}</span> <em>todo</em></li>`).join("")}</ul>`,
  );
}
const item = (id: string) => root.querySelector(`[data-comment-target="task/${id}"]`);

test("a selection inside a comment target anchors to the target, not its block", () => {
  tracker([["p1-ci", "Set up CI"], ["p2-docs", "Write docs"]]);
  const a = anchorFromRange(select(item("p1-ci")!.querySelector("span")!, "CI"));
  expect(a).toEqual({ target: "task/p1-ci", label: "Set up CI", quote: { exact: "CI", prefix: "Set up ", suffix: " todo" } });
  expect(a.block).toBeUndefined();
  expect(locate(a)).toMatchObject({ status: "anchored", el: item("p1-ci") });
  // A selection that runs out of the item is a comment on the block's text, as before.
  const r = document.createRange();
  r.setStart(item("p1-ci")!.querySelector("span")!.firstChild!, 0);
  r.setEnd(item("p2-docs")!.querySelector("span")!.firstChild!, 5);
  expect(anchorFromRange(r)).toMatchObject({ block: "tasks" });
  expect(anchorFromRange(r).target).toBeUndefined();
});

test("a thread on a target follows it through reordering and rewording, and is orphaned only when the id leaves", () => {
  tracker([["p1-ci", "Set up CI"], ["p2-docs", "Write docs"]]);
  const whole = { target: "task/p1-ci", label: "Set up CI" };
  const quoted = anchorFromRange(select(item("p1-ci")!.querySelector("span")!, "CI"));
  expect(locate(whole)).toMatchObject({ status: "anchored", el: item("p1-ci"), range: null });

  // Reordered, and moved out of the block it was in.
  const li = item("p1-ci")!;
  root.querySelector(".art-page")!.append(li);
  expect(locate(whole)).toMatchObject({ status: "anchored", el: li });
  expect(locate(quoted).status).toBe("anchored");

  // Reworded: the item's thread is untouched; a quote of the old words is outdated but still on the item.
  li.querySelector("span")!.textContent = "Continuous integration";
  li.setAttribute("data-comment-label", "Continuous integration");
  expect(locate(whole)).toMatchObject({ status: "anchored", el: li });
  expect(locate(quoted)).toMatchObject({ status: "outdated", el: li, range: null });
  // The old words turning up in another item don't move the thread there.
  item("p2-docs")!.querySelector("span")!.textContent = "Write CI docs";
  expect(locate(quoted)).toMatchObject({ status: "outdated", el: li });

  li.remove();
  expect(locate(whole)).toEqual({ status: "orphaned", range: null, el: null });
  expect(locate(quoted).status).toBe("orphaned");
  // The id coming back (a filter cleared) brings the thread back.
  tracker([["p1-ci", "CI again"]]);
  expect(locate(whole).status).toBe("anchored");
});

test("the frame reports each target's current label, counts its threads and starts or opens them", async () => {
  const { setThreads, commentOnTarget, targetAnchor } = await import("./annotate.ts");
  const store = await import("./store.ts");
  const sent: any[] = [];
  installAnnotations(root, (m) => sent.push(m));
  tracker([["p1-ci", "Set up CI"], ["p2-docs", "Write docs"]]);
  expect(targetAnchor(item("p2-docs")!)).toEqual({ target: "task/p2-docs", label: "Write docs" });
  // Without a label, an item is named by its words, not by its own controls.
  root.querySelector(".art-page")!.insertAdjacentHTML("beforeend", `<div data-comment-target="risk/1"><p data-b="risks-9">Latency  risk</p><button>Comment</button><select><option>todo</option></select></div>`);
  expect(targetAnchor(root.querySelector('[data-comment-target="risk/1"]')!)).toEqual({ target: "risk/1", label: "Latency risk" });

  commentOnTarget("task/p2-docs");
  expect(sent).toEqual([]); // not allowed to comment yet
  setThreads([], true);
  commentOnTarget("task/p2-docs");
  expect(sent.at(-1)).toEqual({ t: "comment:new", anchor: { target: "task/p2-docs", label: "Write docs" } });

  item("p1-ci")!.setAttribute("data-comment-label", "Continuous integration");
  setThreads(
    [
      { id: "t1", anchor: { target: "task/p1-ci", label: "Set up CI" } },
      { id: "t2", anchor: { target: "task/p1-ci" } },
      { id: "t3", anchor: { target: "task/gone", label: "Removed task" } },
      { id: "t4", anchor: { block: "costs-1" } },
    ],
    true,
  );
  expect(store.getComments()).toEqual({ counts: { "task/p1-ci": 2, "task/gone": 1 }, canComment: true });
  expect(sent.at(-1)).toEqual({
    t: "anchors",
    placed: [
      { id: "t4", status: "anchored" },
      { id: "t1", status: "anchored", label: "Continuous integration" },
      { id: "t2", status: "anchored", label: "Continuous integration" },
      { id: "t3", status: "orphaned" },
    ],
  });
  expect(item("p1-ci")!.classList.contains("art-commented")).toBe(true);
  commentOnTarget("task/p1-ci");
  expect(sent.at(-1)).toEqual({ t: "comment:open", thread: "t1" });
  setThreads([], false);
});

test("an item that rewrites its own class gets its comment mark back", async () => {
  const { setThreads } = await import("./annotate.ts");
  tracker([["p1-ci", "Set up CI"]]);
  setThreads([{ id: "t1", anchor: { target: "task/p1-ci" } }], true);
  const li = item("p1-ci")!;
  expect(li.className).toBe("art-commented");
  // Let the mutations from building the list go by, so only the class change is left to notice.
  await new Promise((r) => setTimeout(r, 300));
  li.className = "done"; // what React does when the component's className changes
  await new Promise((r) => setTimeout(r, 120));
  expect(li.className).toBe("done art-commented");
  setThreads([], false);
});

// ---- list items and table rows take comments of their own, with nothing marked ---------

function hover(el: Element) {
  el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
  return document.querySelector<HTMLButtonElement>(".art-block-comment");
}

test("hovering a list item or table row in an unmarked component offers a comment on that item", async () => {
  const { setThreads, anchorFor } = await import("./annotate.ts");
  const sent: any[] = [];
  installAnnotations(root, (m) => sent.push(m));
  setThreads([], true);
  root.querySelector(".art-page")!.insertAdjacentHTML(
    "beforeend",
    `<div data-b="tracker"><ul>
      <li id="a"><input type="checkbox"><div><div class="title">Set up CI</div><div>Runs pgTAP</div><span>Ada</span><button>To do</button></div></li>
      <li id="b"><div><div class="title">Write <code>docs</code> first</div><button>Done</button></div></li>
      <li id="c"><button>Only a control</button></li>
    </ul></div>`,
  );
  const li = (id: string) => root.querySelector(`#${id}`)!;

  hover(li("a").querySelector("span")!)!.click();
  expect(sent.at(-1)).toMatchObject({ t: "comment:new", anchor: { block: "tracker", quote: { exact: "Set up CI" } } });
  // A title with markup in it is quoted whole.
  expect(anchorFor(li("b"))).toMatchObject({ block: "tracker", quote: { exact: "Write docs first" } });
  // The table's row, by its first cell, with the row key it already had.
  hover(root.querySelector("tr[data-row] td:last-child")!)!.click();
  expect(sent.at(-1)).toMatchObject({ anchor: { block: "costs-2", row: "Forgejo", quote: { exact: "Forgejo" } } });
  // An item with no words of its own, and anything outside an item, falls back to the block.
  hover(li("c"))!.click();
  expect(sent.at(-1).anchor).toMatchObject({ block: "tracker" });
  expect(sent.at(-1).anchor.quote).toBeUndefined();
  hover(root.querySelector('[data-b="costs-1"]')!)!.click();
  expect(sent.at(-1).anchor).toMatchObject({ block: "costs-1", label: "We pay $10 a month, and $10 more for support." });

  // The thread stays with the item when it is ticked, its status changes and the list is reordered.
  const a = anchorFor(li("a"));
  li("a").querySelector("button")!.textContent = "Done";
  li("a").querySelector("input")!.setAttribute("checked", "");
  li("a").parentElement!.prepend(li("b"));
  expect(locate(a).status).toBe("anchored");
  expect(li("a").contains(locate(a).range!.startContainer)).toBe(true);
  // Reworded, it is outdated but still on its block; a marked item (data-comment-target) would have kept it.
  li("a").querySelector(".title")!.textContent = "Continuous integration";
  expect(locate(a)).toMatchObject({ status: "outdated", el: root.querySelector('[data-b="tracker"]') });
  // An item inside a marked target is the target's.
  li("b").setAttribute("data-comment-target", "task/b");
  hover(li("b").querySelector(".title")!)!.click();
  expect(sent.at(-1).anchor).toMatchObject({ target: "task/b" });
  setThreads([], false);
});

// ---- reworded text: found when it is clear, and left detached when it isn't ----

const page = (html: string) => (root.querySelector(".art-page")!.innerHTML = html);
const block = (id: string) => root.querySelector(`[data-b="${id}"]`)!;
const quoting = (id: string, text: string) => anchorFromRange(select(block(id), text));
const IMPORT = "The import runs every night and takes about two hours.";

test("a sentence reworded in place is found again, with the thread still marked as changed", () => {
  page(`<p data-b="ops-1">Some background on the job. ${IMPORT} Then it mails a report to the team.</p>`);
  const a = quoting("ops-1", IMPORT);
  block("ops-1").textContent = "Some background on the job. The import runs nightly and now takes about 40 minutes. Then it mails a report to the team.";
  const at = locate(a);
  expect(at.status).toBe("outdated");
  expect(at.range!.toString()).toBe("The import runs nightly and now takes about 40 minutes.");
  // A thread from before kind and rival were recorded has nothing to rule a look-alike out with: as it was.
  const { kind: _k, rival: _r, ...old } = a;
  expect(locate(old)).toEqual({ status: "outdated", range: null, el: block("ops-1") });
  // Nothing alike left between them: on its block, as before.
  block("ops-1").textContent = "Some background on the job. Nobody knows who owns this one. Then it mails a report to the team.";
  expect(locate(a)).toEqual({ status: "outdated", range: null, el: block("ops-1") });
});

test("a paragraph reworded and moved under a renamed heading is found; an old thread on it is not guessed at", () => {
  page(`<h2 data-b="ops">Ops</h2><p data-b="ops-1">${IMPORT}</p><p data-b="ops-2">We send the invoice on the first day of the month.</p>`);
  const a = quoting("ops-1", IMPORT);
  page(`<h2 data-b="jobs">Jobs</h2><p data-b="jobs-1">We send the invoice on the first day of the month.</p><p data-b="jobs-2">The import runs every night and now takes about 40 minutes.</p>`);
  expect(locate(a)).toMatchObject({ status: "outdated", el: block("jobs-2") });
  expect(locate(a).range!.toString()).toContain("The import runs every night");
  expect(locate({ block: "ops-1", quote: a.quote }).status).toBe("orphaned");
});

test("a deleted line doesn't hand its comment to another from the same template", () => {
  const list = (names: string[]) => page(`<ul data-b="plan-1">${names.map((n) => `<li>Review the rollout plan with ${n}</li>`).join("")}</ul>`);
  list(["Ana", "Ben", "Cleo"]);
  const a = anchorFromRange(select(root.querySelectorAll("li")[1], "Review the rollout plan with Ben"));
  expect(a.rival).toBeGreaterThan(0.8);
  for (const left of [["Ana", "Cleo"], ["Ana"], ["Cleo"]]) {
    list(left);
    expect(locate(a)).toMatchObject({ status: "outdated", range: null });
    const { kind: _k, rival: _r, ...old } = a;
    expect(locate(old)).toMatchObject({ status: "outdated", range: null });
  }
});

test("the same words around a look-alike don't make it the one, however short the quote", () => {
  const step = (what: string) => `The next step is to migrate the ${what} database before launch.`;
  page(`<p data-b="x-1">${step("billing")}</p><p data-b="x-2">${step("search")}</p>`);
  for (const quote of ["migrate the billing database", "the billing database"]) {
    page(`<p data-b="x-1">${step("billing")}</p><p data-b="x-2">${step("search")}</p>`);
    const a = quoting("x-1", quote);
    page(`<p data-b="x-1">${step("search")}</p>`);
    expect(locate(a)).toEqual({ status: "outdated", range: null, el: block("x-1") });
  }
});

test("two passages equally like the quote leave it detached", () => {
  page(`<p data-b="x-1">${IMPORT}</p>`);
  const a = quoting("x-1", IMPORT);
  page(`<p data-b="y-1">The import runs every night and takes about 30 minutes.</p><p data-b="y-2">The import runs every night and takes about 50 minutes.</p>`);
  expect(locate(a)).toEqual({ status: "orphaned", range: null, el: null });
});

test("a paragraph's words in a heading, a cell or code are not the paragraph", () => {
  page(`<p data-b="x-1">${IMPORT}</p>`);
  const a = quoting("x-1", IMPORT);
  const near = "The import runs every night and takes about three hours.";
  for (const html of [`<h2 data-b="y">${near}</h2>`, `<table data-b="y"><tbody><tr><td>${near}</td></tr></tbody></table>`, `<pre data-b="y"><code>${near}</code></pre>`]) {
    page(html);
    expect(locate(a).status).toBe("orphaned");
  }
  page(`<p data-b="y">${near}</p>`);
  expect(locate(a).status).toBe("outdated");
});

test("a short quote is only ever found as written", () => {
  page(`<p data-b="x-1">Costs rise. It is fast enough today. Costs fall.</p>`);
  const a = quoting("x-1", "fast");
  page(`<p data-b="x-1">Costs rise. It is faster enough today, vast even. Costs fall.</p><p data-b="x-2">fas</p>`);
  // "faster" still has "fast" in it as written, which is today's behaviour.
  expect(locate(a).status).toBe("anchored");
  block("x-1").textContent = "Costs rise. It is quick enough today. Costs fall.";
  expect(locate(a)).toEqual({ status: "outdated", range: null, el: block("x-1") });
});

test("a comment on a whole block follows its words when ids shift, and an edit in place stays put", () => {
  page(`<h2 data-b="ops">Ops</h2><p data-b="ops-1">${IMPORT}</p><p data-b="ops-2">We send the invoice on the first day of the month.</p><div data-b="ops-3">Poll: 2 votes for Tuesday so far</div>`);
  const a = anchorFor(block("ops-1"));
  const poll = anchorFor(block("ops-3"));
  expect(locate(a)).toMatchObject({ status: "anchored", el: block("ops-1") });
  // A paragraph put in above takes its number.
  page(`<h2 data-b="ops">Ops</h2><p data-b="ops-1">A new opening line that says something else.</p><p data-b="ops-2">${IMPORT}</p>`);
  expect(locate(a)).toMatchObject({ status: "anchored", el: block("ops-2") });
  // Old threads too: the words are there exactly, once.
  expect(locate({ block: a.block, label: a.label })).toMatchObject({ status: "anchored", el: block("ops-2") });
  // Reworded under a renamed heading.
  page(`<h2 data-b="jobs">Jobs</h2><p data-b="jobs-1">We send the invoice on the first day of the month.</p><p data-b="jobs-2">The import runs every night and now takes about 40 minutes.</p>`);
  expect(locate(a)).toMatchObject({ status: "outdated", range: null, el: block("jobs-2") });
  // Edited where it was, or a component whose words change as people use it: as before.
  page(`<p data-b="ops-1">The import runs every night and now takes about 40 minutes.</p><div data-b="ops-3">Poll: closed</div>`);
  expect(locate(a)).toMatchObject({ status: "anchored", el: block("ops-1") });
  expect(locate(poll)).toMatchObject({ status: "anchored", el: block("ops-3") });
  page(`<p data-b="z-1">Something unrelated to any of it, at length.</p>`);
  expect(locate(a).status).toBe("orphaned");
});

test("comments that lost their words are searched for once, not on every change to the page", async () => {
  const words = "alpha bravo carbon delta engine forest garden harbor island jacket kernel ladder meadow number orchard".split(" ");
  const line = (n: number) => Array.from({ length: 60 }, (_, i) => words[(n * 7 + i * (n % 5 + 1) + (n >> 3)) % words.length]).join(" ");
  page(Array.from({ length: 300 }, (_, i) => `<p data-b="s-${i}">${line(i)} ${i}.</p>`).join(""));
  // Made of the page's own words, so no quick look rules a paragraph out.
  const threads = Array.from({ length: 5 }, (_, i) => ({
    id: `t${i}`,
    anchor: { block: "gone", kind: "text" as const, rival: 0.9, quote: { exact: line(1000 + i).split(" ").reverse().join(" "), prefix: "", suffix: "" } },
  }));
  const time = () => {
    const t = performance.now();
    setThreads(threads, false);
    return performance.now() - t;
  };
  const first = time();
  block("s-7").textContent = "One paragraph changed.";
  const again = Math.min(time(), time(), time());
  expect(again).toBeLessThan(first / 3);
  setThreads([], false);
});
