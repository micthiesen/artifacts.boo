// Contract between the Worker, the shell page (parent window) and the sandboxed
// artifact frame. The frame has an opaque origin and no network access; every
// capability it has arrives over postMessage from the shell.

import type { Cmd } from "./keys.ts";

export type Role = "owner" | "edit" | "view";

export type Viewer = {
  /** Verified email, or null for an anonymous viewer of a public artifact. */
  email: string | null;
  role: Role;
};

export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };

/** Frame -> shell. */
export type FrameMessage =
  | { t: "ready" }
  | { t: "local:set"; key: string; value: JsonValue | undefined }
  | { t: "shared:set"; key: string; value: JsonValue | undefined }
  | { t: "error"; message: string; stack?: string }
  /** Render check only: something a reader would trip over that isn't an error (labels that crowd). */
  | { t: "warning"; message: string }
  /** Render check only: this scene (by title) couldn't start WebGL, so nothing is known about it. */
  | { t: "undrawn"; scene: string }
  | { t: "open"; url: string }
  /** The viewer chose "Comment" on a selection or element. */
  | { t: "comment:new"; anchor: Anchor }
  /** The viewer clicked highlighted text belonging to a thread. */
  | { t: "comment:open"; thread: string }
  /** Where each thread's anchor landed, in document order. */
  | { t: "anchors"; placed: PlacedAnchor[] }
  /** Listen: the page's readable text, in reading order, one unit per block; `start` is the first unit on screen. */
  | { t: "speak:units"; units: SpeakUnit[]; start: number }
  /** Listen: the viewer tapped a block while listening; start reading there. */
  | { t: "speak:jump"; i: number }
  /** Listen: the page re-rendered under the reading (the marked text is gone); collect it again. */
  | { t: "speak:stale" }
  /** Listen: the reader scrolled by hand (Follow off) or tapped a paragraph to read from (Follow on). */
  | { t: "speak:follow"; on: boolean }
  /**
   * A key command for the shell (src/shared/keys.ts): help, go to, the drawer, Listen. `yank` carries the
   * block's fragment (`arg`) or the selected text (`text`) to copy.
   */
  | { t: "key"; cmd: Cmd; count?: number; arg?: string; text?: string }
  /**
   * A site's published page only (src/kit/viewport.ts): the page's content height, so the shell makes the frame
   * that tall and its own page scrolls instead of the frame. Sent again whenever it changes.
   */
  | { t: "page:height"; px: number }
  /** With page:height: scroll the shell's page, by `by` px or so that the frame's client y `to` is at the top of what's visible. */
  | { t: "page:scroll"; by?: number; to?: number; smooth?: boolean }
  /**
   * A reply to the page's conversation (a support request's page only: ShellBoot.conversation). The shell sends it
   * to that one thread as the viewer and answers conversation:result; anywhere else it is ignored. `internal`: an
   * operator's internal note instead, which the shell saves to the request's record, never to the thread.
   */
  | { t: "conversation:reply"; cid: string; text: string; internal?: boolean };

/**
 * The internal part of a support request, for operators only: the Worker puts it in the page's boot only when the
 * viewer is one (ShellBoot.caseInternal), so the person who sent the request never receives it.
 */
export type CaseInternal = {
  number: number;
  status: string;
  resolution: string | null;
  waiting: "us" | "customer" | "closed";
  reporter: string;
  workspace: string | null;
  /** Internal notes, oldest first. `by` is "agent" (the operator's assistant) or an operator's address. */
  notes: { at: string; by: string; text: string }[];
  plan: string | null;
  log: { at: string; actor: string; event: string }[];
  fix: { summary?: string; version?: string; commit?: string; pr?: string } | null;
  error: string | null;
  duplicateOf: number | null;
  duplicates: number[];
};

/**
 * A support request's conversation as its page shows it: the one thread the Worker named, with the names to show.
 * Only the shell of a request's page sends it (ShellBoot.conversation); no other page's frame gets comments.
 */
export type ConversationView = {
  /** Operators only: the request's internal notes and record, shown in the page beside the conversation. */
  internal?: CaseInternal;
  comments: { id: string; by: string; name: string; text: string; at: string; reactions?: { emoji: string; by: string[] }[] }[];
  /** The viewer may reply (signed in). */
  canReply: boolean;
  /** The viewer, for "You". */
  me: string | null;
};

/** One block of the page as Listen reads it; `i` names the element in the frame, `h` the heading it sits under. */
export type SpeakUnit = { i: number; text: string; h?: string };

/** A data file kept updated by artifact_source: when it last arrived (null: never), and whether it has stopped arriving. */
export type Feed = { path: string; at: string | null; stopped?: boolean };

/** Shell -> frame. */
export type ShellMessage =
  | {
      t: "init";
      viewer: Viewer;
      /** This artifact's browser-local values for this viewer. */
      local: Record<string, JsonValue>;
      /** Current shared state snapshot. */
      shared: Record<string, JsonValue>;
      /** Emails currently viewing (presence). */
      presence: string[];
      theme: "light" | "dark";
      /** Artifacts linking here that this viewer can open, for the "Linked from" footer and <Collection>. */
      backlinks?: Backlink[];
      /** Titles of the artifacts this one links to (that this viewer can open), by id, so links can read as titles. */
      linkTitles?: Record<string, string>;
      /** How fresh the page's live data files are. */
      feeds?: Feed[];
      /** The viewer turned Sounds on for this device. */
      sounds?: boolean;
      /** Members' stored avatar colours (palette indexes, src/shared/who.ts) by email. */
      colours?: Record<string, number>;
      /** Vim-style keys are on for this device (absent: on). */
      keys?: boolean;
    }
  /** `remote`: someone else (or another tab) made these changes, so the page shows them arriving. */
  | { t: "shared"; changes: Record<string, JsonValue | null>; remote?: boolean; reverted?: boolean }
  | { t: "sounds"; on: boolean }
  | { t: "presence"; viewers: string[]; colours?: Record<string, number> }
  | { t: "theme"; theme: "light" | "dark" }
  /** Threads to highlight (open ones; resolved ones are not drawn). */
  | { t: "threads"; threads: { id: string; anchor: Anchor | null; active?: boolean }[]; canComment: boolean }
  /** Scroll a thread's anchor into view and flash it. */
  | { t: "focus"; thread: string }
  /** Scroll to a section: an element id or a heading's slug (the page's URL #fragment). `or` is a second name to try when the page has nothing by the first. */
  | { t: "scroll"; target: string; or?: string }
  /** Mark blocks that changed since the viewer's last visit (empty clears). */
  | { t: "changes"; blocks: string[] }
  | { t: "print"; title: string; meta: string }
  /** Listen: collect the page's readable text (the frame answers speak:units). */
  | { t: "speak:collect" }
  /** Listen: mark the block being read (null clears). */
  | { t: "speak:at"; i: number | null }
  /** Listen: the word about to be heard, [start, end) in unit `i`'s text; the wisp hops there (null: none, it stays put). */
  | { t: "speak:word"; i: number | null; start: number; end: number }
  /** Listen: what the voice is doing, so the wisp tracks words or floats. */
  | { t: "speak:state"; state: "playing" | "waiting" | "resting" }
  /** Listen: Follow (scrolling to keep the reading in view) turned on or off in the tray. */
  | { t: "speak:follow"; on: boolean }
  | { t: "speak:mode"; on: boolean }
  /** A page command pressed while the shell had focus (src/shared/keys.ts). */
  | { t: "key"; cmd: Cmd; count: number }
  /** Keys turned on or off in the account menu. */
  | { t: "keys"; on: boolean }
  /**
   * Answer to page:height: the band of the frame on screen, in the frame's own coordinates, whenever the page
   * scrolls or resizes. `user`: the reader moved the page by hand outside the frame just now.
   */
  | { t: "viewport"; top: number; height: number; user?: boolean }
  /** A support case's page only: its conversation, whenever it changes. */
  | { t: "conversation"; conversation: ConversationView }
  /** What became of a conversation:reply: saved, or refused (offline, too long) with why, so the text can be kept. */
  | { t: "conversation:result"; cid: string; ok: boolean; reason?: string };

/** Shell <-> Worker sync WebSocket (one per open artifact tab). */
export type SyncClientMessage =
  | { t: "set"; key: string; value: JsonValue | null; cid: string }
  /** New thread (no `thread`) or a reply. */
  | { t: "comment"; cid: string; thread?: string; anchor?: Anchor | null; text: string }
  | { t: "resolve"; cid: string; thread: string; resolved: boolean }
  | { t: "comment:delete"; cid: string; comment: string }
  /** Add (`on`) or take back your own reaction to a comment. */
  | { t: "react"; cid: string; comment: string; emoji: string; on: boolean }
  /** The viewer has read comments up to this event seq. */
  | { t: "read"; seq: number };

export type SyncServerMessage =
  | { t: "snapshot"; seq: number; state: Record<string, JsonValue> }
  | { t: "set"; key: string; value: JsonValue | null; seq: number; by: string | null; cid?: string }
  | { t: "rejected"; cid: string; reason: string }
  | { t: "presence"; viewers: string[]; colours?: Record<string, number> }
  | { t: "threads"; threads: Thread[]; people: Person[]; colours?: Record<string, number> }
  | { t: "thread"; thread: Thread; cid?: string; colours?: Record<string, number> }
  | { t: "ack"; cid: string }
  | { t: "version"; version: number; note: string };

/**
 * Where a comment points. `block` is a stable block id from the compiled MDX
 * (`data-b`), `row` a table row key inside it, and `quote` the selected text
 * with some context (W3C TextQuoteSelector). Any part may be missing: a block
 * without a quote is a whole-element comment, a quote without a block is
 * matched anywhere on the page.
 *
 * `target` is an id the artifact's own code gave one of its items
 * (`data-comment-target`, from `Commentable` or `useCommentTarget`). It is
 * found by that id alone, so the thread follows the item through reordering
 * and rewording; a quote with it is looked for inside the item only.
 */
export type Anchor = {
  block?: string;
  row?: string;
  target?: string;
  quote?: { exact: string; prefix: string; suffix: string };
  /** Short label for element anchors without text ("Chart", "Table row Forgejo"). */
  label?: string;
  /** What the comment is on, and how like it (0 to 1) the nearest other text on the page was when it was made: what finding it again after a rewording goes by (src/kit/annotate.ts). */
  kind?: AnchorKind;
  rival?: number;
};
export const ANCHOR_KINDS = ["text", "heading", "cell", "code"] as const;
export type AnchorKind = (typeof ANCHOR_KINDS)[number];

/** anchored: found as written; outdated: its text changed (found reworded, or only its block is left); orphaned: gone. */
export type AnchorStatus = "anchored" | "outdated" | "orphaned";

/** Where one thread landed. `label` is what a comment target is called on the page now. */
export type PlacedAnchor = { id: string; status: AnchorStatus; label?: string };
export const ANCHOR_TARGET_MAX = 120;
export const ANCHOR_LABEL_MAX = 120;

/**
 * The reactions a comment can get, with the name read out for each. A fixed set drawn by the system's
 * emoji font: a free choice would need a picker and its data in the shell.
 */
export const REACTIONS: Record<string, string> = { "👍": "Thumbs up", "❤️": "Heart", "🎉": "Celebrate", "😄": "Laugh", "👀": "Looking", "✅": "Done" };

export type ThreadComment = {
  id: string;
  /** Email, or "agent" for replies posted through MCP. */
  by: string;
  text: string;
  at: string;
  seq: number;
  /** In the order of REACTIONS; only those someone gave. */
  reactions?: { emoji: string; by: string[] }[];
};

export type Thread = {
  id: string;
  anchor: Anchor | null;
  /** Version the thread was started on. */
  version: number;
  by: string;
  at: string;
  resolved: { by: string; at: string } | null;
  /** Version that addressed it, when an agent edit listed it in `resolves`. */
  addressedIn?: number;
  comments: ThreadComment[];
};

export type Person = { email: string; name: string | null };

/** What changed since this viewer last opened the artifact (shell banner). */
export type SinceLastVisit = {
  fromVersion: number;
  at: string;
  versions: { version: number; note: string; at: string }[];
  changedBlocks: string[];
  removedHeadings: string[];
};

/**
 * The frame document the Worker serves for one artifact version. The kit's
 * runtime module reads this from `<script type="application/json" id="art-boot">`.
 */
export type FrameBoot = {
  artifactId: string;
  version: number;
  /** Import-map specifier of the entry module, e.g. "@art/index.mdx". */
  entry: string;
  /** Contents of data/*.json files keyed by path, e.g. { "data/repos.json": [...] }. */
  data: Record<string, JsonValue>;
  title: string;
  /**
   * Render check: the frame is loaded top-level by a headless browser. It boots
   * without a shell, records errors in `window.__artErrors`, and sets
   * `<pre id="art-check">{status, errors, warnings, textLength}</pre>` once the first render settles.
   */
  check?: boolean;
  /** Uploaded files by path ("assets/logo.png") -> short-lived URL. */
  assets?: Record<string, string>;
  /** On its workspace's site (and in the capture of its static copy): a Markdown page opens with its title, and a post with its date. */
  site?: { date?: string };
};

export const SHARED_VALUE_MAX_BYTES = 64 * 1024;
export const SHARED_STATE_MAX_BYTES = 4 * 1024 * 1024;

/** Embedded in the shell page as `<script type="application/json" id="shell-boot">`. */
export type ShellBoot = {
  artifactId: string;
  title: string;
  version: number;
  frameUrl: string;
  syncUrl: string;
  viewer: Viewer;
  /** Present when the artifact changed since this viewer's last visit. */
  since?: SinceLastVisit;
  /** Comments posted by others after the viewer last read them. */
  readSeq?: number;
  /** Notification level for this artifact (signed-in viewers). */
  watch?: WatchLevel;
  /** Pinned to the top of this viewer's own list (absent for link-only sessions, which have no list). */
  pinned?: boolean;
  /** Set when the owner archived the artifact. */
  archivedAt?: string;
  /** Owners and admins, when the workspace has a site: where this artifact stands on it. */
  site?: SiteOverview;
  /** The viewer came by a sign-in link and could publish the draft on screen once signed in with their email. */
  siteSignIn?: boolean;
  /** Origin of the apex, where account settings live. */
  apex: string;
  backlinks?: Backlink[];
  linkTitles?: Record<string, string>;
  feeds?: Feed[];
  /** The viewer is a member of this workspace (not just a guest). */
  member: boolean;
  /** The viewer is a workspace admin (approves live-data hosts). */
  admin: boolean;
  /** The session came from a presigned link: it opens this artifact only. */
  scoped: boolean;
  /** Members' stored avatar colours (palette indexes, src/shared/who.ts) by email. */
  colours?: Record<string, number>;
  /**
   * A support case's page: its conversation's thread id. The shell shows that one thread inside the page as well as
   * in the drawer, and relays the page's replies to it. Set by the Worker only on a case's own page in the support
   * workspace, whose source the service writes; on every other page the frame gets no comments, as before.
   */
  conversation?: string;
  /** A support request's page, for an operator only: its internal notes and record. */
  caseInternal?: CaseInternal;
};

export type WatchLevel = "all" | "participating" | "mute";

/** What the artifact page's Site controls start from: the site's address, this artifact's place on it, and what a first publish would use. */
export type SiteOverview = { url: string; state: SiteState | null; suggested: { slug: string; date: string }; proposal?: SiteProposal };

/**
 * What an agent suggested for an artifact's first publish. It publishes nothing: the publish dialog starts
 * from it, and the person there confirms or changes it. Gone once the artifact has an address.
 */
export type SiteProposal = { kind?: SiteKind; slug?: string; date?: string };

/** What a site's post page starts from (src/worker/site-pages.ts, src/shell/site.ts). */
export type SiteBoot = {
  artifactId: string;
  title: string;
  version: number;
  frameUrl: string;
  /** The apex, where Listen's voice is fetched from. */
  apex: string;
  /** Shared state as it was when the page was published, without anyone's answers. */
  shared: Record<string, JsonValue>;
  /** Published artifacts' addresses by id, so links between them stay on the site. */
  links: Record<string, string>;
  /** Sent once to /_read after the page has been on screen for a while (src/worker/site-views.ts); absent for a bot or a HEAD. */
  read?: string;
};

/** On-screen time (summed while the tab is visible) after which a site's post or page counts as read. */
export const READ_AFTER_MS = 15_000;

/** A published artifact is a post (/posts/<slug>/) or a page (/<slug>/) of its workspace's site. */
export type SiteKind = "post" | "page";

/**
 * What every id in a stored article starts with ("h-setup" for a heading the page calls "setup"). The post
 * page's own ids never start with it, so nothing an article contains can stand in for a part of the page.
 */
export const ARTICLE_ID_PREFIX = "h-";

/** Where an artifact stands on its workspace's site, as its owner (and their agent) sees it. */
export type SiteState = {
  kind: SiteKind;
  slug: string;
  /** False once unpublished: the address stays this artifact's, but nothing is served there. */
  live: boolean;
  url: string;
  /** The version on the site (or the last one that was, once unpublished). */
  version: number;
  /** First published, date only (YYYY-MM-DD). */
  date: string;
  publishedAt: string;
  title: string;
  description: string;
  /** The artifact has a newer version, title or description than the one on the site. */
  unpublishedChanges: boolean;
  /** The static copy for readers without JavaScript and for feeds: saved, on its way, or given up on (with why). */
  staticCopy: "saved" | "pending" | "failed";
  staticNote?: string;
};

/** An open artifact that links to this one, newest change first. */
export type Backlink = { id: string; title: string; description?: string; updatedAt?: string };
