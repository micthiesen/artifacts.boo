// Frame runtime. Runs inside the sandboxed artifact frame (opaque origin, no
// network). Every capability arrives from the shell over postMessage.
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FrameBoot, FrameMessage, JsonValue, ShellMessage } from "../shared/protocol.ts";
import * as store from "./store.ts";
import { checkHeld, shotProblem } from "./check.ts";
import { ErrorBoundary, ErrorPanel } from "./ui/error.tsx";
import { TooltipProvider } from "./ui/controls.tsx";
import { Page } from "./ui/layout.tsx";
import { LinkedFrom, LiveData } from "./ui/page-extras.tsx";
import { focusThread, installAnnotations, markChanged, setThreads } from "./annotate.ts";
import { preparePrint } from "./print.ts";
import { collectSpeech, markSpeaking, markWord, speakFollow, speakMode, speakState } from "./speak.ts";
import { setSoundsEnabled } from "../shared/sound.ts";
import { installKeys, runKey, setKeysOn } from "./keys.ts";
import { rememberColours } from "../shared/who.ts";
import { connectViewport, pageUserAt, reportHeight, revealInPage, setViewport } from "./viewport.ts";

const LS_PREFIX = "ls:";

export type BootOptions = {
  /** Window to talk to; defaults to window.parent. */
  parent?: Window;
  /** Skip storage shims (tests). */
  shims?: boolean;
};

let root: Root | null = null;

/** Tests: take the page down, so its subscriptions don't outlive the DOM they were rendered into. */
export function unmount() {
  root?.unmount();
  root = null;
}
let booted = false;

export function readBoot(doc: Document = document): FrameBoot {
  const el = doc.getElementById("art-boot");
  if (!el?.textContent) throw new Error('Missing <script type="application/json" id="art-boot">');
  return JSON.parse(el.textContent) as FrameBoot;
}

/** In-memory Storage. Writes to the local one are mirrored to the shell. */
class MemoryStorage implements Storage {
  #map = new Map<string, string>();
  #onChange?: (key: string, value: string | null) => void;
  constructor(onChange?: (key: string, value: string | null) => void) {
    this.#onChange = onChange;
  }
  /** Replace contents without notifying (used when the shell sends `init`). */
  seed(values: Record<string, string>) {
    this.#map = new Map(Object.entries(values));
  }
  get length() {
    return this.#map.size;
  }
  key(i: number) {
    return [...this.#map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.#map.has(String(k)) ? (this.#map.get(String(k)) as string) : null;
  }
  setItem(k: string, v: string) {
    this.#map.set(String(k), String(v));
    this.#onChange?.(String(k), String(v));
  }
  removeItem(k: string) {
    if (!this.#map.delete(String(k))) return;
    this.#onChange?.(String(k), null);
  }
  clear() {
    for (const k of [...this.#map.keys()]) this.removeItem(k);
  }
}

/**
 * localStorage is kept in the store's per-viewer map under "ls:<key>" (string
 * values), separate from useLocal keys, so it persists through the shell.
 */
export function installStorageShims(win: Window & typeof globalThis = window) {
  const local = new MemoryStorage((key, value) => store.setLocal(LS_PREFIX + key, value));
  const session = new MemoryStorage();
  for (const [name, value] of [
    ["localStorage", local],
    ["sessionStorage", session],
  ] as const) {
    try {
      Object.defineProperty(win, name, { configurable: true, get: () => value });
    } catch (err) {
      console.warn(`[artifact] could not shim ${name}`, err);
    }
  }
  return {
    local,
    session,
    /** Load this viewer's persisted localStorage values from the store. */
    seedFromStore() {
      const seed: Record<string, string> = {};
      for (const [k, v] of Object.entries(store.getLocalSnapshot())) if (k.startsWith(LS_PREFIX) && typeof v === "string") seed[k.slice(LS_PREFIX.length)] = v;
      local.seed(seed);
    },
  };
}

function errorMessage(err: unknown): { message: string; stack?: string } {
  if (err instanceof Error) return { message: err.message || String(err), stack: err.stack };
  return { message: typeof err === "string" ? err : JSON.stringify(err) ?? String(err) };
}

/** A DOM-only error toast, so it works even if React itself is broken. */
function showErrorToast(message: string) {
  let el = document.getElementById("art-error-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "art-error-toast";
    el.setAttribute("role", "alert");
    el.className =
      "fixed right-4 bottom-[calc(var(--art-vb,0px)+1rem)] left-4 z-[100] mx-auto max-w-xl rounded-lg border border-negative/35 bg-popover px-4 py-3 text-sm text-foreground shadow-pop sm:left-auto";
    document.body.appendChild(el);
    const close = document.createElement("button");
    close.textContent = "Dismiss";
    close.className = "ml-3 cursor-pointer text-[13px] font-medium text-muted-foreground hover:text-foreground";
    close.onclick = () => el?.remove();
    const title = document.createElement("div");
    title.className = "flex items-center justify-between font-semibold text-negative";
    title.textContent = "Something went wrong";
    title.appendChild(close);
    const body = document.createElement("div");
    body.className = "mt-1 max-h-40 overflow-y-auto font-mono text-xs break-words text-muted-foreground";
    el.append(title, body);
  }
  (el.lastChild as HTMLElement).textContent = message;
}

function installErrorHandlers(send: (m: FrameMessage) => void) {
  window.addEventListener("error", (ev) => {
    // Browsers report this when an observer's callback resizes what it watches
    // (diagrams re-laying out to their width); nothing is lost, so not an error.
    if (/^ResizeObserver loop/.test(ev.message)) return;
    const { message, stack } = errorMessage(ev.error ?? ev.message);
    send({ t: "error", message, stack });
    showErrorToast(message);
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const { message, stack } = errorMessage(ev.reason);
    send({ t: "error", message: `Unhandled promise rejection: ${message}`, stack });
    showErrorToast(message);
  });
}

/** Links can't navigate out of the sandbox; ask the shell to open them instead. */
function installLinkHandler(send: (m: FrameMessage) => void) {
  document.addEventListener(
    "click",
    (ev) => {
      if (ev.defaultPrevented || ev.button !== 0) return;
      const a = (ev.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const href = a.getAttribute("href") ?? "";
      // In-page anchors stay in the frame; everything else (absolute or relative) goes through the shell.
      if (href.startsWith("#") || /^(javascript|data|blob):/i.test(href)) return;
      if (!/^(https?|mailto):/i.test(a.href)) return;
      ev.preventDefault();
      send({ t: "open", url: a.href });
    },
    true,
  );
}

/**
 * The kit is dark only. The shell still sends `theme` (protocol unchanged), but
 * the frame always renders dark and reports "dark" through useTheme(), so
 * artifact code that branches on the theme matches what is on screen.
 */
const THEME: store.Theme = "dark";
function applyTheme() {
  document.documentElement.classList.add("dark");
  document.documentElement.style.colorScheme = THEME;
}

function isMarkdown(entry: string) {
  return /\.mdx?$/i.test(entry);
}

/**
 * On a site the page has no bar above it to carry its title, so a Markdown page opens with it (and a post with
 * its date). A page that already opens with that heading keeps its own.
 */
function SiteHead({ title, date }: { title: string; date?: string }) {
  const ref = React.useRef<HTMLElement>(null);
  const [own, setOwn] = React.useState(false);
  React.useLayoutEffect(() => {
    const same = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
    const first = ref.current?.parentElement?.querySelector("h1:not([data-site-title])");
    if (first && same(first.textContent ?? "") === same(title)) setOwn(true);
  }, [title]);
  if (own) return null;
  // Noon UTC, so the day reads the same wherever it is shown.
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T12:00:00Z`) : null;
  return (
    <header ref={ref} data-site-head="" className="mb-8">
      <h1 data-site-title="" className="mt-0 mb-0 font-display text-[2.15rem] leading-[1.1] font-semibold tracking-[-0.012em] text-balance sm:text-[2.6rem]">
        {title}
      </h1>
      {day && (
        <p className="mt-3 mb-0 text-sm text-muted-foreground">
          <time dateTime={date}>{day.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" })}</time>
        </p>
      )}
    </header>
  );
}

function Frame({ Entry, markdown, site }: { Entry: React.ComponentType; markdown: boolean; site?: { title: string; date?: string } }) {
  const content = (
    <ErrorBoundary report>
      <Entry />
    </ErrorBoundary>
  );
  return (
    <TooltipProvider delay={300}>
      {markdown ? (
        <Page>
          {site && <SiteHead title={site.title} date={site.date} />}
          <LiveData stopped />
          {content}
          <LiveData />
          <LinkedFrom />
        </Page>
      ) : (
        <div className="h-full">{content}</div>
      )}
    </TooltipProvider>
  );
}

function renderFatal(el: HTMLElement, err: Error) {
  root ??= createRoot(el);
  root.render(
    <div className="mx-auto max-w-2xl px-6 py-12">
      <ErrorPanel title="This artifact failed to load" error={err} />
    </div>,
  );
}

/** Wait for `init` from the parent, then render the entry module's default export. */
export async function boot(options: BootOptions = {}): Promise<void> {
  if (booted) return;
  booted = true;
  const check = readCheckFlag();
  const parent = options.parent ?? window.parent;
  const checkErrors: string[] = [];
  (window as { __artErrors?: string[] }).__artErrors = checkErrors;
  const send = (m: FrameMessage) => {
    // Warnings are for the agent that saved the page, so they go to the render check and nowhere else.
    // A scene built again (new deps) says the same thing again: once is enough.
    if (m.t === "warning") return void (check && !checkWarnings.includes(m.message) && checkWarnings.push(m.message));
    if (m.t === "undrawn") return void (check && !checkUndrawn.includes(m.scene) && checkUndrawn.push(m.scene));
    if (!check) return parent.postMessage(m, "*");
    if (m.t === "error") checkErrors.push(m.message);
  };
  store.setTransport(send);
  installErrorHandlers(send);
  installLinkHandler(send);

  const rootEl = document.getElementById("root") ?? document.body.appendChild(Object.assign(document.createElement("div"), { id: "root" }));

  let bootData: FrameBoot;
  try {
    bootData = readBoot();
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    send({ t: "error", message: e.message, stack: e.stack });
    renderFatal(rootEl, e);
    return;
  }
  store.setBoot(bootData);
  const markdown = isMarkdown(bootData.entry);
  if (!markdown) {
    document.documentElement.classList.add("h-full");
    document.body.classList.add("h-full");
    rootEl.classList.add("h-full");
  }
  // A site's published document (not an app, which lays itself out in one screen): the frame is as tall as the
  // page and the site's own page scrolls (src/kit/viewport.ts).
  const pageScroll = !check && Boolean(bootData.site) && markdown;
  if (pageScroll) document.documentElement.setAttribute("data-page-scroll", "");
  connectViewport(send);

  // Shim storage before any artifact code runs: the real one throws in an opaque origin.
  const shims = options.shims === false ? null : installStorageShims();

  let resolveInit!: () => void;
  const initialized = new Promise<void>((r) => (resolveInit = r));

  // In-page links (#section) find headings by their slug as well as elements by id.
  // Only when such a section exists: hash routers (#/settings) and the like keep their links.
  document.addEventListener("click", (ev) => {
    const a = (ev.target as Element | null)?.closest?.("a[href^='#']");
    const raw = a?.getAttribute("href")?.slice(1);
    if (!raw || ev.defaultPrevented || ev.metaKey || ev.ctrlKey) return;
    let target: string;
    try {
      target = decodeURIComponent(raw);
    } catch {
      return;
    }
    const el = sectionElement(target);
    if (!el) return;
    ev.preventDefault();
    revealInPage(el);
  });

  window.addEventListener("message", (ev: MessageEvent) => {
    if (ev.source !== parent) return;
    const msg = ev.data as ShellMessage;
    if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return;
    switch (msg.t) {
      case "init":
        // Before the first render, so every avatar already has its stored colour.
        rememberColours(msg.colours);
        store.init({ ...msg, theme: THEME });
        setSoundsEnabled(msg.sounds === true);
        setKeysOn(msg.keys !== false);
        applyTheme();
        shims?.seedFromStore();
        resolveInit();
        break;
      case "shared":
        store.applyShared(msg.changes as Record<string, JsonValue | null>, msg.remote === true ? "remote" : msg.reverted === true ? "reverted" : undefined);
        break;
      case "sounds":
        setSoundsEnabled(msg.on === true);
        break;
      case "keys":
        setKeysOn(msg.on === true);
        break;
      case "key":
        stopHolding?.();
        whenRendered(() => runKey(msg.cmd, msg.count));
        break;
      case "presence":
        rememberColours(msg.colours);
        store.setPresence(msg.viewers);
        break;
      case "theme":
        store.setTheme(THEME);
        applyTheme();
        break;
      case "threads":
        whenRendered(() => setThreads(msg.threads, msg.canComment));
        break;
      case "conversation":
        store.setConversation(msg.conversation);
        break;
      case "conversation:result":
        store.replyResult(msg.cid, msg.ok === true, typeof msg.reason === "string" ? msg.reason : undefined);
        break;
      case "focus":
        stopHolding?.();
        whenRendered(() => focusThread(msg.thread));
        break;
      case "viewport":
        if (pageScroll && typeof msg.top === "number" && typeof msg.height === "number") setViewport({ top: msg.top, height: msg.height }, msg.user === true);
        break;
      case "scroll":
        whenRendered(() => scrollToSection(msg.target, 30, typeof msg.or === "string" ? msg.or : undefined));
        break;
      case "changes":
        whenRendered(() => markChanged(msg.blocks));
        break;
      case "print":
        whenRendered(() => void printDocument(msg.title, msg.meta));
        break;
      case "speak:collect":
        whenRendered(() => send({ t: "speak:units", ...collectSpeech(rootEl) }));
        break;
      case "speak:at":
        stopHolding?.();
        markSpeaking(msg.i);
        break;
      case "speak:word":
        markWord(msg.i, msg.start, msg.end);
        break;
      case "speak:state":
        speakState(msg.state);
        break;
      case "speak:follow":
        speakFollow(msg.on === true);
        break;
      case "speak:mode":
        speakMode(msg.on, send);
        break;
    }
  });

  if (check) {
    // No shell: start from an empty, read-only state.
    store.init({ viewer: { email: null, role: "view" }, local: {}, shared: {}, presence: [], theme: THEME });
    applyTheme();
    resolveInit();
  } else send({ t: "ready" });
  await initialized;

  let mod: { default?: React.ComponentType };
  try {
    // Import only after init so module top-level code sees seeded storage. The
    // entry and its relative imports are data: URLs, so this costs no network.
    mod = (await import(/* @vite-ignore */ bootData.entry)) as { default?: React.ComponentType };
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    send({ t: "error", message: `Failed to load ${bootData.entry}: ${e.message}`, stack: e.stack });
    renderFatal(rootEl, e);
    if (check) emitCheck("error", checkErrors, rootEl);
    return;
  }
  const Entry = mod.default;
  if (typeof Entry !== "function" && (typeof Entry !== "object" || Entry === null)) {
    const e = new Error(`${bootData.entry} has no default export. app.tsx must \`export default function App() {…}\`.`);
    send({ t: "error", message: e.message });
    renderFatal(rootEl, e);
    if (check) emitCheck("error", checkErrors, rootEl);
    return;
  }
  root ??= createRoot(rootEl, {
    onUncaughtError: (err) => {
      const { message, stack } = errorMessage(err);
      send({ t: "error", message, stack });
    },
  });
  root.render(<Frame Entry={Entry} markdown={markdown} site={bootData.site ? { title: bootData.title, date: bootData.site.date } : undefined} />);
  if (!check) {
    installAnnotations(rootEl, send);
    installKeys(rootEl, send);
  }
  if (pageScroll) reportHeight(document.documentElement);
  // Give the first render (and lazy charts) a moment before anchoring. A check needs this too: its section scroll waits for it.
  setTimeout(() => {
    rendered = true;
    for (const fn of afterRender.splice(0)) fn();
  }, 150);
  if (check) {
    // A check of one section (#slug in the frame URL) scrolls there, so the screenshot shows it, and stays
    // there: whatever loads late above it (a lazy chart, a table, another scene) keeps moving it until the
    // screenshot is taken, which is after this result is published.
    const section = new URLSearchParams(location.search).get("section");
    if (section) {
      whenRendered(() => {
        scrollToSection(section, 10);
        new ResizeObserver(() => sectionElement(section)?.scrollIntoView({ block: "start" })).observe(rootEl);
      });
    }
    // Let effects and lazy chunks (charts) settle before declaring success. A scene holds the result until it
    // has drawn its first frame and said what it found, within what the headless browser waits for.
    const started = Date.now();
    const finish = () => {
      if (checkHeld() && Date.now() - started < CHECK_HOLD_MS) return void setTimeout(finish, 50);
      // Still held: say so, rather than pass a page whose scene nobody looked at.
      if (checkHeld()) checkErrors.push("A 3D scene hadn't finished drawing when the render check ended, so it wasn't checked: run artifact_check again, and make the scene lighter if it keeps happening");
      const missed = shotProblem();
      if (missed) checkErrors.push(missed);
      emitCheck(checkErrors.length ? "error" : "rendered", checkErrors, rootEl);
    };
    setTimeout(finish, 600);
  }
}

/** How long a render check waits for a component that holds it (src/kit/check.ts). */
const CHECK_HOLD_MS = 8000;

let rendered = false;
const afterRender: (() => void)[] = [];
function sectionElement(target: string): Element | null {
  return document.getElementById(target) ?? document.querySelector(`[data-b="${CSS.escape(target)}"]`);
}

/**
 * A section link: an element with that id, or the block (heading) with that slug. Content that renders late
 * (tables, lazy components) gets a few tries to appear; a newer request replaces an older one.
 */
let scrollTimer: ReturnType<typeof setTimeout> | undefined;
/** Ends the hold a section link has on the page (scrollToSection): something else is moving it now. */
let stopHolding: (() => void) | undefined;
function scrollToSection(target: string, tries = 30, or?: string) {
  clearTimeout(scrollTimer);
  stopHolding?.();
  const el = sectionElement(target) ?? (or ? sectionElement(or) : null);
  if (!el) {
    if (tries > 0) scrollTimer = setTimeout(() => scrollToSection(target, tries - 1, or), 100);
    return;
  }
  revealInPage(el);
  // Pictures and late components above the section are still taking their room, and each one pushes it down
  // the page: hold it in place for a few seconds, or until the reader moves the page themselves.
  const root = document.getElementById("root");
  if (!root || typeof ResizeObserver === "undefined") return;
  const since = Date.now();
  const hold = new ResizeObserver(() => {
    // The reader moved the site's page themselves (outside the frame, where no event here sees it).
    if (pageUserAt() > since) return stop();
    if (el.isConnected) revealInPage(el);
  });
  hold.observe(root);
  const moved = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
  const stop = () => {
    hold.disconnect();
    clearTimeout(timer);
    for (const type of moved) removeEventListener(type, stop);
    stopHolding = undefined;
  };
  const timer = setTimeout(stop, 5000);
  for (const type of moved) addEventListener(type, stop, { passive: true });
  stopHolding = stop;
}

function whenRendered(fn: () => void) {
  if (rendered) fn();
  else afterRender.push(fn);
}

let restorePrint: (() => void) | null = null;
/** Expand tabs, accordions and limited tables, then print the frame's own document. */
async function printDocument(title: string, meta: string) {
  restorePrint?.();
  document.body.dataset.printTitle = title;
  document.body.dataset.printMeta = meta;
  restorePrint = await preparePrint();
  window.print();
}
window.addEventListener("afterprint", () => {
  restorePrint?.();
  restorePrint = null;
});

const checkWarnings: string[] = [];
const checkUndrawn: string[] = [];

/** Publishes the render-check result as `<pre id="art-check">` JSON for the headless reader. */
function emitCheck(status: "rendered" | "error", errors: string[], rootEl: HTMLElement) {
  if (document.getElementById("art-check")) return;
  const el = document.createElement("pre");
  el.id = "art-check";
  // Kept inside the viewport (1px, transparent): the scraper skips off-screen elements.
  el.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;margin:0;overflow:hidden;opacity:0;pointer-events:none";
  el.textContent = JSON.stringify({ status, errors, warnings: checkWarnings, undrawn: checkUndrawn, textLength: rootEl.textContent?.trim().length ?? 0 });
  document.body.appendChild(el);
}

function readCheckFlag(): boolean {
  try {
    return readBoot().check === true;
  } catch {
    return false;
  }
}
