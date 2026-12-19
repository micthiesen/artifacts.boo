// "Make your own": a reader copies an artifact they can open into a workspace they belong to.
import { beforeEach, expect, test } from "bun:test";
import { ADMIN, createHub, FakeCtx, FakeKV, type Harness } from "./support/do-harness.ts";

const { default: worker } = await import("../src/worker/index.ts");

let h: Harness;
let beta: Harness["hub"];
let env: Record<string, unknown>;
const APEX = "https://artifacts.test";
const ACME = "https://acme.artifacts.test";
const READER = "reader@example.com";
const STRANGER = "stranger@example.com";
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

beforeEach(async () => {
  h = await createHub();
  // A second workspace in the same directory, where the reader is a member.
  const { Workspace } = await import("../src/worker/hub.ts");
  h.directory.createWorkspace("beta", "Beta");
  beta = new Workspace(new FakeCtx() as never, h.env as never);
  await beta.provision({ slug: "beta", name: "Beta", admin: READER });
  env = {
    ...h.env,
    WORKSPACE: { getByName: (slug: string) => (slug === "acme" ? h.hub : slug === "beta" ? beta : null) },
    OAUTH_KV: new FakeKV(),
    EMAIL: { send: async () => {} },
    CONSENT_SECRET: "test-consent-secret-that-is-long-enough",
    OPERATOR_TOKEN: "op-token",
    APEX_HOST: "artifacts.test",
    WORKSPACE_SUFFIX: ".artifacts.test",
    MAIL_FROM: "sign-in@mail.artifacts.test",
  };
});

async function cookieFor(email: string): Promise<string> {
  const res = await worker.fetch(
    new Request(`${APEX}/api/admin/session`, { method: "POST", headers: { Authorization: "Bearer op-token", "Content-Type": "application/json" }, body: JSON.stringify({ email, host: "acme.artifacts.test" }) }),
    env as never,
    ctx,
  );
  return ((await res.json()) as { cookie: string }).cookie;
}

async function copy(id: string, email: string | null, body?: unknown, origin = ACME) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (email) headers.Cookie = await cookieFor(email);
  if (body !== undefined) headers.Origin = origin;
  const res = await worker.fetch(new Request(`${ACME}/api/a/${id}/copy`, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) }), env as never, ctx);
  return { status: res.status, json: (await res.json()) as { error?: string; url?: string; id?: string; workspaces?: { slug: string; name: string; here: boolean }[] } };
}

async function source() {
  const made = await h.hub.create({
    title: "Launch plan",
    description: "What ships when",
    files: { "index.mdx": "# Launch\n\n![Logo](assets/logo.png)\n\n<Poll id=\"p\" question=\"Go?\" options={[\"Yes\", \"No\"]} />\n\n<Table data=\"rows.json\" />\n", "data/rows.json": '[{"a":1}]\n' },
    owner: ADMIN,
  });
  if (!made.ok) throw new Error(JSON.stringify(made.errors));
  h.hub.putAsset(made.id, "assets/logo.png", "image/png", PNG);
  h.hub.share(made.id, { add: [{ email: READER, role: "view" }], public: false });
  await h.hub.setState(made.id, "poll/p/votes/someone@example.com", "Yes", "someone@example.com");
  return made.id;
}

test("a reader copies a shared artifact into their own workspace: files, data and images, nothing people did", async () => {
  const id = await source();
  const where = await copy(id, READER);
  expect(where.json.workspaces).toEqual([{ slug: "beta", name: "Beta", here: false }]);

  const made = await copy(id, READER, { to: "beta" });
  expect(made.status).toBe(200);
  expect(made.json.url).toBe(`https://beta.artifacts.test/a/${made.json.id}`);
  const mine = made.json.id!;
  expect(beta.files(mine)).toEqual(h.hub.files(id));
  const meta = beta.meta(mine)!;
  expect(meta).toMatchObject({ title: "Launch plan", description: "What ships when", owner: READER, public: false, version: 1 });
  expect(meta.shares).toEqual([]);
  expect(beta.assets(mine).map((a) => a.path)).toEqual(["assets/logo.png"]);
  expect(new Uint8Array(beta.asset(mine, "assets/logo.png")!.data)).toEqual(PNG);
  expect(Object.keys(beta.state(mine))).toEqual([]);
  // The original is untouched.
  expect(h.hub.meta(id)).toMatchObject({ owner: ADMIN, version: 1 });
  expect(h.hub.list(ADMIN)).toHaveLength(1);
});

test("copying needs a sign-in, access to the page, a workspace you belong to and the page's own origin", async () => {
  const id = await source();
  expect((await copy(id, null)).status).toBe(401);
  // Signed in, but the page isn't shared with them.
  const stranger = await copy(id, STRANGER, { to: "beta" });
  expect(stranger.status).toBe(403);
  // Not a workspace the reader belongs to: this one (they are only shared the page) or one that doesn't exist.
  for (const to of ["acme", "nope", ""]) {
    const res = await copy(id, READER, { to });
    expect(res.status).toBe(400);
    expect(res.json.error).toContain("workspace you belong to");
  }
  expect((await copy(id, READER, { to: "beta" }, "https://evil.example")).status).toBe(403);
  expect(beta.list(READER)).toEqual([]);
});

test("a member copies within their workspace, and a public page can be copied by anyone signed in", async () => {
  const id = await source();
  const own = await copy(id, ADMIN, { to: "acme" });
  expect(own.status).toBe(200);
  expect(h.hub.list(ADMIN)).toHaveLength(2);
  h.hub.share(id, { public: true });
  const made = await copy(id, READER, { to: "beta" });
  expect(made.status).toBe(200);
});

test("a copy the destination's plan refuses says why and leaves nothing behind", async () => {
  const id = await source();
  await beta.setPlan("free");
  for (let i = 0; i < 20; i++) {
    const r = await beta.create({ title: `Doc ${i}`, files: { "index.mdx": "# x\n" }, owner: READER });
    if (!r.ok) throw new Error("setup");
  }
  const res = await copy(id, READER, { to: "beta" });
  expect(res.status).toBe(400);
  expect(res.json.error).toMatch(/20 artifacts|limit|plan/i);
  expect(beta.list(READER)).toHaveLength(20);
});

test("a copy whose images can't be stored is removed, and a workspace being restored takes none", async () => {
  const id = await source();
  const put = beta.putAsset.bind(beta);
  beta.putAsset = () => {
    throw new Error("storage failed");
  };
  const res = await copy(id, READER, { to: "beta" });
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(beta.list(READER)).toEqual([]);
  beta.putAsset = put;

  const access = beta.access.bind(beta);
  beta.access = async (...args: Parameters<typeof access>) => ({ ...(await access(...args)), offline: true });
  const offline = await copy(id, READER, { to: "beta" });
  expect(offline.status).toBe(503);
  expect(offline.json.error).toContain("being restored");
  expect(beta.list(READER)).toEqual([]);
});
