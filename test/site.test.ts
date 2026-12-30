// Sites: what would hurt silently. Only a signed-in owner or admin on the artifact's page can publish; the site
// serves exactly the published version (never a later save, upload or answer); the site's domain serves its few
// public addresses and nothing of the workspace; an address never changes hands; and backups carry all of it.
import { beforeEach, expect, test } from "bun:test";
import { ADMIN, createHub, FakeKV, FakeR2, runJobs, type Harness } from "./support/do-harness.ts";

const { default: worker } = await import("../src/worker/index.ts");
const { signToken, SESSION_COOKIE } = await import("../src/worker/session.ts");
const { runOwnerTool } = await import("../src/worker/mcp.ts");
const { sanitizeArticle, publicState } = await import("../src/worker/site.ts");

const APEX = "https://artifacts.test";
const ACME = "https://acme.artifacts.test";
const SITE = "https://blog.example.org";
const MIA = "mia@corp.com";
const ZED = "zed@corp.com";
const OP = { Authorization: "Bearer op-token", "Content-Type": "application/json" };
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

let h: Harness;
let env: Record<string, unknown>;
let touched: string[];

beforeEach(async () => {
  h = await createHub();
  await h.hub.setMember(MIA, "member", ADMIN);
  await h.hub.setMember(ZED, "member", ADMIN);
  touched = [];
  const kv = new FakeKV();
  // The directory publishes its routing list to the same KV the Worker routes by.
  (h.directory as unknown as { kv: FakeKV }).kv = kv;
  env = {
    ...h.env,
    WORKSPACE: { getByName: (slug: string) => (touched.push(slug), slug === "acme" ? h.hub : null) },
    OAUTH_KV: kv,
    EMAIL: { send: async () => {} },
    CONSENT_SECRET: "test-consent-secret-that-is-long-enough",
    OPERATOR_TOKEN: "op-token",
    OPERATOR_EMAILS: "op@corp.com",
    APEX_HOST: "artifacts.test",
    WORKSPACE_SUFFIX: ".artifacts.test",
    MAIL_FROM: "sign-in@mail.artifacts.test",
  };
  await attach(["blog.example.org", "www.blog.example.org"]);
});

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

async function fetchAs(url: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("Cookie", init.cookie);
  if (init.method && init.method !== "GET" && !headers.has("Origin")) headers.set("Origin", new URL(url).origin);
  return worker.fetch(new Request(url, { ...init, headers, redirect: "manual" }), env as never, ctx);
}

async function attach(hosts: string[]) {
  const res = await fetchAs(`${APEX}/api/admin/workspaces/acme/site`, { method: "POST", headers: OP, body: JSON.stringify({ hosts }) });
  expect(res.status).toBe(200);
}

const session = async (email: string, host = "acme.artifacts.test") =>
  `${SESSION_COOKIE}=${await signToken(h.env.SESSION_SECRET, "session", 3600, { e: email, h: host, iat: Math.floor(Date.now() / 1000) })}`;

async function make(title = "Hello there", body = "FIRST words", owner = MIA): Promise<string> {
  const r = await h.hub.create({ title, description: `About ${title}`, files: { "index.md": `# ${title}\n\n${body}\n` }, owner });
  if (!r.ok) throw new Error("create failed");
  return r.id;
}

const post = (id: string, body: Record<string, unknown>, cookie?: string, headers: Record<string, string> = {}) =>
  fetchAs(`${ACME}/api/a/${id}/site`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), cookie });

const live = async () => ((await h.hub.siteIndex())?.posts ?? []).map((p) => p.slug);

test("only a signed-in owner or admin on the artifact's page publishes: no agent, token, link session or operator call does", async () => {
  const id = await make();
  const publish = { action: "publish", version: 1 };
  // Signed out, another member, another origin.
  expect((await post(id, publish)).status).toBe(401);
  expect((await post(id, publish, await session(ZED))).status).toBe(403);
  expect((await post(id, publish, await session(MIA), { Origin: "https://evil.example" })).status).toBe(403);
  expect((await post(id, publish, await session(MIA, "artifacts.test"))).status).toBe(401);
  // A presigned-link session, even the owner's, opens the page and nothing more.
  const link = await signToken(h.env.LOGIN_SECRET, "link", 600, { e: MIA, a: id, w: "acme" });
  const scoped = (await fetchAs(`${ACME}/s/${link}`)).headers.get("Set-Cookie")!.split(";")[0];
  expect((await fetchAs(`${ACME}/a/${id}`, { cookie: scoped })).status).toBe(200);
  expect((await post(id, publish, scoped)).status).toBe(401);
  // An agent's token is for /mcp, where no tool publishes; the page's API doesn't take it.
  const { token } = await h.hub.createToken(MIA, "agent");
  expect((await post(id, publish, undefined, { Authorization: `Bearer ${token}` })).status).toBe(401);
  const mcp = (body: unknown) =>
    fetchAs(`${ACME}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", Origin: "" }, body: JSON.stringify(body) });
  const tools = ((await (await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as { result: { tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] } }).result.tools;
  expect(tools.length).toBeGreaterThan(10);
  expect(tools.filter((t) => /publish|site/i.test(t.name))).toEqual([]);
  expect(tools.filter((t) => Object.keys(t.inputSchema.properties ?? {}).some((p) => /publish/i.test(p)))).toEqual([]);
  for (const name of ["site", "artifact_publish", "artifact_site"]) {
    const called = (await (await mcp({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { id, action: "publish", version: 1 } } })).json()) as { result?: { isError?: boolean }; error?: unknown };
    expect(Boolean(called.error) || called.result?.isError === true).toBe(true);
  }
  // The page's tool runner (owner-menu actions shared with MCP) has no such action either.
  expect((await runOwnerTool("site", { id, action: "publish", version: 1 }, { hub: h.hub as never, origin: ACME, env: env as never, slug: "acme", person: MIA, actor: MIA })).isError).toBe(true);
  // The operator attaches domains; it cannot publish.
  for (const path of ["publish", "site/publish"]) {
    expect((await fetchAs(`${APEX}/api/admin/workspaces/acme/${path}`, { method: "POST", headers: OP, body: JSON.stringify({ id, ...publish }) })).status).toBe(404);
  }
  await fetchAs(`${APEX}/api/admin/workspaces/acme/site`, { method: "POST", headers: OP, body: JSON.stringify({ hosts: ["blog.example.org"], id, ...publish }) });
  expect(await live()).toEqual([]);
  expect(await (await fetchAs(`${SITE}/`)).text()).toContain("Nothing published yet");

  // The owner, on the page, does; and so does a workspace admin.
  const done = await post(id, publish, await session(MIA));
  expect(done.status).toBe(200);
  expect(((await done.json()) as { site: { url: string; version: number } }).site).toMatchObject({ url: `${SITE}/posts/hello-there/`, version: 1 });
  expect(await live()).toEqual(["hello-there"]);
  expect((await post(id, publish, await session(ADMIN))).status).toBe(200);
  // Unpublishing is the same door.
  expect((await post(id, { action: "unpublish" }, await session(ZED))).status).toBe(403);
  expect((await post(id, { action: "unpublish" }, scoped)).status).toBe(401);
  expect(await live()).toEqual(["hello-there"]);
  expect((await post(id, { action: "unpublish" }, await session(MIA))).status).toBe(200);
  expect(await live()).toEqual([]);
});

test("uploaded audio answers Range requests, in the workspace and on the site, as an iPhone needs to play it", async () => {
  const id = await make();
  h.hub.putAsset(id, "assets/clip.m4a", "audio/mp4", new TextEncoder().encode("0123456789"));
  expect((await post(id, { action: "publish", version: 1 }, await session(MIA))).status).toBe(200);
  const token = await signToken(h.env.SESSION_SECRET, "frame", 600, { id, e: MIA, w: "acme" });
  for (const url of [`${ACME}/asset/${id}/assets/clip.m4a?t=${token}`, `${SITE}/posts/hello-there/assets/clip.m4a`]) {
    const get = async (headers: Record<string, string> = {}) => {
      const r = await fetchAs(url, { headers });
      return [r.status, r.headers.get("Content-Range"), await r.text()];
    };
    const whole = await fetchAs(url);
    expect([whole.status, whole.headers.get("Accept-Ranges"), whole.headers.get("Content-Type")]).toEqual([200, "bytes", "audio/mp4"]);
    expect(await get({ Range: "bytes=0-1" })).toEqual([206, "bytes 0-1/10", "01"]);
    expect(await get({ Range: "bytes=4-" })).toEqual([206, "bytes 4-9/10", "456789"]);
    expect(await get({ Range: "bytes=8-99" })).toEqual([206, "bytes 8-9/10", "89"]);
    expect(await get({ Range: "bytes=-3" })).toEqual([206, "bytes 7-9/10", "789"]);
    expect(await get({ Range: "bytes=10-" })).toEqual([416, "bytes */10", ""]);
    for (const Range of ["bytes=0-1,4-5", "bytes=5-2", "bytes=-", "items=0-1"]) expect(await get({ Range })).toEqual([200, null, "0123456789"]);
    expect(await get({ Range: "bytes=0-1", "If-Range": '"x"' })).toEqual([200, null, "0123456789"]);
  }
});

test("the site serves the published version only: a later save, upload or answer never reaches it", async () => {
  const id = await make();
  h.hub.putAsset(id, "assets/a.png", "image/png", PNG);
  await h.hub.setState(id, { "check/one": true, [`poll/q/${MIA}`]: 2 }, null);
  const mia = await session(MIA);
  expect((await post(id, { action: "publish", version: 1 }, mia)).status).toBe(200);
  const frameV1 = await (await fetchAs(`${SITE}/frame/${id}?v=1`)).text();
  expect(frameV1).toContain('"version":1');

  // Everything that changes afterwards stays in the workspace.
  expect((await h.hub.writeFiles(id, { "index.md": "# Hello there\n\nSECOND words\n" })).ok).toBe(true);
  h.hub.putAsset(id, "assets/b.png", "image/png", PNG);
  h.hub.putAsset(id, "assets/a.png", "image/png", new Uint8Array([9, 9, 9]));
  await h.hub.setState(id, { "check/two": true }, null);
  h.hub.updateMeta(id, { title: "Renamed draft" });

  const page = await (await fetchAs(`${SITE}/posts/hello-there/`)).text();
  expect(page).toContain(`/frame/${id}?v=1`);
  expect(page).not.toContain("v=2");
  expect(page).toContain("<title>Hello there · ");
  expect(page).not.toContain("Renamed draft");
  const boot = JSON.parse(/<script type="application\/json" id="site-boot">(.*?)<\/script>/.exec(page)![1]) as { shared: Record<string, unknown>; version: number };
  // People's answers were never copied; nor was anything set after publishing.
  expect(boot).toMatchObject({ version: 1, shared: { "check/one": true } });
  expect(Object.keys(boot.shared)).toEqual(["check/one"]);
  expect(page).not.toContain(MIA);
  expect(await (await fetchAs(`${SITE}/frame/${id}?v=1`)).text()).toBe(frameV1);
  for (const v of ["2", "0", "", "1x", "latest"]) expect((await fetchAs(`${SITE}/frame/${id}?v=${v}`)).status).toBe(404);
  expect((await fetchAs(`${SITE}/frame/${id}`)).status).toBe(404);
  expect(new Uint8Array(await (await fetchAs(`${SITE}/posts/hello-there/assets/a.png`)).arrayBuffer())).toEqual(PNG);
  expect((await fetchAs(`${SITE}/posts/hello-there/assets/b.png`)).status).toBe(404);
  // The workspace's own frame and asset addresses don't exist here, with or without a token from there.
  const token = await signToken(h.env.SESSION_SECRET, "frame", 600, { id, e: MIA, w: "acme" });
  expect((await fetchAs(`${SITE}/frame/${id}?v=2&t=${token}`)).status).toBe(404);
  expect((await fetchAs(`${SITE}/asset/${id}/assets/b.png?t=${token}`)).status).toBe(404);
  const state = h.hub.siteState(id)!;
  expect(state).toMatchObject({ version: 1, unpublishedChanges: true, live: true });

  // Publishing names the version on screen: one that is no longer the newest is refused, and nothing changes.
  const stale = await post(id, { action: "publish", version: 1 }, mia);
  expect(stale.status).toBe(400);
  expect(((await stale.json()) as { error: string }).error).toContain("v2 was saved after the v1");
  expect(h.hub.siteState(id)!.version).toBe(1);

  // Publishing again moves the site to that version, and only then.
  expect((await post(id, { action: "publish", version: 2 }, mia)).status).toBe(200);
  expect((await fetchAs(`${SITE}/frame/${id}?v=1`)).status).toBe(404);
  expect((await fetchAs(`${SITE}/frame/${id}?v=2`)).status).toBe(200);
  expect((await fetchAs(`${SITE}/posts/hello-there/assets/b.png`)).status).toBe(200);
  expect(await (await fetchAs(`${SITE}/posts/hello-there/`)).text()).toContain("<title>Renamed draft · ");

  // Unpublished (or deleted): every address stops answering.
  expect((await post(id, { action: "unpublish" }, mia)).status).toBe(200);
  for (const path of ["/posts/hello-there/", `/frame/${id}?v=2`, "/posts/hello-there/assets/a.png", `/og/${id}.jpg`]) expect((await fetchAs(`${SITE}${path}`)).status).toBe(404);
  expect(await (await fetchAs(`${SITE}/feed.xml`)).text()).not.toContain("hello-there");
  expect(await (await fetchAs(`${SITE}/sitemap.xml`)).text()).not.toContain("hello-there");
  expect((await post(id, { action: "publish", version: 2 }, mia)).status).toBe(200);
  // Archiving only hides it from its owner's list: the page, the home list, the feed and the sitemap keep it, and
  // a newer version can still be published.
  h.hub.updateMeta(id, { archived: true });
  expect(h.hub.siteState(id)).toMatchObject({ live: true });
  for (const path of ["/posts/hello-there/", `/frame/${id}?v=2`, "/posts/hello-there/assets/b.png"]) expect((await fetchAs(`${SITE}${path}`)).status).toBe(200);
  for (const path of ["/", "/feed.xml", "/sitemap.xml"]) expect(await (await fetchAs(`${SITE}${path}`)).text()).toContain("hello-there");
  expect((await post(id, { action: "publish", version: 2 }, mia)).status).toBe(200);
  h.hub.updateMeta(id, { archived: false });
  expect((await fetchAs(`${SITE}/posts/hello-there/`)).status).toBe(200);
  // Unpublish is still the one way off the site, archived or not.
  h.hub.updateMeta(id, { archived: true });
  expect((await post(id, { action: "unpublish" }, mia)).status).toBe(200);
  expect((await fetchAs(`${SITE}/posts/hello-there/`)).status).toBe(404);
});

test("an agent that asks for Markdown gets the published version's source, never a draft's, and caches keep it from the page", async () => {
  const mia = await session(MIA);
  const other = await make("Other post");
  expect((await post(other, { action: "publish", version: 1 }, mia)).status).toBe(200);
  const draft = await make("A draft");
  const body = [
    "# Numbers", "", "{/* AUTHOR NOTE", "over two lines */}", "",
    '<Stat label="Users" value="12" />', "", '<Callout tone="info">Mind the **gap**.</Callout>', "", '<Table data="rows.json" />', "",
    "```mermaid", "flowchart TD", "  a --> b", "```", "", "```js", "f({/* kept in code */});", "[code](/a/abc123)", "```", "", "Inline `{/* kept too */}` and ![A](assets/a.png).", "",
    `See [the other](/a/${other}#top), [the draft](/a/${draft}) and <a href="/a/${other}">this</a>.`, "",
  ].join("\n");
  const notes = `---\nowner: HIDDEN\n---\n\nMore <!-- HIDDEN --> [words](/a/${draft}), \`<!-- kept -->\`.\n`;
  const files = { "index.mdx": body, "notes.md": notes, "data/rows.json": '[{"plan":"Team","cost":12}]' };
  const r = await h.hub.create({ title: "Numbers", description: "What it adds up to", files, owner: MIA });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  h.hub.putAsset(r.id, "assets/a.png", "image/png", PNG);
  const agent = { Accept: "text/markdown, text/html;q=0.9, */*;q=0.8" };
  expect((await fetchAs(`${SITE}/posts/numbers/`, { headers: agent })).status).toBe(404);
  expect((await post(r.id, { action: "publish", version: 1, date: "2026-03-04" }, mia)).status).toBe(200);
  await h.hub.writeFiles(r.id, { "index.mdx": "# Numbers\n\nDRAFT words\n", "data/rows.json": '[{"plan":"DRAFT"}]' });
  h.hub.putAsset(r.id, "assets/b.png", "image/png", PNG);
  h.hub.updateMeta(r.id, { title: "DRAFT title" });

  const res = await fetchAs(`${SITE}/posts/numbers/`, { headers: agent });
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
  const text = await res.text();
  expect(text).toStartWith(`# Numbers\n\n> From ${SITE}/posts/numbers/\n>\n> Published 2026-03-04, updated `);
  // Every block and component is there as written, with the data it shows and where its files are.
  for (const part of [
    '<Stat label="Users" value="12" />', '<Callout tone="info">Mind the **gap**.</Callout>', '<Table data="rows.json" />', "```mermaid\nflowchart TD\n  a --> b\n```",
    "f({/* kept in code */});\n[code](/a/abc123)", "More  words, `<!-- kept -->`.", "`{/* kept too */}`", '### File: data/rows.json\n\n```json\n[{"plan":"Team","cost":12}]\n```', `- \`assets/a.png\` (image/png, 11 B): ${SITE}/posts/numbers/assets/a.png`,
    `See [the other](${SITE}/posts/other-post/#top), the draft and <a href="${SITE}/posts/other-post/">this</a>.`,
  ]) expect(text).toContain(part);
  for (const hidden of ["DRAFT", "AUTHOR NOTE", "HIDDEN", "b.png", draft, MIA]) expect(text).not.toContain(hidden);

  // The page itself is unchanged for a browser, and both say the answer depends on Accept.
  const page = await fetchAs(`${SITE}/posts/numbers/`, { headers: { Accept: "text/html,*/*;q=0.8" } });
  expect(page.headers.get("Content-Type")).toContain("text/html");
  for (const answer of [res, page]) expect(answer.headers.get("Vary")).toBe("Accept");
  // The page's header names its Markdown address, which answers anyone, and which search engines leave out.
  expect(page.headers.get("Link")).toBe('</posts/numbers/index.md>; rel="alternate"; type="text/markdown"');
  const named = await fetchAs(`${SITE}/posts/numbers/index.md`);
  expect(await named.text()).toBe(text);
  expect(named.headers.get("X-Robots-Tag")).toBe("noindex");
  expect((await fetchAs(`${SITE}/posts/nothing/index.md`)).status).toBe(404);
  expect((await fetchAs(`${SITE}/`, { headers: agent })).headers.get("Content-Type")).toContain("text/html");
  expect((await post(r.id, { action: "unpublish" }, mia)).status).toBe(200);
  expect((await fetchAs(`${SITE}/posts/numbers/`, { headers: agent })).status).toBe(404);
});

test("a site's domain serves its public addresses and nothing of the workspace; no session is read or set", async () => {
  const id = await make();
  const mia = await session(MIA);
  expect((await post(id, { action: "publish", version: 1 }, mia)).status).toBe(200);
  const about = await make("About", "Who writes this");
  expect((await post(about, { action: "publish", version: 1, kind: "page" }, mia)).status).toBe(200);

  const home = await fetchAs(`${SITE}/`);
  expect(home.status).toBe(200);
  expect(home.headers.get("X-Robots-Tag")).toBe("all");
  const html = await home.text();
  expect(html).toContain('href="/posts/hello-there/"');
  expect(html).toContain('href="/about/"');
  expect((await fetchAs(`${SITE}/about/`)).status).toBe(200);
  expect(await (await fetchAs(`${SITE}/robots.txt`)).text()).toBe(`User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
  const feed = await (await fetchAs(`${SITE}/feed.xml`)).text();
  expect(feed).toContain(`<link>${SITE}/posts/hello-there/</link>`);
  expect(feed).toContain(`<guid isPermaLink="true">${SITE}/posts/hello-there/</guid>`);
  expect(feed).not.toContain("/about/");
  const sitemap = await (await fetchAs(`${SITE}/sitemap.xml`)).text();
  expect([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])).toEqual([`${SITE}/`, `${SITE}/posts/hello-there/`, `${SITE}/about/`]);
  // One address per page, and the old site's addresses still lead somewhere.
  for (const [from, to] of [["/posts/hello-there", "/posts/hello-there/"], ["/about", "/about/"], ["/archive/", "/"], ["/sitemap-index.xml", "/sitemap.xml"]]) {
    const res = await fetchAs(`${SITE}${from}`);
    expect([res.status, res.headers.get("Location")]).toEqual([301, `${SITE}${to}`]);
  }
  const other = await fetchAs("https://www.blog.example.org/posts/hello-there/?x=1");
  expect([other.status, other.headers.get("Location")]).toEqual([301, `${SITE}/posts/hello-there/?x=1`]);

  // Nothing of the workspace answers here, signed in or not, and no cookie is ever set.
  const cookies = [mia, await session(MIA, "blog.example.org"), await session(ADMIN, "blog.example.org")].join("; ");
  const gone = ["/login", "/logout", "/settings", "/me", "/archived", "/authorize", "/switch", "/healthz", "/mcp", "/api/settings", "/api/me", `/api/a/${id}`, `/a/${id}`, `/a/${id}.md`, `/a/${id}/sync`, "/s/abc", "/auth/callback", "/oauth/token", "/oauth/register", "/.well-known/oauth-authorization-server", "/api/admin/workspaces", "/api/client-error", `/asset/${id}/assets/a.png`, "/posts/nope/", "/nope/"];
  for (const path of gone) {
    const res = await fetchAs(`${SITE}${path}`, { cookie: cookies, headers: OP });
    expect([path, res.status]).toEqual([path, 404]);
    expect(res.headers.get("Set-Cookie")).toBeNull();
  }
  for (const path of ["/", "/posts/hello-there/", "/feed.xml"]) expect((await fetchAs(`${SITE}${path}`, { cookie: cookies })).headers.get("Set-Cookie")).toBeNull();
  for (const path of ["/mcp", "/api/a/x/site", "/logout", "/"]) expect((await fetchAs(`${SITE}${path}`, { method: "POST", cookie: cookies, body: "{}" })).status).toBe(405);
  // The page carries no sign of the workspace's own chrome.
  const page = await (await fetchAs(`${SITE}/posts/hello-there/`, { cookie: cookies })).text();
  for (const piece of ['id="me"', 'id="presence"', 'id="threads"', "shell.js", "/sync", "report?url="]) expect(page).not.toContain(piece);

  // The workspace's own pages stay out of search engines, as before.
  expect((await fetchAs(`${ACME}/a/${id}`, { cookie: mia })).headers.get("X-Robots-Tag")).toBe("noindex, nofollow");

  // A hostname nobody attached is answered from the routing list alone.
  touched = [];
  const directory = h.directory as unknown as { workspace: (slug: string) => unknown };
  const lookup = directory.workspace.bind(h.directory);
  let asked = 0;
  directory.workspace = (slug: string) => (asked++, lookup(slug));
  const unknown = await fetchAs("https://someone-else.example.net/posts/hello-there/");
  expect(unknown.status).toBe(404);
  expect([touched, asked]).toEqual([[], 0]);
  // Detached, the site is gone from every hostname (what was published stays recorded for when it returns).
  await attach([]);
  touched = [];
  expect((await fetchAs(`${SITE}/`)).status).toBe(404);
  expect(touched).toEqual([]);
});

test("an address is chosen once: it never changes, and it stays the artifact's while unpublished", async () => {
  const id = await make();
  const mia = await session(MIA);
  const error = async (res: Response) => [res.status, ((await res.json()) as { error?: string }).error ?? ""] as const;
  for (const slug of ["Hello", "a--b", "-a", "a_b", "x".repeat(81)]) expect((await post(id, { action: "publish", version: 1, slug }, mia)).status).toBe(400);
  for (const slug of ["posts", "login", "api", "feed.xml", "frame", "mcp", "a"]) expect((await post(id, { action: "publish", version: 1, kind: "page", slug }, mia)).status).toBe(400);
  expect((await post(id, { action: "publish", version: 1, slug: "first-post", date: "2019-03-04" }, mia)).status).toBe(200);
  expect(h.hub.siteState(id)).toMatchObject({ kind: "post", slug: "first-post", date: "2019-03-04" });
  // Publishing again keeps the address and the first date; another one is refused.
  expect((await error(await post(id, { action: "publish", version: 1, slug: "renamed" }, mia)))[1]).toContain("can't change");
  expect((await error(await post(id, { action: "publish", version: 1, kind: "page" }, mia)))[1]).toContain("can't change");
  expect((await post(id, { action: "publish", version: 1 }, mia)).status).toBe(200);
  expect(h.hub.siteState(id)).toMatchObject({ slug: "first-post", date: "2019-03-04" });

  const other = await make("Another");
  expect((await error(await post(other, { action: "publish", version: 1, slug: "first-post" }, mia)))[1]).toContain("already has the address");
  // Unpublished, the address is still taken (old links mustn't land on someone else's page later).
  expect((await post(id, { action: "unpublish" }, mia)).status).toBe(200);
  expect((await post(other, { action: "publish", version: 1, slug: "first-post" }, mia)).status).toBe(400);
  // A page may share a post's word: they live at different addresses.
  expect((await post(other, { action: "publish", version: 1, kind: "page", slug: "first-post" }, mia)).status).toBe(200);
  // Coming back, the artifact is where it was.
  expect((await post(id, { action: "publish", version: 1 }, mia)).status).toBe(200);
  expect((await fetchAs(`${SITE}/posts/first-post/`)).status).toBe(200);
  // Only deleting the artifact frees its address.
  h.hub.delete(id);
  expect((await fetchAs(`${SITE}/posts/first-post/`)).status).toBe(404);
  const third = await make("Third");
  expect((await post(third, { action: "publish", version: 1, slug: "first-post" }, mia)).status).toBe(200);
});

test("images added from the page reach the agent, and the agent's tools say what is on the site and what is a draft", async () => {
  const id = await make();
  const mia = await session(MIA);
  const upload = (name: string, body: BodyInit, cookie = mia, type = "image/png") =>
    fetchAs(`${ACME}/api/a/${id}/upload?name=${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": type }, body, cookie });
  expect((await upload("Photo 1.PNG", PNG, await session(ZED))).status).toBe(403);
  expect((await upload("x.svg", "<svg/>", mia, "image/svg+xml")).status).toBe(400);
  expect((await upload("big.png", new Uint8Array(1.6 * 1024 * 1024))).status).toBe(413);
  expect(((await (await upload("Photo 1.PNG", PNG)).json()) as { path: string }).path).toBe("assets/Photo-1.png");
  // A second file with the same name never replaces the first.
  expect(((await (await upload("Photo 1.PNG", new Uint8Array([1, 2]))).json()) as { path: string }).path).toBe("assets/Photo-1-2.png");
  expect(new Uint8Array((await h.hub.asset(id, "assets/Photo-1.png"))!.data)).toEqual(PNG);

  const { token } = await h.hub.createToken(MIA, "agent");
  let n = 0;
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await fetchAs(`${ACME}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", Origin: "" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: args } }),
    });
    const { result } = (await res.json()) as { result: { isError?: boolean; content: { type: string; text?: string; mimeType?: string }[] } };
    return { error: result.isError === true, text: result.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"), images: result.content.filter((c) => c.type === "image") };
  };
  expect((await call("artifact_asset", { id, list: true })).text).toBe("assets/Photo-1-2.png (image/png, 2 bytes)\nassets/Photo-1.png (image/png, 11 bytes)");
  expect((await call("artifact_asset", { id, path: "assets/Photo-1.png", view: true })).images).toMatchObject([{ mimeType: "image/png" }]);
  const activity = (await call("artifact_activity", { id })).text;
  expect(activity).toContain(`${MIA} added assets/Photo-1.png (image/png, 11 bytes) from the page`);
  // Browsers won't play a file served as application/octet-stream.
  expect((await call("artifact_asset", { id, path: "assets/clip.m4a", base64: btoa("0123") })).text).toContain("audio/mp4");

  // Not published: the tools say so; published: where, and which version; after a save: that it is a draft.
  expect((await call("artifact_read", { id })).text).toContain("site: not published to https://blog.example.org/");
  expect((await post(id, { action: "publish", version: 1 }, mia)).status).toBe(200);
  expect((await call("artifact_list", {})).text).toContain("{site: post at https://blog.example.org/posts/hello-there/, v1 published");
  const saved = await call("artifact_edit", { id, path: "index.md", edits: [{ oldText: "FIRST", newText: "SECOND" }] });
  expect(saved.error).toBe(false);
  expect(saved.text).toContain("still shows v1: this save is a draft until its owner publishes it");
  expect((await call("artifact_read", { id })).text).toContain("v2 is an unpublished draft");
  // From a sign-in link the owner reads but can't publish: the page gets a pointer to signing in, not the controls.
  const linked = (await h.hub.openArtifact(id, MIA, true)) as { role: string; site?: unknown; siteSignIn?: boolean };
  expect([linked.role, linked.site, linked.siteSignIn]).toEqual(["edit", undefined, true]);
  expect(((await h.hub.openArtifact(id, MIA, false)) as { site?: { state: { unpublishedChanges: boolean } } }).site?.state.unpublishedChanges).toBe(true);
  expect((await call("artifact_activity", { id })).text).toContain(`${MIA} published v1 to the site as a post ("hello-there")`);
});

test("what an agent suggests for a first publish fills the owner's form and nothing else: the site is unchanged, and a published address stays", async () => {
  const { token } = await h.hub.createToken(MIA, "agent");
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await fetchAs(`${ACME}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", Origin: "" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const { result } = (await res.json()) as { result: { isError?: boolean; content: { type: string; text?: string }[]; structuredContent?: { site?: unknown } } };
    return { error: result.isError === true, text: result.content.map((c) => c.text ?? "").join("\n"), site: result.structuredContent?.site };
  };
  const mia = await session(MIA);
  const taken = await make("Taken");
  expect((await post(taken, { action: "publish", version: 1, slug: "taken" }, mia)).status).toBe(200);
  const id = await make("Draft one");
  const overview = async () => ((await (await fetchAs(`${ACME}/api/a/${id}`, { cookie: mia })).json()) as { site: { state: unknown; proposal?: unknown } }).site;
  const siteNow = () =>
    Promise.all(["/", "/feed.xml", "/sitemap.xml", "/about/", "/posts/about/", "/posts/draft-one/", "/posts/taken/"].map(async (p) => [p, (await fetchAs(`${SITE}${p}`)).status, await (await fetchAs(`${SITE}${p}`)).text()]));
  const before = await siteNow();

  // Checked as a publish request would be...
  for (const site of [{ slug: "Not Valid" }, { kind: "page", slug: "login" }, { date: "2026-02-31" }, { kind: "essay" }, "about"]) {
    expect((await call("artifact_update", { id, site })).error).toBe(true);
  }
  expect((await overview()).proposal).toBeUndefined();
  // ...except that an address someone else holds is only a warning: nothing is reserved, and the owner's publish is what gets refused.
  const warned = await call("artifact_update", { id, site: { slug: "taken" } });
  expect([warned.error, warned.text.includes("Warning: another post already has the address /posts/taken/")]).toEqual([false, true]);
  const suggested = await call("artifact_update", { id, site: { kind: "page", slug: "about", date: "2026-01-02" } });
  expect(suggested.text).toContain("Suggested for its first publish: a page at /about/, dated 2026-01-02. Nothing is published");

  // The agent reads it back and the owner's page gets it; the site, and the artifact's place on it, haven't moved.
  const read = await call("artifact_read", { id });
  expect(read.site).toEqual({ published: false, proposal: { kind: "page", slug: "about", date: "2026-01-02" } });
  expect(read.text).toContain("site: not published to https://blog.example.org/; suggested for its first publish: a page at /about/, dated 2026-01-02");
  expect(await overview()).toMatchObject({ state: null, proposal: { kind: "page", slug: "about", date: "2026-01-02" } });
  expect(await siteNow()).toEqual(before);
  expect(h.hub.siteState(id)).toBeNull();
  expect(await live()).toEqual(["taken"]);
  // {} clears it.
  expect((await call("artifact_update", { id, site: {} })).text).toContain("Cleared");
  expect((await overview()).proposal).toBeUndefined();

  // The owner publishes what they chose, not what was suggested, and the suggestion is spent.
  await call("artifact_update", { id, site: { kind: "page", slug: "about" } });
  expect((await post(id, { action: "publish", version: 1, kind: "post", slug: "mine", date: "2026-03-04" }, mia)).status).toBe(200);
  expect(h.hub.siteState(id)).toMatchObject({ kind: "post", slug: "mine", date: "2026-03-04" });
  expect((await overview()).proposal).toBeUndefined();
  expect((await fetchAs(`${SITE}/about/`)).status).toBe(404);

  // An agent archiving a published artifact leaves it on the site, and is told so.
  const archived = await call("artifact_update", { id, archived: true });
  expect(archived.text).toContain("Still on the site at");
  expect(h.hub.siteState(id)).toMatchObject({ live: true });
  expect((await fetchAs(`${SITE}/posts/mine/`)).status).toBe(200);
  expect((await call("artifact_update", { id, archived: false })).text).not.toContain("Still on the site");

  // Once it has an address, a suggestion is refused and changes nothing, on the site or off it (the title sent with it included).
  const published = await siteNow();
  for (const site of [{ kind: "page", slug: "elsewhere" }, { slug: "renamed" }, { date: "2020-01-01" }]) {
    expect((await call("artifact_update", { id, title: "Renamed", site })).error).toBe(true);
  }
  expect(await siteNow()).toEqual(published);
  expect(h.hub.siteState(id)).toMatchObject({ kind: "post", slug: "mine", date: "2026-03-04", unpublishedChanges: false });
  // Unpublished, the address is still its own.
  expect((await post(id, { action: "unpublish" }, mia)).status).toBe(200);
  expect((await call("artifact_update", { id, site: { slug: "renamed" } })).error).toBe(true);
  expect((await post(id, { action: "publish", version: 1 }, mia)).status).toBe(200);
  expect((await fetchAs(`${SITE}/posts/mine/`)).status).toBe(200);
});

test("without a site domain nothing changes: no site state, no publishing, no site settings", async () => {
  await attach([]);
  const id = await make();
  const mia = await session(MIA);
  const res = await post(id, { action: "publish", version: 1 }, mia);
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: string }).error).toContain("no site");
  expect(((await (await fetchAs(`${ACME}/api/a/${id}`, { cookie: mia })).json()) as { site: unknown }).site).toBeNull();
  expect(((await (await fetchAs(`${ACME}/api/settings`, { cookie: mia })).json()) as { site: unknown }).site).toBeNull();
  expect((await fetchAs(`${ACME}/api/settings/site`, { method: "POST", cookie: await session(ADMIN), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "X" }) })).status).toBe(400);
  expect(await (await fetchAs(`${ACME}/a/${id}`, { cookie: mia })).text()).not.toContain('"site"');
  expect((await runOwnerTool("artifact_update", { id, site: { slug: "hello" } }, { hub: h.hub as never, origin: ACME, env: env as never, slug: "acme", person: MIA, actor: MIA })).isError).toBe(true);
  // A hostname belongs to one workspace, and never to the service's own names.
  const operator = (body: Record<string, unknown>) => fetchAs(`${APEX}/api/admin/workspaces/acme/site`, { method: "POST", headers: OP, body: JSON.stringify(body) });
  for (const hosts of [["acme.artifacts.test"], ["artifacts.test"], ["not a host"], ["localhost"]]) expect((await operator({ hosts })).status).toBe(400);
  // The operator can name the site as its domain is attached. A name that won't do attaches nothing; only what is given changes.
  for (const bad of [{ hosts: [], title: "Notes" }, { hosts: ["blog.example.org"], title: " " }, { hosts: ["blog.example.org"], author: 7 }]) expect((await operator(bad)).status).toBe(400);
  expect(await h.hub.siteHosts()).toEqual([]);
  expect(await (await operator({ hosts: ["blog.example.org"], title: "Notes", author: "Ada" })).json()).toEqual({ hosts: ["blog.example.org"], url: "https://blog.example.org/", site: { title: "Notes", description: "", author: "Ada", credit: true } });
  expect(((await (await operator({ hosts: ["blog.example.org"], description: "Written down" })).json()) as { site: unknown }).site).toEqual({ title: "Notes", description: "Written down", author: "Ada", credit: true });
  expect(await (await fetchAs(`${SITE}/`)).text()).toContain("Notes");
});

test("backups, restores and exports carry the site: settings, what is published, and its files", async () => {
  const bucket = new FakeR2();
  h = await createHub({ BACKUPS: bucket });
  h.hub.setSiteHosts(["blog.example.org"]);
  h.hub.setSiteSettings({ title: "Notes", description: "Things I wrote down", author: "Ada", credit: false });
  const id = await make("Kept", "body", ADMIN);
  h.hub.putAsset(id, "assets/a.png", "image/png", PNG);
  await h.hub.sitePublish(id, ADMIN, { version: 1, date: "2020-01-02" }, ACME);
  const draft = await make("Draft", "body", ADMIN);
  h.hub.proposeSite(draft, { kind: "page", slug: "later" });
  const before = { index: await h.hub.siteIndex(), frame: await h.hub.siteFrame(id, 1) };
  expect(before.index!.posts).toMatchObject([{ slug: "kept", date: "2020-01-02", version: 1 }]);

  expect(await h.hub.backup()).toEqual({ queued: true });
  await runJobs(h);
  const [run] = await h.hub.backups();
  // Then all of it is lost or changed.
  h.hub.setSiteSettings({ title: "Changed", credit: true });
  h.hub.proposeSite(draft, {});
  h.hub.delete(id);
  expect((await h.hub.siteIndex())!.posts).toEqual([]);
  await h.hub.restore(run);
  await runJobs(h);

  expect(await h.hub.siteIndex()).toEqual(before.index);
  expect(h.hub.siteSettings()).toEqual({ title: "Notes", description: "Things I wrote down", author: "Ada", credit: false });
  expect(await h.hub.siteFrame(id, 1)).toEqual(before.frame);
  expect(new Uint8Array(h.hub.siteAsset({ kind: "post", slug: "kept" }, "assets/a.png")!.data)).toEqual(PNG);
  expect(h.hub.siteState(id)).toMatchObject({ live: true, slug: "kept", unpublishedChanges: false });
  expect(h.hub.siteOverview(draft)!.proposal).toEqual({ kind: "page", slug: "later" });

  // An export (and so an import elsewhere) has the same tables.
  const copy = await createHub({}, "copy");
  copy.hub.setSiteHosts(["copy.example.org"]);
  await copy.hub.importBegin();
  for (const table of ["artifacts", "files", "blobs", "builds", "assets", "site_settings", "site_posts", "site_assets", "site_proposals"]) {
    for (let after: number | null = 0; after !== null; ) {
      const page = h.hub.exportPage(table, after);
      copy.hub.importRows(table, page.rows);
      after = page.next;
    }
  }
  // An import must keep an admin.
  copy.hub.importRows("members", h.hub.exportPage("members").rows);
  await copy.hub.importEnd();
  expect((await copy.hub.siteIndex())!.posts).toMatchObject([{ slug: "kept", date: "2020-01-02" }]);
  expect(copy.hub.siteSettings().title).toBe("Notes");
  expect(copy.hub.siteOverview(draft)!.proposal).toEqual({ kind: "page", slug: "later" });
  expect(new Uint8Array(copy.hub.siteAsset({ kind: "post", slug: "kept" }, "assets/a.png")!.data)).toEqual(PNG);
});

test("the static copy keeps text and structure and nothing that runs, loads or names a draft", async () => {
  const html = `<html><head><script>steal()</script><style>p{}</style></head><body><div id="root"><div class="prose"><h1 id="top" onclick="x()">Title</h1>
<p style="color:red">Text <a href="https://example.com/" onclick="x()">out</a> <a href="javascript:x()">bad</a> <a href="/a/aaaaaaaaaaaaa">there</a> <a href="/a/abbbbbbbbbbbb">draft</a></p>
<img src="/asset/a1/assets/in.webp?t=secret-token" alt="In" onerror="x()"><img src="/asset/a1/assets/later.webp?t=secret-token"><img src="https://tracker.example/p.gif">
<iframe src="https://example.com"></iframe><form action="/x"><input name="q" value="typed"></form><button>Do <span>it</span></button><figure><button aria-label="Enlarge image: In"><img src="/asset/a1/assets/in.webp?t=secret-token" alt="Fig"> zoom</button><figcaption>Cap</figcaption></figure><svg onload="x()"><script>y()</script></svg>
<pre><code class="lang">a &lt; b</code></pre></div></div><pre id="art-check">{}</pre></body></html>`;
  const out = (await sanitizeArticle(html, { asset: (p) => (p === "assets/in.webp" ? `/posts/x/${p}` : null), artifact: (id) => (id === "aaaaaaaaaaaaa" ? "/posts/there/" : null) }))!;
  // Ids are stored under a prefix, so none can be one of the post page's own.
  expect(out).toContain('<h1 id="h-top">Title</h1>');
  expect(out).toContain('<a href="https://example.com/">out</a>');
  expect(out).toContain('<a href="/posts/there/">there</a>');
  expect(out).toContain('<img src="/posts/x/assets/in.webp" alt="In" loading="lazy">');
  expect(out).toContain("<pre><code>a &lt; b</code></pre>");
  // A figure's picture survives the button that enlarges it; the button's own words don't.
  expect(out).toContain('<figure><img src="/posts/x/assets/in.webp" alt="Fig" loading="lazy"><figcaption>Cap</figcaption></figure>');
  expect(out).not.toMatch(/Do|zoom/);
  for (const gone of ["script", "steal", "style", "onclick", "onerror", "onload", "javascript:", "iframe", "<form", "<input", "typed", "button", "svg", "class=", "secret-token", "later.webp", "tracker.example", "/a/abbbbbbbbbbbb", "art-check"]) {
    expect(out).not.toContain(gone);
  }
  expect(publicState({ "check/1": true, [`approve/go/${MIA}`]: { ok: true }, "comments/main/1": { text: "hi", by: MIA }, note: "plain" })).toEqual({ "check/1": true, note: "plain" });
});

// Found in review: <xmp><script>alert(1)</script></xmp> came back as a live script (an unknown element was
// unwrapped, and the parser had read its content as raw text), and a heading "Site boot" took the page's own id.
test("the static copy never writes out what a parser read as raw text, keeps its ids apart from the page's, and reads back as itself", async () => {
  const links = { asset: (p: string) => (p === "assets/in.webp" ? `/posts/x/${p}` : null), artifact: (id: string) => (id === "aaaaaaaaaaaaa" ? "/posts/there/" : null) };
  const page = (inner: string) => `<!doctype html><html><head><title>T</title></head><body>outside<div id="root">${inner}</div><pre id="art-check">{}</pre></body></html>`;
  // [what the page holds, what is stored]
  const cases: [string, string][] = [
    ['<xmp><script>alert(1)</script></xmp><p>hi</p>', "<p>hi</p>"],
    ['<noembed><img src=x onerror=alert(2)></noembed><p>hi</p>', "<p>hi</p>"],
    ['<noframes><script>alert(3)</script></noframes><listing><script>alert(4)</script></listing><p>hi</p>', "<p>hi</p>"],
    ['<p>hi</p><plaintext><script>alert(5)</script>', "<p>hi</p>"],
    ['<textarea><script>alert(6)</script></textarea><title><img src=x onerror=alert(7)></title><p>hi</p>', "<p>hi</p>"],
    ['<iframe><script>alert(8)</script></iframe><noscript><img src=x onerror=alert(9)></noscript><style>p{}</style><script>alert(10)</script><p>hi</p>', "<p>hi</p>"],
    ['<template><script>alert(11)</script><b>t</b></template><p>hi</p>', "<p>hi</p>"],
    ['<svg><style><img src=x onerror=alert(12)></style><![CDATA[<script>alert(13)</script>]]><foreignObject><p>in</p></foreignObject></svg><p>hi</p>', "<p>hi</p>"],
    ['<math><mtext><b>m</b></mtext><annotation-xml encoding="text/html"><script>alert(14)</script></annotation-xml></math><p>hi</p>', "<p>hi</p>"],
    ['<p>a<!-- <script>alert(15)</script> --><?pi x ?>b</p>', "<p>ab</p>"],
    // Outside SVG these end at their first ">", as a browser reads them: what follows is text.
    ['<p>a<?pi <script>alert(16)</script> ?>b</p>', "<p>aalert(16) ?&gt;b</p>"],
    ['<p>a<![CDATA[<script>alert(17)</script>]]>b</p>', "<p>aalert(17)]]&gt;b</p>"],
    // An element this file has never heard of goes with what it holds; a known wrapper only loses its tag.
    ['<some-widget><script>alert(18)</script><p>inside</p></some-widget><span class="x">kept</span>', "kept"],
    ['</script></xmp></p><P CLASS=a onclick=x()>up</P><ABBR Title=\'a "b" > <c\'>ab</ABBR><br/>', '<p>up</p><abbr title="a &quot;b&quot; &gt; &lt;c">ab</abbr><br>'],
    ['<p>1 < 2 > 0 &amp; &lt;b&gt;</p><pre><code>a\n\n\n\nb</code></pre>', "<p>1 &lt; 2 &gt; 0 &amp; &lt;b&gt;</p><pre><code>a\n\n\n\nb</code></pre>"],
    ["<a href='https://e.example/\"onmouseover=\"alert(19)'>q</a> <a href=\"JaVaScRiPt:alert(20)\">j</a> <a href=\"//evil.example/\">s</a>", '<a href="https://e.example/&quot;onmouseover=&quot;alert(19)">q</a> j s'],
    // The page's own ids (site-boot, status, frame-host...) can't be taken, and links within the page still land.
    ['<h2 id="site-boot">Site boot</h2><h2 id="h-own">Own</h2><p><a href="#site-boot">up</a> <a href="/a/aaaaaaaaaaaaa#part">there</a></p>', '<h2 id="h-site-boot">Site boot</h2><h2 id="h-own">Own</h2><p><a href="#h-site-boot">up</a> <a href="/posts/there/#part">there</a></p>'],
    // A Markdown heading has no id of its own: its block's name is what a link within the page points at.
    ['<h2 data-b="what-went-well" class="x">What went well</h2><div data-b="what-went-well-1"><p><a href="#what-went-well">see</a></p></div>', '<h2 id="h-what-went-well">What went well</h2><div><p><a href="#h-what-went-well">see</a></p></div>'],
    // A folded section keeps everything in it, open or not.
    [
      '<details class="d"><summary>More <b>detail</b></summary><p>Folded</p><img src="/asset/a1/assets/in.webp?t=k" alt="In"><table><tbody><tr><td>1</td></tr></tbody></table></details><details open=""><summary>Open</summary><p>Shown</p></details>',
      '<details><summary>More <b>detail</b></summary><p>Folded</p><img src="/posts/x/assets/in.webp" alt="In" loading="lazy"><table><tbody><tr><td>1</td></tr></tbody></table></details><details><summary>Open</summary><p>Shown</p></details>',
    ],
    ['<div><section><div> </div></section></div><p>x</p>', "<p>x</p>"],
  ];
  const stored: string[] = [];
  for (const [inner, want] of cases) {
    const out = await sanitizeArticle(page(inner), links);
    expect(out).toBe(want);
    if (out === null) continue;
    expect(out).not.toMatch(/<script|<img src="?x|onerror=|onclick|<style|<!--|<\?|outside/i);
    expect(await sanitizeArticle(page(out), links)).toBe(out);
    stored.push(out);
  }
  const whole = stored.join("\n");
  expect(await sanitizeArticle(page(whole), links)).toBe(whole);
  // Outside a document, nothing but the root's content is kept either.
  expect(await sanitizeArticle('before <b>x</b><!-- c --><div id="root"><p>in</p></div> after', links)).toBe("<p>in</p>");
});
