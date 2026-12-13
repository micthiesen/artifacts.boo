// Site views: how many people opened a site's pages and read its posts, counted without cookies, stored
// identifiers or anything a visitor's browser keeps. The Worker counts a view when it serves a page's HTML
// (so blocking scripts doesn't hide it), sorts out bots by their user agent, and keeps only the referring host
// and the country. A visitor is a hash of the IP and user agent with a salt that the workspace replaces every
// UTC day (hub.ts), so the same person can't be followed from one day to the next. A post or page sends one
// beacon after it has been on screen for READ_AFTER_MS (src/shell/site.ts); that counts a read only for a view the server
// recorded, once per visitor, page and day. Only each day's totals are kept.

/** The server's floor for READ_AFTER_MS (src/shared/protocol.ts): a read sooner than this after the view isn't counted. */
export const READ_MIN_MS = 10_000;
/** Daily totals are kept this long. */
export const VIEWS_KEEP_DAYS = 400;
/** Distinct referring hosts kept per page per day; the rest are counted as "other". */
export const REFERRERS_MAX = 50;
/** The home page's key in the counts; everything else is keyed by artifact id. */
export const HOME = "home";
/** The whole site's row of a day: it holds only that day's unique visitors across pages. */
export const WHOLE_SITE = "";

export type BotFamily = "preview" | "search" | "ai" | "feed" | "monitor" | "seo" | "archive" | "headless" | "script" | "other";

/** What the Worker learnt about one page view; `who` is hashed by the workspace and never stored. */
export type SiteView = { who: string; bot: BotFamily | null; referrer: string; country: string | null };

// Order matters: link-preview fetchers often also say "bot" or name a browser, so the specific families go first.
const BOT_PATTERNS: [BotFamily, RegExp][] = [
  [
    "preview",
    /slackbot|slack-imgproxy|twitterbot|facebookexternalhit|facebookcatalog|facebot|discordbot|linkedinbot|whatsapp\/|telegrambot|skypeuripreview|redditbot|embedly|iframely|pinterestbot|vkshare|mastodon|cardyb|mattermost|zoombot|microsoftpreview|google-pagerenderer|nuzzel|outbrain|quora link preview|bitlybot|flipboardproxy|xing-contenttabreceiver|chatwork|line-poker|kakaotalk-scrap/,
  ],
  [
    "ai",
    /gptbot|chatgpt-user|oai-searchbot|claudebot|claude-user|claude-searchbot|anthropic-ai|perplexitybot|perplexity-user|ccbot|bytespider|amazonbot|cohere-ai|meta-externalagent|meta-externalfetcher|diffbot|youbot|timpibot|google-cloudvertexbot|ai2bot|mistralai-user|duckassistbot|kagibot|imagesiftbot|omgili/,
  ],
  [
    "search",
    /googlebot|googleother|google-inspectiontool|storebot-google|adsbot-google|mediapartners-google|bingbot|bingpreview|msnbot|duckduckbot|yandexbot|yandex\.com\/bots|baiduspider|applebot|petalbot|seznambot|sogou web spider|sogou-|qwantbot|qwantify|mojeek|yeti\/|naverbot|exabot|algolia|coccocbot|slurp/,
  ],
  [
    "feed",
    /feedly|inoreader|newsblur|feedbin|theoldreader|miniflux|netnewswire|tiny tiny rss|tt-rss|freshrss|feedspot|feedfetcher|feedburner|feedwrangler|newsboat|reeder|readwise|rssbot|rss reader|feed reader|hnrss|hn-rss|feeder\.co|blogtrottr|superfeedr/,
  ],
  ["monitor", /uptimerobot|pingdom|statuscake|betteruptime|better stack|site24x7|checkly|uptime-kuma|uptime kuma|freshping|hetrixtools|updown\.io|cloudflare-healthchecks|datadog|newrelicpinger|gtmetrix/],
  ["seo", /ahrefsbot|semrushbot|mj12bot|dotbot|rogerbot|screaming frog|serpstatbot|dataforseobot|blexbot|barkrowler|seokicks|megaindex|linkdexbot|sistrix|majestic|zoominfobot|siteauditbot|backlink/],
  ["archive", /ia_archiver|archive\.org_bot|wayback|heritrix|archive-it|arquivo/],
  ["headless", /headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver|lighthouse|pagespeed|slimerjs|splash|prerender/],
  [
    "script",
    /^curl\/|^wget\/|python-requests|python-urllib|python-httpx|aiohttp|httpx|go-http-client|okhttp|^java\/|apache-httpclient|node-fetch|undici|axios|got \(|libwww-perl|lwp::|^ruby|faraday|guzzlehttp|reqwest|scrapy|http\.rb|^dart|postmanruntime|insomnia|httpie|winhttp|cfnetwork(?!.*safari)|^deno\/|^bun\/|^node$|newspaper|feedparser|^mozilla\/5\.0$/,
  ],
  ["other", /bot\b|bot\/|crawl|spider|scrape|fetch|preview|checker|validator|monitor|^$/],
];

/**
 * The bot family a request comes from, or null for a person's browser. Cloudflare's own bot score
 * (request.cf.botManagement) isn't used: it exists only with Enterprise Bot Management, and site zones run on
 * the Free plan. A browser always sends Accept-Language with a navigation; a script dressed up as one often
 * doesn't.
 */
export function botFamily(userAgent: string | null, acceptLanguage: string | null): BotFamily | null {
  const ua = (userAgent ?? "").trim().toLowerCase();
  for (const [family, re] of BOT_PATTERNS) if (re.test(ua)) return family;
  if (!acceptLanguage) return "other";
  return null;
}

/**
 * Whether a request for a page's address is someone opening it: a GET navigation that isn't a prefetch or a
 * prerender (which may never be shown). Browsers that send Sec-Fetch-Dest say "document" for a navigation; a
 * fetch() of the page says something else. No 304 is ever answered here (pages carry no validators), so a
 * revalidation can't be told from a reload; the unique count absorbs both.
 */
export function isPageView(request: Request): boolean {
  if (request.method !== "GET") return false;
  const h = request.headers;
  const purpose = `${h.get("Sec-Purpose") ?? ""} ${h.get("Purpose") ?? ""} ${h.get("X-Purpose") ?? ""} ${h.get("X-Moz") ?? ""}`.toLowerCase();
  if (/prefetch|prerender|preview/.test(purpose)) return false;
  const dest = h.get("Sec-Fetch-Dest");
  return dest === null || dest === "document";
}

/**
 * The referring host, without path or query: "direct" with none, "internal" from the site itself, "other" for
 * anything that isn't a web or app address. A leading "www." is dropped so one site counts once.
 */
export function referrerHost(referer: string | null, siteHost: string): string {
  if (!referer) return "direct";
  let url: URL;
  try {
    url = new URL(referer);
  } catch {
    return "other";
  }
  if (!["http:", "https:", "android-app:"].includes(url.protocol) || !url.hostname) return "other";
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  const host = bare(url.hostname);
  if (host === bare(siteHost)) return "internal";
  // Kept as a key in stored counts, so only plain hostname characters.
  return host.length <= 100 && /^[a-z0-9.-]+$/.test(host) ? host : "other";
}

/** A page view worth recording, or null (a HEAD, a prefetch, a fetch() of the page). */
export function siteViewOf(request: Request, siteHost: string): SiteView | null {
  if (!isPageView(request)) return null;
  const h = request.headers;
  const ua = h.get("User-Agent");
  const cf = (request as { cf?: { country?: unknown } }).cf;
  return {
    // Hashed with the day's salt in the workspace and dropped; never stored.
    who: `${h.get("CF-Connecting-IP") ?? ""}\n${ua ?? ""}`,
    bot: botFamily(ua, h.get("Accept-Language")),
    referrer: referrerHost(h.get("Referer"), siteHost),
    country: typeof cf?.country === "string" && /^[A-Z][A-Z0-9]$/.test(cf.country) ? cf.country : null,
  };
}

/** A read beacon's token: the day, the page and the visitor's hash for that day, as the page was served with. */
export const READ_TOKEN = /^(\d{4}-\d{2}-\d{2})\.(a[a-z0-9]{12})\.([A-Za-z0-9_-]{22})$/;

/** A UTC day, YYYY-MM-DD. */
export const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => utcDay(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000);

// ---- reading them back (the site_views tool) ----------------------------------------------

/** One stored row: a page's totals for a day. */
export type ViewRow = {
  day: string;
  page: string;
  views: number;
  botViews: number;
  uniques: number;
  reads: number;
  referrers: Record<string, number>;
  countries: Record<string, number>;
  bots: Record<string, number>;
};

export type ViewTotals = { views: number; visitors: number; reads: number; readRate: number | null; botViews: number };
export type ViewSummary = ViewTotals & {
  from: string;
  to: string;
  referrers: [string, number][];
  countries: [string, number][];
  bots: [string, number][];
  days: (ViewTotals & { day: string })[];
  /** Whole-site summaries only: each page's totals, most viewed first. */
  pages?: (ViewTotals & { page: string })[];
};

const add = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [k, n] of Object.entries(from)) into[k] = (into[k] ?? 0) + n;
};
const top = (counts: Record<string, number>, n: number): [string, number][] =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n);

/**
 * Totals over rows. Visitors are counted per day and summed, so someone who came on two days counts twice.
 * The read rate is reads over the visitors of posts and pages (the home page sends no read), per page per day.
 */
function totals(rows: ViewRow[], siteVisitors: number | null): ViewTotals {
  const pages = rows.filter((r) => r.page !== WHOLE_SITE);
  const sum = (f: (r: ViewRow) => number, of = pages) => of.reduce((n, r) => n + f(r), 0);
  const readable = sum((r) => r.uniques, pages.filter((r) => r.page !== HOME));
  const reads = sum((r) => r.reads);
  return {
    views: sum((r) => r.views),
    visitors: siteVisitors ?? sum((r) => r.uniques),
    reads,
    readRate: readable ? Math.round((reads / readable) * 1000) / 1000 : null,
    botViews: sum((r) => r.botViews),
  };
}

/** One page's or the whole site's numbers over [from, to] (whole site when `page` is null). */
export function summarizeViews(rows: ViewRow[], from: string, to: string, page: string | null, topN = 10): ViewSummary {
  const inRange = rows.filter((r) => r.day >= from && r.day <= to && (page === null || r.page === page));
  const whole = (of: ViewRow[]) => (page === null ? of.filter((r) => r.page === WHOLE_SITE).reduce((n, r) => n + r.uniques, 0) : null);
  const referrers: Record<string, number> = {};
  const countries: Record<string, number> = {};
  const bots: Record<string, number> = {};
  for (const r of inRange) {
    add(referrers, r.referrers);
    add(countries, r.countries);
    add(bots, r.bots);
  }
  const days: ViewSummary["days"] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const of = inRange.filter((r) => r.day === day);
    days.push({ day, ...totals(of, whole(of)) });
  }
  const summary: ViewSummary = { from, to, ...totals(inRange, whole(inRange)), referrers: top(referrers, topN), countries: top(countries, topN), bots: top(bots, topN), days };
  if (page === null) {
    const keys = [...new Set(inRange.map((r) => r.page).filter((p) => p !== WHOLE_SITE))];
    summary.pages = keys
      .map((p) => ({ page: p, ...totals(inRange.filter((r) => r.page === p), null) }))
      .sort((a, b) => b.views - a.views || b.botViews - a.botViews || a.page.localeCompare(b.page));
  }
  return summary;
}

const num = (n: number) => n.toLocaleString("en-US");
const pct = (r: number | null) => (r === null ? "n/a" : `${Math.round(r * 100)}%`);
const pairs = (list: [string, number][]) => (list.length ? list.map(([k, n]) => `${k} ${num(n)}`).join(", ") : "none");

/** The tool's text: a headline, where people came from, the days, and on the whole site its pages. */
export function viewsText(s: ViewSummary, what: string, label: (page: string) => string): string {
  // The home page sends no reads, so a row with no post or page visitors leaves them out.
  const line = (t: ViewTotals) =>
    `${num(t.views)} views, ${num(t.visitors)} visitors, ${t.readRate === null ? "" : `${num(t.reads)} reads (${pct(t.readRate)}), `}${num(t.botViews)} bot views`;
  const out = [
    `${what}, ${s.from} to ${s.to} (UTC days)`,
    `People: ${num(s.views)} views from ${num(s.visitors)} unique visitors; ${num(s.reads)} reads, a read rate of ${pct(s.readRate)}. Bots: ${num(s.botViews)} views.`,
    `Referrers: ${pairs(s.referrers)}`,
    `Countries: ${pairs(s.countries)}`,
    `Bots by kind: ${pairs(s.bots)}`,
    "By day:",
    ...s.days.map((d) => `- ${d.day}: ${line(d)}`),
  ];
  if (s.pages) out.push("By page:", ...(s.pages.length ? s.pages.map((p) => `- ${label(p.page)}: ${line(p)}`) : ["- none viewed"]));
  out.push(
    "Visitors are counted per day (someone back the next day counts again). A read is a visitor who kept a post or page on screen for 15 seconds; the read rate is reads over visitors of posts and pages. Views and visitors are people only; bot views are counted apart. The owner's own visits are included.",
  );
  return out.join("\n");
}
