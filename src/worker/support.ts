// Product support, built from artifacts: each request is one page in the
// operator's support workspace (made on first use), shared only with the
// person who sent it. Their message starts the page's comment thread, which is
// the conversation. The request itself is a row in the directory (status,
// fix, internal notes, plan, log); the page shows the person a projection of it
// (`case/view`: status and fix summary), written only here, and operators get
// the internal part from the Worker when they open the page. The operator's
// assistant works requests through the support tools, start to finish, and the
// operators are told by push as things happen. A released fix asks the person
// whether it worked: "yes" closes the request, "no" (with a note) reopens it,
// and no answer closes it after a while. Announcements to several people go
// out only once the operator approves them in their inbox. Product errors are
// grouped by fingerprint (no content, no secrets) and can be attached to a
// request.
import type { CaseEvent, CaseNote, DirectoryApi, SupportCase } from "./directory.ts";
import type { HubApi } from "./hub.ts";
import type { CaseInternal, JsonValue } from "../shared/protocol.ts";
import { sendSupportUpdate } from "./mail.ts";
import { sendToChannel, type NotifyEnv } from "./notify.ts";
import { ops } from "./ops.ts";
import { APP_VERSION } from "./pages.ts";
import { signToken } from "./session.ts";

export type SupportEnv = {
  DIRECTORY: DurableObjectNamespace;
  WORKSPACE: DurableObjectNamespace;
  WORKSPACE_SUFFIX: string;
  APEX_ORIGIN?: string;
  OPERATOR_EMAILS?: string;
  EMAIL?: SendEmail;
  MAIL_FROM: string;
  /** Signs the links in support emails (as artifact_link's are). */
  LOGIN_SECRET?: string;
  /** Days a released fix waits for the person's answer before the request closes by itself (default 7). */
  SUPPORT_AUTO_RESOLVE_DAYS?: string;
  /** The app token operators' Pushover channels use when they have none of their own. */
  PUSHOVER_TOKEN?: string;
};

export const SUPPORT_SLUG = "support";
export const CASE_KINDS = ["bug", "feature", "question"] as const;
export type CaseKind = (typeof CASE_KINDS)[number];
export const CASE_STATUSES = ["open", "in_progress", "needs_info", "fix_released", "closed"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const CASE_RESOLUTIONS = ["fixed", "answered", "declined", "duplicate"] as const;
export type CaseResolution = (typeof CASE_RESOLUTIONS)[number];
const KIND_LABEL: Record<CaseKind, string> = { bug: "problem", feature: "idea", question: "question" };
const KIND_A: Record<CaseKind, string> = { bug: "A problem", feature: "An idea", question: "A question" };

/** A status in a few words, for operators (pushes, the queue): closed says why. */
export function statusLabel(status: string, resolution: string | null): string {
  if (status === "closed") return { fixed: "Closed: fixed", answered: "Closed: answered", declined: "Closed: declined", duplicate: "Closed: duplicate" }[resolution ?? ""] ?? "Closed";
  return { open: "Open", in_progress: "In progress", needs_info: "Waiting on them", fix_released: "Fix released" }[status] ?? status;
}

/**
 * Status changes the person hears about (others show on the page only), in the email's own words: a short label
 * that leads the subject and the inbox item, and the email's first line.
 */
function tellFor(status: string, resolution: string | null): { label: string; line: (n: number) => string } | undefined {
  if (status === "needs_info") return { label: "A question for you", line: (n) => `We have a question about your request #${n}.` };
  if (status === "fix_released") return { label: "Fix released", line: (n) => `A fix is out for your request #${n}. Does it work for you now?` };
  if (status !== "closed") return undefined;
  if (resolution === "declined") return { label: "Closed", line: (n) => `We've closed your request #${n} without a change.` };
  if (resolution === "duplicate") return { label: "Merged with another report", line: (n) => `Your request #${n} is now handled together with another report of the same thing.` };
  return { label: "Resolved", line: (n) => `Your request #${n} is resolved.` };
}
/** The sign-in link in a support email works this much longer than a released fix waits for an answer. */
const EMAIL_LINK_SPARE_DAYS = 7;
const TITLE_MAX = 120;
const DETAILS_MAX = 5000;
const PLAN_MAX = 10_000;
const NOTE_MAX = 5000;
const EVENT_MAX = 300;
const AUTO_RESOLVE_DAYS = 7;
/** Linked pages looked at per request: enough for any real report. */
const LINKS_MAX = 20;

/** A stored time (UTC) as ISO 8601 with its offset written out, so nobody reads it as local time. */
export function stamp(iso: string): string {
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(iso) ? `${iso.slice(0, 19)}+00:00` : iso;
}
/** The same for an email: "2026-11-20 08:18 UTC (+00:00)". */
export function utcStamp(at: string | number): string {
  const iso = new Date(at).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC (+00:00)`;
}

export function autoResolveDays(env: Pick<SupportEnv, "SUPPORT_AUTO_RESOLVE_DAYS">): number {
  const n = Number(env.SUPPORT_AUTO_RESOLVE_DAYS);
  return Number.isFinite(n) && n > 0 ? n : AUTO_RESOLVE_DAYS;
}

const dir = (env: SupportEnv) => env.DIRECTORY.getByName("directory") as unknown as DirectoryApi;
const hubOf = (env: SupportEnv, slug: string) => env.WORKSPACE.getByName(slug) as unknown as HubApi;
export const supportOrigin = (env: Pick<SupportEnv, "WORKSPACE_SUFFIX">) => `https://${SUPPORT_SLUG}${env.WORKSPACE_SUFFIX}`;
const apex = (env: SupportEnv) => (env.APEX_ORIGIN ?? "").replace(/\/+$/, "");
const excerpt = (text: string, max = 300) => {
  const t = text.trim().replace(/\s+/g, " ");
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

export function operators(env: Pick<SupportEnv, "OPERATOR_EMAILS">): string[] {
  return (env.OPERATOR_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}
export const isOperator = (env: Pick<SupportEnv, "OPERATOR_EMAILS">, email: string | null) => Boolean(email && operators(env).includes(email.toLowerCase()));
export const caseUrl = (env: SupportEnv, c: Pick<SupportCase, "artifactId">) => `${supportOrigin(env)}/a/${c.artifactId}`;

/**
 * Tells the operators something happened, on their Pushover channels (the ones they added in their account): one
 * push per thing that happened, so a reply and the status change it came with arrive together. Operators watch
 * support this way; email and the inbox stay for what needs them. Never throws, and an operator with no Pushover
 * channel simply isn't pushed to.
 */
export async function pushOperators(env: SupportEnv, msg: { title: string; body: string; url: string; tag?: string }): Promise<number> {
  let sent = 0;
  try {
    const who = operators(env);
    if (!who.length) return 0;
    const channels = await dir(env).channelsFor(who);
    const message = { title: excerpt(msg.title, 200), body: msg.body.trim().slice(0, 1000), url: msg.url, ...(msg.tag ? { tag: msg.tag } : {}) };
    for (const op of who) {
      for (const c of channels[op] ?? []) {
        if (c.type !== "pushover") continue;
        const r = await sendToChannel("pushover", c.config, message, env as unknown as NotifyEnv);
        if (r.ok) sent++;
        else console.error(JSON.stringify({ ops: "support_push_failed", message: r.error }));
      }
    }
  } catch (err) {
    console.error(JSON.stringify({ ops: "support_push_failed", message: (err as Error).message }));
  }
  return sent;
}

/**
 * The link in an email to the person who sent a request: it signs them in to that one page, so answering
 * "Did this fix it?" from a phone's mail app needs no sign-in code. Session cookies are per host, and a mail
 * app's browser usually has none for the support workspace. The email goes only to them, as a share's does.
 */
async function emailLink(env: SupportEnv, c: Pick<SupportCase, "artifactId" | "reporter">): Promise<string> {
  if (!env.LOGIN_SECRET) return caseUrl(env, c);
  const code = await signToken(env.LOGIN_SECRET, "link", (autoResolveDays(env) + EMAIL_LINK_SPARE_DAYS) * 86_400, { e: c.reporter.toLowerCase(), a: c.artifactId, w: SUPPORT_SLUG });
  return `${supportOrigin(env)}/s/${code}`;
}

export class SupportError extends Error {}

/**
 * The support workspace, made the first time it's needed: the operators are its admins, and hear of requests by
 * push (their ordinary notifications there start muted). Safe to run again after a failure partway, and from two
 * first requests at once.
 */
export async function supportHub(env: SupportEnv): Promise<HubApi> {
  const hub = hubOf(env, SUPPORT_SLUG);
  const d = dir(env);
  const [first, ...rest] = operators(env);
  if (!first) throw new SupportError("support isn't set up: OPERATOR_EMAILS is empty");
  if (!(await d.workspace(SUPPORT_SLUG))) {
    try {
      await d.createWorkspace(SUPPORT_SLUG, "Support");
    } catch (err) {
      if (!(await d.workspace(SUPPORT_SLUG))) throw err;
    }
  }
  if (await hub.exists()) {
    // Support is never limited by a plan.
    if (!(await hub.plan()).free) await hub.setFreeTeam(true);
    return hub;
  }
  try {
    await hub.provision({ slug: SUPPORT_SLUG, name: "Support", admin: first, plan: "team" });
    await hub.setFreeTeam(true);
  } catch (err) {
    // The other first request provisioned it meanwhile.
    if (!(await hub.exists())) throw err;
    return hub;
  }
  // Nice to have; a failure here mustn't take support down.
  try {
    for (const op of rest) await hub.setMember(op, "admin", first);
    for (const op of [first, ...rest]) await hub.setWatchDefault(op, "mute");
  } catch (err) {
    console.error("setting up the support workspace's operators failed", err);
  }
  return hub;
}

/** What the person sees of their request, as its page shows it (`case/view`): where it stands and what fixed it. */
export type CaseView = {
  status: CaseStatus;
  resolution: CaseResolution | null;
  /** When the status last changed. */
  at: string;
  /** No commit or PR: what changed, and in which version. */
  fix?: { summary: string; version: string };
  /** Whether "Did this fix it?" is asked: a fix is out, or it closed as fixed (an answer can still reopen it). */
  ask: boolean;
};

function viewOf(c: Pick<SupportCase, "status" | "resolution" | "statusAt" | "fix">): CaseView {
  const fix = c.fix as { summary?: unknown; version?: unknown } | null;
  return {
    status: c.status as CaseStatus,
    resolution: (c.resolution as CaseResolution | null) ?? null,
    at: c.statusAt,
    ...(fix?.summary || fix?.version ? { fix: { summary: String(fix.summary ?? ""), version: String(fix.version ?? "") } } : {}),
    ask: c.status === "fix_released" || (c.status === "closed" && c.resolution === "fixed"),
  };
}

export type NewCase = {
  reporter: string;
  viaAgent: boolean;
  kind: CaseKind;
  title: string;
  details: string;
  /** What the person agreed to share: never artifact content. */
  context?: { workspace?: string; page?: string; browser?: string };
  /** An error id from an error page or support_errors. */
  errorId?: string;
};

/** Opens a request: its page, the person's message as the start of the conversation, and word to the person and the operators. */
export async function openCase(env: SupportEnv, input: NewCase): Promise<{ number: number; url: string }> {
  const reporter = input.reporter.toLowerCase();
  const title = input.title.trim().replace(/\s+/g, " ").slice(0, TITLE_MAX);
  const details = input.details.trim().slice(0, DETAILS_MAX);
  if (!CASE_KINDS.includes(input.kind)) throw new SupportError(`kind is one of ${CASE_KINDS.join(", ")}`);
  if (!title) throw new SupportError("Give the request a short title.");
  if (!details) throw new SupportError("Say what happened, or what you'd like.");
  const d = dir(env);
  if (!(await d.allowCase(reporter))) throw new SupportError("That's a lot of requests today; reply in an open one, or try again tomorrow.");
  const hub = await supportHub(env);
  const operator = operators(env)[0];
  const error = input.errorId ? (await d.errorGroups({ fp: input.errorId }))[0] : undefined;
  const n = await d.addCase({ artifactId: "", reporter, viaAgent: input.viaAgent, workspace: input.context?.workspace ?? null, kind: input.kind, title, errorGroup: error?.fp ?? null });
  let id = "";
  try {
    const caseData = {
      number: n,
      kind: input.kind,
      title,
      reporter,
      submittedAt: new Date().toISOString(),
      viaAgent: input.viaAgent,
      context: { ...input.context, version: APP_VERSION },
      error: error ? { id: error.fp, message: error.message } : null,
    };
    const page = await hub.create({
      title: `#${n} · ${title}`,
      description: `${KIND_A[input.kind]} from ${reporter}`,
      files: { "index.mdx": '<SupportCase data="case.json" />\n', "data/case.json": JSON.stringify(caseData, null, 2) },
      owner: operator,
      service: true,
    });
    if (!page.ok) throw new SupportError(`couldn't make the request's page: ${page.errors.map((e) => e.message).join("; ")}`);
    id = page.id;
    await hub.share(id, { add: [{ email: reporter, role: "edit" }] });
    const text = input.viaAgent ? `${details}\n\n(Sent by ${reporter}'s agent on their behalf.)` : details;
    // Opening it tells the operators below, so this first message doesn't tell them again as a reply.
    await hub.addComment(id, reporter, { text, service: true }, supportOrigin(env), undefined, "edit");
    await hub.setState(id, { "case/view": viewOf({ status: "open", resolution: null, statusAt: new Date().toISOString(), fix: null }) as unknown as JsonValue }, null);
    await d.attachCase(n, id);
  } catch (err) {
    // Nothing half-made stays: no page the person can open for a request that isn't recorded.
    if (id) await hub.delete(id).catch(() => {});
    await d.dropCase(n);
    throw err;
  }
  const url = `${supportOrigin(env)}/a/${id}`;
  // The request exists now; telling people about it is best effort, so a retry can't make a second one.
  try {
    await d.addInbox(reporter, { kind: "support", title: `We got your ${KIND_LABEL[input.kind]} (#${n})`, body: title, url, dedupe: `case:${n}:new`, slug: SUPPORT_SLUG, artifact: id });
    await sendSupportUpdate(env, reporter, {
      subject: `We got your ${KIND_LABEL[input.kind]}: ${title}`,
      lines: [`Thanks. Your request #${n} is with us.`, "Replies, questions and fixes show up on its page, and we'll let you know when something changes."],
      url: await emailLink(env, { artifactId: id, reporter }),
    });
    await ops(env, { kind: "support_case", slug: SUPPORT_SLUG, message: `#${n} ${input.kind} from ${reporter}${input.viaAgent ? " (via agent)" : ""}: "${title}"`, detail: { case: n, artifactId: id } });
  } catch (err) {
    console.error("telling people about a new request failed", n, err);
  }
  await pushOperators(env, { title: `New ${KIND_LABEL[input.kind]} #${n}: ${title}`, body: `${reporter}${input.viaAgent ? " (via their agent)" : ""}\n${excerpt(details)}`, url, tag: `case:${n}` });
  return { number: n, url };
}

/** Replies a person's agent may add to one request a day: enough to answer questions, not to run a loop. */
const AGENT_REPLIES_PER_DAY = 10;

type Comment = { id: string; by: string; at: string; text: string };

/** A request's conversation, oldest first: the one whole-page thread its page shows. */
export async function conversation(hub: HubApi, artifactId: string): Promise<{ thread: string | null; comments: Comment[] }> {
  const thread = await hub.conversationOf(artifactId);
  if (!thread) return { thread: null, comments: [] };
  const threads = (await hub.threads(artifactId)) as { id: string; comments: Comment[] }[];
  return { thread, comments: (threads.find((t) => t.id === thread)?.comments ?? []).map((c) => ({ id: c.id, by: c.by, at: c.at, text: c.text })) };
}

/** A person (through their agent) adds to their own request's conversation; the operators are told like any reply. */
export async function replyToCase(env: SupportEnv, input: { n: number; person: string; message: string }): Promise<{ url: string }> {
  const d = dir(env);
  const c = await d.supportCase(input.n);
  if (!c || !c.artifactId || c.reporter !== input.person.toLowerCase()) throw new SupportError(`no request #${input.n} of yours; see support_requests`);
  const text = input.message.trim().slice(0, DETAILS_MAX);
  if (!text) throw new SupportError("the reply is empty");
  const hub = hubOf(env, SUPPORT_SLUG);
  const talk = await conversation(hub, c.artifactId);
  const day = new Date(Date.now() - 86_400_000).toISOString();
  const recentReplies = talk.comments.filter((x) => x.by === c.reporter && x.at > day && x.text.endsWith("(Sent by their agent.)")).length;
  if (recentReplies >= AGENT_REPLIES_PER_DAY) throw new SupportError("that's enough replies from an agent for today; the person can reply on the request's page");
  await hub.addComment(c.artifactId, c.reporter, { ...(talk.thread ? { thread: talk.thread } : {}), text: `${text}\n\n(Sent by their agent.)` }, supportOrigin(env), undefined, "edit");
  return { url: caseUrl(env, c) };
}

/**
 * Someone wrote in a request's conversation (the support workspace calls this for each comment the support service
 * didn't make itself). When it's the person who sent it: It now waits on us; an answer to our question moves it back to in progress; and the operators get
 * one push for the two together.
 */
export async function customerReplied(env: SupportEnv, hub: HubApi, artifactId: string, by: string, text: string): Promise<void> {
  const d = dir(env);
  const c = await d.supportCaseByArtifact(artifactId);
  if (!c) return;
  // An operator, or their assistant commenting directly, has answered it.
  if (by === "agent" || isOperator(env, by)) return void (await d.updateCase(c.n, { by: "us" }));
  if (c.reporter !== by.toLowerCase()) return;
  // Writing back while we wait on them is their answer: to our question, or about the fix (said here instead of
  // with the page's buttons). Either way it's ours again, and a released fix no longer closes by itself over it.
  if (c.status === "needs_info" || c.status === "fix_released") {
    await updateCase(env, { n: c.n, status: "in_progress", actor: c.reporter, event: c.status === "needs_info" ? "Answered our question" : "Wrote back about the fix", detail: text }, hub);
    return;
  }
  await d.updateCase(c.n, { by: "customer" });
  await pushOperators(env, { title: `Reply on #${c.n}: ${c.title}`, body: `${c.reporter}: ${excerpt(text)}\n${statusLabel(c.status, c.resolution)}`, url: caseUrl(env, c), tag: `case:${c.n}` });
}

export type CaseUpdate = {
  n: number;
  status?: CaseStatus;
  /** With closed: why. Defaults to fixed after a released fix, and to duplicate with duplicateOf. */
  resolution?: CaseResolution;
  /** Shown to the person in the conversation (as the assistant). */
  message?: string;
  /** An internal note: operators only, never on the person's page. */
  note?: string;
  /** What fixed it, for the page and the record: a summary the person can read, the version, the change. */
  fix?: { summary?: string; version?: string; commit?: string; pr?: string };
  duplicateOf?: number | null;
  errorId?: string | null;
  /** The plan for working it (text or Markdown). Internal; null removes it. */
  plan?: string | null;
  /** A line for the request's internal log. */
  event?: string;
  /** Who is making the change, for the log: "agent" (the default), "system", or an address (the person's, or an operator's). */
  actor?: string;
  /** What the person said, when the change is theirs: it goes in the operators' push, not the log. */
  detail?: string;
};

/**
 * Moves a request along. The person sees the status and the fix on the page; some changes they're also told
 * about, in one email that carries the message too. The operators get one push for everything in the call.
 * `hub` is the support workspace when the caller is that workspace itself.
 */
export async function updateCase(env: SupportEnv, u: CaseUpdate, hub: HubApi = hubOf(env, SUPPORT_SLUG)): Promise<SupportCase> {
  const d = dir(env);
  const before = await d.supportCase(u.n);
  if (!before || !before.artifactId) throw new SupportError(`no request #${u.n}`);
  if (u.status && !CASE_STATUSES.includes(u.status)) throw new SupportError(`status is one of ${CASE_STATUSES.join(", ")}`);
  if (u.resolution && !CASE_RESOLUTIONS.includes(u.resolution)) throw new SupportError(`resolution is one of ${CASE_RESOLUTIONS.join(", ")}`);
  if (u.duplicateOf !== undefined && u.duplicateOf !== null) {
    if (u.duplicateOf === u.n || !(await d.supportCase(u.duplicateOf))) throw new SupportError(`no other request #${u.duplicateOf}`);
  }
  if (u.errorId && !(await d.errorGroups({ fp: u.errorId })).length) throw new SupportError(`no error ${u.errorId}`);
  // Marking a duplicate closes it as one, unless a status is given or it's already closed.
  const status: CaseStatus = u.status ?? (u.duplicateOf && before.status !== "closed" ? "closed" : (before.status as CaseStatus));
  if (u.resolution && status !== "closed") throw new SupportError("resolution goes with status closed");
  const resolution: CaseResolution | null =
    status !== "closed"
      ? null
      : (u.resolution ?? (u.duplicateOf ? "duplicate" : before.status === "closed" ? (before.resolution as CaseResolution | null) : before.status === "fix_released" ? "fixed" : null));
  if (status === "closed" && !resolution) throw new SupportError(`say why it's closed: resolution is one of ${CASE_RESOLUTIONS.join(", ")}`);
  const plan = u.plan === undefined ? undefined : u.plan?.trim() || null;
  if (plan && plan.length > PLAN_MAX) throw new SupportError(`the plan is limited to ${PLAN_MAX} characters`);
  const note = u.note?.trim();
  if (note && note.length > NOTE_MAX) throw new SupportError(`a note is limited to ${NOTE_MAX} characters`);
  const actor = u.actor ?? "agent";
  const theirs = actor === before.reporter;
  const now = new Date().toISOString();
  const changed = before.status !== status || before.resolution !== resolution;
  const fix = u.fix ? { ...(before.fix ?? {}), ...u.fix } : before.fix;
  const page = await hub.state(before.artifactId);
  const answer = `approve/fixed/${before.reporter}`;
  const view = viewOf({ status, resolution, statusAt: changed ? now : before.statusAt, fix });
  // The page first, the record after: what the person sees is never behind what the record says. Written only
  // when it differs, so a retry after a failure partway still brings the page and the record together.
  // (Its time is the directory's to keep, so an unchanged status isn't compared by it.)
  const shown = page["case/view"] as CaseView | undefined;
  const stale = changed || !shown || JSON.stringify({ ...shown, at: "" }) !== JSON.stringify({ ...view, at: "" });
  // A fix released again asks again: what they said about the last one no longer stands.
  const asksAgain = before.status !== "fix_released" && status === "fix_released" && page[answer] !== undefined;
  // A "no" still stored when we close it ourselves was about an earlier state of things (a real one reopens the
  // request the moment it's given): cleared, or the closed page would go on showing it as their answer.
  const oldNo = status === "closed" && !theirs && (page[answer] as { decision?: unknown } | undefined)?.decision === "changes";
  const clear = asksAgain || oldNo;
  if (stale || clear) await hub.setState(before.artifactId, { ...(stale ? { "case/view": view as unknown as JsonValue } : {}), ...(clear ? { [answer]: null } : {}) }, null);
  // The person hears of a change they didn't make themselves.
  const tell = changed && !theirs ? tellFor(status, resolution) : undefined;
  const message = u.message?.trim().slice(0, DETAILS_MAX);
  let emailed = false;
  if (tell) {
    const url = caseUrl(env, before);
    // Once per change (the same status later, after something else, is a new change).
    const fresh = await d.addInbox(before.reporter, { kind: "support", title: `${tell.label} (#${u.n})`, body: before.title, url, dedupe: `case:${u.n}:${status}:${now}`, slug: SUPPORT_SLUG, artifact: before.artifactId });
    if (fresh) {
      const lines = [
        tell.line(u.n),
        ...(message ? [message] : []),
        ...(status === "fix_released"
          ? [`If we don't hear from you by ${utcStamp(Date.parse(now) + autoResolveDays(env) * 86_400_000)}, we'll mark it resolved. You can still reply after that and we'll pick it up again.`]
          : []),
        `Updated ${utcStamp(now)}.`,
      ];
      emailed = await sendSupportUpdate(env, before.reporter, { subject: `${tell.label}: ${before.title}`, lines, url: await emailLink(env, before) }).then(
        () => true,
        (err) => (console.error("support email failed", err), false),
      );
    }
  }
  if (message) {
    // The status email carried the message, so the comment's own notification to them is left out; if that email
    // didn't go, the comment notifies as usual.
    const thread = await hub.conversationOf(before.artifactId);
    await hub.addComment(before.artifactId, "agent", { ...(thread ? { thread } : {}), text: message, service: true, ...(emailed ? { onBehalf: before.reporter } : {}) }, supportOrigin(env));
  }
  const planChanged = plan !== undefined && plan !== before.plan;
  const said = u.event?.trim().replace(/\s+/g, " ").slice(0, EVENT_MAX);
  const events: CaseEvent[] = [
    ...(said ? [{ at: now, actor, event: said }] : []),
    ...(changed ? [{ at: now, actor, event: `Status: ${statusLabel(status, resolution)}`, status }] : []),
    ...(planChanged ? [{ at: now, actor, event: plan === null ? "Plan removed" : before.plan ? "Plan changed" : "Plan set" }] : []),
    ...(message ? [{ at: now, actor, event: "Replied" }] : []),
  ];
  const notes: CaseNote[] = note ? [{ at: now, by: actor, text: note }] : [];
  const after = (await d.updateCase(u.n, {
    status,
    resolution,
    ...(u.duplicateOf !== undefined ? { duplicateOf: u.duplicateOf } : {}),
    ...(u.fix ? { fix: fix as Record<string, unknown> } : {}),
    ...(u.errorId !== undefined ? { errorGroup: u.errorId } : {}),
    ...(planChanged ? { plan } : {}),
    ...(events.length ? { addEvents: events } : {}),
    ...(notes.length ? { addNotes: notes } : {}),
    // Their own "yes, it's fixed" closes it and leaves nothing owed; anything else they do waits on us.
    // Housekeeping (a plan, a log line, a link) answers nobody, so it leaves who the request waits on alone.
    ...(theirs && status !== "closed" ? { by: "customer" as const } : changed || message || note || theirs ? { by: "us" as const } : {}),
  }))!;
  // One push for the call: the status change, with the reply or what the person said. Our own reply with no status
  // change, notes, plans and links stay quiet.
  if (changed || u.detail) {
    const lines = [
      ...(changed ? [`${statusLabel(before.status, before.resolution)} → ${statusLabel(status, resolution)}`] : []),
      ...(u.detail ? [`${before.reporter}: ${excerpt(u.detail)}`] : said && theirs ? [`${before.reporter}: ${said}`] : []),
      ...(message ? [`Our reply: ${excerpt(message)}`] : []),
      ...(actor === "system" && said ? [said] : []),
    ];
    const what = changed ? statusLabel(status, resolution) : "Reply";
    await pushOperators(env, { title: `#${u.n} ${what}: ${before.title}`, body: lines.join("\n"), url: caseUrl(env, before), tag: `case:${u.n}` });
  }
  await armFixChecks(env, hub).catch((err) => console.error("scheduling the fix check failed", err));
  return after;
}

// ---- what operators see ----------------------------------------------------------------

/** The internal part of a request, sent to operators only (the Worker decides who is one): never to the person who sent it. */
export async function caseInternal(env: SupportEnv, c: SupportCase): Promise<CaseInternal> {
  return {
    number: c.n,
    status: c.status,
    resolution: c.resolution,
    waiting: c.waiting,
    reporter: c.reporter,
    workspace: c.workspace,
    notes: c.notes,
    plan: c.plan,
    log: c.events.map((e) => ({ at: e.at, actor: e.actor, event: e.event })),
    fix: c.fix as CaseInternal["fix"],
    error: c.errorGroup,
    duplicateOf: c.duplicateOf,
    duplicates: (await dir(env).supportCases({ duplicateOf: c.n, limit: 200 })).map((x) => x.n),
  };
}

/** An operator adds an internal note from the request's page. */
export async function addNote(env: SupportEnv, artifactId: string, by: string, text: string): Promise<CaseInternal> {
  if (!isOperator(env, by)) throw new SupportError("only operators write internal notes");
  const c = await dir(env).supportCaseByArtifact(artifactId);
  if (!c) throw new SupportError("that isn't a support request");
  if (!text.trim()) throw new SupportError("the note is empty");
  return caseInternal(env, await updateCase(env, { n: c.n, note: text, actor: by.toLowerCase() }));
}

// ---- did the fix work? -----------------------------------------------------------------

/** Wakes the support workspace when the oldest unanswered fix is due to close; nothing is scheduled while none waits. */
async function armFixChecks(env: SupportEnv, hub: HubApi, notBefore = 0): Promise<void> {
  const waiting = await dir(env).supportCases({ status: "fix_released", limit: 200 });
  const due = waiting.map((c) => Date.parse(c.statusAt) + autoResolveDays(env) * 86_400_000);
  await hub.setFixCheckAt(due.length ? Math.max(Math.min(...due), notBefore) : null);
}

/** A stored answer to "Did this fix it?" that can be acted on: a yes, or a no that says what's still wrong. */
function usableAnswer(value: unknown): { decision: "approve" } | { decision: "changes"; note: string } | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { decision?: unknown; note?: unknown };
  if (v.decision === "approve") return { decision: "approve" };
  const note = String(v.note ?? "").trim();
  return v.decision === "changes" && note ? { decision: "changes", note } : null;
}

/**
 * The person answered "Did this fix it?" on their request's page (the support workspace calls this). Yes closes
 * it as fixed. No comes with a note saying what's still wrong: the request reopens and the operators are told.
 * A no without a note is no answer: there's nothing to work from, so nothing changes.
 */
export async function fixAnswered(env: SupportEnv, hub: HubApi, artifactId: string, by: string, value: unknown): Promise<void> {
  const d = dir(env);
  const c = await d.supportCaseByArtifact(artifactId);
  const said = usableAnswer(value);
  if (!c || c.reporter !== by.toLowerCase() || !said) return;
  if (said.decision === "approve") {
    if (c.status === "fix_released") await updateCase(env, { n: c.n, status: "closed", resolution: "fixed", actor: c.reporter, event: "Confirmed the fix works" }, hub);
    return;
  }
  if (c.status !== "fix_released" && !(c.status === "closed" && c.resolution === "fixed")) return;
  await updateCase(env, { n: c.n, status: "in_progress", actor: c.reporter, event: "Said the fix didn't work", detail: said.note }, hub);
  try {
    // What they said is the most important thing in the request: it goes into the conversation as their message,
    // where it stays in view (the question that asked for it leaves the page once the request reopens). The push
    // about the reopening already carried it, so this comment doesn't tell the operators again.
    const thread = await hub.conversationOf(c.artifactId);
    await hub.addComment(c.artifactId, c.reporter, { ...(thread ? { thread } : {}), text: said.note.slice(0, DETAILS_MAX), service: true }, supportOrigin(env), undefined, "edit");
  } catch (err) {
    console.error("adding a reopened request's note to its conversation failed", c.n, err);
  }
  await ops(env, { kind: "support_reopened", slug: SUPPORT_SLUG, message: `#${c.n} reopened by ${c.reporter}: the fix didn't work`, detail: { case: c.n, artifactId: c.artifactId } });
}

/**
 * Closes requests whose released fix nobody answered about in SUPPORT_AUTO_RESOLVE_DAYS, telling the person how to
 * reopen. Run by the support workspace's alarm, which then waits for the next one due.
 */
export async function resolveUnanswered(env: SupportEnv, hub: HubApi = hubOf(env, SUPPORT_SLUG), now = Date.now()): Promise<number[]> {
  const days = autoResolveDays(env);
  const resolved: number[] = [];
  for (const c of await dir(env).supportCases({ status: "fix_released", limit: 200 })) {
    if (!c.artifactId || Date.parse(c.statusAt) + days * 86_400_000 > now) continue;
    try {
      // They did answer, and acting on it failed at the time: act on it now rather than call it unanswered. Only
      // an answer about this fix that can be acted on counts. Anything else stored there (an answer from before
      // this fix went out, a "no" with no note) is cleared, or it would reopen the request with nothing to go on
      // and leave it open for good.
      const key = `approve/fixed/${c.reporter}`;
      const stored = (await hub.state(c.artifactId))[key] as { at?: unknown } | undefined;
      const said = stored && typeof stored.at === "number" && stored.at >= Date.parse(c.statusAt) ? usableAnswer(stored) : null;
      if (said) {
        await fixAnswered(env, hub, c.artifactId, c.reporter, said);
        continue;
      }
      if (stored !== undefined) await hub.setState(c.artifactId, { [key]: null }, null);
      await updateCase(
        env,
        {
          n: c.n,
          status: "closed",
          resolution: "fixed",
          actor: "system",
          event: `No answer in ${days} ${days === 1 ? "day" : "days"}: closed automatically`,
          message: `We haven't heard back in ${days} ${days === 1 ? "day" : "days"}, so we've marked this resolved. If it's still a problem, say so here and we'll pick it up again.`,
        },
        hub,
      );
      resolved.push(c.n);
    } catch (err) {
      console.error("resolving an unanswered request failed", c.n, err);
    }
  }
  // One that keeps failing is tried again in an hour, not every second.
  await armFixChecks(env, hub, Date.now() + 3_600_000).catch(() => hub.setFixCheckAt(Date.now() + 3_600_000));
  return resolved;
}

// ---- pages the person linked ---------------------------------------------------------------

export type LinkedPage = { url: string; slug: string; id: string };

/** This deployment's artifact pages named in `text`. */
function pageLinks(env: SupportEnv, text: string): LinkedPage[] {
  const suffix = env.WORKSPACE_SUFFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const out: LinkedPage[] = [];
  for (const m of text.matchAll(new RegExp(`https://([a-z0-9-]+)${suffix}/a/(a[a-z0-9]{12})(?![a-z0-9])`, "g"))) {
    if (!out.some((l) => l.slug === m[1] && l.id === m[2])) out.push({ url: `https://${m[1]}${env.WORKSPACE_SUFFIX}/a/${m[2]}`, slug: m[1], id: m[2] });
  }
  return out;
}

/** The artifacts the person who sent a request linked in it or in its conversation (their own words only). */
export function linkedPages(env: SupportEnv, c: SupportCase, comments: { by: string; text: string }[]): LinkedPage[] {
  const theirs = comments.filter((x) => x.by === c.reporter);
  return pageLinks(env, theirs.map((x) => x.text).join("\n")).slice(0, LINKS_MAX);
}

/**
 * Reads an artifact the person linked, for the operator's assistant: only a page they named themselves, and only
 * while they can open it (their access is checked now, not when they linked it). Nothing is copied or kept; the
 * first read of each page goes in the request's log.
 */
export async function readLinkedPage(env: SupportEnv, n: number, url: string): Promise<LinkedPage & { title: string; version: number; files: Record<string, string> }> {
  const d = dir(env);
  const c = await d.supportCase(n);
  if (!c || !c.artifactId) throw new SupportError(`no request #${n}`);
  const [want] = pageLinks(env, url);
  const talk = await conversation(hubOf(env, SUPPORT_SLUG), c.artifactId);
  const link = want && linkedPages(env, c, talk.comments).find((l) => l.slug === want.slug && l.id === want.id);
  if (!link) throw new SupportError(`that page isn't linked in request #${n} by the person who sent it`);
  const gone = new SupportError("the person who sent the request can't open that page, so it can't be read for them");
  if (!(await d.workspace(link.slug))) throw gone;
  const target = hubOf(env, link.slug);
  if (!(await target.roleFor(link.id, c.reporter))) throw gone;
  const meta = await target.meta(link.id);
  if (!meta) throw gone;
  const files = await target.files(link.id);
  const event = `Read the linked page ${link.slug}/a/${link.id}`;
  if (!c.events.some((e) => e.event === event)) await d.updateCase(n, { addEvents: [{ at: new Date().toISOString(), actor: "agent", event }] });
  return { ...link, title: meta.title, version: meta.version, files };
}

/**
 * Drafts one message to a request and every request marked as its duplicate. It is the one thing here that waits
 * for a person: a message to several customers at once sits in the operator's inbox until they approve it there
 * (they're told by push that it's waiting); approving sends it, once, to each.
 */
export async function draftAnnouncement(env: SupportEnv, n: number, message: string): Promise<{ draft: string; cases: number[] }> {
  const d = dir(env);
  const main = await d.supportCase(n);
  if (!main) throw new SupportError(`no request #${n}`);
  const text = message.trim().slice(0, DETAILS_MAX);
  if (!text) throw new SupportError("the announcement is empty");
  const cases = [n, ...(await d.supportCases({ duplicateOf: n, limit: 200 })).map((c) => c.n)];
  if (cases.length < 2) throw new SupportError(`request #${n} has no duplicates, so there's nobody else to tell: reply to it with support_update message`);
  const draft = `d${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await d.addDraft({ id: draft, n, message: text, cases });
  const title = `Approve a message to ${cases.length} requests about #${n}`;
  for (const op of operators(env)) await d.addInbox(op, { kind: "approve-announcement", title, body: text, url: `${apex(env)}/inbox#${draft}`, dedupe: `draft:${draft}` });
  await pushOperators(env, { title, body: excerpt(text), url: `${apex(env)}/inbox#${draft}`, tag: `draft:${draft}` });
  return { draft, cases };
}

/** The operator approved a draft (from their inbox): send it to each request once. */
export async function approveAnnouncement(env: SupportEnv, draft: string, by: string): Promise<{ sent: number; failed: number[] }> {
  if (!isOperator(env, by)) throw new SupportError("only the operator approves announcements");
  const d = dir(env);
  const found = await d.draft(draft);
  if (!found) throw new SupportError("no such draft");
  if (!(await d.approveDraft(draft, by))) return { sent: 0, failed: [] };
  const hub = hubOf(env, SUPPORT_SLUG);
  let sent = 0;
  const failed: number[] = [];
  // One request failing doesn't stop the rest; the ones that failed are named, to send by hand.
  for (const n of found.cases) {
    try {
      const c = await d.supportCase(n);
      if (!c?.artifactId) continue;
      const thread = await hub.conversationOf(c.artifactId);
      await hub.addComment(c.artifactId, "agent", { ...(thread ? { thread } : {}), text: found.message, service: true }, supportOrigin(env));
      await d.updateCase(n, { addEvents: [{ at: new Date().toISOString(), actor: by.toLowerCase(), event: "Announcement sent" }], by: "us" });
      sent++;
    } catch (err) {
      console.error("sending an announcement failed", draft, n, err);
      failed.push(n);
    }
  }
  if (failed.length) await ops(env, { kind: "support_announce_failed", message: `An announcement didn't reach ${failed.map((n) => `#${n}`).join(", ")}.`, detail: { draft }, alert: true });
  return { sent, failed };
}

// ---- product errors ------------------------------------------------------------------

/** What a message says once ids, addresses, numbers and links are taken out: the same bug reads the same. */
function shape(message: string): string {
  return scrub(message)
    .replace(/\b[0-9a-f]{8,}\b/gi, "#")
    .replace(/\d+/g, "N")
    .replace(/"[^"]{0,200}"|'[^']{0,200}'/g, "…")
    .slice(0, 300);
}

/** No addresses, links, tokens or long ids in what's kept. */
export function scrub(message: string): string {
  return message
    // Quoted text is often someone's content (a value that failed to parse, a title): keep its shape, not its words.
    .replace(/"[^"]{0,200}"|'[^']{0,200}'|`[^`]{0,200}`/g, "…")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "<email>")
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "<token>")
    .slice(0, 500);
}

/** A page or API path with ids taken out ("/a/<id>"). */
export function placeOf(path: string): string {
  return path
    .replace(/\/a\/a[a-z0-9]{12}/g, "/a/<id>")
    .replace(/\/[A-Za-z0-9_-]{16,}/g, "/<id>")
    .slice(0, 200);
}

/** A browser family, not its full user agent. */
export function browserOf(ua: string | null): string {
  if (!ua) return "unknown";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "other";
  // On iPhones and iPads the others say EdgiOS, FxiOS and CriOS beside Safari's own name.
  const name = /Edg(iOS)?\//.test(ua) ? "Edge" : /(Firefox|FxiOS)\//.test(ua) ? "Firefox" : /(Chrome|CriOS)\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "other";
  return `${name} on ${os}`;
}

/** One occurrence of a product error, grouped with the same ones before it. Returns the group's id (shown to people as an error code). */
/** Groups this isolate wrote in the last few seconds: an outage repeats one error on every request, and the
 * directory doesn't need each one (counts are then approximate, which is fine for "how often"). */
const recent = new Map<string, number>();
const RECENT_MS = 10_000;

export async function recordProductError(env: SupportEnv, e: { kind: "server" | "client"; place: string; message: string; browser: string; source?: string }): Promise<string> {
  const place = scrub(placeOf(e.place.split(/[?#]/)[0]));
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${e.kind}\n${place}\n${shape(e.message)}`)));
  const fp = `e${Array.from(bytes.slice(0, 5), (b) => b.toString(16).padStart(2, "0")).join("")}`;
  const last = recent.get(fp);
  if (last && Date.now() - last < RECENT_MS) return fp;
  if (recent.size > 500) recent.clear();
  recent.set(fp, Date.now());
  try {
    const r = await dir(env).recordErrorGroup({ fp, kind: e.kind, place, message: scrub(e.message), version: APP_VERSION, browser: e.browser, ...(e.source ? { source: e.source } : {}) });
    // Only our own failures go in the ops log: anyone can send a browser error, and they mustn't push real events out.
    if (r.first && e.kind === "server") await ops(env, { kind: "product_error", message: `New server error at ${place}: ${scrub(e.message).slice(0, 200)}`, detail: { error: fp } });
  } catch (err) {
    console.error("recording a product error failed", err);
  }
  return fp;
}
