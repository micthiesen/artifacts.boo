// Phone-width layout check (390 px) of every page against a deployed Worker,
// in a throwaway workspace: fails on anything that sticks out sideways.
// Usage: bun spikes/e2e-layout.ts   (reads DOMAIN and OPERATOR_TOKEN from .env; STAGE=<name> for a stage;
// SITE_HOST=<a test hostname in the stage's SITE_DOMAINS> also measures a site's home page and a post; on a stage
// it also measures the support queue and a request's page)
import { apex, call, check, cookieFor, domain, finish, operator, origin, owner, setup, slug } from "./e2e-lib.ts";

await setup();
const guest = `guest-${slug}@example.com`;
const long = "A deliberately long title that keeps going to see whether it wraps on a phone screen";
const files = {
  "index.mdx": `import Box from "./box";\n\n# ${long}\n\n<Summary>Wide things below.</Summary>\n\n<AsOf checked="2026-01-01" next="2026-02-01" scope="${long}" /> <AsOf data="stamped.json" scope="${long}" />\n\n<Approval id="go" title="${long}" approvers={["${guest}"]} />\n\n<Form id="f" fields={[{ name: "team", label: "Team", type: "select", options: ["${long}"] }]} />\n\n<Box />\n\n| Name | ${long} | Another quite long column heading (percent of total) |\n|---|---|---|\n| First | 1 | 2 |\n| Second | 3 | 4 |\n\n\`\`\`\n${long} ${long}\n\`\`\`\n\n<Decision id="d" question="${long}" options={["${long}", "No"]} decided={{ choice: "No", by: "${guest}", on: "2026-12-18", note: "${long}" }} />\n\n<Comments />\n`,
  // A scene whose title, description and label are all too long for a phone.
  "box.tsx": `import * as THREE from "three";\nimport { Scene } from "@a/ui";\nexport default () => <Scene title="${long}" description="${long}" build={({ scene, solid, label }) => { const box = solid(new THREE.BoxGeometry(3, 1, 1)); scene.add(box); label("${long}", box); }} />;\n`,
};
const created = await call("artifact_create", { title: long, description: long, files, share: [{ email: guest, role: "edit" }], notify: false });
const id = created.structuredContent?.id as string;
check("artifact for the layout check", Boolean(id), created);

// Two live files from a host nobody has approved: one the page stamps itself, one that gets the page's own warning.
for (const path of ["data/stamped.json", "data/live.json"]) await call("artifact_source", { id, path, url: "https://example.com/x.json" });
const due = await call("artifact_list", { due: true });
check("artifact_list with due finds the page past its recheck day", due.structuredContent?.artifacts?.some((a: any) => a.id === id && a.recheck === "2026-02-01"), due);

const host = new URL(apex).hostname;
const ownerApex = await cookieFor(owner, host);
const ownerHere = await cookieFor(owner);
const guestHere = await cookieFor(guest);
// A whole-page comment carrying every reaction, opened in the drawer by its link.
const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/a/${id}/sync`, { headers: { Cookie: guestHere, Origin: origin } } as never);
const got: any[] = [];
ws.addEventListener("message", (e) => got.push(JSON.parse(String(e.data))));
await new Promise((resolve, reject) => (ws.addEventListener("open", resolve), ws.addEventListener("error", reject)));
const wait = async (cid: string) => {
  for (let i = 0; i < 80 && !got.some((m) => m.cid === cid); i++) await Bun.sleep(100);
  return got.find((m) => m.cid === cid);
};
ws.send(JSON.stringify({ t: "comment", cid: "c1", anchor: null, text: long }));
const thread = (await wait("c1"))?.thread;
const emoji = ["👍", "❤️", "🎉", "😄", "👀", "✅"];
for (const [i, e] of emoji.entries()) ws.send(JSON.stringify({ t: "react", cid: `x${i}`, comment: thread?.comments[0].id, emoji: e, on: true }));
const reacted = (await wait("x5"))?.thread;
check("a comment with all six reactions", reacted?.comments[0].reactions?.length === 6, reacted ?? got.slice(-3));
// And a comment in the page's own Comments block with all six, which the guest (edit access) sees with its React button.
ws.send(JSON.stringify({ t: "set", cid: "k1", key: "comments/main/0001-layout", value: { text: long } }));
await wait("k1");
ws.send(JSON.stringify({ t: "set", cid: "k2", key: `react/main/0001-layout/${guest}`, value: emoji }));
check("a Comments block comment with all six reactions", (await wait("k2"))?.value?.length === 6, got.slice(-2));
ws.close();
const pages: [string, string, string | undefined][] = [
  ["splash", `${apex}/`, undefined],
  ["sign-in", `${apex}/login`, undefined],
  ["privacy", `${apex}/privacy`, undefined],
  ["terms", `${apex}/terms`, undefined],
  ["security", `${apex}/security`, undefined],
  ["help", `${apex}/help`, undefined],
  ["report", `${apex}/report?url=${encodeURIComponent(`${origin}/a/${id}`)}`, undefined],
  ["your workspaces", `${apex}/workspaces`, ownerApex],
  ["account", `${apex}/me`, ownerApex],
  ["help & feedback", `${apex}/support`, ownerApex],
  ["inbox", `${apex}/inbox`, ownerApex],
  ["artifact list", `${origin}/`, ownerHere],
  ["due list", `${origin}/?due=1`, ownerHere],
  ["archived list", `${origin}/archived`, ownerHere],
  ["workspace settings", `${origin}/settings`, ownerHere],
  ["workspace notifications", `${origin}/me`, ownerHere],
  ["artifact (owner)", `${origin}/a/${id}`, ownerHere],
  ["artifact (guest)", `${origin}/a/${id}`, guestHere],
  ["comments drawer with reactions", `${origin}/a/${id}#thread=${thread?.id}`, ownerHere],
];
// A site's public pages, when the stage has a test hostname for one: the home page and a post with wide things in it.
const siteHost = process.env.SITE_HOST;
if (siteHost) {
  await operator(`/workspaces/${slug}/site`, { hosts: [siteHost] });
  const fence = "```";
  const wide = `<Summary>${long}</Summary>\n\nA paragraph with averyveryverylongwordthatcannotbreakanywhereonaphonescreenwithoutsomehelpfromthepage and a [link](https://example.com/a/very/long/address/that/keeps/going/and/going/and/going).\n\n| One | Two | Three | Four | Five | Six |\n|---|---|---|---|---|---|\n| ${long} | b | c | d | e | f |\n\n${fence}\nconst line = "a line of code that is much wider than a phone and must scroll inside its own box, not the page";\n${fence}\n`;
  const post = await call("artifact_create", { title: long, description: long, files: { "index.mdx": wide }, notify: false });
  const postId = post.structuredContent?.id as string;
  const published = await fetch(`${origin}/api/a/${postId}/site`, {
    method: "POST",
    headers: { Cookie: ownerHere, Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "publish", version: 1, kind: "post", slug: "layout" }),
  });
  check("a post for the site's layout", published.status === 200, await published.text());
  // The hostname starts answering when the routing list reaches the edge, within about a minute.
  for (let i = 0; i < 40 && (await fetch(`https://${siteHost}/posts/layout/`)).status !== 200; i++) await Bun.sleep(3000);
  pages.push(["site home", `https://${siteHost}/`, undefined], ["site post", `https://${siteHost}/posts/layout/`, undefined], ["artifact with the Site controls (owner)", `${origin}/a/${postId}`, ownerHere]);
}
// Support, on a stage only (on prod it would leave a request in the real queue and reach the operators' phones):
// the queue as an operator and as the person who sent a request, and a request's page with everything long.
const stage = process.env.STAGE && process.env.STAGE !== "prod" ? process.env.STAGE : null;
const op = (process.env.OPERATOR_EMAILS ?? "").split(",")[0].trim().toLowerCase();
let opToken: { id: string; token: string } | null = null;
if (stage && op) {
  const support = `https://support--${stage}.${domain}`;
  const sent = await call("support_report", { kind: "bug", title: long, details: `${long}. averyveryverylongwordthatcannotbreakanywhereonaphonescreenwithoutsomehelpfromthepage` });
  const n = sent.structuredContent?.number as number;
  check("a request for the support layout", Boolean(n), sent);
  opToken = await operator(`/workspaces/support/tokens`, { email: op, label: "E2E layout check" });
  const updated = await fetch(`${support}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${opToken!.token}` },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "support_update", arguments: { case: n, status: "fix_released", message: long, note: `${long} https://example.com/a/very/long/address/that/keeps/going/and/going/and/going`, plan: `1. ${long}\n2. ${long}`, fix: { summary: long, version: "v1", commit: "0123456789abcdef0123456789abcdef01234567" } } },
    }),
  });
  check("the request is updated", updated.status === 200, await updated.text());
  const page = String(sent.structuredContent?.url ?? "");
  const opThere = await cookieFor(op, new URL(support).hostname);
  const ownerThere = await cookieFor(owner, new URL(support).hostname);
  pages.push(
    ["support queue (operator)", `${support}/`, opThere],
    ["support queue, waiting on them", `${support}/?tab=customer`, opThere],
    ["support queue, agent notes", `${support}/?tab=notes`, opThere],
    ["support queue, errors", `${support}/?tab=errors`, opThere],
    ["your requests (the person)", `${support}/`, ownerThere],
    ["request (operator)", page, opThere],
    ["request (the person)", page, ownerThere],
  );
}
// The pricing page exists only while billing is on.
if ((await fetch(`${apex}/pricing`)).status === 200) {
  // On Free, settings offers each paid plan; a plan chosen on the pricing page is carried by "your workspaces".
  await operator(`/workspaces/${slug}/plan`, { plan: "free" });
  pages.push(
    ["pricing", `${apex}/pricing`, undefined],
    ["workspace settings on Free, plan chosen", `${origin}/settings?plan=personal`, ownerHere],
    ["your workspaces, plan chosen", `${apex}/workspaces?plan=personal`, ownerApex],
  );
}
for (const [name, url, cookie] of pages) {
  const r = await operator("/layout", { url, ...(cookie ? { cookie } : {}) });
  const detail = r.error ?? `${r.scrollWidth}px wide at ${r.width}px: ${r.offenders?.map((o: any) => `${o.el} → ${o.right}px “${o.text}”`).join("; ")}`;
  check(`no sideways overflow: ${name}`, r.ok === true, detail);
  if (r.screenshot) {
    const file = `/tmp/layout-${name.replace(/\W+/g, "-")}.jpg`;
    await Bun.write(file, Buffer.from(r.screenshot, "base64"));
    console.log(`  screenshot: ${file}`);
  }
}
if (siteHost) await operator(`/workspaces/${slug}/site`, { hosts: [] });
if (opToken) await operator(`/workspaces/support/tokens`, { id: opToken.id, email: op }, "DELETE");
await finish();
