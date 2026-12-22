import "./report-errors.ts";
// Shell page client: hosts the sandboxed frame and bridges it to browser storage
// and the live sync socket. The frame never touches the network or this
// origin's storage directly.
import type {
  FrameMessage,
  JsonValue,
  ShellBoot,
  ShellMessage,
  SyncClientMessage,
  SyncServerMessage,
  Thread,
  WatchLevel,
} from "../shared/protocol.ts";
import { mountAccountMenu } from "./account.ts";
import { openMakeOwn } from "./make-own.ts";
import { createListen, listenSupported, type Listen } from "./listen.ts";
import { initOwnerMenu } from "./owner-menu.ts";
import { createDrawer } from "./threads.ts";
import { conversationView, readReply } from "./conversation.ts";
import { showSince } from "./since.ts";
import { mountArchiveBar } from "./archive.ts";
import { mountSiteBar, mountSiteSignIn } from "./site-publish.ts";
import { setPinned } from "./pins.ts";
import { rememberColours, whoColor } from "../shared/who.ts";
import { cue, move, shown } from "../shared/motion.ts";
import { readSoundsCookie, setSoundsEnabled, soundsEnabled, soundsScopeOf } from "../shared/sound.ts";
import { KEYMAP, SHELL_CMDS, type Cmd } from "../shared/keys.ts";
import { keysOn, note, onKey, onKeysChanged, runKey, setKeysWhere } from "./keys.ts";

const boot: ShellBoot = JSON.parse(document.getElementById("shell-boot")!.textContent!);
// Members' stored colours, before anything draws an avatar.
rememberColours(boot.colours);
const localKey = `art:${boot.artifactId}:local:${boot.viewer.email ?? "anon"}`;
const cacheKey = `art:${boot.artifactId}:shared`;
const canWrite = boot.viewer.role !== "view" && boot.viewer.email !== null;

// Sounds are a per-device choice (the account menu's Sounds item); the frame hears it in `init` and `sounds`.
setSoundsEnabled(readSoundsCookie(document.cookie, soundsScopeOf(document.getElementById("me")).name));

const statusEl = document.getElementById("status")!;
const presenceEl = document.getElementById("presence")!;

// iOS Safari only applies :active (the shell's press colours) when a touch listener is on the page.
document.addEventListener("touchstart", () => {}, { passive: true });

function printArtifact() {
  const when = new Date().toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  post({ t: "print", title: boot.title, meta: `v${boot.version} · printed ${when}` });
}

async function setWatch(level: WatchLevel): Promise<WatchLevel> {
  const res = await fetch("/api/me/watch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: boot.artifactId, level }),
  });
  if (!res.ok) throw new Error("watch failed");
  return ((await res.json()) as { level: WatchLevel }).level;
}

// Your avatar opens the account menu; owners also get Manage.
const meSlot = document.getElementById("me");
if (meSlot && boot.viewer.email) {
  let pinned = boot.pinned ?? false;
  const pin =
    boot.pinned === undefined
      ? undefined
      : {
          pinned: () => pinned,
          toggle: async () => {
            pinned = (await setPinned(boot.artifactId, !pinned)).pinned;
          },
        };
  const common = {
    seen: boot.artifactId,
    print: printArtifact,
    markdownUrl: `/a/${boot.artifactId}.md`,
    makeOwn: (opener: HTMLElement) => openMakeOwn(boot.artifactId, opener),
    watch: { level: boot.watch ?? "participating", set: setWatch },
    onSounds: (on: boolean) => post({ t: "sounds", on }),
    ...(pin ? { pin } : {}),
  };
  if (boot.viewer.role === "owner") {
    let panel: ReturnType<typeof initOwnerMenu> | null = null;
    const avatar = mountAccountMenu(meSlot, boot.viewer.email, {
      ...common,
      manage: () => panel?.show(),
      copyLink: async () => location.href,
      copyLabel: "Copy page link",
    });
    // Archive and unarchive from the Manage panel or the archived bar; each tells the other.
    const bar = mountArchiveBar(boot.artifactId, boot.archivedAt ?? null, true, () => panel?.reload(), Boolean(boot.site?.state?.live));
    // Where the workspace has a site: a bar when the page on screen is newer than the published one. It and
    // the panel's Site tab tell each other what they did.
    const siteBar = boot.site ? mountSiteBar(boot.artifactId, boot.version, boot.site.state, () => panel?.reload()) : null;
    panel = initOwnerMenu(boot, avatar, (at) => bar.set(at), {
      isAdmin: boot.admin,
      onSite: (state) => {
        siteBar?.set(state);
        bar.setOnSite(Boolean(state?.live));
      },
    });
  } else {
    mountAccountMenu(meSlot, boot.viewer.email, { ...common, copyLink: async () => location.href, copyLabel: "Copy page link" });
    if (boot.siteSignIn) mountSiteSignIn();
  }
}

// Owners get the bar from the menu setup above; everyone else just sees it.
if (boot.archivedAt && boot.viewer.role !== "owner") mountArchiveBar(boot.artifactId, boot.archivedAt, false);

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const local: Record<string, JsonValue> = readJson(localKey, {});
let shared: Record<string, JsonValue> = readJson(cacheKey, {});
let presence: string[] = [];
let snapshotReceived = false;
let frameReady = false;
let initSent = false;
type SetMessage = Extract<SyncClientMessage, { t: "set" }>;
const pending = new Map<string, SetMessage>();

// artifacts.boo is dark only; the frame renders dark whatever it is told.
const theme = () => "dark" as const;

const iframe = document.createElement("iframe");
iframe.setAttribute(
  "sandbox",
  // No popups: links go through the shell's "open" message, which asks first.
  "allow-scripts allow-forms allow-modals allow-downloads",
);
iframe.setAttribute("allow", "clipboard-write");
iframe.setAttribute("referrerpolicy", "no-referrer");
iframe.title = boot.title;
iframe.src = boot.frameUrl;
// Until its document loads, an iframe shows a blank page that some browsers
// (Safari especially) paint white; keep it hidden over the dark host until then.
iframe.addEventListener("load", () => iframe.classList.add("loaded"), { once: true });
// The frame is only ever loaded once. A second load means the artifact navigated its own frame,
// which a sandbox can't prevent: replace it, so a page from elsewhere never sits in this chrome.
let frameLoads = 0;
iframe.addEventListener("load", () => {
  if (++frameLoads < 2) return;
  const notice = document.createElement("div");
  notice.className = "notice error frame-stopped";
  notice.setAttribute("role", "alert");
  notice.textContent = "This artifact tried to load another page inside itself and was stopped. Reload to open it again, and tell its owner.";
  iframe.replaceWith(notice);
});
document.getElementById("frame-host")!.append(iframe);

function post(msg: ShellMessage) {
  iframe.contentWindow?.postMessage(msg, "*");
}

function maybeInit() {
  if (!frameReady || initSent || !snapshotReceived) return;
  initSent = true;
  post({ t: "init", viewer: boot.viewer, local, shared, presence, theme: theme(), backlinks: boot.backlinks, linkTitles: boot.linkTitles, feeds: boot.feeds, sounds: soundsEnabled(), colours: boot.colours, keys: keysOn() });
  // A link to a section (/a/<id>#<section>) scrolls there once the page has rendered.
  const section = sectionOf(location.hash);
  if (section) post({ t: "scroll", target: section });
  // Comments and change marks follow the first render.
  sendThreads(lastThreads);
  if (marksOn && boot.since?.changedBlocks.length) post({ t: "changes", blocks: boot.since.changedBlocks });
}

// ---- comments ----------------------------------------------------------------------

const canComment = boot.viewer.email !== null;
/** A support case's page: the thread shown in the page (conversation.ts). */
const conversationId = boot.conversation;
/** For an operator on a request's page: its internal notes and record, as last heard from the Worker. */
let caseInternal = boot.caseInternal;
/** Replies from the page on their way, by cid. */
const conversationPending = new Set<string>();
let lastThreads: Thread[] = [];
let marksOn = true;

function sendThreads(threads: Thread[]) {
  lastThreads = threads;
  // On a case's page everything is written in its conversation, so the page offers no new comments of its own.
  if (initSent) post({ t: "threads", threads: threads.map((t) => ({ id: t.id, anchor: t.anchor })), canComment: canComment && !conversationId });
  sendConversation();
}

/** A case's page: its conversation, to the page, and read once shown there. Nothing on any other page. */
function sendConversation() {
  if (!conversationId || !initSent) return;
  const thread = drawer.thread(conversationId);
  post({ t: "conversation", conversation: conversationView(thread, drawer.people(), boot.viewer.email, canComment, caseInternal) });
  const last = thread?.comments.at(-1)?.seq;
  if (last !== undefined && document.visibilityState === "visible") drawer.readUpTo(last);
}

// Comments that came in while the tab was hidden are read once it's in view again.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") sendConversation();
});

function replyFromPage(msg: { cid?: unknown; text?: unknown; internal?: unknown }) {
  const reply = readReply(conversationId, canComment, msg);
  if (!reply) return;
  if ("error" in reply) return post({ t: "conversation:result", cid: reply.cid, ok: false, reason: reply.error });
  if (reply.internal) return void saveNote(reply.cid, reply.text);
  if (socket?.readyState !== WebSocket.OPEN) {
    setStatus("Offline: reply not sent", "error");
    return post({ t: "conversation:result", cid: reply.cid, ok: false, reason: "You're offline. Your reply is kept here; send it again when you're back." });
  }
  conversationPending.add(reply.cid);
  socket.send(JSON.stringify({ t: "comment", cid: reply.cid, thread: conversationId, text: reply.text } satisfies SyncClientMessage));
}

/** An operator's internal note: saved to the request's record by the Worker (it checks who is asking), never to the thread. */
async function saveNote(cid: string, text: string) {
  try {
    const res = await fetch("/api/support/note", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: boot.artifactId, text }) });
    const body = (await res.json().catch(() => ({}))) as { internal?: typeof caseInternal; error?: string };
    if (!res.ok || !body.internal) return post({ t: "conversation:result", cid, ok: false, reason: body.error ?? "That note didn't save. Try again." });
    caseInternal = body.internal;
    sendConversation();
    post({ t: "conversation:result", cid, ok: true });
  } catch {
    post({ t: "conversation:result", cid, ok: false, reason: "You're offline. Your note is kept here; save it again when you're back." });
  }
}

const toggle = document.createElement("button");
toggle.type = "button";
toggle.className = "bar-button comments-toggle";
toggle.setAttribute("aria-controls", "threads");
toggle.setAttribute("aria-expanded", "false");
toggle.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4h0A1.5 1.5 0 0 1 4 14.5z"/></svg><span class="count"></span><span class="sr-only">Comments</span>`;
presenceEl.after(toggle);
// A request's page shows its one conversation in the page, so the drawer's button would only open a second copy of it.
toggle.hidden = Boolean(conversationId);

// Listen: reads the page aloud, where the browser can run the voice (WebAssembly in a worker). The tray and
// everything behind it are made on the first press, so pages nobody listens to carry none of it.
const listenButton = document.createElement("button");
listenButton.type = "button";
listenButton.className = "bar-button listen-toggle";
listenButton.setAttribute("aria-pressed", "false");
listenButton.setAttribute("aria-label", "Listen");
listenButton.title = "Listen: read this page aloud";
listenButton.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 14v-2a8 8 0 0 1 16 0v2M4 14h2.5A1.5 1.5 0 0 1 8 15.5v3A1.5 1.5 0 0 1 6.5 20H5.5A1.5 1.5 0 0 1 4 18.5zM20 14h-2.5a1.5 1.5 0 0 0-1.5 1.5v3a1.5 1.5 0 0 0 1.5 1.5h1a1.5 1.5 0 0 0 1.5-1.5z"/></svg>`;
let listen: Listen | null = null;
// Not on a support request: a conversation isn't a page to be read aloud.
if (listenSupported() && !conversationId) {
  toggle.before(listenButton);
  listenButton.addEventListener("click", () => {
    listen ??= createListen({ title: boot.title, apex: boot.apex, post, host: document.querySelector(".shell")!, trigger: listenButton });
    listen.toggle();
  });
}

// ---- keys ------------------------------------------------------------------------------
// Page keys pressed while the shell has focus go to the frame, which then has the focus, so the next keys
// (and selecting words with v) are read there directly. src/kit/keys.ts carries them out.
setKeysWhere("artifact");
onKeysChanged((on) => post({ t: "keys", on }));
const SHELL_ONLY = new Set<Cmd>(["pin", "reply", "resolve", "undo"]);
const threadsPanel = document.getElementById("threads")!;
for (const cmd of new Set(KEYMAP.filter((k) => k.mode === "normal").map((k) => k.cmd))) {
  if (SHELL_CMDS.has(cmd) || SHELL_ONLY.has(cmd)) continue;
  onKey(cmd, (count) => {
    // The drawer reads its own keys; page keys pressed there don't pull the focus out of it.
    if (!initSent || threadsPanel.contains(document.activeElement)) return false;
    post({ t: "key", cmd, count });
    // Escape stays where it is (it may be closing something here too).
    if (cmd === "escape") return false;
    iframe.focus();
  });
}
onKey("threads", () => drawer.keys());

/** s in the frame: open Listen, or play and pause it (the frame has already said where to read from). */
function listenKey() {
  if (conversationId) return;
  if (!listenSupported()) return note("Listen doesn't work in this browser");
  listen ??= createListen({ title: boot.title, apex: boot.apex, post, host: document.querySelector(".shell")!, trigger: listenButton });
  listen.playPause();
}

/** Longest text the frame may have copied: more than any selection of words (a quote is at most 1000 characters). */
const MAX_COPY = 2000;

/** y in the frame: a link to the block (its fragment), or the words selected with v. */
function copyFromFrame(arg: string, text: string | undefined) {
  const link = `${location.href.split("#")[0]}${arg ? `#${encodeURIComponent(arg)}` : ""}`;
  navigator.clipboard.writeText(text ?? link).then(
    () => note(text !== undefined ? "Copied the selected words" : arg ? "Link to this block copied" : "This block has no link of its own: page link copied"),
    () => note("Couldn't copy"),
  );
}

/**
 * A command from the frame's keys. Artifact code can post these too, so: only the shell's own commands, only
 * with the keys on, and only straight after a real key press there (it activates this page too). Going
 * elsewhere needs that proof outright; a browser without the activation API still gets the rest.
 */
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
  } else if (msg.cmd === "listen") listenKey();
  else if (msg.cmd === "help" || msg.cmd === "threads") runKey(msg.cmd, 1);
  else if ((msg.cmd === "goHome" || msg.cmd === "goInbox" || msg.cmd === "goSettings") && activation?.isActive) runKey(msg.cmd, 1);
}

const drawer = createDrawer(document.getElementById("threads")!, toggle, {
  me: boot.viewer.email,
  canComment,
  canResolveAny: boot.viewer.role !== "view",
  isOwner: boot.viewer.role === "owner",
  readSeq: boot.readSeq ?? 0,
  send: (msg) => {
    if (socket?.readyState !== WebSocket.OPEN) {
      setStatus(msg.t === "react" ? "Offline: reaction not sent" : "Offline: comment not sent", "error");
      return false;
    }
    if (msg.t !== "set" && "cid" in msg) pendingComments.add(msg.cid);
    socket.send(JSON.stringify(msg));
    return true;
  },
  focus: (thread) => post({ t: "focus", thread }),
  onThreads: sendThreads,
  onRead: (seq) => sendSync({ t: "read", seq }),
  ...(conversationId ? { conversation: conversationId } : {}),
});
const pendingComments = new Set<string>();

showSince(boot, {
  openComments: () => drawer.show(),
  unread: () => drawer.unread(),
  setMarks: (on) => {
    marksOn = on;
    post({ t: "changes", blocks: on ? (boot.since?.changedBlocks ?? []) : [] });
  },
});

/** The section a URL fragment names, if it isn't a thread link. */
function sectionOf(hash: string): string | null {
  if (!hash || hash.startsWith("#thread=")) return null;
  try {
    return decodeURIComponent(hash.slice(1)) || null;
  } catch {
    return null;
  }
}
window.addEventListener("hashchange", () => {
  const section = sectionOf(location.hash);
  if (section && initSent) post({ t: "scroll", target: section });
});

// #thread=<id> (from a notification) opens that thread once threads arrive.
let deepLink = /^#thread=(t[a-z0-9]+)$/.exec(location.hash)?.[1] ?? null;

// Don't hold the page hostage to the socket: after a short wait, start from the
// cached snapshot and let live updates catch up.
setTimeout(() => {
  snapshotReceived = true;
  maybeInit();
}, 1500);

let lastErrorAt = 0;
window.addEventListener("message", (event) => {
  if (event.source !== iframe.contentWindow) return;
  const msg = event.data as FrameMessage;
  switch (msg?.t) {
    case "ready":
      frameReady = true;
      initSent = false;
      maybeInit();
      listen?.frameChanged();
      break;
    case "local:set":
      if (msg.value === undefined) delete local[msg.key];
      else local[msg.key] = msg.value;
      try {
        localStorage.setItem(localKey, JSON.stringify(local));
      } catch {
        // storage full or disabled; the value lives for this page only
      }
      break;
    case "shared:set": {
      if (!canWrite) return;
      const value = msg.value === undefined ? null : msg.value;
      const cid = crypto.randomUUID();
      const out: SetMessage = { t: "set", key: msg.key, value, cid };
      pending.set(cid, out);
      if (value === null) delete shared[msg.key];
      else shared[msg.key] = value;
      sendSync(out);
      break;
    }
    case "error": {
      const now = Date.now();
      if (now - lastErrorAt < 5000) return;
      lastErrorAt = now;
      fetch(`/a/${boot.artifactId}/errors`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: String(msg.message).slice(0, 2000), stack: msg.stack?.slice(0, 4000) }),
      }).catch(() => {});
      break;
    }
    case "open":
      openLink(String(msg.url));
      break;
    case "comment:new":
      drawer.compose(msg.anchor);
      break;
    case "conversation:reply":
      replyFromPage(msg);
      break;
    case "comment:open":
      drawer.open(msg.thread);
      break;
    case "anchors":
      drawer.setPlacement(msg.placed);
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

let socket: WebSocket | null = null;
let retry = 0;

function sendSync(msg: SyncClientMessage) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

/** The bar's status line (a live region). Errors show in --negative; the full text is in the title when it's cut short. */
function setStatus(text: string, tone?: "error") {
  statusEl.textContent = text;
  statusEl.title = text;
  if (tone) statusEl.dataset.tone = tone;
  else delete statusEl.dataset.tone;
}

/** One of your writes was saved: a failure still showing in the bar is out of date. */
function clearError() {
  if (statusEl.dataset.tone === "error") setStatus("");
}

function connect() {
  const ws = new WebSocket(new URL(boot.syncUrl, location.href).href.replace(/^http/, "ws"));
  socket = ws;
  ws.addEventListener("open", () => {
    retry = 0;
    setStatus("");
    for (const msg of pending.values()) ws.send(JSON.stringify(msg));
  });
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data as string) as SyncServerMessage;
    switch (msg.t) {
      case "snapshot": {
        for (const k of Object.keys(confirmedState)) delete confirmedState[k];
        Object.assign(confirmedState, msg.state);
        // Keep optimistic values that are still in flight.
        const next = { ...msg.state };
        for (const p of pending.values()) {
          if (p.value === null) delete next[p.key];
          else next[p.key] = p.value;
        }
        const changes: Record<string, JsonValue | null> = {};
        for (const k of new Set([...Object.keys(shared), ...Object.keys(next)])) {
          if (JSON.stringify(shared[k]) !== JSON.stringify(next[k])) changes[k] = next[k] ?? null;
        }
        shared = next;
        saveCache();
        snapshotReceived = true;
        if (initSent && Object.keys(changes).length) post({ t: "shared", changes });
        maybeInit();
        break;
      }
      case "set": {
        // Our own write coming back carries its cid; anything else (another person, another tab) arrives.
        const own = msg.cid !== undefined && pending.has(msg.cid);
        if (msg.cid) pending.delete(msg.cid);
        if (msg.value === null) delete confirmedState[msg.key];
        else confirmedState[msg.key] = msg.value;
        if (msg.value === null) delete shared[msg.key];
        else shared[msg.key] = msg.value;
        saveCache();
        if (initSent) post({ t: "shared", changes: { [msg.key]: msg.value }, ...(own ? {} : { remote: true }) });
        if (own) clearError();
        break;
      }
      case "rejected": {
        if (conversationPending.delete(msg.cid)) {
          // The page keeps the text in its box.
          setStatus(`Reply not saved: ${msg.reason}`, "error");
          post({ t: "conversation:result", cid: msg.cid, ok: false, reason: msg.reason });
          break;
        }
        if (pendingComments.delete(msg.cid)) {
          // A comment's text goes back into its box, so nothing typed is lost; a reaction comes off its chip.
          const what = drawer.failed(msg.cid);
          setStatus(`${what === "reaction" ? "Reaction" : "Comment"} not saved: ${msg.reason}`, "error");
          break;
        }
        const rejected = pending.get(msg.cid);
        pending.delete(msg.cid);
        setStatus(`Change not saved: ${msg.reason}`, "error");
        if (rejected) {
          // Roll the frame's optimistic value back to the last confirmed one.
          const confirmed = confirmedValue(rejected.key);
          if (confirmed === null) delete shared[rejected.key];
          else shared[rejected.key] = confirmed;
          if (initSent) post({ t: "shared", changes: { [rejected.key]: confirmed }, reverted: true });
        }
        break;
      }
      case "presence":
        rememberColours(msg.colours);
        presence = msg.viewers;
        renderPresence();
        if (initSent) post({ t: "presence", viewers: presence, colours: msg.colours });
        break;
      case "threads":
        rememberColours(msg.colours);
        drawer.setAll(msg.threads, msg.people);
        if (deepLink) {
          drawer.open(deepLink);
          deepLink = null;
        }
        break;
      case "thread": {
        rememberColours(msg.colours);
        const fromPage = msg.cid !== undefined && conversationPending.delete(msg.cid);
        const own = msg.cid !== undefined && pendingComments.delete(msg.cid);
        if (own) {
          drawer.sent(msg.cid!);
          clearError();
        }
        const before = drawer.count(msg.thread.id);
        drawer.upsert(msg.thread);
        // After the page has the reply, so it lands where it was sent from (the page cues it there).
        if (fromPage) {
          clearError();
          post({ t: "conversation:result", cid: msg.cid!, ok: true });
          break;
        }
        const last = msg.thread.comments.at(-1);
        if (!last || msg.thread.comments.length <= before) break;
        // A comment you sent lands in the drawer; one from someone else shows on it, or on the button when closed.
        const row = drawer.commentEl(last.id);
        const target = shown(row) ? row : toggle;
        if (own) cue(target, "send");
        else if (last.by !== boot.viewer.email) cue(target, "arrive");
        break;
      }
      case "version":
        if (msg.version > boot.version) showUpdated(msg.version, msg.note);
        break;
    }
  });
  ws.addEventListener("close", (event) => {
    socket = null;
    // Replies from the page that never heard back: the page keeps their text and can send again.
    for (const cid of conversationPending) post({ t: "conversation:result", cid, ok: false, reason: "The connection dropped before this was saved. Send it again once you're back online." });
    conversationPending.clear();
    if (event.code === 4003 || event.code === 4004) {
      setStatus(event.code === 4004 ? "This artifact was deleted." : "Your access changed. Reload the page.", "error");
      return;
    }
    if (pending.size) setStatus("Offline, changes will sync when reconnected", "error");
    else setStatus("Reconnecting…");
    retry = Math.min(retry + 1, 6);
    setTimeout(connect, 500 * 2 ** retry);
  });
}

// Last server-confirmed value per key, used to undo rejected optimistic writes.
const confirmedState: Record<string, JsonValue> = {};
function confirmedValue(key: string): JsonValue | null {
  return key in confirmedState ? confirmedState[key] : null;
}

function saveCache() {
  try {
    localStorage.setItem(cacheKey, JSON.stringify(shared));
  } catch {
    // ignore
  }
}

/** A newer version was saved while this page is open. */
function showUpdated(version: number, note: string) {
  let pill = document.getElementById("updated");
  // A pill already showing says so again when another version lands (a new one slides in by itself).
  if (pill) move(pill, "pop");
  else {
    pill = document.createElement("button");
    pill.id = "updated";
    pill.className = "updated-pill";
    pill.addEventListener("click", () => location.reload());
    statusEl.before(pill);
  }
  pill.textContent = "";
  const strong = document.createElement("strong");
  strong.textContent = `Updated to v${version}`;
  const rest = document.createElement("span");
  rest.textContent = note ? ` · ${note}` : "";
  const action = document.createElement("span");
  action.className = "action";
  action.textContent = "Reload";
  pill.append(strong, rest, action);
  pill.title = `Reload to see v${version}`;
}

let presenceShown = false;
function renderPresence() {
  // Your own avatar is the account/manage button; show only the others here. Elements stay put while their
  // person does (re-inserting one would replay its entrance), so only people arriving animate in.
  const wanted = new Set(presence.filter((email) => email !== boot.viewer.email));
  for (const el of presenceEl.querySelectorAll<HTMLElement>(".avatar")) {
    if (wanted.has(el.dataset.email!)) wanted.delete(el.dataset.email!);
    else el.remove();
  }
  // The people already here when the page opened are shown, not announced: only later arrivals animate in.
  if (presenceShown) presenceEl.classList.add("live");
  presenceShown = true;
  for (const email of wanted) {
    const el = document.createElement("span");
    el.className = "avatar ghosted";
    el.style.setProperty("--who", whoColor(email));
    el.dataset.email = email;
    el.title = `Viewing now: ${email}`;
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", `Viewing now: ${email}`);
    el.textContent = email.slice(0, 1).toUpperCase();
    presenceEl.append(el);
  }
}

connect();

/**
 * Open a link the artifact asked for. Artifact code is untrusted and a URL can carry whatever it read (your
 * email, shared state), so leaving the site asks first; links within this site just open. A site you've said
 * yes to is remembered in this workspace on this device (this origin's storage), so links to it (GitHub's, with their #L12 and ?tab=) stop asking. A
 * long link to it (where something read from the page could hide, in its path, query or fragment) still
 * asks, in full. This deployment's own sites (the apex and every workspace) are never remembered: their
 * sign-in, consent and billing pages could act on the viewer, so links there ask every time.
 */
const TRUSTED_KEY = "art:trusted-sites";
const TRUSTED_MAX = 100;
const CARRIES_A_LOT = 240;
const apexHost = new URL(boot.apex).hostname;
const ourSite = (host: string) => host === apexHost || host.endsWith(`.${apexHost}`);
function trustedSites(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(TRUSTED_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((h): h is string => typeof h === "string") : [];
  } catch {
    return [];
  }
}
function trustSite(origin: string) {
  // Newest last; the oldest go past the limit.
  const sites = [...trustedSites().filter((h) => h !== origin), origin].slice(-TRUSTED_MAX);
  try {
    localStorage.setItem(TRUSTED_KEY, JSON.stringify(sites));
  } catch {
    // storage blocked or full: the answer lasts for this page only
  }
  pageTrusted.add(origin);
}
const pageTrusted = new Set<string>();
function openLink(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return;
  // Another artifact or the list in this workspace just opens, as on any page. Anything else here (sign-in,
  // switching account, consent) could act on the viewer, so it asks every time.
  if (url.origin === location.origin && /^\/(a\/[a-z0-9]+\/?)?$/.test(url.pathname)) {
    location.assign(url.href);
    return;
  }
  const own = url.origin === location.origin || ourSite(url.hostname);
  // Trust is per origin: saying yes to https://github.com doesn't also trust http://github.com.
  const trusted = !own && (pageTrusted.has(url.origin) || trustedSites().includes(url.origin));
  const carriesALot = url.pathname.length + url.search.length + url.hash.length > CARRIES_A_LOT;
  if (!trusted || carriesALot) {
    const shown = url.href.length > 1000 ? `${url.href.slice(0, 1000)}… (${url.href.length} characters in all)` : url.href;
    const remember = !own && !trusted ? `\n\nYou won't be asked again for ${url.host} in this workspace on this device.` : "";
    if (!confirm(`This page wants to open a link on ${url.host}:\n\n${shown}${remember}\n\nOpen it?`)) return;
    if (!own && !trusted) trustSite(url.origin);
  }
  if (url.origin === location.origin) location.assign(url.href);
  else window.open(url.href, "_blank", "noopener,noreferrer");
}
