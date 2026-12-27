// Support: requests from people and their agents, the operator's assistant working them through the support
// tools, announcements that wait for the operator, product errors, and the inbox.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { ADMIN, createHub, FakeCtx, FakeKV, type Harness } from "./support/do-harness.ts";
import { handleMcp, type Ctx } from "../src/worker/mcp.ts";

const { default: worker } = await import("../src/worker/index.ts");
const { Workspace } = await import("../src/worker/hub.ts");

let h: Harness;
let env: Record<string, unknown>;
let hubs: Map<string, unknown>;
let mail: { to: string; subject: string }[];
/** What the operator's phone got: one entry per Pushover message. */
let pushes: { title: string; message: string; url: string }[];
const realFetch = globalThis.fetch;
const OP = "op@corp.com";
const ANA = "ana@corp.com";
const APEX = "https://artifacts.test";
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

beforeEach(async () => {
  h = await createHub();
  await h.hub.setMember(ANA, "member", ADMIN);
  hubs = new Map([["acme", h.hub]]);
  mail = [];
  env = {
    ...h.env,
    WORKSPACE: { getByName: (slug: string) => hubs.get(slug) ?? hubs.set(slug, new Workspace(new FakeCtx() as never, h.env as never)).get(slug) },
    OAUTH_KV: new FakeKV(),
    EMAIL: { send: async (m: { to: string; subject: string }) => void mail.push(m) },
    CONSENT_SECRET: "test-consent-secret-that-is-long-enough",
    OPERATOR_TOKEN: "op-token",
    OPERATOR_EMAILS: OP,
    APEX_HOST: "artifacts.test",
    APEX_ORIGIN: APEX,
    WORKSPACE_SUFFIX: ".artifacts.test",
    MAIL_FROM: "sign-in@mail.artifacts.test",
  };
  // The hubs read the same env (the harness shares it), so they see WORKSPACE and the operator too.
  Object.assign(h.env, env);
  // The operator watches support on their phone.
  h.directory.addChannel(OP, "pushover", { user: "u-op", token: "t-op" }, "Phone");
  pushes = [];
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://api.pushover.net/")) return realFetch(input as never, init);
    const form = init.body as URLSearchParams;
    pushes.push({ title: form.get("title")!, message: form.get("message")!, url: form.get("url")! });
    return Response.json({ status: 1 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The support workspace, after everything a write started in the background has finished. */
async function settled() {
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const ctx = (support as unknown as { ctx: { waited: Promise<unknown>[] } }).ctx;
  // What finishes may start more (a reply moves the status, which writes again).
  for (let n = -1; n !== ctx.waited.length; ) {
    n = ctx.waited.length;
    await Promise.all(ctx.waited);
  }
  return support;
}

const view = (support: InstanceType<typeof Workspace>, id: string) => support.state(id)["case/view"] as { status: string; resolution: string | null; fix?: Record<string, string>; ask: boolean };

async function cookieOn(host: string, email: string) {
  const { signToken } = await import("../src/worker/session.ts");
  return `__Host-art_session=${await signToken(h.env.SESSION_SECRET, "session", 600, { e: email, h: host, iat: Math.floor(Date.now() / 1000) })}`;
}

function mcpCtx(slug: string, person: string): Ctx {
  return { hub: (hubs.get(slug) ?? h.hub) as never, origin: `https://${slug}.artifacts.test`, env: env as never, slug, person, actor: "agent" };
}

async function call(slug: string, person: string, name: string, args: Record<string, unknown>) {
  const res = await handleMcp(new Request(`https://${slug}.artifacts.test/mcp`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), mcpCtx(slug, person));
  const body = (await res.json()) as { result?: { isError: boolean; content: { text: string }[]; structuredContent?: any }; error?: { message: string } };
  if (body.error) return { error: true, text: body.error.message, data: null };
  return { error: body.result!.isError, text: body.result!.content[0].text, data: body.result!.structuredContent };
}

async function tools(slug: string, person: string): Promise<string[]> {
  const res = await handleMcp(new Request(`https://${slug}.artifacts.test/mcp`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), mcpCtx(slug, person));
  return ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
}

/** Events the operator's assistant would get from the support workspace, from the start. */
async function poll(name: string) {
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const r = (await support.eventsPoll(OP, { name, cursor: "s0" })) as { result: { events: { data: Record<string, unknown> }[] } };
  return r.result.events.map((e) => e.data);
}

const report = () => call("acme", ANA, "support_report", { kind: "bug", title: "Table is blank on my phone", details: "Opened the budget page; the table shows nothing.", page: "https://acme.artifacts.test/a/abcdefghijklm" });

test("an agent reports a problem: one private page, the person's message starts its conversation, and they and the operator hear about it", async () => {
  const r = await report();
  expect(r.error).toBe(false);
  expect(r.data.number).toBe(1);
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  expect(h.directory.workspace("support")).not.toBeNull();
  const c = h.directory.supportCase(1)!;
  expect(c).toMatchObject({ reporter: ANA, viaAgent: true, kind: "bug", status: "open", resolution: null, waiting: "us", workspace: "acme", notes: [] });
  // One page per request, shared with the person who sent it only.
  expect(support.meta(c.artifactId)!.shares).toEqual([{ email: ANA, role: "edit" }]);
  expect(support.list(OP)).toHaveLength(1);
  expect(support.list(ANA).map((a) => a.id)).toEqual([c.artifactId]);
  const [thread] = support.threads(c.artifactId);
  expect(thread.comments[0]).toMatchObject({ by: ANA });
  expect(thread.comments[0].text).toContain("the table shows nothing");
  expect(thread.comments[0].text).toContain("agent on their behalf");
  expect(support.conversationOf(c.artifactId)).toBe(thread.id);
  expect(view(support, c.artifactId)).toMatchObject({ status: "open", resolution: null, ask: false });
  // The page shows what they shared: never artifact content, and ids taken out of the page address.
  const data = JSON.parse(support.files(c.artifactId)["data/case.json"]);
  expect(data.context.page).toBe("acme.artifacts.test/a/<id>");
  expect(h.directory.inbox(ANA).items[0]).toMatchObject({ kind: "support", url: `https://support.artifacts.test/a/${c.artifactId}` });
  expect(mail.some((m) => m.to === ANA && m.subject.startsWith("We got your problem"))).toBe(true);
  // The operator's phone: one push for the new request, none for its first message as a "reply".
  await settled();
  expect(pushes).toHaveLength(1);
  expect(pushes[0]).toMatchObject({ title: "New problem #1: Table is blank on my phone", url: `https://support.artifacts.test/a/${c.artifactId}` });
  expect(pushes[0].message).toContain(ANA);
  // Their own requests, through their agent: the list, and one with its conversation.
  expect((await call("acme", ANA, "support_requests", {})).text).toContain("#1 [open] Table is blank");
  const one = await call("acme", ANA, "support_requests", { case: 1 });
  expect(one.data.conversation[0]).toMatchObject({ from: "user" });
  expect(one.text).toContain("the table shows nothing");
  expect((await call("acme", "eve@corp.com", "support_requests", { case: 1 })).error).toBe(true);
});

test("the support tools exist only for the operator, on the support workspace; people can't set a request's status or make a request page", async () => {
  await report();
  expect(await tools("acme", ANA)).toContain("support_report");
  expect(await tools("acme", ANA)).not.toContain("support_update");
  expect(await tools("acme", OP)).not.toContain("support_update");
  expect(await tools("support", OP)).toContain("support_update");
  expect((await call("support", ANA, "support_cases", {})).text).toContain("Unknown tool");
  const c = h.directory.supportCase(1)!;
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  expect(() => support.setState(c.artifactId, { "case/view": { status: "closed" } }, ANA, undefined, { role: "edit" })).toThrow("support tools");
  // The request page's component is the service's: nobody saves a page of their own with it.
  const made = await h.hub.create({ title: "Mine", files: { "index.mdx": '<SupportCase data="case.json" />\n' }, owner: ANA });
  expect(made.ok).toBe(false);
});

test("the assistant asks for more, then ships a fix: the person sees each step and is told once, and each call is one push", async () => {
  await report();
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const c = h.directory.supportCase(1)!;
  mail = [];
  pushes = [];
  const asked = await call("support", OP, "support_update", { case: 1, status: "needs_info", message: "Which phone and browser?" });
  expect(asked.error).toBe(false);
  expect(view(support, c.artifactId).status).toBe("needs_info");
  expect(h.directory.supportCase(1)!.waiting).toBe("customer");
  expect(support.threads(c.artifactId)[0].comments.at(-1)).toMatchObject({ by: "agent", text: "Which phone and browser?" });
  expect(mail.filter((m) => m.to === ANA)).toHaveLength(1);
  // The status change and the reply it came with are one push, not two.
  await settled();
  expect(pushes).toHaveLength(1);
  expect(pushes[0].title).toBe("#1 Waiting on them: Table is blank on my phone");
  expect(pushes[0].message).toContain("Open → Waiting on them");
  expect(pushes[0].message).toContain("Our reply: Which phone and browser?");
  // The same status again tells nobody again.
  await call("support", OP, "support_update", { case: 1, status: "needs_info" });
  expect(mail.filter((m) => m.to === ANA)).toHaveLength(1);
  expect(pushes).toHaveLength(1);
  // Their answer moves it back to in progress by itself: again one push, with what they said.
  expect((await call("acme", ANA, "support_reply", { case: 1, message: "iPhone, Safari." })).error).toBe(false);
  await settled();
  expect(h.directory.supportCase(1)).toMatchObject({ status: "in_progress", waiting: "us" });
  expect(pushes).toHaveLength(2);
  expect(pushes[1].message).toContain("Waiting on them → In progress");
  expect(pushes[1].message).toContain("iPhone, Safari.");
  await call("support", OP, "support_update", { case: 1, status: "fix_released", fix: { summary: "Tables show as cards on phones.", version: "v42", commit: "abc123" } });
  expect(view(support, c.artifactId)).toMatchObject({ status: "fix_released", ask: true, fix: { summary: "Tables show as cards on phones.", version: "v42" } });
  // The commit is the team's; the page never holds it.
  expect(JSON.stringify(support.state(c.artifactId))).not.toContain("abc123");
  expect(h.directory.supportCase(1)!.fix).toMatchObject({ commit: "abc123" });
  // The person confirms on the page: an answer the assistant hears about.
  support.setState(c.artifactId, { [`approve/fixed/${ANA}`]: { decision: "approve" } }, ANA, undefined, { role: "edit" });
  expect((await poll("artifact.answered")).at(-1)).toMatchObject({ by: ANA, decision: "approve" });
  await settled();
  expect(h.directory.supportCase(1)).toMatchObject({ status: "closed", resolution: "fixed", waiting: "closed" });
  // Closed, then picked up again, counts in the stats.
  await call("support", OP, "support_update", { case: 1, status: "in_progress" });
  expect(h.directory.supportStats().reopened).toEqual([{ case: 1, title: "Table is blank on my phone", reopened: 1 }]);
  // Closing says why; a resolution goes with nothing else.
  expect((await call("support", OP, "support_update", { case: 1, status: "closed" })).text).toContain("say why it's closed");
  expect((await call("support", OP, "support_update", { case: 1, status: "open", resolution: "answered" })).text).toContain("goes with status closed");
  expect((await call("support", OP, "support_update", { case: 1, status: "closed", resolution: "answered" })).error).toBe(false);
  expect(view(support, c.artifactId)).toMatchObject({ status: "closed", resolution: "answered", ask: false });
});

test("the person's replies wake the assistant through events and reach the operator's phone; their agent can reply (within limits)", async () => {
  await report();
  expect((await poll("comment.created"))[0]).toMatchObject({ by: ANA });
  await call("support", OP, "support_update", { case: 1, status: "in_progress", message: "Looking." });
  expect(h.directory.supportCase(1)!.waiting).toBe("us");
  await settled();
  pushes = [];
  expect((await call("acme", ANA, "support_reply", { case: 1, message: "iPhone, Safari." })).error).toBe(false);
  expect((await call("acme", "eve@corp.com", "support_reply", { case: 1, message: "hi" })).text).toContain("no request #1 of yours");
  expect(String((await poll("comment.created")).at(-1)?.text)).toContain("iPhone, Safari.");
  await settled();
  expect(pushes).toHaveLength(1);
  expect(pushes[0].title).toBe("Reply on #1: Table is blank on my phone");
  // Writing back after a fix, instead of using the page's buttons, is theirs to be answered: it doesn't close over them.
  await call("support", OP, "support_update", { case: 1, status: "fix_released" });
  await call("acme", ANA, "support_reply", { case: 1, message: "Still blank for me." });
  await settled();
  expect(h.directory.supportCase(1)).toMatchObject({ status: "in_progress", waiting: "us" });
  // Housekeeping answers nobody: a plan alone leaves it waiting on us.
  await call("support", OP, "support_update", { case: 1, status: "closed", resolution: "answered" });
  await new Promise((r) => setTimeout(r, 5));
  await call("acme", ANA, "support_reply", { case: 1, message: "And another thing." });
  await settled();
  await new Promise((r) => setTimeout(r, 5));
  await call("support", OP, "support_update", { case: 1, plan: "Look again." });
  expect(h.directory.supportCase(1)!.waiting).toBe("us");
  await new Promise((r) => setTimeout(r, 5));
  // A closed request the person writes on needs a response again, and the work list finds it.
  await call("support", OP, "support_update", { case: 1, status: "closed", resolution: "answered", message: "Answered above." });
  expect((await call("support", OP, "support_cases", { needs: "response" })).data.cases).toHaveLength(0);
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const c = h.directory.supportCase(1)!;
  await new Promise((r) => setTimeout(r, 5));
  support.addComment(c.artifactId, ANA, { thread: support.conversationOf(c.artifactId)!, text: "One more thing." }, "https://support.artifacts.test", undefined, "edit");
  await settled();
  expect(h.directory.supportCase(1)).toMatchObject({ status: "closed", waiting: "us" });
  expect((await call("support", OP, "support_cases", { needs: "response" })).data.cases.map((x: { n: number }) => x.n)).toEqual([1]);
  expect((await call("support", OP, "support_cases", { artifact: c.artifactId })).data.cases[0].n).toBe(1);
  // The person's agent reads our replies.
  const mine = await call("acme", ANA, "support_requests", { case: 1 });
  expect(mine.data.conversation.some((m: { from: string; text: string }) => m.from === "team" && m.text === "Answered above.")).toBe(true);
});

test("telling everyone affected waits for the operator's approval in their inbox, and goes once to each request", async () => {
  await report();
  await call("acme", ANA, "support_report", { kind: "bug", title: "Blank table again", details: "Same as before." });
  await call("support", OP, "support_update", { case: 2, duplicateOf: 1 });
  expect(h.directory.supportCase(2)).toMatchObject({ status: "closed", resolution: "duplicate" });
  pushes = [];
  const drafted = await call("support", OP, "support_announce", { case: 1, message: "Fixed in today's release." });
  expect(drafted.data.cases).toEqual([1, 2]);
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const replies = () => [1, 2].map((n) => support.threads(h.directory.supportCase(n)!.artifactId)[0].comments.filter((c) => c.text === "Fixed in today's release.").length);
  expect(replies()).toEqual([0, 0]);
  const item = h.directory.inbox(OP).items.find((i) => i.kind === "approve-announcement")!;
  expect(item.body).toBe("Fixed in today's release.");
  // A message to several customers is the one thing that waits for the operator, and their phone says it's waiting.
  expect(pushes.map((p) => p.title)).toEqual(["Approve a message to 2 requests about #1"]);
  const { approveAnnouncement } = await import("../src/worker/support.ts");
  await expect(approveAnnouncement(env as never, drafted.data.draft, ANA)).rejects.toThrow("only the operator");
  expect(await approveAnnouncement(env as never, drafted.data.draft, OP)).toEqual({ sent: 2, failed: [] });
  expect(await approveAnnouncement(env as never, drafted.data.draft, OP)).toEqual({ sent: 0, failed: [] });
  expect(replies()).toEqual([1, 1]);
});

test("product errors group by fingerprint, keep no addresses or tokens, and can go with a request", async () => {
  const { recordProductError } = await import("../src/worker/support.ts");
  const e = { kind: "server" as const, place: "/api/a/aabcdefghijkl/state", browser: "Chrome on macOS" };
  const a = await recordProductError(env as never, { ...e, message: "TypeError: x is undefined for ana@corp.com at 1234" });
  const b = await recordProductError(env as never, { ...e, message: "TypeError: x is undefined for bo@corp.com at 99" });
  expect(a).toBe(b);
  const [group] = h.directory.errorGroups({ fp: a });
  // The same error again within seconds is the same group, counted once (an outage mustn't hammer the directory).
  expect(group).toMatchObject({ count: 1, place: "/api/a/<id>/state" });
  expect(group.message).not.toContain("ana@corp.com");
  const r = await call("acme", ANA, "support_report", { kind: "bug", title: "Saving failed", details: "It said error.", errorId: a });
  expect(h.directory.supportCase(r.data.number)!.errorGroup).toBe(a);
  expect(h.directory.errorGroups({ fp: a })[0].cases).toEqual([r.data.number]);
  expect((await call("support", OP, "support_errors", {})).text).toContain(a);
});

test("a page's error keeps where in our own scripts it happened, and nothing else about where", async () => {
  const send = (message: string, source: unknown, ip: string) =>
    worker.fetch(
      new Request(`${APEX}/api/client-error`, { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip }, body: JSON.stringify({ message, place: "/a/aabcdefghijkl", source }) }),
      env as never,
      ctx,
    );
  const sources = (word: string) => h.directory.errorGroups().filter((g) => g.message.includes(word)).map((g) => g.sources);
  await send("TypeError: first", "shell.js:1:2345@0123456789ab", "1.1.1.1");
  await send("TypeError: second", "outside", "1.1.1.2");
  await send("TypeError: third", "https://acme.artifacts.test/a/aabcdefghijkl?token=1", "1.1.1.3");
  await send("TypeError: fourth", undefined, "1.1.1.4");
  expect([sources("first"), sources("second"), sources("third"), sources("fourth")]).toEqual([[["shell.js:1:2345@0123456789ab"]], [["outside"]], [[]], [[]]]);
  // Another place doesn't split the group, and a hit without one keeps what's there.
  const { fp } = h.directory.errorGroups().find((g) => g.message.includes("fourth"))!;
  const again = { fp, kind: "client", place: "/a/<id>", message: "TypeError: fourth", version: "v", browser: "Safari on iOS" };
  h.directory.recordErrorGroup({ ...again, source: "outside" });
  h.directory.recordErrorGroup({ ...again, source: "shell.js:1:9@0123456789ab" });
  h.directory.recordErrorGroup(again);
  expect(h.directory.errorGroups({ fp })[0]).toMatchObject({ count: 4, sources: ["outside", "shell.js:1:9@0123456789ab"] });
  expect((await call("support", OP, "support_errors", {})).text).toContain("in outside shell.js:1:9@0123456789ab");
});

test("browsers on iOS are told apart, though all of them also say Safari", async () => {
  const { browserOf } = await import("../src/worker/support.ts");
  const ua = (app: string) => browserOf(`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${app} Mobile/15E148 Safari/604.1`);
  expect([ua("Version/26.0"), ua("FxiOS/145.0"), ua("CriOS/143.0.0.0"), ua("Version/18.0 EdgiOS/143.0.0.0")]).toEqual(["Safari on iOS", "Firefox on iOS", "Chrome on iOS", "Edge on iOS"]);
});

test("five requests a day per person; the web form sends one too, and lists yours", async () => {
  for (let i = 0; i < 5; i++) expect((await call("acme", ANA, "support_report", { kind: "question", title: `Q${i}`, details: "?" })).error).toBe(false);
  expect((await call("acme", ANA, "support_report", { kind: "question", title: "Q6", details: "?" })).text).toContain("a lot of requests today");
  const session = await worker.fetch(
    new Request(`${APEX}/api/admin/session`, { method: "POST", headers: { Authorization: "Bearer op-token", "Content-Type": "application/json" }, body: JSON.stringify({ email: "bo@example.com", host: "artifacts.test" }) }),
    env as never,
    ctx,
  );
  const cookie = ((await session.json()) as { cookie: string }).cookie;
  const sent = await worker.fetch(
    new Request(`${APEX}/support`, { method: "POST", headers: { Cookie: cookie, Origin: APEX }, body: new URLSearchParams({ kind: "feature", title: "Dark mode toggle", details: "Please", browser: "1" }) }),
    env as never,
    ctx,
  );
  expect(sent.status).toBe(200);
  const page = await (await worker.fetch(new Request(`${APEX}/support`, { headers: { Cookie: cookie } }), env as never, ctx)).text();
  expect(page).toContain("Dark mode toggle");
});

test("notifications land in the inbox even with no channels, and stay unread until followed or their artifact is opened", async () => {
  const r = await h.hub.create({ title: "Plan", files: { "index.mdx": "# Plan\n" }, owner: ADMIN });
  const r2 = await h.hub.create({ title: "Budget", files: { "index.mdx": "# Budget\n" }, owner: ADMIN });
  if (!r.ok || !r2.ok) throw new Error("create");
  for (const id of [r.id, r2.id]) {
    h.hub.share(id, { add: [{ email: ANA, role: "edit" }] });
    h.hub.addComment(id, ANA, { text: "Looks good" }, "https://acme.artifacts.test", undefined, "edit");
  }
  await h.hub.deliverDue(Date.now() + 3_600_000);
  expect(h.directory.inbox(ADMIN).items[0]).toMatchObject({ kind: "notification", read: false });
  expect(h.directory.unreadCount(ADMIN)).toBe(2);
  const cookieFor = async (host: string) => {
    const res = await worker.fetch(
      new Request(`${APEX}/api/admin/session`, { method: "POST", headers: { Authorization: "Bearer op-token", "Content-Type": "application/json" }, body: JSON.stringify({ email: ADMIN, host }) }),
      env as never,
      ctx,
    );
    return ((await res.json()) as { cookie: string }).cookie;
  };
  const apex = await cookieFor("artifacts.test");
  const get = (url: string, cookie: string) => worker.fetch(new Request(url, { headers: { Cookie: cookie } }), env as never, ctx);
  const unread = async (origin: string, cookie: string, body: Record<string, unknown> = {}) => {
    const res = await worker.fetch(
      new Request(`${origin}/api/me/inbox`, { method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      env as never,
      ctx,
    );
    return ((await res.json()) as { unread: number }).unread;
  };
  // Looking at the inbox doesn't read it; the bell's count says what's left.
  expect(await (await get(`${APEX}/inbox`, apex)).text()).toContain("Mark all read");
  expect(await unread(APEX, apex)).toBe(2);
  // Opening an artifact reads what the inbox said about it, and only that.
  const ws = "https://acme.artifacts.test";
  const wsCookie = await cookieFor("acme.artifacts.test");
  expect(await unread(ws, wsCookie, { seen: r.id })).toBe(1);
  // The bell's panel, from a workspace: the latest items, each linking to the apex's /inbox/<id>; looking reads nothing.
  const panel = async (body: Record<string, unknown>) =>
    (await (
      await worker.fetch(
        new Request(`${ws}/api/me/inbox`, { method: "POST", headers: { Cookie: wsCookie, Origin: ws, "Content-Type": "application/json" }, body: JSON.stringify(body) }),
        env as never,
        ctx,
      )
    ).json()) as { unread: number; items: { id: number; read: boolean; href: string | null }[] };
  const listed = await panel({ items: true });
  expect(listed.unread).toBe(1);
  expect(listed.items.length).toBe(2);
  expect(listed.items.filter((i) => !i.read).length).toBe(1);
  expect(listed.items.every((i) => i.href === `/inbox/${i.id}`)).toBe(true);
  expect((await panel({})).items).toBeUndefined();
  // Someone else's item goes to their own inbox and reads nothing.
  const item = h.directory.inbox(ADMIN).items.find((i) => !i.read)!;
  const theirs = await worker.fetch(
    new Request(`${APEX}/api/admin/session`, { method: "POST", headers: { Authorization: "Bearer op-token", "Content-Type": "application/json" }, body: JSON.stringify({ email: "bo@example.com", host: "artifacts.test" }) }),
    env as never,
    ctx,
  );
  const elsewhere = await get(`${APEX}/inbox/${item.id}`, ((await theirs.json()) as { cookie: string }).cookie);
  expect(elsewhere.headers.get("Location")).toBe(`${APEX}/inbox`);
  expect(await unread(APEX, apex)).toBe(1);
  // Following an item from the inbox reads it and goes where it points.
  const go = await get(`${APEX}/inbox/${item.id}`, apex);
  expect(go.status).toBe(302);
  expect(go.headers.get("Location")).toBe(item.url);
  expect(await unread(APEX, apex)).toBe(0);
  // Mark all read, from the panel.
  h.hub.addComment(r.id, ANA, { text: "One more" }, ws, undefined, "edit");
  await h.hub.deliverDue(Date.now() + 7_200_000);
  expect(await unread(APEX, apex)).toBe(1);
  expect(await unread(APEX, apex, { read: "all" })).toBe(0);
});

test("a status change with a reply sends the person one email, carrying both, with its time's UTC offset", async () => {
  await report();
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const bodies: { to: string; subject: string; text?: string }[] = [];
  (env.EMAIL as { send: unknown }).send = async (m: { to: string; subject: string; text: string }) => void bodies.push(m);
  await call("support", OP, "support_update", { case: 1, status: "needs_info", message: "Which phone and browser?" });
  // The comment's own notification, due later, would have been the second email.
  await support.deliverDue(Date.now() + 3_600_000);
  const toAna = bodies.filter((m) => m.to === ANA);
  const notified = () => h.directory.inbox(ANA).items.filter((i) => i.kind === "notification").length;
  expect(toAna).toHaveLength(1);
  expect(notified()).toBe(0);
  expect(toAna[0].text).toContain("Which phone and browser?");
  expect(toAna[0].text).toMatch(/Updated \d{4}-\d\d-\d\d \d\d:\d\d UTC \(\+00:00\)\./);
  // The email's own words, not the page's status label.
  expect(toAna[0].subject).toBe("A question for you: Table is blank on my phone");
  expect(toAna[0].text).toStartWith("We have a question about your request #1.");
  // A reply with no status email still notifies them the usual way.
  await call("support", OP, "support_update", { case: 1, message: "Thanks, looking." });
  await support.deliverDue(Date.now() + 7_200_000);
  expect(notified()).toBe(1);
});

test("notes, the plan and the log stay internal: operators read them on the page and in support_case, the person never gets them", async () => {
  await report();
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const c = h.directory.supportCase(1)!;
  pushes = [];
  const r = await call("support", OP, "support_update", { case: 1, status: "in_progress", plan: "1. Reproduce on a phone\n2. Render tables as cards", note: "Likely the card fallback; SECRET-FINDING.", event: "Operator approved the plan" });
  expect(r.error).toBe(false);
  expect(r.text).toMatch(/updated \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00/);
  const now = h.directory.supportCase(1)!;
  expect(now.plan).toContain("Render tables as cards");
  expect(now.notes).toMatchObject([{ by: "agent", text: "Likely the card fallback; SECRET-FINDING." }]);
  expect(now.events.map((e) => [e.actor, e.event])).toEqual([
    ["agent", "Operator approved the plan"],
    ["agent", "Status: In progress"],
    ["agent", "Plan set"],
  ]);
  // Nothing internal is in what the page holds.
  expect(Object.keys(support.state(c.artifactId))).toEqual(["case/view"]);
  expect(JSON.stringify(support.state(c.artifactId))).not.toContain("Reproduce");
  // One call reads everything: record, conversation, notes, plan, log.
  const read = await call("support", OP, "support_case", { case: 1 });
  expect(read.text).toContain("Reproduce on a phone");
  expect(read.text).toContain("SECRET-FINDING");
  expect(read.text).toContain("the table shows nothing");
  expect(read.text).toMatch(/\+00:00 "agent": "Plan set"/);
  expect(read.data.conversation[0]).toMatchObject({ from: "customer" });
  // The page: an operator's boot carries the internal part; the person's has none of it, anywhere in the response.
  const open = async (email: string) => {
    const res = await worker.fetch(new Request(`https://support.artifacts.test/a/${c.artifactId}`, { headers: { Cookie: await cookieOn("support.artifacts.test", email), Accept: "text/html" } }), env as never, ctx);
    expect(res.status).toBe(200);
    const html = await res.text();
    return { html, boot: JSON.parse(/<script type="application\/json" id="shell-boot">([\s\S]*?)<\/script>/.exec(html)![1]) as { caseInternal?: { notes: { text: string }[]; plan: string } } };
  };
  expect((await open(OP)).boot.caseInternal).toMatchObject({ plan: now.plan, notes: [{ text: "Likely the card fallback; SECRET-FINDING." }] });
  const theirs = await open(ANA);
  expect(theirs.boot.caseInternal).toBeUndefined();
  expect(theirs.html).not.toContain("SECRET-FINDING");
  expect(theirs.html).not.toContain("Reproduce on a phone");
  // An operator adds a note from the page; the person can't, and a note alone pushes nothing.
  const note = async (email: string, text: string) =>
    worker.fetch(
      new Request("https://support.artifacts.test/api/support/note", {
        method: "POST",
        headers: { Cookie: await cookieOn("support.artifacts.test", email), Origin: "https://support.artifacts.test", "Content-Type": "application/json" },
        body: JSON.stringify({ id: c.artifactId, text }),
      }),
      env as never,
      ctx,
    );
  const saved = await note(OP, "Checked on an iPhone 15.");
  expect(saved.status).toBe(200);
  expect(((await saved.json()) as { internal: { notes: { by: string }[] } }).internal.notes.at(-1)).toMatchObject({ by: OP });
  expect((await note(ANA, "let me in")).status).toBe(400);
  expect(h.directory.supportCase(1)!.notes).toHaveLength(2);
  expect(pushes).toHaveLength(1);
  // Nobody writes the page's view from the page, and null takes the plan away.
  expect(() => support.setState(c.artifactId, { "case/plan": { text: "mine" } }, ANA, undefined, { role: "edit" })).toThrow("support tools");
  await call("support", OP, "support_update", { case: 1, plan: null });
  expect(h.directory.supportCase(1)!.plan).toBeNull();
  expect((await call("support", OP, "support_update", { case: 1, plan: "x".repeat(10_001) })).text).toContain("limited to 10000");
});

test("\"fixed\" closes the request; \"still a problem\" needs a note, reopens it and tells the operator once", async () => {
  await report();
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const c = h.directory.supportCase(1)!;
  const key = `approve/fixed/${ANA}`;
  const answer = (value: Record<string, unknown>) => support.setState(c.artifactId, { [key]: value }, ANA, undefined, { role: "edit" });
  await call("support", OP, "support_update", { case: 1, status: "fix_released", fix: { summary: "Tables show as cards on phones." } });
  expect(() => answer({ decision: "changes" })).toThrow("what's still wrong");
  expect(() => answer({ decision: "changes", note: "  " })).toThrow("what's still wrong");
  mail = [];
  await settled();
  pushes = [];
  answer({ decision: "changes", note: "Still blank on my iPhone." });
  await settled();
  expect(support.state(c.artifactId)[key]).toMatchObject({ decision: "changes", note: "Still blank on my iPhone.", by: ANA });
  expect(h.directory.supportCase(1)).toMatchObject({ status: "in_progress", waiting: "us" });
  expect(view(support, c.artifactId)).toMatchObject({ status: "in_progress", ask: false });
  expect(h.directory.supportCase(1)!.events.slice(-2)).toMatchObject([
    { actor: ANA, event: "Said the fix didn't work" },
    { actor: ANA, event: "Status: In progress" },
  ]);
  // What they said is their message in the conversation, where it stays in view.
  expect(support.threads(c.artifactId)[0].comments.at(-1)).toMatchObject({ by: ANA, text: "Still blank on my iPhone." });
  expect(support.threads(c.artifactId)).toHaveLength(1);
  // One push: the reopening with what they said, not a second for the message.
  expect(pushes).toHaveLength(1);
  expect(pushes[0].title).toBe("#1 In progress: Table is blank on my phone");
  expect(pushes[0].message).toContain("Fix released → In progress");
  expect(pushes[0].message).toContain("Still blank on my iPhone.");
  // Their own answer isn't news to them.
  expect(mail.filter((m) => m.to === ANA)).toHaveLength(0);
  // A second fix asks again, and this time it worked.
  await call("support", OP, "support_update", { case: 1, status: "fix_released" });
  expect(support.state(c.artifactId)[key]).toBeUndefined();
  mail = [];
  answer({ decision: "approve" });
  await settled();
  expect(h.directory.supportCase(1)).toMatchObject({ status: "closed", resolution: "fixed" });
  expect(h.directory.supportCase(1)!.events.at(-2)).toMatchObject({ actor: ANA, event: "Confirmed the fix works" });
  expect(mail.filter((m) => m.to === ANA)).toHaveLength(0);
  // Closed as fixed, and it comes back: saying so reopens it, which counts.
  expect(view(support, c.artifactId).ask).toBe(true);
  answer({ decision: "changes", note: "It's back." });
  await settled();
  expect(h.directory.supportCase(1)).toMatchObject({ status: "in_progress", reopened: 1 });
});

test("a released fix nobody answers about closes after a week (or the days set), and says how to reopen", async () => {
  const { resolveUnanswered } = await import("../src/worker/support.ts");
  await report();
  await call("support", OP, "support_update", { case: 1, status: "fix_released" });
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const c = h.directory.supportCase(1)!;
  const day = 86_400_000;
  // The workspace wakes for it when it's due, not before.
  expect(await (support as unknown as { ctx: DurableObjectState }).ctx.storage.getAlarm()).toBeGreaterThan(Date.now() + 6 * day);
  expect(await resolveUnanswered(env as never, support as never, Date.now() + 6 * day)).toEqual([]);
  expect(h.directory.supportCase(1)!.status).toBe("fix_released");
  mail = [];
  expect(await resolveUnanswered(env as never, support as never, Date.now() + 8 * day)).toEqual([1]);
  expect(h.directory.supportCase(1)).toMatchObject({ status: "closed", resolution: "fixed", waiting: "closed" });
  expect(h.directory.supportCase(1)!.events.at(-3)).toMatchObject({ actor: "system", event: "No answer in 7 days: closed automatically" });
  expect(support.threads(c.artifactId)[0].comments.at(-1)!.text).toContain("still a problem");
  expect(mail.filter((m) => m.to === ANA)).toHaveLength(1);
  // The number of days is the operator's to set.
  await call("support", OP, "support_update", { case: 1, status: "fix_released" });
  env.SUPPORT_AUTO_RESOLVE_DAYS = "2";
  expect(await resolveUnanswered(env as never, support as never, Date.now() + 3 * day)).toEqual([1]);
});

test("a stored answer that can't be acted on (a \"no\" with no note) doesn't reopen the request when its week is up: it closes", async () => {
  const { resolveUnanswered } = await import("../src/worker/support.ts");
  await report();
  await call("support", OP, "support_update", { case: 1, status: "fix_released" });
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const c = h.directory.supportCase(1)!;
  const key = `approve/fixed/${ANA}`;
  // As request #1 on prod had it: given before a note was required, so there is nothing to work from.
  support.setState(c.artifactId, { [key]: { decision: "changes", by: ANA, at: Date.now() + 1000 } }, null);
  expect(await resolveUnanswered(env as never, support as never, Date.now() + 8 * 86_400_000)).toEqual([1]);
  expect(h.directory.supportCase(1)).toMatchObject({ status: "closed", resolution: "fixed", reopened: 0 });
  expect(support.state(c.artifactId)[key]).toBeUndefined();
  // Closing by hand over a stored "no" clears it too, so the closed page doesn't show it as their answer.
  await call("support", OP, "support_update", { case: 1, status: "in_progress" });
  support.setState(c.artifactId, { [key]: { decision: "changes", by: ANA, at: 1 } }, null);
  await call("support", OP, "support_update", { case: 1, status: "closed", resolution: "fixed" });
  expect(support.state(c.artifactId)[key]).toBeUndefined();
  // A real "no" that failed to land at the time is still acted on.
  await call("support", OP, "support_update", { case: 1, status: "fix_released" });
  support.setState(c.artifactId, { [key]: { decision: "changes", note: "Still broken.", by: ANA, at: Date.now() + 1000 } }, null);
  expect(await resolveUnanswered(env as never, support as never, Date.now() + 8 * 86_400_000)).toEqual([]);
  expect(h.directory.supportCase(1)).toMatchObject({ status: "in_progress" });
});

test("the assistant can read an artifact the person linked, in their own workspace, only while they can open it", async () => {
  const made = await h.hub.create({ title: "Tracker", files: { "index.mdx": "# Tracker\n", "data/board.json": '{"cards":["one"]}' }, owner: ADMIN });
  const secret = await h.hub.create({ title: "Payroll", files: { "index.mdx": "# Payroll\n" }, owner: ADMIN });
  if (!made.ok || !secret.ok) throw new Error("create");
  h.hub.share(made.id, { add: [{ email: ANA, role: "view" }] });
  const link = `https://acme.artifacts.test/a/${made.id}`;
  const other = `https://acme.artifacts.test/a/${secret.id}`;
  await call("acme", ANA, "support_report", { kind: "bug", title: "Board is blank", details: `See ${link} and ${other}.` });
  expect((await call("support", OP, "support_case", { case: 1 })).data.linked.map((l: { url: string }) => l.url)).toEqual([link, other]);
  const listed = await call("support", OP, "support_page", { case: 1, url: link });
  expect(listed.error).toBe(false);
  expect(listed.text).toContain("data/board.json");
  const source = await call("support", OP, "support_page", { case: 1, url: `${link}#top`, path: "data/board.json" });
  expect(source.text).toContain('{"cards":["one"]}');
  // Read once, logged once.
  expect(h.directory.supportCase(1)!.events.filter((e) => e.event === `Read the linked page acme/a/${made.id}`)).toHaveLength(1);
  // Linking a page they can't open opens nothing; nor does a page they never linked, or losing access later.
  expect((await call("support", OP, "support_page", { case: 1, url: other })).text).toContain("can't open that page");
  const third = await h.hub.create({ title: "Plan", files: { "index.mdx": "# Plan\n" }, owner: ANA });
  if (!third.ok) throw new Error("create");
  expect((await call("support", OP, "support_page", { case: 1, url: `https://acme.artifacts.test/a/${third.id}` })).text).toContain("isn't linked");
  h.hub.share(made.id, { remove: [ANA] });
  expect((await call("support", OP, "support_page", { case: 1, url: link })).text).toContain("can't open that page");
  // Only the operator, on the support workspace.
  expect(await tools("acme", ANA)).not.toContain("support_page");
});

test("the fix email says so in its own words, and its link signs the person in to that one page", async () => {
  await report();
  const c = h.directory.supportCase(1)!;
  const sent: { to: string; subject: string; text: string }[] = [];
  (env.EMAIL as { send: unknown }).send = async (m: { to: string; subject: string; text: string }) => void sent.push(m);
  await call("support", OP, "support_update", { case: 1, status: "fix_released", fix: { summary: "Tables show as cards on phones." } });
  const [fix] = sent.filter((m) => m.to === ANA);
  expect(fix.subject).toBe("Fix released: Table is blank on my phone");
  expect(fix.text).toStartWith("A fix is out for your request #1. Does it work for you now?");
  const link = /Open your request: (\S+)/.exec(fix.text)![1];
  expect(link).toMatch(/^https:\/\/support\.artifacts\.test\/s\/[A-Za-z0-9_.-]+$/);
  // Opened in a browser with no session there (a phone's mail app): straight to the page, no sign-in code.
  const res = await worker.fetch(new Request(link), env as never, ctx);
  expect(res.status).toBe(303);
  expect(res.headers.get("Location")).toBe(`/a/${c.artifactId}`);
  expect(res.headers.get("Set-Cookie")).toContain("__Host-art_session=");
  // The link is for that page only: nothing else in the support workspace opens with it.
  const cookie = res.headers.get("Set-Cookie")!.split(";")[0];
  const other = await (hubs.get("support") as InstanceType<typeof Workspace>).create({ title: "Runbook", files: { "index.mdx": "# Runbook\n" }, owner: OP });
  if (!other.ok) throw new Error("create failed");
  const closed = await worker.fetch(new Request(`https://support.artifacts.test/a/${other.id}`, { headers: { Cookie: cookie, Accept: "text/html" } }), env as never, ctx);
  expect([302, 403, 404]).toContain(closed.status);
});

test("only a request's own page gets its conversation in the page; other support pages and other workspaces don't", async () => {
  await report();
  const c = h.directory.supportCase(1)!;
  const support = hubs.get("support") as InstanceType<typeof Workspace>;
  const thread = support.conversationOf(c.artifactId)!;
  const bootOf = async (host: string, id: string, email: string) => {
    const res = await worker.fetch(new Request(`https://${host}/a/${id}`, { headers: { Cookie: await cookieOn(host, email), Accept: "text/html" } }), env as never, ctx);
    expect(res.status).toBe(200);
    const html = await res.text();
    return JSON.parse(/<script type="application\/json" id="shell-boot">([\s\S]*?)<\/script>/.exec(html)![1]) as { conversation?: string; caseInternal?: unknown };
  };
  expect((await bootOf("support.artifacts.test", c.artifactId, ANA)).conversation).toBe(thread);
  expect((await bootOf("support.artifacts.test", c.artifactId, OP)).conversation).toBe(thread);
  // A page the operator makes there, even one with a thread of its own, isn't a request's page.
  const other = await support.create({ title: "Mine", files: { "index.mdx": "# Mine\n" }, owner: OP });
  if (!other.ok) throw new Error("create failed");
  await support.addComment(other.id, OP, { text: "hello" }, "https://support.artifacts.test", undefined, "owner");
  expect(await bootOf("support.artifacts.test", other.id, OP)).toMatchObject({});
  expect((await bootOf("support.artifacts.test", other.id, OP)).conversation).toBeUndefined();
  expect((await bootOf("support.artifacts.test", other.id, OP)).caseInternal).toBeUndefined();
  // A page in a person's own workspace, with comments: no conversation.
  const page = await h.hub.create({ title: "Budget", files: { "index.mdx": "# Budget\n" }, owner: ANA });
  if (!page.ok) throw new Error("create failed");
  await h.hub.addComment(page.id, ANA, { text: "a comment" }, "https://acme.artifacts.test", undefined, "owner");
  expect((await bootOf("acme.artifacts.test", page.id, ANA)).conversation).toBeUndefined();
});

test("the support workspace opens on the requests: the operator's queue by who it waits on, a person's own requests", async () => {
  await report();
  await call("acme", "bo@corp.com", "support_report", { kind: "question", title: "How do I export?", details: "To PDF." });
  await call("support", OP, "support_update", { case: 2, status: "needs_info", message: "Which page?" });
  const home = async (email: string, path = "/") =>
    (await worker.fetch(new Request(`https://support.artifacts.test${path}`, { headers: { Cookie: await cookieOn("support.artifacts.test", email), Accept: "text/html" } }), env as never, ctx)).text();
  const queue = await home(OP);
  expect(queue).toContain("Needs a response");
  expect(queue).not.toContain("Needs you");
  expect(queue).toContain("Table is blank on my phone");
  expect(queue).not.toContain("How do I export?");
  expect(await home(OP, "/?tab=customer")).toContain("How do I export?");
  expect(await home(OP, "/?tab=notes")).toContain("No open notes from agents.");
  // Everything stored there is still a click away.
  expect(await home(OP, "/?view=artifacts")).toContain("#1 · Table is blank on my phone");
  // A person sees what they sent, and nobody else's.
  const mine = await home(ANA);
  expect(mine).toContain("Your requests");
  expect(mine).toContain("Table is blank on my phone");
  expect(mine).not.toContain("How do I export?");
  expect(mine).not.toContain("Agent notes");
});
