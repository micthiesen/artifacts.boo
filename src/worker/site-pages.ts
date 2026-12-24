// A site's public pages (see site.ts): its home page, and the shell around a
// published post or page. Anonymous and read-only: no account menu, comments,
// presence or anything else from the workspace's own pages.
import type { Build } from "./compile.ts";
import type { FrameBoot, JsonValue, SiteBoot } from "../shared/protocol.ts";
import { PRODUCT } from "../shared/brand.ts";
import { DARK_HEAD, GHOST, INTER_PRELOAD, PAGE_CSP, asset, cspFor, escapeHtml, frameHtml, scriptJson, shellCsp } from "./pages.ts";
import { sitePath, type SiteEntry, type SiteSettings } from "./site.ts";

const day = (date: string, month: "short" | "long" = "short") => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month, day: "numeric", timeZone: "UTC" });

/**
 * flow: the page scrolls as a whole and its footer sits at the bottom of the screen when the page is shorter
 * (the home page, not found). A post page's shell lays itself out instead.
 */
function siteDocument(opts: { title: string; head: string; body: string; csp: string; status?: number; robots?: string; flow?: boolean }): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${DARK_HEAD}
<title>${escapeHtml(opts.title)}</title>
<meta name="theme-color" content="#090c12">
<link rel="icon" href="${asset("/static/icons/icon.svg")}" type="image/svg+xml">
<link rel="icon" href="${asset("/static/icons/favicon-32.png")}" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="${asset("/static/icons/apple-touch-icon.png")}">
<link rel="stylesheet" href="${asset("/static/shell.css")}">
${INTER_PRELOAD}
<link rel="alternate" type="application/rss+xml" title="RSS" href="/feed.xml">
${opts.head}</head>
<body class="site-page${opts.flow ? " site-flow" : ""}">${opts.body}</body>
</html>`;
  return new Response(html, {
    status: opts.status ?? 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": opts.csp,
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Content-Type-Options": "nosniff",
      // Always asked for again: publishing or unpublishing shows at once.
      "Cache-Control": "no-cache",
      // The same address answers in Markdown to a client that asks for it: a cache must keep the two apart.
      Vary: "Accept",
      ...(opts.robots ? { "X-Robots-Tag": opts.robots } : {}),
    },
  });
}

function footer(settings: SiteSettings, pages: SiteEntry[], apex: string): string {
  const links = [`<a href="/">Home</a>`, ...pages.map((p) => `<a href="${sitePath(p.kind, p.slug)}">${escapeHtml(p.title)}</a>`), `<a href="/feed.xml">RSS</a>`];
  const credit = settings.credit ? `<a class="site-credit" href="${escapeHtml(apex)}/">${GHOST}<span><span class="site-credit-made">Made with </span>${PRODUCT}</span></a>` : "";
  return `<footer class="site-footer"><nav aria-label="Site">${links.join("")}</nav>${credit}</footer>`;
}

function social(origin: string, path: string, settings: SiteSettings, title: string, description: string, type: "website" | "article", image?: string): string {
  const url = `${origin}${path}`;
  return [
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<link rel="canonical" href="${escapeHtml(url)}">`,
    `<meta property="og:site_name" content="${escapeHtml(settings.title)}">`,
    `<meta property="og:type" content="${type}">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    ...(image ? [`<meta property="og:image" content="${escapeHtml(image)}">`, `<meta property="og:image:width" content="1024">`, `<meta property="og:image:height" content="768">`] : []),
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">`,
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
    ...(image ? [`<meta name="twitter:image" content="${escapeHtml(image)}">`] : []),
  ].join("\n");
}

/** The site's front page: its title, what it is, and the posts, newest first. Plain HTML, no script. */
export function siteHomePage(origin: string, apex: string, site: { settings: SiteSettings; posts: SiteEntry[]; pages: SiteEntry[] }): Response {
  const { settings, posts, pages } = site;
  const rows = posts
    .map(
      (p) =>
        `<li><a href="${sitePath(p.kind, p.slug)}"><time class="site-when" datetime="${p.date}">${day(p.date)}</time><span class="title">${escapeHtml(p.title)}</span>${
          p.description ? `<span class="desc">${escapeHtml(p.description)}</span>` : ""
        }</a></li>`,
    )
    .join("\n");
  const ld = { "@context": "https://schema.org", "@type": "Blog", name: settings.title, url: `${origin}/`, ...(settings.description ? { description: settings.description } : {}) };
  return siteDocument({
    title: settings.title,
    head: `${social(origin, "/", settings, settings.title, settings.description || settings.title, "website")}\n<script type="application/ld+json">${scriptJson(ld)}</script>\n`,
    body: `<main class="content site-home"><h1 class="page-title">${escapeHtml(settings.title)}</h1>${
      settings.description ? `<p class="site-lede">${escapeHtml(settings.description)}</p>` : ""
    }${rows ? `<ul class="list site-list">\n${rows}\n</ul>` : `<p class="muted">Nothing published yet.</p>`}</main>
${footer(settings, pages, apex)}`,
    csp: PAGE_CSP,
    flow: true,
  });
}

/**
 * A published post or page: the site's slim header, the published version's frame, and the footer. The
 * static article sits in the document for readers without JavaScript and for crawlers; with JavaScript the
 * stylesheet hides it before anything paints and the frame takes its place (src/shell/site.ts).
 */
export function sitePostPage(
  origin: string,
  apex: string,
  page: { settings: SiteSettings; entry: SiteEntry; html: string | null; image: boolean; state: Record<string, JsonValue>; pages: SiteEntry[]; links: Record<string, string>; read?: string | null },
): Response {
  const { settings, entry } = page;
  const path = sitePath(entry.kind, entry.slug);
  const url = `${origin}${path}`;
  const image = page.image ? `${origin}/og/${entry.id}.jpg?v=${entry.version}` : undefined;
  const description = entry.description || settings.description || entry.title;
  const ld =
    entry.kind === "post"
      ? {
          "@context": "https://schema.org",
          "@type": "BlogPosting",
          headline: entry.title,
          description,
          datePublished: entry.date,
          dateModified: entry.publishedAt,
          mainEntityOfPage: url,
          ...(settings.author ? { author: { "@type": "Person", name: settings.author } } : {}),
          ...(image ? { image } : {}),
        }
      : { "@context": "https://schema.org", "@type": "WebPage", name: entry.title, description, url, dateModified: entry.publishedAt };
  const boot: SiteBoot = {
    artifactId: entry.id,
    title: entry.title,
    version: entry.version,
    frameUrl: `/frame/${entry.id}?v=${entry.version}`,
    apex,
    shared: page.state,
    links: page.links,
    ...(page.read ? { read: page.read } : {}),
  };
  // The stored copy leaves out the title the frame opens with (a feed shows a title of its own), so it is put
  // back here, unless the page opens with that heading itself. Without a stored copy there is still something
  // to read: the title, the summary, and what the rest needs.
  const opening = /^(?:\s|<div>)*<h1[^>]*>([\s\S]*?)<\/h1>/.exec(page.html ?? "")?.[1].replace(/<[^>]+>/g, "");
  const same = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const head =
    opening !== undefined && same(opening) === same(escapeHtml(entry.title))
      ? ""
      : `<h1>${escapeHtml(entry.title)}</h1>${entry.kind === "post" ? `<p class="site-when"><time datetime="${entry.date}">${day(entry.date, "long")}</time></p>` : ""}`;
  const article =
    head + (page.html ?? `${entry.description ? `<p>${escapeHtml(entry.description)}</p>` : ""}<p><em>This page needs JavaScript to show the rest.</em></p>`);
  // None of this page's own ids starts with ARTICLE_ID_PREFIX, which every id in the stored article does.
  return siteDocument({
    title: `${entry.title} · ${settings.title}`,
    head: `${social(origin, path, settings, entry.title, description, entry.kind === "post" ? "article" : "website", image)}
${entry.kind === "post" ? `<meta property="article:published_time" content="${entry.date}">\n` : ""}${settings.author ? `<meta name="author" content="${escapeHtml(settings.author)}">\n` : ""}<script type="application/ld+json">${scriptJson(ld)}</script>
`,
    body: `<div class="shell site-shell" id="site">
<header class="bar site-bar"><span class="lead"><a class="title" href="/">${escapeHtml(settings.title)}</a></span><span id="status" class="status" role="status" aria-live="polite"></span></header>
<div class="site-main" id="site-main"><div class="workspace"><div id="frame-host" class="frame-host"></div>
<article id="site-static" class="content site-static">${article}</article></div></div>
${footer(settings, page.pages, apex)}
</div>
<script type="application/json" id="site-boot">${scriptJson(boot)}</script>
<script type="module" src="${asset("/static/site.js")}"></script>`,
    csp: shellCsp(apex),
  });
}

/** What the frame opens a published page with: its title, and a post's date. */
export const siteHead = (entry: SiteEntry): NonNullable<FrameBoot["site"]> => (entry.kind === "post" ? { date: entry.date } : {});

/** A plain "not here" page in the site's own name: no link into the workspace. */
export function siteMissingPage(): Response {
  return siteDocument({
    title: "Not found",
    head: `<meta name="robots" content="noindex">\n`,
    robots: "noindex",
    body: `<main class="content"><section class="empty"><h1>Not found</h1><p class="muted">There's nothing at this address.</p><p><a class="button" href="/">Home</a></p></section></main>`,
    csp: PAGE_CSP,
    status: 404,
    flow: true,
  });
}

/**
 * The frame document for a published version on the site's own domain: the same sandboxed document as in a
 * workspace, with its uploaded files at their public addresses under the page.
 */
export function siteFrameDocument(origin: string, entry: SiteEntry, build: Build, assets: string[]): Response {
  const base = sitePath(entry.kind, entry.slug);
  const boot: FrameBoot = {
    artifactId: entry.id,
    version: entry.version,
    entry: build.entry,
    data: build.data,
    title: entry.title,
    ...(assets.length ? { assets: Object.fromEntries(assets.map((p) => [p, `${base}${p}`])) } : {}),
    site: siteHead(entry),
  };
  return new Response(frameHtml(boot, build), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": cspFor({ kit: `${origin}/kit/v1/`, assets: `${origin}${base}assets/`, ancestors: origin, sandbox: true }),
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-DNS-Prefetch-Control": "off",
      // The page around it is what a search engine should list, never the bare frame.
      "X-Robots-Tag": "noindex",
      // The address names the version, so a browser may keep it briefly; no-transform keeps injected scripts out.
      "Cache-Control": "public, max-age=60, no-transform",
    },
  });
}
