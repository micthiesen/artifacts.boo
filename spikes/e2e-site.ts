// A workspace's site, end to end against a deployed Worker: attach a test hostname to a throwaway workspace,
// draft over MCP, publish as the owner through the page's API, and read the site as a visitor would.
// Usage: STAGE=<name> SITE_HOST=<hostname> bun spikes/e2e-site.ts
// SITE_HOST must be in that stage's SITE_DOMAINS (docs/DEPLOY.md) and serve no real site: the run takes it over.
import { call, check, cookieFor, finish, operator, origin, owner, rpc, setup, slug } from "./e2e-lib.ts";

const host = process.env.SITE_HOST;
if (!host) {
  console.error("SITE_HOST is not set: name a test hostname from the stage's SITE_DOMAINS");
  process.exit(2);
}
const site = `https://${host}`;
// A 1x1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const text = (r: any) => (r.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
/** What a visitor gets: no cookie, redirects not followed. */
const visit = (path: string, init: RequestInit = {}) => fetch(`${site}${path}`, { redirect: "manual", ...init });
/** The page's boot record is still the one script by that name, after the article. */
const stillBoots = (html: string) => (html.match(/ id="site-boot"/g) ?? []).length === 1 && /<script type="application\/json" id="site-boot">\{/.test(html);
/** Poll until it holds; site routing follows the routing list within about a minute. */
async function until<T>(what: () => Promise<T | null | false | undefined>, seconds: number): Promise<T | null> {
  for (let waited = 0; waited < seconds; waited += 3) {
    const got = await what().catch(() => null);
    if (got) return got;
    await Bun.sleep(3000);
  }
  return null;
}

await setup();
const attached = await operator(`/workspaces/${slug}/site`, { hosts: [host], title: "Notes from e2e", author: "E2E Author" });
check("the operator attaches the hostname and names the site", attached.url === `${site}/` && attached.site?.title === "Notes from e2e" && attached.site?.author === "E2E Author", attached);

const title = "Notes from the first week";
const description = "What went well, and one thing that did not.";
const body = (word: string) =>
  `<Summary>A week in, ${word} is the word.</Summary>\n\nThe opening paragraph says ${word}.\n\n## What went well\n\n<Figure src="assets/dot.png" alt="A single dot" caption="The dot" />\n\n| Day | Note |\n|---|---|\n| Monday | Started |\n\n<h2 id="site-boot">Site boot</h2>\n\nA heading named like a part of the page, [linked](#site-boot).\n\n<details>\n<summary>How it was measured</summary>\n\nFolded words say ${word}.\n\n| Run | Time |\n|---|---|\n| One | 9 seconds |\n\n![A dot, folded](assets/dot.png)\n\n</details>\n`;
const created = await call("artifact_create", { title, description, files: { "index.mdx": body("FIRSTWORD") }, notify: false });
const id = created.structuredContent?.id as string;
check("the agent drafts an artifact", Boolean(id), created);
const up = await call("artifact_asset", { id, path: "assets/dot.png", base64: PNG });
check("the agent uploads its picture", !up.isError, up);
const draft = text(await call("artifact_read", { id }));
check("artifact_read says the draft is not on the site", draft.includes(`site: not published to ${site}/`), draft);
const seen = await call("artifact_asset", { id, path: "assets/dot.png", view: true });
check("artifact_asset shows the agent the picture", (seen.content ?? []).some((c: any) => c.type === "image" && c.mimeType === "image/png"), seen);

// Publishing is the owner's, on the page: nothing an agent or the operator holds reaches it (site_views only reads counts).
const tools = ((await rpc("tools/list")).body?.result?.tools ?? []) as { name: string }[];
check("no tool publishes", tools.length > 0 && !tools.some((t) => /publish|site/i.test(t.name) && t.name !== "site_views"), tools.map((t) => t.name));
const token = (await operator(`/workspaces/${slug}/tokens`, { email: owner })).token as string;
const publishAs = (headers: Record<string, string>, payload: unknown, at = origin) =>
  fetch(`${at}/api/a/${id}/site`, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload) });
const first = { action: "publish", version: 1, kind: "post", slug: "first-week", date: "2026-11-30" };
const byToken = await publishAs({ Authorization: `Bearer ${token}`, Origin: origin }, first);
check("an agent token cannot publish", byToken.status === 401 || byToken.status === 403, byToken.status);
const ownerHere = await cookieFor(owner);
const crossSite = await publishAs({ Cookie: ownerHere, Origin: site }, first);
check("a request from another origin cannot publish", crossSite.status === 403, crossSite.status);
const link = (await call("artifact_link", { id })).structuredContent?.link as string;
const opened = link ? await fetch(link, { redirect: "manual" }) : null;
const scoped = (opened?.headers.getSetCookie() ?? []).map((c) => c.split(";")[0]).join("; ");
const byLink = await publishAs({ Cookie: scoped, Origin: origin }, first);
check("a presigned link's session cannot publish", Boolean(scoped) && (byLink.status === 401 || byLink.status === 403), { link: Boolean(link), cookie: Boolean(scoped), status: byLink.status });
const byOperator = await publishAs({ Authorization: `Bearer ${process.env.OPERATOR_TOKEN}`, Origin: origin }, first);
check("the operator token cannot publish", byOperator.status === 401 || byOperator.status === 403, byOperator.status);
const untouched = text(await call("artifact_read", { id }));
check("nothing was published by any of that", untouched.includes("site: not published"), untouched);

// An agent can suggest the first publish's choices; that publishes nothing, and the owner's form gets them.
const proposed = await call("artifact_update", { id, site: { kind: "post", slug: "first-week", date: "2026-11-30" } });
check("the agent suggests the address and date", !proposed.isError && text(proposed).includes("Suggested for its first publish: a post at /posts/first-week/, dated 2026-11-30. Nothing is published"), text(proposed));
check("a suggestion is checked like a publish request", Boolean((await call("artifact_update", { id, site: { slug: "Not An Address" } })).isError), null);
const withProposal = text(await call("artifact_read", { id }));
check("artifact_read shows the suggestion, and nothing is published", withProposal.includes("site: not published") && withProposal.includes("suggested for its first publish: a post at /posts/first-week/"), withProposal);
const formStart = (await (await fetch(`${origin}/api/a/${id}`, { headers: { Cookie: ownerHere } })).json()) as any;
check("the owner's publish form starts from the suggestion", formStart.site?.state === null && formStart.site?.proposal?.slug === "first-week" && formStart.site?.proposal?.date === "2026-11-30", formStart.site);

const published = await publishAs({ Cookie: ownerHere, Origin: origin }, first);
const pub = (await published.json()) as any;
check("the owner publishes from the page", published.status === 200 && pub.site?.url === `${site}/posts/first-week/` && pub.site?.version === 1 && pub.site?.live === true, pub);
console.log(`  static copy at publish: ${pub.site?.staticCopy}${pub.site?.staticNote ? ` (${pub.site.staticNote})` : ""}`);
const late = await call("artifact_update", { id, site: { kind: "page", slug: "elsewhere" } });
const afterLate = text(await call("artifact_read", { id }));
check("once published, a suggestion is refused and the address stays", Boolean(late.isError) && afterLate.includes(`site: post at ${site}/posts/first-week/`), [text(late), afterLate]);

const home = await until(async () => {
  const res = await visit("/");
  return res.status === 200 ? { res, html: await res.text() } : null;
}, 120);
check("the home page lists the post", Boolean(home?.html.includes(title) && home.html.includes('href="/posts/first-week/"') && home.html.includes(description)), home?.html.slice(0, 400) ?? "no answer in 2 minutes");
check("the home page has the name the operator gave the site", Boolean(home?.html.includes("Notes from e2e")), home?.html.slice(0, 400));
check("the home page welcomes search engines and sets no cookie", home?.res.headers.get("X-Robots-Tag") === "all" && !home.res.headers.get("Set-Cookie"), home && [...home.res.headers]);

const postRes = await visit("/posts/first-week/");
const post = await postRes.text();
check("the post page answers", postRes.status === 200 && post.includes(`<title>${title}`), [postRes.status, post.slice(0, 300)]);
check("the post page has a canonical address, a description and preview tags", post.includes(`<link rel="canonical" href="${site}/posts/first-week/"`) && post.includes(`<meta name="description" content="${description}"`) && post.includes('property="og:title"') && post.includes('name="twitter:card"'), post.slice(0, 1500));
const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(post)?.[1];
const article = ld ? JSON.parse(ld) : null;
check("the post page has article data", article?.headline === title && String(article?.datePublished).startsWith("2026-11-30"), ld);
check("the post page sets no cookie and names no session API", !postRes.headers.get("Set-Cookie") && !post.includes("/api/") && !post.includes(owner), null);
const slashless = await visit("/posts/first-week");
check("the address without its slash redirects", slashless.status === 301 && slashless.headers.get("Location") === `${site}/posts/first-week/`, [slashless.status, slashless.headers.get("Location")]);

const frameUrl = `/frame/${id}?v=1`;
const frame = post.includes(`"frameUrl":"${frameUrl}"`) ? await visit(frameUrl) : null;
/** The page's compiled modules ride in the frame's import map as base64. */
const modules = (doc: string) => [...doc.matchAll(/data:text\/javascript;base64,([A-Za-z0-9+/=]+)/g)].map((m) => Buffer.from(m[1], "base64").toString("utf8")).join("\n");
const frameDoc = frame ? modules(await frame.text()) : "";
check("the frame serves the published version", frame?.status === 200 && frameDoc.includes("FIRSTWORD"), frame?.status ?? "the page names another frame");
check("no other version has an address", (await visit(`/frame/${id}?v=2`)).status === 404 && (await visit(`/frame/${id}`)).status === 404, null);

const image = await visit("/posts/first-week/assets/dot.png");
check("the picture has a public address under the post", image.status === 200 && image.headers.get("Content-Type") === "image/png" && Buffer.from(await image.arrayBuffer()).toString("base64") === PNG, image.status);

const robots = await visit("/robots.txt");
check("robots.txt allows everything and names the sitemap", robots.status === 200 && (await robots.text()) === `User-agent: *\nAllow: /\n\nSitemap: ${site}/sitemap.xml\n`, robots.status);
const sitemap = await (await visit("/sitemap.xml")).text();
check("the sitemap lists the home page and the post", sitemap.includes(`<loc>${site}/</loc>`) && sitemap.includes(`<loc>${site}/posts/first-week/</loc>`), sitemap.slice(0, 600));
for (const [from, to] of [["/archive/", "/"], ["/sitemap-index.xml", "/sitemap.xml"]]) {
  const res = await visit(from);
  check(`${from} redirects to ${to}`, res.status === 301 && res.headers.get("Location") === `${site}${to}`, [res.status, res.headers.get("Location")]);
}
for (const path of ["/login", "/api/settings", `/api/a/${id}`, "/mcp", "/authorize", `/a/${id}`, `/a/${id}/sync`, "/settings", "/me", "/.well-known/oauth-authorization-server", `/asset/${id}/assets/dot.png`]) {
  const res = await visit(path, { headers: { Cookie: ownerHere } });
  check(`the site does not serve ${path}`, res.status === 404 && !res.headers.get("Set-Cookie"), res.status);
}
const posted = await visit("/posts/first-week/", { method: "POST", body: "x" });
check("the site is read-only", posted.status === 405, posted.status);

// The static copy: in the page for readers without scripts, and in the feed. The capture may wait for the alarm.
const staticPage = await until(async () => {
  const html = await (await visit("/posts/first-week/")).text();
  const copy = /<article id="site-static"[^>]*>([\s\S]*?)<\/article>/.exec(html)?.[1] ?? "";
  return copy.includes("The opening paragraph says FIRSTWORD") ? copy : null;
}, 240);
check("the post page carries the article for readers without scripts", Boolean(staticPage), "no static copy within 4 minutes");
check("the static copy has the picture at its public address and no scripts", Boolean(staticPage?.includes(`/posts/first-week/assets/dot.png`)) && !/<script|<iframe|\son[a-z]+=/i.test(staticPage ?? ""), staticPage?.slice(0, 800));
const folded = /<details><summary>How it was measured<\/summary>([\s\S]*?)<\/details>/.exec(staticPage ?? "")?.[1] ?? "";
check("a folded section is kept whole in the static copy", folded.includes("Folded words say FIRSTWORD") && folded.includes("<td>9 seconds</td>") && /<img (?=[^>]*src="\/posts\/first-week\/assets\/dot\.png")(?=[^>]*alt="A dot, folded")/.test(folded), staticPage?.slice(-900));
check("the article's ids can't be the page's own", Boolean(staticPage?.includes('<h2 id="h-site-boot">') && staticPage.includes('<a href="#h-site-boot">linked</a>')) && !/ id="(?!h-)/.test(staticPage ?? "") && (stillBoots(await (await visit("/posts/first-week/")).text())), staticPage?.slice(0, 600));
const feedRes = await visit("/feed.xml");
const feed = await feedRes.text();
check("the feed has the post with its date and address", feedRes.status === 200 && /rss\+xml|application\/xml/.test(feedRes.headers.get("Content-Type") ?? "") && feed.includes(`<guid isPermaLink="true">${site}/posts/first-week/</guid>`) && feed.includes("<pubDate>Mon, 30 Nov 2026"), feed.slice(0, 900));
check("the feed carries the article, folded section included", feed.includes("<content:encoded>") && feed.includes("The opening paragraph says FIRSTWORD") && feed.includes("<details><summary>How it was measured</summary>") && feed.includes("Folded words say FIRSTWORD"), feed.slice(0, 1500));
const og = await until(async () => {
  const res = await visit(`/og/${id}.jpg`);
  return res.status === 200 && res.headers.get("Content-Type") === "image/jpeg" ? res : null;
}, 30);
check("the post has a preview image", Boolean(og), "no /og image");

// A later save and a later upload are drafts: neither reaches the site until the owner publishes again.
const saved = await call("artifact_write_files", { id, files: { "index.mdx": body("SECONDWORD") }, note: "second draft" });
check("the agent's save says it is a draft", !saved.isError && text(saved).includes("draft until its owner publishes"), text(saved));
await call("artifact_asset", { id, path: "assets/later.png", base64: PNG });
const stillFrame = modules(await (await visit(frameUrl)).text());
const stillPage = await (await visit("/posts/first-week/")).text();
check("the site still shows the published version", stillFrame.includes("FIRSTWORD") && !stillFrame.includes("SECONDWORD") && !stillPage.includes("SECONDWORD") && !(await (await visit("/feed.xml")).text()).includes("SECONDWORD"), null);
check("the draft's version and upload have no address on the site", (await visit(`/frame/${id}?v=2`)).status === 404 && (await visit("/posts/first-week/assets/later.png")).status === 404, null);
const listed = text(await call("artifact_list", {}));
check("artifact_list says there are unpublished changes", /site: post at [^}]*first-week[^}]*v1 published[^}]*v2 is an unpublished draft/.test(listed), listed);
const stale = await publishAs({ Cookie: ownerHere, Origin: origin }, { action: "publish", version: 1 });
check("publishing a version that is no longer the newest is refused", stale.status === 400 && /v2 was saved/.test(((await stale.json()) as any).error ?? ""), stale.status);
const moved = await publishAs({ Cookie: ownerHere, Origin: origin }, { action: "publish", version: 2, slug: "second-week" });
check("the address cannot change once published", moved.status === 400, moved.status);
const again = await publishAs({ Cookie: ownerHere, Origin: origin }, { action: "publish", version: 2 });
const againBody = (await again.json()) as any;
check("the owner publishes the new version", again.status === 200 && againBody.site?.version === 2 && againBody.site?.date === "2026-11-30", againBody);
const newFrame = modules(await (await visit(`/frame/${id}?v=2`)).text());
check("the site now shows it, with the later upload", newFrame.includes("SECONDWORD") && (await visit(`/frame/${id}?v=1`)).status === 404 && (await visit("/posts/first-week/assets/later.png")).status === 200, null);

// Archiving hides it from its owner's list and leaves the site alone: still served, listed and counted.
const archived = await call("artifact_update", { id, archived: true });
check("archiving says it is still on the site", !archived.isError && text(archived).includes("Still on the site at"), text(archived));
check("the archived post leaves the artifact list", !text(await call("artifact_list", {})).includes(id) && text(await call("artifact_list", { archived: true })).includes(id), null);
const archivedPost = await visit("/posts/first-week/");
check("the archived post still serves, with its frame and picture", archivedPost.status === 200 && (await visit(`/frame/${id}?v=2`)).status === 200 && (await visit("/posts/first-week/assets/dot.png")).status === 200, archivedPost.status);
check("it stays on the home page, in the feed and in the sitemap", (await (await visit("/")).text()).includes("first-week") && (await (await visit("/feed.xml")).text()).includes("first-week") && (await (await visit("/sitemap.xml")).text()).includes("first-week"), null);
const counted = text(await call("site_views", {}));
check("its views are still counted and reported", counted.includes("first-week"), counted.slice(0, 400));
await call("artifact_update", { id, archived: false });

// Unpublishing takes it down everywhere.
const down = await publishAs({ Cookie: ownerHere, Origin: origin }, { action: "unpublish" });
check("the owner unpublishes", down.status === 200 && ((await down.json()) as any).site?.live === false, down.status);
check("the post, its frame and its picture are gone", (await visit("/posts/first-week/")).status === 404 && (await visit(`/frame/${id}?v=2`)).status === 404 && (await visit("/posts/first-week/assets/dot.png")).status === 404 && (await visit(`/og/${id}.jpg`)).status === 404, null);
check("it left the home page, the feed and the sitemap", !(await (await visit("/")).text()).includes("first-week") && !(await (await visit("/feed.xml")).text()).includes("first-week") && !(await (await visit("/sitemap.xml")).text()).includes("first-week"), null);
const activity = text(await call("artifact_activity", { id }));
check("the activity log says who published and unpublished", activity.includes("published v1 to the site") && activity.includes("took it off the site"), activity);

await operator(`/workspaces/${slug}/site`, { hosts: [] });
await finish();
