// Sites: a workspace's published artifacts on its own domain. The pieces that
// don't need the workspace's database: addresses, what a visitor's frame may
// see of shared state, the static copy of a published page (captured in a
// headless browser, then cut down to plain article HTML), and the feed and
// sitemap. The workspace (hub.ts) stores what is published; index.ts routes it.
import { signToken } from "./session.ts";
import { SCREENSHOT_VIEWPORT, type CheckEnv } from "./check.ts";
import { ARTICLE_ID_PREFIX, type JsonValue, type SiteKind } from "../shared/protocol.ts";

export type { SiteKind, SiteState } from "../shared/protocol.ts";

export type SiteSettings = { title: string; description: string; author: string; credit: boolean };

/** One published artifact as lists show it. */
export type SiteEntry = {
  id: string;
  kind: SiteKind;
  slug: string;
  version: number;
  /** First published, date only (YYYY-MM-DD); the owner can set it, so an imported post keeps its date. */
  date: string;
  publishedAt: string;
  title: string;
  description: string;
};

export const SITE_SLUG_MAX = 80;
export const SITE_TEXT_MAX = 300;
/** The static copy of one page; a bigger one isn't kept (the live page still works). */
export const ARTICLE_MAX_BYTES = 300 * 1024;
/** Shared state a visitor's frame starts from. */
export const SITE_STATE_MAX_BYTES = 256 * 1024;
export const FEED_ITEMS = 50;
/** Full text goes into the feed until it is about this big; later items carry their summary only. */
const FEED_CONTENT_BYTES = 1024 * 1024;

/**
 * Page addresses the site itself uses (or that old links and crawlers expect), so no page can take them.
 * Posts live under /posts/ and can't collide.
 */
export const RESERVED_PAGE_SLUGS = new Set([
  "posts", "feed", "feed.xml", "rss", "rss.xml", "atom.xml", "sitemap.xml", "sitemap-index.xml", "robots.txt", "frame", "asset", "assets", "og", "kit", "static", "demo",
  "api", "a", "s", "login", "logout", "auth", "authorize", "oauth", "mcp", "healthz", "me", "settings", "archived", "archive", "switch", "admin", "favicon.ico",
  "manifest.webmanifest", "sw.js", "index.html", "404", "well-known",
]);

export function validSiteSlug(slug: string): boolean {
  return slug.length <= SITE_SLUG_MAX && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}

/** A title as an address: "What I learned (2026)" is what-i-learned-2026. */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SITE_SLUG_MAX)
    .replace(/-+$/g, "");
  return slug || "untitled";
}

export function sitePath(kind: SiteKind, slug: string): string {
  return kind === "post" ? `/posts/${slug}/` : `/${slug}/`;
}

export function validDate(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}

/** A hostname a site can be served on: lowercase DNS labels, at least two of them. */
export function validSiteHost(host: string): boolean {
  return host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(host);
}

const EMAIL_LIKE = /[^\s"'<>@/\\]+@[^\s"'<>@/\\]+\.[^\s"'<>@/\\]+/;

/**
 * The shared state a site visitor's frame gets: a copy from when the page was published, without anything that
 * names a person. People's answers (votes, approvals, form responses, comments, reactions) are stored under
 * or stamped with their email, so every key that carries an address is left out.
 */
export function publicState(state: Record<string, JsonValue>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  let size = 0;
  for (const [key, value] of Object.entries(state)) {
    const json = JSON.stringify(value);
    if (EMAIL_LIKE.test(key) || EMAIL_LIKE.test(json)) continue;
    size += key.length + json.length;
    if (size > SITE_STATE_MAX_BYTES) return {};
    out[key] = value;
  }
  return out;
}

// ---- the static copy ----------------------------------------------------------------

export type Capture = { content: string; screenshot?: string } | { rateLimited: true } | { failed: string };

/**
 * Loads the published version's frame in the headless browser (check mode, like a render check) and returns
 * the rendered document and a screenshot. The token names the site copy (s), so the frame serves the pinned
 * build and its pinned files whatever the artifact's current version is by then.
 */
export async function captureSite(env: CheckEnv, origin: string, id: string, version: number, workspace: string): Promise<Capture> {
  if (!env.BROWSER) return { failed: "no browser binding" };
  const token = await signToken(env.SESSION_SECRET, "frame", 120, { id, w: workspace, c: true, s: true, j: crypto.randomUUID() });
  let res: Response;
  try {
    res = await env.BROWSER.quickAction("snapshot", {
      url: `${origin}/frame/${id}?v=${version}&check=1&t=${encodeURIComponent(token)}`,
      formats: ["content", "screenshot"],
      screenshotOptions: { type: "jpeg", quality: 60 },
      waitForSelector: { selector: "#art-check", timeout: 15000 },
      gotoOptions: { waitUntil: "networkidle0", timeout: 20000 },
      waitForTimeout: 1500,
      viewport: SCREENSHOT_VIEWPORT,
      cacheTTL: 0,
    });
  } catch (err) {
    return { failed: `browser unavailable: ${(err as Error).message}` };
  }
  const body = (await res.json().catch(() => null)) as
    | { success: true; result: { content?: string; screenshot?: string } }
    | { success: false; errors?: { message?: string }[] }
    | null;
  if (res.status === 429) return { rateLimited: true };
  if (!res.ok || !body || !body.success) {
    const reason = (body && !body.success && body.errors?.[0]?.message) || `HTTP ${res.status}`;
    return /rate limit/i.test(reason) ? { rateLimited: true } : { failed: `browser capture failed: ${reason}` };
  }
  const content = body.result.content ?? "";
  if (!/<pre id="art-check"/.test(content)) return { failed: "the page didn't finish rendering" };
  return { content, screenshot: body.result.screenshot };
}

/**
 * Removed with everything inside: nothing a reader of plain HTML could use, or anything that could run or load.
 * The first row is every element whose content a parser reads as raw text rather than markup: unwrapping one
 * would write that text out as markup.
 */
const DROPPED = new Set([
  "script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext", "listing", "template",
  "frame", "frameset", "object", "embed", "applet", "canvas", "video", "audio", "source", "track", "map", "area",
  "button", "input", "select", "option", "optgroup", "form", "dialog", "nav", "link", "meta", "base", "head", "math", "slot", "portal", "datalist", "progress", "meter",
]);
/** Kept as they are, with only the attributes listed. */
const KEPT: Record<string, string[]> = {
  h1: ["id"], h2: ["id"], h3: ["id"], h4: ["id"], h5: ["id"], h6: ["id"],
  p: [], ul: [], ol: ["start"], li: [], blockquote: [], pre: [], code: [], br: [], hr: [],
  em: [], strong: [], b: [], i: [], u: [], s: [], del: [], ins: [], sub: [], sup: [], kbd: [], mark: [], small: [], cite: [], q: [], abbr: ["title"], time: ["datetime"],
  table: [], thead: [], tbody: [], tfoot: [], tr: [], th: ["colspan", "rowspan", "scope"], td: ["colspan", "rowspan"], caption: [],
  figure: [], figcaption: [], dl: [], dt: [], dd: [], details: [], summary: [],
  a: ["href"], img: ["src", "alt", "width", "height"],
};
/** Containers that become a bare div, so their text stays its own block. */
const BLOCKS = new Set(["div", "section", "article", "main", "header", "footer", "aside", "address", "hgroup", "fieldset", "legend", "center", "search", "menu"]);
/** Wrappers that go while what they hold stays. Any element in none of these lists is removed with its content. */
const UNWRAPPED = new Set(["span", "label", "font", "bdi", "bdo", "data", "dfn", "var", "samp", "output", "picture", "ruby", "rt", "rp", "tt", "big", "strike", "nobr", "acronym", "wbr"]);

/** The rewriter's element as the Workers runtime (and Bun) give it; the DOM's own Element type shadows it here. */
type RewriterElement = {
  tagName: string;
  readonly attributes: IterableIterator<[string, string]>;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): unknown;
  removeAttribute(name: string): unknown;
  remove(): unknown;
  removeAndKeepContent(): unknown;
  replace(content: string, options?: { html?: boolean }): unknown;
  onEndTag(handler: () => void): void;
};
type RewriterText = { readonly text: string; remove(): unknown; replace(content: string, options?: { html?: boolean }): unknown };

const SAFE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,80}$/;
/** An address on the site itself: a post or a page, as sitePath writes them. */
const SITE_PATH = /^\/(?:posts\/)?[a-z0-9]+(?:-[a-z0-9]+)*\/(?:#[A-Za-z][A-Za-z0-9_-]{0,80})?$/;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** Text and attribute values arrive as written (their entities still entities): only a bare bracket needs writing as one. */
const noBrackets = (s: string) => s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** An article id as stored: under the prefix that keeps it apart from the post page's own ids. One that already has it is left alone, so a stored article reads back as itself. */
const articleId = (id: string) => (id.startsWith(ARTICLE_ID_PREFIX) ? id : `${ARTICLE_ID_PREFIX}${id}`);

export type ArticleLinks = {
  /** The public address for an uploaded file ("assets/photo.webp"), or null when it wasn't published. */
  asset(path: string): string | null;
  /** The site address of another artifact, or null when it isn't on the site. */
  artifact(id: string): string | null;
};

/** Every tag a stored article may contain, with the attributes each may carry. */
const ARTICLE_TAGS: Record<string, string[]> = { ...KEPT, div: [], img: [...KEPT.img, "loading"] };
const ARTICLE_TAG = /<(\/?)([a-z][a-z0-9]*)((?: [a-z]+="[^"<>]*")*) ?\/?>/y;
/** An end tag, doctype or comment-like token that isn't one of ours: it goes, and it holds no content. */
const STRAY_TOKEN = /<[/!?][^<>]*>/y;
const VOID_TAGS = new Set(["br", "hr", "img"]);
const ARTICLE_URL = /^(?:#|\/(?!\/)|https?:\/\/|mailto:)/i;

/**
 * The last word on what an article contains. The rewriter's output is read again as plain text and rebuilt
 * from only the tags this file writes, exactly as it writes them: a kept name, its kept attributes, an address
 * that can't run. So what is stored doesn't depend on the rewriter's parser having read the input the way a
 * browser will read the output. A start tag that isn't ours means it didn't, and nothing is kept (null).
 * Wrappers left with nothing in them go too.
 */
function settleArticle(html: string): string | null {
  const out: string[] = [];
  const open: Record<string, number> = {};
  // Runs of blank lines close up, except in code.
  const text = (more: string) => {
    const last = out[out.length - 1];
    const whole = last !== undefined && last[0] !== "<" ? out.pop() + more : more;
    out.push(open.pre ? whole : whole.replace(/\n{3,}/g, "\n\n"));
  };
  let at = 0;
  for (;;) {
    const lt = html.indexOf("<", at);
    if (lt !== at) text(html.slice(at, lt < 0 ? undefined : lt).replace(/>/g, "&gt;"));
    if (lt < 0) break;
    ARTICLE_TAG.lastIndex = lt;
    const tag = ARTICLE_TAG.exec(html);
    const attributes = tag && Object.hasOwn(ARTICLE_TAGS, tag[2]) ? ARTICLE_TAGS[tag[2]] : null;
    if (tag && attributes && !tag[1]) {
      for (const [, name, value] of tag[3].matchAll(/ ([a-z]+)="([^"<>]*)"/g)) {
        if (!attributes.includes(name) || ((name === "href" || name === "src") && !ARTICLE_URL.test(value))) return null;
      }
      out.push(`<${tag[2]}${tag[3]}>`);
      if (!VOID_TAGS.has(tag[2])) open[tag[2]] = (open[tag[2]] ?? 0) + 1;
      at = ARTICLE_TAG.lastIndex;
      continue;
    }
    // An end tag is kept for the start tag it closes; one that closes nothing goes.
    if (tag && attributes && !tag[3] && open[tag[2]]) {
      open[tag[2]]--;
      const before = out.length - (out[out.length - 1].trim() ? 1 : 2);
      if (tag[2] === "div" && out[before] === "<div>") out.length = before;
      else out.push(`</${tag[2]}>`);
      at = ARTICLE_TAG.lastIndex;
      continue;
    }
    STRAY_TOKEN.lastIndex = lt;
    if (STRAY_TOKEN.test(html)) at = STRAY_TOKEN.lastIndex;
    else if (/[A-Za-z/!?]/.test(html[lt + 1] ?? "")) return null;
    else {
      text("&lt;");
      at = lt + 1;
    }
  }
  return out.join("");
}

/**
 * The rendered frame document as plain article HTML: headings, paragraphs, lists, tables, links, images, code
 * and quotes, with no scripts, styles, classes, handlers or frames. Images point at their public addresses;
 * links to other artifacts point at the site when they are on it and are plain text when they aren't.
 * A heading keeps its id (or takes its block's name, which is what a link within the page names), and those
 * ids and the links to them carry ARTICLE_ID_PREFIX.
 * Feeding the result back in (inside a #root) returns it unchanged.
 * Returns null when nothing readable is left or the result is too big to keep.
 */
export async function sanitizeArticle(content: string, links: ArticleLinks): Promise<string | null> {
  let inRoot = false;
  let rootSeen = false;
  // A figure's picture sits inside the button that enlarges it: inside a button only images are kept.
  let inButton = 0;
  const href = (raw: string | null): string | null => {
    const value = (raw ?? "").trim();
    if (!value) return null;
    if (value.startsWith("#")) {
      const id = articleId(value.slice(1));
      return SAFE_ID.test(id) ? `#${id}` : null;
    }
    const local = /^(?:https?:\/\/[^/]+)?\/a\/(a[a-z0-9]{12})\/?(#[A-Za-z][A-Za-z0-9_-]{0,80})?$/.exec(value);
    if (local) {
      const to = links.artifact(local[1]);
      return to ? `${to}${local[2] ?? ""}` : null;
    }
    if (SITE_PATH.test(value)) return value;
    return /^(https?:\/\/|mailto:)/i.test(value) && value.length <= 2000 ? value : null;
  };
  const rewriter = new HTMLRewriter()
    .on("*", {
      element(raw) {
        const el = raw as unknown as RewriterElement;
        const tag = el.tagName.toLowerCase();
        if (!inRoot) {
          if (!rootSeen && el.getAttribute("id") === "root") {
            rootSeen = true;
            inRoot = true;
            el.onEndTag(() => {
              inRoot = false;
            });
            el.removeAndKeepContent();
          } else if (tag === "html" || tag === "body") el.removeAndKeepContent();
          else el.remove();
          return;
        }
        if (tag === "button" && el.getAttribute("aria-hidden") !== "true" && !el.hasAttribute("hidden")) {
          inButton++;
          el.onEndTag(() => {
            inButton--;
          });
          return void el.removeAndKeepContent();
        }
        if (inButton && tag !== "img") return void el.remove();
        // data-site-head: the title the frame opens a site's page with isn't part of the article (the page and the feed show their own).
        if (DROPPED.has(tag) || el.getAttribute("aria-hidden") === "true" || el.hasAttribute("hidden") || el.hasAttribute("data-site-head")) return void el.remove();
        if (tag === "svg") {
          // A diagram or chart: its description stands in for it.
          const label = el.getAttribute("role") === "img" ? (el.getAttribute("aria-label") ?? "").trim() : "";
          if (label) el.replace(`<p><em>${esc(label.slice(0, 500))}</em></p>`, { html: true });
          else el.remove();
          return;
        }
        const kept = Object.hasOwn(KEPT, tag) ? KEPT[tag] : null;
        if (!kept) {
          if (BLOCKS.has(tag)) {
            for (const [name] of [...el.attributes]) el.removeAttribute(name);
            el.tagName = "div";
          } else if (UNWRAPPED.has(tag)) el.removeAndKeepContent();
          else el.remove();
          return;
        }
        let link: string | null = null;
        let src: string | null = null;
        if (tag === "a") {
          link = href(el.getAttribute("href"));
          if (!link) return void el.removeAndKeepContent();
        }
        if (tag === "img") {
          const path = /\/(assets\/[A-Za-z0-9_][A-Za-z0-9_./-]*)(?:\?|$)/.exec(el.getAttribute("src") ?? "")?.[1];
          src = path ? links.asset(path) : null;
          if (!src) return void el.remove();
        }
        // The tag is written again from its name and each kept attribute, so it leaves in one form whatever form it came in.
        el.tagName = tag;
        const had = [...el.attributes];
        for (const [name] of had) el.removeAttribute(name);
        const wrote = new Set<string>();
        for (const [name, given] of had) {
          if (!kept.includes(name) || wrote.has(name)) continue;
          const value = name === "href" ? link! : name === "src" ? src! : name === "id" ? articleId(given) : given;
          const ok = name === "id" ? SAFE_ID.test(value) : name === "width" || name === "height" || name === "start" || name === "colspan" || name === "rowspan" ? /^\d{1,5}$/.test(value) : value.length <= 2000;
          if (!ok) continue;
          wrote.add(name);
          el.setAttribute(name, noBrackets(value));
        }
        // A heading written in Markdown is named by its block (data-b), which is what links within the page point at.
        const block = kept.includes("id") && !wrote.has("id") ? had.find(([name]) => name === "data-b")?.[1] : undefined;
        if (block && SAFE_ID.test(articleId(block))) el.setAttribute("id", articleId(block));
        if (src) {
          if (!wrote.has("alt")) el.setAttribute("alt", "");
          el.setAttribute("loading", "lazy");
        }
      },
    })
    .onDocument({
      comments(c) {
        c.remove();
      },
      // Everything outside the root goes. Inside, no text leaves holding a bracket, however the parser came by it.
      text(raw) {
        const t = raw as unknown as RewriterText;
        if (!inRoot || inButton) t.remove();
        else if (/[<>]/.test(t.text)) t.replace(noBrackets(t.text), { html: true });
      },
    });
  const settled = settleArticle(await rewriter.transform(new Response(content)).text());
  if (settled === null) return null;
  const html = settled.trim();
  if (!html.replace(/<[^>]+>/g, "").trim() && !/<img /.test(html)) return null;
  return new TextEncoder().encode(html).byteLength > ARTICLE_MAX_BYTES ? null : html;
}

// ---- feed and sitemap ---------------------------------------------------------------

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
const cdata = (s: string) => `<![CDATA[${s.replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;

/** The stored article with its links and images as full addresses, for readers outside the page (feeds). */
export function absoluteArticle(html: string, origin: string, page: string): string {
  return html.replace(/\s(href|src)="(\/|#)/g, (_, attr: string, lead: string) => ` ${attr}="${lead === "#" ? `${origin}${page}#` : `${origin}/`}`);
}

/** RSS 2.0, newest first. An item's date is its publication date at noon UTC, so it reads as that day everywhere. */
export function feedXml(origin: string, settings: SiteSettings, posts: (SiteEntry & { html: string | null })[]): string {
  let room = FEED_CONTENT_BYTES;
  const items = posts.slice(0, FEED_ITEMS).map((p) => {
    const url = `${origin}${sitePath(p.kind, p.slug)}`;
    const full = p.html ? absoluteArticle(p.html, origin, sitePath(p.kind, p.slug)) : null;
    const content = full && full.length <= room ? full : null;
    if (content) room -= content.length;
    return [
      "<item>",
      `<title>${xml(p.title)}</title>`,
      `<link>${xml(url)}</link>`,
      `<guid isPermaLink="true">${xml(url)}</guid>`,
      `<pubDate>${new Date(`${p.date}T12:00:00Z`).toUTCString()}</pubDate>`,
      `<description>${xml(p.description)}</description>`,
      ...(settings.author ? [`<dc:creator>${xml(settings.author)}</dc:creator>`] : []),
      ...(content ? [`<content:encoded>${cdata(content)}</content:encoded>`] : []),
      "</item>",
    ].join("\n");
  });
  const latest = posts.reduce((t, p) => (p.publishedAt > t ? p.publishedAt : t), "");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">`,
    "<channel>",
    `<title>${xml(settings.title)}</title>`,
    `<link>${xml(origin)}/</link>`,
    `<description>${xml(settings.description || settings.title)}</description>`,
    "<language>en</language>",
    `<atom:link href="${xml(origin)}/feed.xml" rel="self" type="application/rss+xml"/>`,
    ...(latest ? [`<lastBuildDate>${new Date(latest).toUTCString()}</lastBuildDate>`] : []),
    ...items,
    "</channel>",
    "</rss>",
    "",
  ].join("\n");
}

export function sitemapXml(origin: string, entries: SiteEntry[]): string {
  const latest = entries.reduce((t, e) => (e.publishedAt > t ? e.publishedAt : t), "");
  const url = (loc: string, lastmod: string) => `<url><loc>${xml(loc)}</loc>${lastmod ? `<lastmod>${lastmod.slice(0, 10)}</lastmod>` : ""}</url>`;
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    url(`${origin}/`, latest),
    ...entries.map((e) => url(`${origin}${sitePath(e.kind, e.slug)}`, e.publishedAt)),
    "</urlset>",
    "",
  ].join("\n");
}
