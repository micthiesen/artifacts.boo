// Site views: what would go wrong quietly. A bot or a prefetch counted as a person, a referrer keeping its path,
// a read counted without a view (or twice), a visitor recognisable on another day, and totals that add up wrong.
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { ADMIN, createHub, FakeKV, type Harness } from "./support/do-harness.ts";
import { botFamily, isPageView, referrerHost, summarizeViews, type ViewRow } from "../src/worker/site-views.ts";

const { default: worker } = await import("../src/worker/index.ts");
const { handleMcp } = await import("../src/worker/mcp.ts");

const APEX = "https://artifacts.test";
const SITE = "https://blog.example.org";
const OP = { Authorization: "Bearer op-token", "Content-Type": "application/json" };
const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0";

test("the bot classifier tells browsers from previews, crawlers, headless browsers and scripts", () => {
  const people = [
    SAFARI,
    CHROME,
    FIREFOX,
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
    // In-app browsers are people.
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/490.0]",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Snapchat/13.20.0.44 (like Safari/8618.1.15.10.15, panda)",
    "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 DuckDuckGo/5",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1 Pinterest/iOS",
    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 SogouMobileBrowser/5.40.0",
  ];
  for (const ua of people) expect([ua, botFamily(ua, "en-US")]).toEqual([ua, null]);

  const bots: [string, string][] = [
    ["Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "preview"],
    ["Twitterbot/1.0", "preview"],
    ["facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "preview"],
    ["Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)", "preview"],
    ["LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)", "preview"],
    // iMessage's link preview.
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0", "preview"],
    ["WhatsApp/2.23.20.0", "preview"],
    ["TelegramBot (like TwitterBot)", "preview"],
    ["http.rb/5.1.1 (Mastodon/4.3.0; +https://mastodon.social/)", "preview"],
    ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "search"],
    ["Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)", "search"],
    ["Sogou web spider/4.0(+http://www.sogou.com/docs/help/webmasters.htm#07)", "search"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)", "search"],
    ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36", "search"],
    ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)", "ai"],
    ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)", "ai"],
    ["Mozilla/5.0 (compatible; PerplexityBot/1.0)", "ai"],
    ["Feedly/1.0 (+http://www.feedly.com/fetcher.html; 3 subscribers)", "feed"],
    ["Mozilla/5.0 (compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)", "monitor"],
    ["Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)", "seo"],
    ["Mozilla/5.0 (compatible; archive.org_bot +http://archive.org/details/archive.org_bot)", "archive"],
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36", "headless"],
    ["curl/8.7.1", "script"],
    ["python-requests/2.32.3", "script"],
    ["Go-http-client/2.0", "script"],
    ["node-fetch/1.0 (+https://github.com/bitinn/node-fetch)", "script"],
    ["Mozilla/5.0 (compatible; SomeNewCrawler/0.1)", "other"],
  ];
  for (const [ua, family] of bots) expect([ua, botFamily(ua, "en-US")]).toEqual([ua, family]);
  // No user agent, or a browser's that sends no Accept-Language (a script dressed up as one).
  expect(botFamily(null, "en")).toBe("other");
  expect(botFamily(CHROME, null)).toBe("other");
});

test("referrers keep only their host; the site itself is internal and none is direct", () => {
  const host = "blog.example.org";
  expect(referrerHost(null, host)).toBe("direct");
  expect(referrerHost("", host)).toBe("direct");
  expect(referrerHost("https://news.ycombinator.com/item?id=42", host)).toBe("news.ycombinator.com");
  expect(referrerHost("https://www.Google.com/search?q=secret+words", host)).toBe("google.com");
  expect(referrerHost("https://blog.example.org/posts/other/?utm=1", host)).toBe("internal");
  expect(referrerHost("https://www.blog.example.org/", host)).toBe("internal");
  expect(referrerHost("android-app://com.slack/", host)).toBe("com.slack");
  for (const odd of ["not a url", "file:///etc/passwd", "data:text/html,hi", "https://__proto__/"]) expect([odd, referrerHost(odd, host)]).toEqual([odd, "other"]);
});

test("only a GET navigation that isn't a prefetch or prerender is a view", () => {
  const req = (headers: Record<string, string> = {}, method = "GET") => new Request(`${SITE}/`, { method, headers });
  expect(isPageView(req())).toBe(true);
  expect(isPageView(req({ "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate" }))).toBe(true);
  expect(isPageView(req({}, "HEAD"))).toBe(false);
  expect(isPageView(req({ "Sec-Purpose": "prefetch" }))).toBe(false);
  expect(isPageView(req({ "Sec-Purpose": "prefetch;prerender" }))).toBe(false);
  expect(isPageView(req({ Purpose: "prefetch" }))).toBe(false);
  expect(isPageView(req({ "X-Moz": "prefetch" }))).toBe(false);
  expect(isPageView(req({ "Sec-Fetch-Dest": "empty" }))).toBe(false);
});

// ---- through the site's domain -----------------------------------------------------------

let h: Harness;
let env: Record<string, unknown>;
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const T0 = Date.parse("2026-12-14T15:00:00Z");

beforeEach(async () => {
  setSystemTime(new Date(T0));
  h = await createHub();
  const kv = new FakeKV();
  (h.directory as unknown as { kv: FakeKV }).kv = kv;
  env = {
    ...h.env,
    WORKSPACE: { getByName: (slug: string) => (slug === "acme" ? h.hub : null) },
    OAUTH_KV: kv,
    EMAIL: { send: async () => {} },
    CONSENT_SECRET: "test-consent-secret-that-is-long-enough",
    OPERATOR_TOKEN: "op-token",
    OPERATOR_EMAILS: "op@corp.com",
    APEX_HOST: "artifacts.test",
    WORKSPACE_SUFFIX: ".artifacts.test",
    MAIL_FROM: "sign-in@mail.artifacts.test",
  };
  const res = await worker.fetch(new Request(`${APEX}/api/admin/workspaces/acme/site`, { method: "POST", headers: OP, body: JSON.stringify({ hosts: ["blog.example.org"] }) }), env as never, ctx);
  expect(res.status).toBe(200);
});
afterEach(() => setSystemTime());

async function publish(title: string, kind: "post" | "page" = "post"): Promise<string> {
  const r = await h.hub.create({ title, description: "", files: { "index.md": `# ${title}\n\nWords.\n` }, owner: ADMIN });
  if (!r.ok) throw new Error("create failed");
  await h.hub.sitePublish(r.id, ADMIN, { version: 1, kind }, "https://acme.artifacts.test");
  return r.id;
}

type Visitor = { ip?: string; ua?: string; referer?: string; country?: string; headers?: Record<string, string>; method?: string };
async function visit(path: string, v: Visitor = {}) {
  const headers = new Headers({ "User-Agent": v.ua ?? SAFARI, "Accept-Language": "en-CA", "CF-Connecting-IP": v.ip ?? "203.0.113.7", ...v.headers });
  if (v.referer) headers.set("Referer", v.referer);
  const req = new Request(`${SITE}${path}`, { method: v.method ?? "GET", headers, redirect: "manual" });
  Object.defineProperty(req, "cf", { value: { country: v.country ?? "CA" } });
  return worker.fetch(req, env as never, ctx);
}
const tokenOf = async (res: Response) => {
  const boot = /<script type="application\/json" id="site-boot">([^<]*)<\/script>/.exec(await res.text());
  return (JSON.parse(boot![1]) as { read?: string }).read;
};
const beacon = (token: string, headers: Record<string, string> = { "Sec-Fetch-Site": "same-origin" }) =>
  worker.fetch(new Request(`${SITE}/_read`, { method: "POST", headers: { "Content-Type": "text/plain", ...headers }, body: token }), env as never, ctx);
const later = (ms: number) => setSystemTime(new Date(Date.now() + ms));
const rows = () => h.hub.siteViews("2000-01-01", "2100-01-01").rows;
const row = (page: string) => rows().find((r) => r.page === page);

test("a page view counts once per visitor a day; bots, prefetches, HEAD and redirects count as no person", async () => {
  const id = await publish("Hello");
  expect((await visit("/posts/hello/", { referer: "https://news.ycombinator.com/item?id=1", country: "US" })).status).toBe(200);
  await visit("/posts/hello/", { referer: "https://news.ycombinator.com/item?id=1", country: "US" });
  await visit("/posts/hello/", { ip: "198.51.100.2", country: "DE" });
  await visit("/posts/hello/", { ua: "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)" });
  await visit("/posts/hello/", { ua: "curl/8.7.1" });
  await visit("/posts/hello/", { headers: { "Sec-Purpose": "prefetch" } });
  await visit("/posts/hello/", { method: "HEAD" });
  await visit("/posts/hello", {}); // the redirect to the slash
  await visit("/posts/nope/", {});
  await visit("/", { referer: `${SITE}/posts/hello/` });

  expect(row(id)).toEqual({
    day: "2026-12-14",
    page: id,
    views: 3,
    botViews: 2,
    uniques: 2,
    reads: 0,
    referrers: { "news.ycombinator.com": 2, direct: 1 },
    countries: { US: 2, DE: 1 },
    bots: { preview: 1, script: 1 },
  });
  expect(row("home")).toMatchObject({ views: 1, uniques: 1, referrers: { internal: 1 } });
  // The whole site's visitors: two people, however many pages each opened.
  expect(row("")).toMatchObject({ views: 0, uniques: 2 });
  // Nothing about a visitor is kept but a salted hash, and no IP or user agent anywhere.
  const stored = JSON.stringify(h.ctx.storage.sql.exec(`SELECT * FROM site_visitors`).toArray()) + JSON.stringify(rows());
  for (const raw of ["203.0.113.7", "198.51.100.2", "Safari", "iPhone"]) expect(stored).not.toContain(raw);
});

test("a request for Markdown counts once, as a bot, whatever it calls itself; people's views are untouched", async () => {
  const id = await publish("Hello");
  const headers = { Accept: "text/markdown, text/html, */*" };
  await visit("/posts/hello/");
  await visit("/posts/hello/", { headers, ua: "Claude-User/1.0" });
  await visit("/posts/hello/", { headers, ua: "axios/1.8.4" });
  // A fetch tool that goes by a browser's name.
  await visit("/posts/hello/", { headers, ip: "198.51.100.9" });
  await visit("/posts/hello/", { headers, method: "HEAD" });
  await visit("/posts/nope/", { headers });
  expect(row(id)).toMatchObject({ views: 1, uniques: 1, botViews: 3, bots: { ai: 2, script: 1 } });
  // The page is still served and counted, and can still report a read.
  expect(await tokenOf(await visit("/posts/hello/"))).toBeTruthy();
  expect(row(id)).toMatchObject({ views: 2, uniques: 1, botViews: 3 });
});

test("a read counts only for a recorded view, after 10 seconds, once per visitor, page and day", async () => {
  const id = await publish("Hello");
  const other = await publish("About", "page");
  const token = await tokenOf(await visit("/posts/hello/"));
  expect(token).toMatch(new RegExp(`^2026-12-14\\.${id}\\.`));
  // Bots get no token; the home page sends no read.
  expect(await tokenOf(await visit("/posts/hello/", { ua: "Twitterbot/1.0" }))).toBeUndefined();
  expect(await (await visit("/")).text()).not.toContain("site-boot");

  // Too soon after the view.
  expect((await beacon(token!)).status).toBe(204);
  expect(row(id)!.reads).toBe(0);
  later(12_000);
  await beacon(token!);
  await beacon(token!);
  expect(row(id)!.reads).toBe(1);
  // Made up, for another page, or sent from another site: nothing.
  const [day, , hash] = token!.split(".");
  for (const fake of [`${day}.${id}.${"A".repeat(22)}`, `${day}.${other}.${hash}`, "nonsense", `2026-12-13.${id}.${hash}`]) await beacon(fake);
  const fresh = await tokenOf(await visit("/posts/hello/", { ip: "198.51.100.9" }));
  later(12_000);
  await beacon(fresh!, { "Sec-Fetch-Site": "cross-site" });
  expect(row(id)!.reads).toBe(1);
  expect(row(other)).toBeUndefined();
  await beacon(fresh!);
  expect(row(id)!.reads).toBe(2);
});

test("a new day has a new salt: yesterday's visitor is a stranger, and old hashes and totals go", async () => {
  const id = await publish("Hello");
  const first = await tokenOf(await visit("/posts/hello/"));
  // A read sent just after midnight still finds yesterday's view.
  setSystemTime(new Date("2026-12-15T00:00:05Z"));
  await tokenOf(await visit("/posts/hello/"));
  await beacon(first!);
  const second = await tokenOf(await visit("/posts/hello/"));
  expect(second!.split(".")[2]).not.toBe(first!.split(".")[2]);
  expect([row(id)!.reads, rows().find((r) => r.page === id && r.day === "2026-12-15")!.uniques]).toEqual([1, 1]);

  const days = () => [...new Set(h.ctx.storage.sql.exec(`SELECT day FROM site_visitors`).toArray().map((r) => r.day as string))].sort();
  expect(days()).toEqual(["2026-12-14", "2026-12-15"]);
  setSystemTime(new Date("2026-12-16T09:00:00Z"));
  await visit("/posts/hello/");
  expect(days()).toEqual(["2026-12-15", "2026-12-16"]);
  // Totals stay for 400 days, then go.
  setSystemTime(new Date("2028-01-20T09:00:00Z"));
  await visit("/posts/hello/");
  expect(rows().map((r) => r.day)).not.toContain("2026-12-14");
  expect(rows().map((r) => r.day)).toContain("2028-01-20");
});

test("on a quiet site the alarm still drops the salt at midnight and the hashes a day later; deleting a page keeps its totals", async () => {
  const id = await publish("Hello");
  await visit("/posts/hello/");
  const salt = () => h.ctx.storage.sql.exec(`SELECT value FROM settings WHERE key = 'site_view_salt'`).toArray().length;
  const hashes = () => (h.ctx.storage.sql.exec(`SELECT COUNT(*) AS n FROM site_visitors`).one().n as number);
  expect([salt(), hashes()]).toEqual([1, 2]);
  expect(await h.ctx.storage.getAlarm()).toBe(Date.parse("2026-12-15T00:00:00Z"));
  setSystemTime(new Date("2026-12-15T00:00:01Z"));
  await h.hub.alarm();
  expect([salt(), hashes()]).toEqual([0, 2]);
  setSystemTime(new Date("2026-12-16T00:00:01Z"));
  await h.hub.alarm();
  expect([salt(), hashes()]).toEqual([0, 0]);

  h.hub.delete(id);
  expect(row(id)).toMatchObject({ views: 1, uniques: 1 });
});

test("the beacon ignores an oversized body, and the tool refuses a day that doesn't exist", async () => {
  await publish("Hello");
  const token = await tokenOf(await visit("/posts/hello/"));
  later(12_000);
  expect((await beacon(token + " ".repeat(500))).status).toBe(204);
  expect(rows().find((r) => r.reads)).toBeUndefined();
  const req = new Request("https://acme.artifacts.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "site_views", arguments: { from: "2026-02-30" } } }) });
  const res = await handleMcp(req, { hub: h.hub as never, origin: "https://acme.artifacts.test", env: h.env as never, slug: "acme", person: ADMIN, admin: true, actor: "agent" });
  expect(((await res.json()) as { result: { isError: boolean } }).result.isError).toBe(true);
});

test("site_views reports the whole site or one page to an admin, and doesn't exist for anyone else", async () => {
  const id = await publish("Hello");
  for (let i = 0; i < 3; i++) await visit("/posts/hello/", { ip: `198.51.100.${i}`, referer: "https://news.ycombinator.com/" });
  const t = await tokenOf(await visit("/posts/hello/", { ip: "198.51.100.0", referer: "https://news.ycombinator.com/" }));
  await visit("/", { ip: "198.51.100.0" });
  await visit("/posts/hello/", { ua: "facebookexternalhit/1.1" });
  later(12_000);
  await beacon(t!);

  const MIA = "mia@corp.com";
  await h.hub.setMember(MIA, "member", ADMIN);
  const call = async (person: string, admin: boolean, args: Record<string, unknown>) => {
    const req = new Request("https://acme.artifacts.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "site_views", arguments: args } }) });
    const res = await handleMcp(req, { hub: h.hub as never, origin: "https://acme.artifacts.test", env: h.env as never, slug: "acme", person, admin, actor: "agent" });
    const body = (await res.json()) as { result?: { isError: boolean; content: { text: string }[]; structuredContent?: any }; error?: unknown };
    return body;
  };
  expect((await call(MIA, false, {})).result?.isError ?? true).toBe(true);

  const whole = (await call(ADMIN, true, {})).result!;
  expect(whole.isError).toBe(false);
  const s = whole.structuredContent;
  expect([s.from, s.to, s.days.length]).toEqual(["2026-12-08", "2026-12-14", 7]);
  expect({ views: s.views, visitors: s.visitors, reads: s.reads, readRate: s.readRate, botViews: s.botViews }).toEqual({ views: 5, visitors: 3, reads: 1, readRate: 0.333, botViews: 1 });
  expect(s.referrers).toEqual([["news.ycombinator.com", 4], ["direct", 1]]);
  expect(s.pages.map((p: any) => [p.label, p.views])).toEqual([[`/posts/hello/ "Hello"`, 4], ["/ (home)", 1]]);
  expect(whole.content[0].text).toContain("blog.example.org, whole site, 2026-12-08 to 2026-12-14 (UTC days)");

  for (const page of [id, "hello", "/posts/hello/", `${SITE}/posts/hello/`]) {
    const one = (await call(ADMIN, true, { page, from: "2026-12-14", to: "2026-12-14" })).result!;
    expect([page, one.structuredContent.views, one.structuredContent.visitors, one.structuredContent.pages]).toEqual([page, 4, 3, undefined]);
  }
  expect((await call(ADMIN, true, { page: "home" })).result!.structuredContent.views).toBe(1);
  expect((await call(ADMIN, true, { page: "nope" })).result!.isError).toBe(true);
  expect((await call(ADMIN, true, { from: "2026-12-15", to: "2026-12-14" })).result!.isError).toBe(true);
});

test("totals add up across days and pages: visitors per day, read rate over posts and pages only", () => {
  const r = (day: string, page: string, n: Partial<ViewRow>): ViewRow => ({ day, page, views: 0, botViews: 0, uniques: 0, reads: 0, referrers: {}, countries: {}, bots: {}, ...n });
  const data = [
    r("2026-12-13", "a1", { views: 10, uniques: 8, reads: 4, referrers: { direct: 8 }, countries: { CA: 8 }, bots: { search: 2 }, botViews: 2 }),
    r("2026-12-13", "home", { views: 5, uniques: 5 }),
    r("2026-12-13", "", { uniques: 10 }),
    r("2026-12-14", "a1", { views: 100, uniques: 90, reads: 50, referrers: { "news.ycombinator.com": 95, direct: 5 }, countries: { US: 60, CA: 40 }, bots: { preview: 30 }, botViews: 30 }),
    r("2026-12-14", "", { uniques: 90 }),
    r("2026-12-20", "a1", { views: 999 }),
  ];
  const s = summarizeViews(data, "2026-12-13", "2026-12-14", null);
  expect([s.views, s.visitors, s.reads, s.botViews, s.readRate]).toEqual([115, 100, 54, 32, Math.round((54 / 98) * 1000) / 1000]);
  expect(s.referrers).toEqual([["news.ycombinator.com", 95], ["direct", 13]]);
  expect(s.countries).toEqual([["US", 60], ["CA", 48]]);
  expect(s.bots).toEqual([["preview", 30], ["search", 2]]);
  expect(s.days.map((d) => [d.day, d.views, d.visitors])).toEqual([["2026-12-13", 15, 10], ["2026-12-14", 100, 90]]);
  expect(s.pages!.map((p) => [p.page, p.views, p.readRate])).toEqual([["a1", 110, Math.round((54 / 98) * 1000) / 1000], ["home", 5, null]]);
  const one = summarizeViews(data, "2026-12-13", "2026-12-14", "a1");
  expect([one.views, one.visitors, one.pages]).toEqual([110, 98, undefined]);
  // Days with nothing still show.
  expect(summarizeViews([], "2026-12-01", "2026-12-03", null).days.map((d) => d.views)).toEqual([0, 0, 0]);
});
