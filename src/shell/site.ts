// A site's post page (src/worker/site-pages.ts): hosts the published version's sandboxed frame. The reader is
// anonymous and the page read-only: no socket, no session, and nothing a reader does is sent anywhere. What
// they tick or type stays in this browser. Errors aren't reported either: this page has no API to take them.
import { ARTICLE_ID_PREFIX, type FrameMessage, type JsonValue, type ShellMessage, type SiteBoot } from "../shared/protocol.ts";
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
        showSection();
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
    }
  });

  host.append(iframe);
}

// Whatever stops the frame being set up (a boot record that can't be read, a browser missing something this
// needs), the reader still gets the article: the stylesheet hid it expecting the frame.
try {
  // The script element by name: nothing in the article can be taken for it.
  start(JSON.parse(document.querySelector("script#site-boot")!.textContent!) as SiteBoot);
} catch {
  document.getElementById("frame-host")?.replaceChildren();
  showStored();
}
