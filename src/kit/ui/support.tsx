// A support request's page (in the operator's support workspace, shared with
// the person who sent it): what they sent, where it stands, the conversation,
// and, once a fix is out, whether it helped. The conversation is the page's
// comment thread; on a request's own page the shell sends that one thread here
// (ShellBoot.conversation). What the person sees of the record is `case/view`
// (status and what fixed it), written only by the service. An operator also
// gets the internal part (notes, plan, log) with the conversation: the Worker
// sends it to operators alone, so it is never in what the person's page holds.
import * as React from "react";
import { useData, useShared, useViewer } from "../hooks.ts";
import * as store from "../store.ts";
import { cue, move } from "../../shared/motion.ts";
import { CommentComposer, CommentRow } from "./collab.tsx";
import { Badge, Button, Textarea } from "./primitives.tsx";
import { cn, displayName, relativeTime, useNow } from "./utils.ts";
import type { CaseInternal, ConversationView } from "../../shared/protocol.ts";

type Kind = "bug" | "feature" | "question";
type CaseData = {
  number: number;
  kind: Kind;
  title: string;
  reporter: string;
  submittedAt: string;
  viaAgent?: boolean;
  context?: { workspace?: string; page?: string; browser?: string; version?: string };
  error?: { id: string; message: string } | null;
};
/** `case/view`: what the service shows the person of the record. */
type CaseView = { status: string; resolution?: string | null; at?: string; fix?: { summary?: string; version?: string }; ask?: boolean };

type Told = { label: string; tone: "neutral" | "positive" | "caution"; text: string };
const STATUS: Record<string, Told> = {
  open: { label: "Received", tone: "neutral", text: "We have it. We'll reply below and email you when something changes." },
  in_progress: { label: "Looking into it", tone: "neutral", text: "We're looking into it." },
  needs_info: { label: "Waiting for you", tone: "caution", text: "We've asked you something below. Reply when you can." },
  fix_released: { label: "Fix released", tone: "positive", text: "A fix is out." },
};
const CLOSED: Record<string, Told> = {
  fixed: { label: "Resolved", tone: "positive", text: "This is resolved. If it comes back, say so below and we'll pick it up again." },
  answered: { label: "Resolved", tone: "positive", text: "This is answered. If there's more, say so below and we'll pick it up again." },
  declined: { label: "Closed", tone: "neutral", text: "Closed without a change; the conversation says why." },
  duplicate: { label: "Merged with another report", tone: "neutral", text: "Someone reported the same thing, and we're working on it together. You'll hear about it here." },
};
const told = (v: CaseView | null): Told => (v?.status === "closed" ? (CLOSED[v.resolution ?? ""] ?? CLOSED.fixed) : (STATUS[v?.status ?? "open"] ?? STATUS.open));
type LogEntry = CaseInternal["log"][number];
const KIND = { bug: "Problem", feature: "Idea", question: "Question" } as const;
/** "Did this fix it?" in the words that fit what was asked. */
const ASK: Record<Kind, { question: string; yes: string; no: string; what: string; missing: string }> = {
  bug: { question: "Did this fix it?", yes: "Yes, it's fixed", no: "No, still a problem", what: "What's still wrong?", missing: "Say what's still wrong, so we know where to look." },
  feature: { question: "Does this do what you wanted?", yes: "Yes, it does", no: "Not quite", what: "What's still missing?", missing: "Say what's still missing, so we know what to change." },
  question: { question: "Did that answer it?", yes: "Yes, thanks", no: "Not quite", what: "What's still unclear?", missing: "Say what's still unclear, so we can answer it." },
};
/** The plan shows this many lines until "Show all". */
const PLAN_LINES = 8;
/** History shows the latest this many until "Show earlier". */
const HISTORY_SHOWN = 5;
/** What the service adds to a message an agent sent for someone; the page says it in words of its own instead. */
const AGENT_SUFFIX = /\n\n\((?:Sent by [^)\n]+'s agent on their behalf|Sent by their agent)\.\)$/;

/** A text button: its tap target grows to 24 px or more with a pseudo-element, and the keyboard focus shows a ring. */
const LINK = "relative cursor-pointer rounded text-[14px] text-primary underline outline-none after:absolute after:-inset-1.5 after:content-[''] focus-visible:focus-halo";
const heading = "mb-3 text-[13px] font-medium tracking-[0.06em] text-muted-foreground uppercase";

export function SupportCase({ data: path = "case.json" }: { data?: string }) {
  const data = useData<CaseData>(path);
  const [view] = useShared<CaseView | null>("case/view", null);
  const conversation = React.useSyncExternalStore(store.subscribe, store.getConversation);
  const viewer = useViewer();
  const now = useNow();
  if (!data) return null;
  const s = told(view);
  const context = Object.entries(data.context ?? {}).filter(([, v]) => v);
  const mine = viewer.email === data.reporter;
  const internal = conversation?.internal;
  const who = (actor?: string) => (!actor ? "" : actor === "agent" ? "Assistant" : actor === "system" ? "Automatic" : actor === viewer.email ? "You" : displayName(actor));
  const kind: Kind = data.kind in ASK ? data.kind : "bug";
  return (
    <div className="flex flex-col gap-8">
      <header>
        <h1 className="m-0 font-display text-[1.75rem] leading-tight font-semibold text-balance">{data.title}</h1>
        <p className="mt-2 mb-0 text-[14px] text-muted-foreground">
          {KIND[data.kind] ?? "Request"} #{data.number}, from {mine ? "you" : displayName(data.reporter)}
          {data.viaAgent ? (mine ? " (sent by your agent)" : " (sent by their agent)") : ""}, {relativeTime(data.submittedAt, now)}
        </p>
      </header>

      <section aria-label="Status" className="rounded-xl border border-border bg-card p-4 shadow-card">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={s.tone}>{s.label}</Badge>
          {view?.at && <span className="text-[13px] text-muted-foreground">{relativeTime(view.at, now)}</span>}
        </div>
        <p className="mt-2 mb-0 text-[15px] leading-relaxed">{s.text}</p>
        {view?.fix?.summary && <p className="mt-2 mb-0 text-[15px] leading-relaxed text-muted-foreground">What changed: {view.fix.summary}</p>}
        {view?.ask && mine && <Confirm reporter={data.reporter} ask={ASK[kind]} />}
      </section>

      {conversation && <Conversation view={conversation} viaAgent={Boolean(data.viaAgent)} reporter={data.reporter} />}

      {(context.length > 0 || data.error) && (
        <section>
          <h2 className={heading}>Details</h2>
          <dl className="m-0 grid grid-cols-1 gap-x-3 text-[14px] sm:grid-cols-[minmax(0,0.7fr)_minmax(0,2fr)] sm:gap-y-1">
            {context.map(([k, v]) => (
              <React.Fragment key={k}>
                <dt className="text-muted-foreground max-sm:mt-2 max-sm:first:mt-0">{{ workspace: "Workspace", page: "Page", browser: "Browser", version: "App version" }[k] ?? k}</dt>
                <dd className="m-0 min-w-0 break-words">{v}</dd>
              </React.Fragment>
            ))}
            {data.error && (
              <>
                <dt className="text-muted-foreground max-sm:mt-2 max-sm:first:mt-0">Error</dt>
                <dd className="m-0 min-w-0 break-words">
                  {data.error.message} <span className="text-muted-foreground">({data.error.id})</span>
                </dd>
              </>
            )}
          </dl>
        </section>
      )}

      {internal && <Internal record={internal} who={who} />}
    </div>
  );
}

/**
 * The conversation: what they sent first, then the replies, then a box to reply in. The text they type stays in
 * the box until the reply is saved; a refused one says why under it.
 */
function Conversation({ view, viaAgent, reporter }: { view: ConversationView; viaAgent: boolean; reporter: string }) {
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // An operator writes a note unless they choose to reply: words meant for the team never reach the customer by a slip.
  const [toThem, setToThem] = React.useState(false);
  const modeId = React.useId();
  const field = React.useRef<HTMLTextAreaElement>(null);
  const list = React.useRef<HTMLUListElement>(null);
  const seen = React.useRef<Set<string> | null>(null);
  const sending = React.useRef(false);
  // A comment arriving: yours lands with the send cue, someone else's glows. Not the ones there on load.
  React.useEffect(() => {
    const ids = view.comments.map((c) => c.id);
    if (seen.current) {
      for (const c of view.comments) {
        if (seen.current.has(c.id)) continue;
        const el = list.current?.querySelector(`[data-key="${CSS.escape(c.id)}"]`);
        if (c.by === view.me && sending.current) cue(el, "send");
        else if (c.by !== view.me) move(el, "glow");
      }
    }
    seen.current = new Set(ids);
  }, [view]);

  async function submit(e?: React.SyntheticEvent) {
    e?.preventDefault();
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    setError(null);
    sending.current = true;
    const r = await store.sendReply(t, Boolean(view.internal) && !toThem);
    sending.current = false;
    setBusy(false);
    if (r.ok) setText("");
    else {
      setError(r.reason ?? "That didn't send. Try again.");
      field.current?.focus();
    }
  }

  const fromAgent = (c: ConversationView["comments"][number]) => c.by === reporter && AGENT_SUFFIX.test(c.text);
  // An operator reads the internal notes where they were written, between the messages. The person's page has none.
  const internal = view.internal;
  const rows = [...view.comments.map((c) => ({ at: c.at, c, n: null })), ...(internal?.notes ?? []).map((n, i) => ({ at: n.at, c: null, n: { ...n, id: `note-${i}` } }))].sort((a, b) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : 0,
  );
  const first = view.comments[0]?.id;
  return (
    <section aria-labelledby="case-conversation" data-speak="skip">
      <h2 id="case-conversation" className={heading}>
        Conversation
      </h2>
      {rows.length === 0 && <p className="mt-0 mb-4 text-[15px] text-muted-foreground">Nothing here yet.</p>}
      <ul ref={list} className="m-0 flex list-none flex-col gap-5 p-0">
        {rows.map(({ c, n }) =>
          c ? (
            <CommentRow
              key={c.id}
              rowKey={c.id}
              by={c.by}
              name={c.name}
              at={c.at}
              text={fromAgent(c) ? c.text.replace(AGENT_SUFFIX, "") : c.text}
              me={view.me}
              reactions={new Map((c.reactions ?? []).map((r) => [r.emoji, r.by]))}
              note={fromAgent(c) ? (c.by === view.me ? (c.id === first && viaAgent ? "Sent by your agent for you" : "Sent by your agent") : "Sent by their agent") : undefined}
            />
          ) : (
            // Said in words as well as by the dashed frame: this one the person never sees.
            <li key={n!.id} className="list-none rounded-lg border border-dashed border-muted-foreground/60 bg-muted/40 p-3">
              <ul className="m-0 list-none p-0">
                <CommentRow
                  rowKey={n!.id}
                  by={n!.by === "agent" || n!.by === "system" ? "agent" : n!.by}
                  name={n!.by === "agent" ? "Assistant" : n!.by === "system" ? "Automatic" : n!.by === view.me ? "You" : displayName(n!.by)}
                  at={n!.at}
                  text={n!.text}
                  me={view.me}
                  note="Internal note · they don't see this"
                />
              </ul>
            </li>
          ),
        )}
      </ul>
      {view.canReply && internal && (
        <fieldset className="m-0 mt-5 flex flex-wrap gap-x-5 gap-y-1 border-0 p-0 text-[14px]">
          <legend className="sr-only">What you're writing</legend>
          {[
            { on: false, label: "Internal note" },
            { on: true, label: `Reply to ${displayName(reporter)}` },
          ].map((o) => (
            <label key={String(o.on)} className="flex min-h-6 cursor-pointer items-center gap-2">
              <input type="radio" name={modeId} checked={toThem === o.on} onChange={() => setToThem(o.on)} className="size-4 accent-(--primary)" />
              {o.label}
            </label>
          ))}
        </fieldset>
      )}
      {view.canReply && (
        <CommentComposer
          className={internal ? "mt-3" : "mt-5"}
          me={view.me}
          value={text}
          onChange={(v) => {
            setText(v);
            if (error) setError(null);
          }}
          onSubmit={submit}
          placeholder={internal && !toThem ? "Write a note for the team…" : "Write a reply…"}
          label={internal && !toThem ? "Internal note" : "Reply"}
          submitLabel={internal && !toThem ? "Add note" : "Reply"}
          busy={busy}
          error={error}
          fieldRef={field}
        />
      )}
    </section>
  );
}

/** What only operators get: the record behind the page, its plan and its log. Never rendered for the person who sent the request (they aren't sent it). */
function Internal({ record, who }: { record: CaseInternal; who: (actor?: string) => string }) {
  const working: Record<string, string> = { open: "Open", in_progress: "In progress", needs_info: "Asked them a question", fix_released: "Fix released", closed: `Closed: ${record.resolution ?? "done"}` };
  const waits = { us: "Needs a response", customer: "Waiting on them", closed: "Nobody" }[record.waiting];
  const facts: [string, string][] = [
    ["Status", working[record.status] ?? record.status],
    ["Waiting on", waits],
    ["From", `${record.reporter}${record.workspace ? ` (workspace ${record.workspace})` : ""}`],
    ...(record.fix?.commit ? ([["Commit", record.fix.commit]] as [string, string][]) : []),
    ...(record.fix?.pr ? ([["PR", record.fix.pr]] as [string, string][]) : []),
    ...(record.fix?.version ? ([["Fixed in", record.fix.version]] as [string, string][]) : []),
    ...(record.error ? ([["Error group", record.error]] as [string, string][]) : []),
    ...(record.duplicateOf ? ([["Duplicate of", `#${record.duplicateOf}`]] as [string, string][]) : []),
    ...(record.duplicates.length ? ([["Duplicates", record.duplicates.map((n) => `#${n}`).join(", ")]] as [string, string][]) : []),
  ];
  return (
    <section aria-labelledby="case-internal" data-speak="skip" className="flex flex-col gap-6 rounded-xl border border-dashed border-muted-foreground/60 p-4">
      <div>
        <h2 id="case-internal" className={heading}>
          Internal · operators only
        </h2>
        <dl className="m-0 grid grid-cols-1 gap-x-3 text-[14px] sm:grid-cols-[minmax(0,0.7fr)_minmax(0,2fr)] sm:gap-y-1">
          {facts.map(([k, v]) => (
            <React.Fragment key={k}>
              <dt className="text-muted-foreground max-sm:mt-2 max-sm:first:mt-0">{k}</dt>
              <dd className="m-0 min-w-0 break-words tabular-nums">{v}</dd>
            </React.Fragment>
          ))}
        </dl>
      </div>
      {record.plan && <Plan text={record.plan} />}
      {record.log.length > 0 && <History entries={record.log} who={who} />}
    </section>
  );
}

/** The plan: the first lines, and the rest on "Show all" (it can run long). */
function Plan({ text }: { text: string }) {
  const [open, setOpen] = React.useState(false);
  const [long, setLong] = React.useState(false);
  const body = React.useRef<HTMLParagraphElement>(null);
  const id = React.useId();
  React.useLayoutEffect(() => {
    const el = body.current;
    if (!el || open) return;
    // Measured again when the width changes (a phone turned, fonts loaded), so clamped lines are never out of reach.
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [text, open]);
  return (
    <section>
      <h3 className={heading}>Plan</h3>
      <p
        ref={body}
        id={id}
        className={cn("m-0 text-[15px] leading-relaxed break-words whitespace-pre-wrap", !open && "overflow-hidden")}
        style={open ? undefined : { display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: PLAN_LINES }}
      >
        {text}
      </p>
      {(long || open) && (
        <button type="button" aria-expanded={open} aria-controls={id} className={cn("mt-2", LINK)} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show all"}
        </button>
      )}
    </section>
  );
}

/** What happened, oldest first: a label said twice in a row shows once, and only the latest few until asked. */
function History({ entries, who }: { entries: LogEntry[]; who: (actor?: string) => string }) {
  const [all, setAll] = React.useState(false);
  const label = (h: LogEntry) => h.event;
  const rows = entries.filter((h, i) => i === 0 || label(h) !== label(entries[i - 1]) || who(h.actor) !== who(entries[i - 1].actor));
  const shown = all ? rows : rows.slice(-HISTORY_SHOWN);
  return (
    <section>
      <h3 className={heading}>Log</h3>
      {rows.length > shown.length && (
        <button type="button" className={cn("mb-2", LINK)} onClick={() => setAll(true)}>
          Show earlier ({rows.length - shown.length})
        </button>
      )}
      <ol className="m-0 flex list-none flex-col gap-2 p-0 text-[14px] sm:gap-1">
        {shown.map((h, i) => (
          <li key={`${h.at}-${i}`} className="flex flex-col sm:flex-row sm:gap-3">
            <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums sm:w-28 sm:text-[14px]">
              {new Date(h.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
            </span>
            <span className="min-w-0 break-words">
              {label(h)}
              {who(h.actor) && <span className="text-muted-foreground"> · {who(h.actor)}</span>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * "Did this fix it?" (in the words of what was asked): the reporter's own answer, stored as their decision so the
 * assistant hears of it. Yes closes the request as fixed; no needs a note saying what's still wrong, which goes into the
 * conversation as their message, and reopens it.
 */
function Confirm({ reporter, ask }: { reporter: string; ask: (typeof ASK)[Kind] }) {
  const [answer, setAnswer] = useShared<{ decision?: string; note?: string; at?: number } | null>(`approve/fixed/${reporter}`, null);
  const [asking, setAsking] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [missing, setMissing] = React.useState(false);
  const field = React.useRef<HTMLTextAreaElement>(null);
  const no = React.useRef<HTMLButtonElement>(null);
  const id = React.useId();
  const said = answer?.decision;
  React.useEffect(() => {
    if (asking && !said) field.current?.focus();
  }, [asking, said]);
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    const text = note.trim();
    if (!text) {
      setMissing(true);
      field.current?.focus();
      return;
    }
    // The text stays in the field: if the answer is refused and comes back, nothing they typed is lost.
    setAnswer({ decision: "changes", note: text });
  };
  return (
    <div className={cn("mt-4 border-t pt-4", said === "approve" ? "border-positive/40" : "border-border")}>
      <p className="m-0 font-medium">{ask.question}</p>
      {said ? (
        <p className="mt-1 mb-0 text-[14px] text-muted-foreground">
          {said === "approve" ? "Thanks for confirming." : "Thanks; we'll keep at it."}{" "}
          <button type="button" className={LINK} onClick={() => setAnswer(null)}>
            Change
          </button>
        </p>
      ) : asking ? (
        <form className="mt-2 flex flex-col gap-2" onSubmit={send} noValidate>
          <label htmlFor={id} className="text-[14px]">
            {ask.what}
          </label>
          <Textarea
            ref={field}
            id={id}
            value={note}
            maxLength={2000}
            rows={3}
            aria-invalid={missing || undefined}
            aria-describedby={missing ? `${id}-error` : undefined}
            onChange={(e) => {
              setNote(e.target.value);
              if (e.target.value.trim()) setMissing(false);
            }}
          />
          {missing && (
            <p id={`${id}-error`} role="alert" className="m-0 text-[14px] text-negative">
              {ask.missing}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm">
              Send
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setAsking(false);
                // Back to where they came from, once the buttons are in the page again.
                requestAnimationFrame(() => no.current?.focus());
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => setAnswer({ decision: "approve" })}>
            {ask.yes}
          </Button>
          <Button ref={no} type="button" size="sm" variant="secondary" onClick={() => setAsking(true)}>
            {ask.no}
          </Button>
        </div>
      )}
    </div>
  );
}
