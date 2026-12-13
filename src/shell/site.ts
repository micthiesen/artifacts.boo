// A site's post page (src/worker/site-pages.ts): hosts the published version's sandboxed frame. The reader is
// anonymous and the page read-only: no socket, no session, and nothing a reader does is sent anywhere. What
// they tick or type stays in this browser. Errors aren't reported either: this page has no API to take them.
// The one thing it sends is that the page was read (countRead), without saying who or how.
import { ARTICLE_ID_PREFIX, READ_AFTER_MS, type FrameMessage, type JsonValue, type ShellMessage, type SiteBoot } from "../shared/protocol.ts";
import { KEYMAP, SHELL_CMDS, type Cmd } from "../shared/keys.ts";
import { createListen, listenSupported, type Listen } from "./listen.ts";
import { keysOn, note, onKey, onKeysChanged, runKey, setKeysWhere } from "./keys.ts";

const shell = document.getElementById("site")!;

// iOS Safari only applies :active when a touch listener is on the page.
document.addEventListener("touchstart", () => {}, { passive: true });

/** The section a URL fragment names. */
function sectionOf(hash: string): string | null {
  if (!hash) return null;
  try {
    return decodeURIComponent(hash.slice(1)) || null;
  } catch {
    return null;
  }
}

/** The stored article is the page: shown in place of the frame, at the section the address names. */
let stopHolding: (() => void) | undefined;
function showStored() {
  shell.classList.remove("live");
  shell.classList.add("no-frame");
  stopHolding?.();
  const section = sectionOf(location.hash);
  // Its ids carry the article's prefix; an address made on the live page names the section without it.
  const at = section ? document.getElementById(section.startsWith(ARTICLE_ID_PREFIX) ? section : ARTICLE_ID_PREFIX + section) : null;
  const article = document.getElementById("site-static");
  if (!at || !article) return;
  at.scrollIntoView();
  // The article's pictures are still arriving, and each one pushes the section down the page: hold it in
  // place for a few seconds, or until the reader moves the page themselves.
  const hold = new ResizeObserver(() => at.scrollIntoView());
  hold.observe(article);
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

/** Put the published version's frame on the page. */
function start(boot: SiteBoot) {
  const host = document.getElementById("frame-host")!;
  const localKey = `site:${boot.artifactId}:local`;

  function readLocal(): Record<string, JsonValue> {
    try {
      const raw = localStorage.getItem(localKey);
      return raw ? (JSON.parse(raw) as Record<string, JsonValue>) : {};
    } catch {
      return {};
    }
  }
  const local = readLocal();

  // The frame takes the stored article's place. The stylesheet has already made room for it where it can tell
  // scripts run (shell.css, "a workspace's site"); this class does the same in browsers where it can't.
  shell.classList.add("live");

  const iframe = document.createElement("iframe");
  // No popups: links go through this page (openLink below).
  iframe.setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-downloads");
  iframe.setAttribute("allow", "clipboard-write");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.title = boot.title;
  iframe.src = boot.frameUrl;
  iframe.addEventListener("load", () => iframe.classList.add("loaded"), { once: true });

  let initSent = false;
  let stopped = false;

  /** The frame can't be shown (it never started, or it left): the stored article is the page after all. */
  function fallBack() {
    if (stopped) return;
    stopped = true;
    iframe.remove();
    listenButton.remove();
    showStored();
  }

  // The frame is only ever loaded once. A second load means the page navigated its own frame, which a sandbox
  // can't prevent: a page from elsewhere never sits under this site's name.
  let frameLoads = 0;
  iframe.addEventListener("load", () => {
    if (++frameLoads >= 2) fallBack();
  });
  iframe.addEventListener("error", fallBack);
  // A frame that never reports in (its scripts were blocked or failed to load) would leave an empty page.
  const FRAME_WAIT_MS = 10_000;
  const waiting = setTimeout(() => {
    if (!initSent) fallBack();
  }, FRAME_WAIT_MS);

  function post(msg: ShellMessage) {
    iframe.contentWindow?.postMessage(msg, "*");
  }

  // A published document makes the frame as tall as itself (page:height) and this page scrolls instead of the
  // frame, so a phone's browser bars shrink, the status bar goes to the top, and going back lands where you
  // were. The frame is told which band of it is on screen (under the sticky bar, above Listen's tray) and asks
  // this page to scroll (src/kit/viewport.ts). An app sends no height and keeps its one-screen frame.
  let paged = false;
  let userAt = 0;
  const markUser = () => (userAt = Date.now());
  for (const type of ["wheel", "touchmove", "pointerdown"] as const) addEventListener(type, markUser, { passive: true });
  addEventListener("keydown", (e) => ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key) && markUser());
  const bar = document.querySelector<HTMLElement>(".site-bar");
  function visibleBand() {
    const r = iframe.getBoundingClientRect();
    const top = Math.max(0, (bar?.getBoundingClientRect().bottom ?? 0) - r.top);
    const tray = document.querySelector<HTMLElement>(".listen:not([hidden])")?.getBoundingClientRect();
    const floor = tray && tray.top < innerHeight ? tray.top : innerHeight;
    return { top, height: Math.max(1, Math.min(r.height, floor - r.top) - top) };
  }
  let bandQueued = 0;
  function sendBand() {
    if (!paged || bandQueued) return;
    bandQueued = requestAnimationFrame(() => {
      bandQueued = 0;
      post({ t: "viewport", ...visibleBand(), ...(Date.now() - userAt < 400 ? { user: true } : {}) });
    });
  }
  addEventListener("scroll", sendBand, { passive: true });
  addEventListener("resize", sendBand);
  // Listen's tray coming and going changes what's visible.
  new MutationObserver(sendBand).observe(document.getElementById("site-main")!, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });

  /** The frame's height, in px. Content sized to the frame's own height would grow it without end: a height that keeps growing by the same step after each resize is that, and stops growing. */
  const MAX_FRAME = 500_000;
  let lastStep = 0;
  let sameSteps = 0;
  let reported = 0;
  function sizeFrame(px: number) {
    reported = px;
    const now = iframe.getBoundingClientRect().height;
    const step = Math.round(px - now);
    sameSteps = step > 0 && step === lastStep ? sameSteps + 1 : 0;
    lastStep = step;
    if (sameSteps >= 3) return;
    // Until the place kept in history is restored, the page stays as long as it was then: pictures still
    // loading would otherwise make it too short to scroll back to.
    const h = restored ? px : Math.max(px, savedH);
    iframe.style.height = `${Math.min(MAX_FRAME, Math.max(0, Math.ceil(h)))}px`;
    if (!paged) {
      paged = true;
      shell.classList.add("paged");
    }
    if (!restored) {
      restored = true;
      if (Date.now() - userAt > 1000) scrollTo({ top: restoreY, behavior: "instant" });
      setTimeout(() => sizeFrame(reported), 3000);
    }
    sendBand();
  }

  function scrollPageFor(msg: { by?: unknown; to?: unknown; smooth?: unknown }) {
    const behavior: ScrollBehavior = msg.smooth === true ? "smooth" : "instant";
    if (typeof msg.to === "number" && Number.isFinite(msg.to)) {
      const under = bar?.getBoundingClientRect().bottom ?? 0;
      scrollTo({ top: scrollY + iframe.getBoundingClientRect().top + msg.to - under, behavior });
    } else if (typeof msg.by === "number" && Number.isFinite(msg.by)) scrollBy({ top: msg.by, behavior });
  }

  // Going back lands where the reader was. The browser can't do it itself: when it tries, the frame hasn't
  // said how tall it is yet and the page is one screen long. So the place (and the frame's height, so the page
  // is long enough at once) is kept in this history entry when the reader leaves.
  history.scrollRestoration = "manual";
  const saved = history.state as { siteY?: unknown; siteH?: unknown } | null;
  const restoreY = typeof saved?.siteY === "number" && saved.siteY > 0 ? saved.siteY : 0;
  const savedH = restoreY && typeof saved?.siteH === "number" && saved.siteH > 0 ? Math.min(MAX_FRAME, saved.siteH) : 0;
  if (savedH) iframe.style.height = `${savedH}px`;
  let restored = !restoreY;
  addEventListener("pagehide", () => {
    if (!paged) return;
    try {
      history.replaceState({ ...(history.state ?? {}), siteY: scrollY, siteH: iframe.getBoundingClientRect().height }, "");
    } catch {
      // Too many history writes or a blocked one: going back starts at the top.
    }
  });

  /**
   * Scroll the frame to the section the address names. An address copied from the stored article names it with
   * the article's prefix, which the frame's ids don't have.
   */
  function showSection() {
    if (stopped) return showStored();
    const section = sectionOf(location.hash);
    if (!section || !initSent) return;
    post({ t: "scroll", target: section, ...(section.startsWith(ARTICLE_ID_PREFIX) ? { or: section.slice(ARTICLE_ID_PREFIX.length) } : {}) });
  }
  window.addEventListener("hashchange", showSection);

  // Listen reads the page aloud where the browser can run the voice. Made on the first press.
  const listenButton = document.createElement("button");
  listenButton.type = "button";
  listenButton.className = "bar-button listen-toggle";
  listenButton.setAttribute("aria-pressed", "false");
  listenButton.setAttribute("aria-label", "Listen");
  listenButton.title = "Listen: read this page aloud";
  listenButton.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 14v-2a8 8 0 0 1 16 0v2M4 14h2.5A1.5 1.5 0 0 1 8 15.5v3A1.5 1.5 0 0 1 6.5 20H5.5A1.5 1.5 0 0 1 4 18.5zM20 14h-2.5a1.5 1.5 0 0 0-1.5 1.5v3a1.5 1.5 0 0 0 1.5 1.5h1a1.5 1.5 0 0 0 1.5-1.5z"/></svg>`;
  let listen: Listen | null = null;
  const startListen = () => (listen ??= createListen({ title: boot.title, apex: boot.apex, post, host: document.getElementById("site-main")!, trigger: listenButton }));
  if (listenSupported()) {
    document.getElementById("status")!.after(listenButton);
    listenButton.addEventListener("click", () => startListen().toggle());
  }

  // Page keys pressed while this page has the focus go to the frame, which then has it (as on an artifact's own
  // page). Nothing here to pin, reply to, resolve or undo, and nowhere to go but the page.
  setKeysWhere("artifact");
  onKeysChanged((on) => post({ t: "keys", on }));
  const NOT_HERE = new Set<Cmd>(["pin", "reply", "resolve", "undo"]);
  for (const cmd of new Set(KEYMAP.filter((k) => k.mode === "normal").map((k) => k.cmd))) {
    if (SHELL_CMDS.has(cmd) || NOT_HERE.has(cmd)) continue;
    onKey(cmd, (count) => {
      if (!initSent || stopped) return false;
      post({ t: "key", cmd, count });
      if (cmd === "escape") return false;
      iframe.focus();
    });
  }

  /** Longest text the frame may have copied: more than any selection of words. */
  const MAX_COPY = 2000;
  function copyFromFrame(arg: string, text: string | undefined) {
    const link = `${location.href.split("#")[0]}${arg ? `#${encodeURIComponent(arg)}` : ""}`;
    navigator.clipboard.writeText(text ?? link).then(
      () => note(text !== undefined ? "Copied the selected words" : arg ? "Link to this block copied" : "This block has no link of its own: page link copied"),
      () => note("Couldn't copy"),
    );
  }

  /** A command from the frame's keys. Page code can post these too, so: only with the keys on, and only straight after a real key press there. */
  let lastFrameKey = 0;
  function frameKey(msg: Extract<FrameMessage, { t: "key" }>) {
    const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    const pressed = activation ? activation.isActive : true;
    const now = Date.now();
    if (!keysOn() || !pressed || now - lastFrameKey < 100) return;
    lastFrameKey = now;
    if (msg.cmd === "yank") {
      if (typeof msg.text === "string" && msg.text.length <= MAX_COPY) copyFromFrame("", msg.text);
      else if (typeof msg.arg === "string" && msg.arg.length <= 200) copyFromFrame(msg.arg, undefined);
    } else if (msg.cmd === "listen") {
      if (!listenSupported()) return note("Listen doesn't work in this browser");
      startListen().playPause();
    } else if (msg.cmd === "help") runKey("help", 1);
  }

  /**
   * Open a link the page asked for. Nothing private is in a site's frame (no reader, no shared answers), so
   * there is nothing for a link to carry away and it just opens: this site's pages here, anything else in a new
   * tab. A link to an artifact goes to its published address when it has one.
   */
  const apexHost = new URL(boot.apex).hostname;
  function openLink(raw: string) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return;
    }
    if (url.protocol === "mailto:") return void location.assign(url.href);
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    const here = url.origin === location.origin;
    const artifact = here || url.hostname.endsWith(`.${apexHost}`) ? /^\/a\/([a-z0-9]+)\/?$/.exec(url.pathname)?.[1] : undefined;
    const published = artifact ? boot.links[artifact] : undefined;
    if (published) return void location.assign(`${published}${url.hash}`);
    // An artifact that isn't on the site has no address here.
    if (artifact && here) return note("That page isn't published");
    if (here) return void location.assign(url.href);
    window.open(url.href, "_blank", "noopener,noreferrer");
  }

  window.addEventListener("message", (event) => {
    if (stopped || event.source !== iframe.contentWindow) return;
    const msg = event.data as FrameMessage;
    switch (msg?.t) {
      case "ready": {
        clearTimeout(waiting);
        initSent = true;
        post({ t: "init", viewer: { email: null, role: "view" }, local, shared: boot.shared, presence: [], theme: "dark", sounds: false, keys: keysOn() });
        // Coming back to a place kept in history goes there, not to the section the address names.
        if (!restoreY) showSection();
        listen?.frameChanged();
        break;
      }
      case "local:set":
        if (typeof msg.key !== "string") return;
        if (msg.value === undefined) delete local[msg.key];
        else local[msg.key] = msg.value;
        try {
          localStorage.setItem(localKey, JSON.stringify(local));
        } catch {
          // storage full or disabled; the value lives for this page only
        }
        break;
      case "open":
        openLink(String(msg.url));
        break;
      case "speak:units":
        listen?.units(msg.units, msg.start);
        break;
      case "speak:jump":
        listen?.jump(msg.i);
        break;
      case "speak:stale":
        listen?.frameChanged();
        break;
      case "speak:follow":
        listen?.follow(msg.on === true);
        break;
      case "key":
        frameKey(msg);
        break;
      case "page:height":
        if (typeof msg.px === "number" && Number.isFinite(msg.px)) sizeFrame(msg.px);
        break;
      case "page:scroll":
        if (paged) scrollPageFor(msg);
        break;
    }
  });

  host.append(iframe);
}

/**
 * Tell the site once that this page was read: after READ_AFTER_MS on screen, added up while the tab is visible.
 * The token is all it sends (src/worker/site-views.ts); nothing about scrolling, the pointer or the reader.
 */
function countRead(token: string) {
  let shown = 0;
  let since: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    document.removeEventListener("visibilitychange", update);
    // Same origin, so the page's connect-src 'self' covers it; text/plain needs no preflight.
    if (!navigator.sendBeacon?.("/_read", token)) void fetch("/_read", { method: "POST", body: token, keepalive: true }).catch(() => {});
  };
  function update() {
    if (document.visibilityState === "visible") {
      since ??= performance.now();
      timer ??= setTimeout(send, Math.max(0, READ_AFTER_MS - shown));
    } else {
      if (since !== null) shown += performance.now() - since;
      since = null;
      clearTimeout(timer);
      timer = undefined;
    }
  }
  document.addEventListener("visibilitychange", update);
  update();
}

// Whatever stops the frame being set up (a boot record that can't be read, a browser missing something this
// needs), the reader still gets the article: the stylesheet hid it expecting the frame.
let boot: SiteBoot | undefined;
try {
  // The script element by name: nothing in the article can be taken for it.
  boot = JSON.parse(document.querySelector("script#site-boot")!.textContent!) as SiteBoot;
  start(boot);
} catch {
  document.getElementById("frame-host")?.replaceChildren();
  showStored();
}
// Read with the frame or with the stored article alike.
if (boot?.read) countRead(boot.read);
