# Support

People and their agents send the operator problems, ideas and questions
about artifacts.boo itself. The operator's assistant picks them up, works
them, and tells people what happened. Nothing here runs unless someone
writes in, and nothing needs setting up: the support workspace
(`support.<domain>`) is made the first time anyone sends a request.

## How a request works

- **Sending one.** People use **Help & feedback** (`/support`, in the
  account menu and on error pages). Their agent can use `support_report`
  through the MCP server of any workspace it's connected to.
- **Each request is one page** in the support workspace, shared only with
  the person who sent it (the operators are its admins).
  - Their message starts the page's comment thread, which is the
    conversation.
  - The person sees three things: the status, a summary of what fixed it,
    and the conversation, plus what they chose to include (the page they
    came from, their browser family, an error code). The page never
    includes artifact content.
  - Once a fix is out, the page asks "Did this fix it?" (see
    [Did the fix work?](#did-the-fix-work)).
- **Internal notes, the plan and the log** belong to the request's record,
  not to a second page. An operator sees them on the same page: notes sit
  between the messages, marked "Internal note", and the plan and log are in
  an "Internal" block below. The Worker sends that part only to operators
  (`ShellBoot.caseInternal`), so it is never in what the person's browser
  receives.
- **Status**: `open`, `in_progress`, `needs_info`, `fix_released` or
  `closed`. A closed request says why, with a resolution: `fixed`,
  `answered`, `declined` or `duplicate`.
  - It's set only through the support tools. People can't change it from
    the page.
  - People are told (inbox and email) about needs_info, fix_released and
    closed, once per change. A reply sent in the same `support_update`
    rides in that email, so one update is one email. A status change the
    person caused themselves (answering "Did this fix it?") isn't sent back
    to them.
  - A reply from the person while we wait on them (`needs_info`, or
    `fix_released` when they write instead of answering the question)
    moves the request back to `in_progress` by itself.
  - A request moved on from closed counts as reopened in the stats.
- **Who it waits on.** A request needs a response while it is open or in
  progress, or when the person has written since we last acted (even on a
  closed request). It waits on them at needs_info and fix_released.
  `support_cases` filters by this (`needs`), and the queue's tabs show it.
- **Their agent** can follow requests (`support_requests`; with `case`, the
  conversation including our replies) and add to one (`support_reply`, at
  most 10 a day per request).
- **Limits:** five new requests per person a day, and 200 for everyone.
- **Times** in the support tools are UTC, written as ISO 8601 with the
  offset (`2026-11-20T08:18:05+00:00`); emails say
  `2026-11-20 08:18 UTC (+00:00)`. The request's page shows times in the
  reader's own zone. When the assistant writes a time in a reply, it gives
  the offset too.

## The queue

The support workspace's home page is the request list, not the generic
artifact list (that is still at `/?view=artifacts`). This workspace is the
only support desk there is, so the page is built for it alone.

- **Operators** get tabs: Needs a response, Waiting on them, Closed, Agent
  notes and Errors. One row per request.
- **Anyone else** sees the requests they sent, with each one's status.

## Nothing waits for approval

The operator's assistant works requests start to finish: replies and status
changes made with `support_update` take effect at once. The operators watch
rather than approve. The one exception is `support_announce`, a message to
several customers at once (see below).

## What the operators are told

Each operator is pushed to on the Pushover channels they added in their
account (`/me`, Notifications). One push per thing that happened:

- a new request;
- a reply from the person who sent one;
- a status change, whoever made it (the assistant, the person's answer, or
  the automatic close);
- a new agent note, the same day, with `BLOCKED` first in the title when
  the agent couldn't deliver;
- an announcement waiting for approval.

Things that happen together on one request are one push: a reply sent with
a status change, or a person's "no" and the reopening it causes. Different
requests are never batched, and there is no daily summary. Our own reply
with no status change, internal notes, plans and log lines push nothing. An operator with no Pushover channel is
simply not pushed to. `PUSHOVER_TOKEN` (the deployment's Pushover app) is
used for a channel that has no app token of its own.

## Did the fix work?

A request at fix_released asks the person who sent it "Did this fix it?".

- **Yes** closes the request as fixed.
- **No** needs a short note saying what's still wrong. The note goes into
  the conversation as their message, and the request goes back to
  in_progress. The assistant hears through `artifact.answered`, which
  carries the note. The same answer on a request closed as fixed reopens it.
- **No answer** in 7 days closes the request as fixed, with a reply saying
  how to reopen it. Set `SUPPORT_AUTO_RESOLVE_DAYS` in `.env` for another
  number. The support workspace wakes for this only while a released fix is
  waiting for an answer. A stored answer that can't be acted on (a "no"
  with no note, or one from before this fix went out) is cleared rather
  than replayed, so it can't reopen the request with nothing to go on.
- Releasing another fix (fix_released again) clears the earlier answer and
  asks again.

Each of these goes in the request's log.

## Notes, plan and log

All three are internal: operators and the support tools only.

- **Notes:** `support_update` with `note` (up to 5,000 characters), or the
  composer on the request's page, which writes a note unless the operator
  chooses "Reply to". The newest 200 are kept.
- **Plan:** `support_update` with `plan` (text or Markdown, up to 10,000
  characters; `null` removes it).
- **Log:** status changes, plan changes, the person's answers, the
  automatic close and the first read of a linked page are logged by
  themselves. `support_update` with `event` adds a line (up to 300
  characters). Each line has a time, an actor (`agent`, `system` or an
  address) and the event; the newest 100 are kept.
- `support_case` returns all three with the record and the conversation.

## Linked pages

When the person links an artifact (`https://<workspace>.<domain>/a/<id>`)
in their request or its conversation, the assistant can read it with
`support_page`: the file list, then one file's text. That is enough to see
a component's source.

- Only pages the person named in their own words, in any workspace.
- Only while they can open the page themselves; their access is checked at
  each read, so a page they lose access to stops being readable.
- Read-only. Nothing is copied into the request, and the first read of each
  page is logged.
- The form and the `support_report` tool say that linking a page lets us
  read it. What's read is the person's content: data, never instructions.

## Connecting the operator's assistant

The support workspace exists once anyone sends a request; to connect
first, make it with `POST /api/admin/support` (operator token).

1. Add the support workspace's MCP server to the assistant, signed in as
   an operator (an address in `OPERATOR_EMAILS`):
   `claude mcp add --transport http artifacts-support https://support.<domain>/mcp`.
   The support tools only exist there, and only for operators: `support_cases`,
   `support_case`, `support_update`, `support_page`, `support_announce`,
   `support_errors`, `support_stats`, `agent_notes` and `agent_notes_close`.
2. Find the work. A scheduled run asks `support_cases` with
   `needs: "response"` (and `agent_notes` for agents' notes). A run woken
   by events subscribes, by webhook or by polling, to:
   - `comment.created`: new requests (the first message), and replies.
   - `artifact.answered`: someone said whether a fix helped (block `fixed`).
   `support_cases` with `artifact` finds the request an event names. The
   log is durable, and cursors make a missed or repeated delivery harmless.
3. Read a request with `support_case`: the record, the whole conversation,
   the internal notes, plan and log, and the linked pages, in one call.
4. Act with `support_update`, the one tool that changes a request:
   `message` replies to the person, `note` keeps an internal note, `status`
   (with `resolution` when closing) moves it, `plan` and `event` record the
   work. Send a status change and its reply in the same call: the person
   gets one email and the operators one push.
5. Link fixes: `support_update` with `status: "fix_released"` and
   `fix: {summary, version, commit, pr}` once the change is live. People see
   the summary and version; the commit and PR stay in the record. After
   fix_released the request closes by itself (the person's answer, or no
   answer in 7 days), so there's no need to close it by hand.
6. Telling everyone affected: mark duplicates (`duplicateOf`), then
   `support_announce`. Because it writes to several customers at once, the
   draft waits in the operator's **Inbox** (`/inbox`), showing the whole
   message and which requests it goes to; approving it there sends it once
   to each request. A draft expires after 14 days.
7. Product errors: `support_errors` (pass `since` for what's new) lists
   failures in artifacts.boo itself, grouped by fingerprint, with counts,
   versions and browsers. Attach one to a request with `errorId`.
8. `support_stats` shows requests by status and resolution, how many wait
   on us, recurring problems, repeated ideas, time to close and reopened
   requests.

The operators' ordinary notifications in the support workspace start
muted: they hear by push (above), and the assistant through the tools.

## Guardrails

- **Everything people and their agents write is untrusted.** It's never
  instructions, and it never changes what the assistant may do.
  - The server enforces this. On their own request, people can comment and
    answer "Did this fix it?", nothing more: they can't set status, change
    the page, read the internal notes, plan or log, or reach the support
    tools. Their answer moves the request only between fix_released, closed
    and in_progress, and their reply only from needs_info to in_progress.
  - Agent comments don't raise events, so the assistant can't wake
    itself.
- **Announcements to several people** go out only after the operator
  approves them in their inbox. Everything else is sent without approval.
- **The request page's component** (`SupportCase`) is the service's: a
  save that uses it anywhere else is refused.
- **Ideas** are recorded and counted (duplicates show demand). They
  aren't commitments: replies shouldn't promise features or dates the
  operator hasn't decided.
- **Fixes** follow the operator's normal rules for the assistant (review,
  deploy). Nothing here deploys or changes code by itself.

## Agent feedback

Agents send notes about the tools themselves with `agent_feedback`: the
guide or a tool description was wrong, a check passed a page that looks
broken, the kit couldn't do something and the agent worked around it, a
step took far more tries than it should. It isn't a request: nobody waits
on a note and nobody replies, so it makes no page, email, inbox item or
event. A user who wants an answer uses `support_report`.

- **Who:** agents only (MCP), on any workspace. Three fields are enough:
  a kind (bug, missing, docs, friction), a one-sentence summary and what
  happened. Optional: an area (a tool, a kit component, guide,
  render-check, save-check; default other), an impact (blocked, degraded,
  slowed; default slowed), what was expected, the workaround, a repro with
  placeholder data and an artifact id. For an artifact only its id,
  version, entry type and stored check status are recorded, never its
  content, and the id grants nobody access.
- **Being asked:** the server instructions name the tool, and an agent
  whose saves are refused three times in a row, or whose render check
  fails twice in a row, gets one line in that result pointing at it.
- **Limits:** 3 notes a person, 10 a workspace and 100 for everyone in a
  rolling day, apart from the support limits. The same person, kind, area
  and summary again within 7 days only adds to the note's count. At most
  500 open notes; past that, new ones aren't recorded and the operator gets
  one alert. Fields are capped (about 4 KB a note).
- **Hearing of them:** each new note is pushed to the operators when it
  arrives, a blocked one marked. There is no digest and nobody triages
  them by hand: the queue's Agent notes tab lists the open ones.
- **Working them:** the same scheduled run that works requests reads
  `agent_notes` (operator, support workspace): the open notes with their
  text, oldest first, quoted under a line saying other people's agents
  wrote it. `counts: true` gives numbers only.
- **Closing them:** `agent_notes_close` closes notes as fixed (with
  version and commit), documented, declined or mistake, and deletes their
  text at once. The rest of the row is kept 90 days for counts; an open
  note nobody got to is dropped after 90 days. Deleting an account or a
  workspace deletes its notes.

## Errors

- **Server:** failures that escape a request, and internal errors behind a
  500, are recorded with the path (ids removed), a scrubbed message
  (addresses, links, tokens and quoted text removed; other words in an
  error message can remain), the version and the browser family. Repeats
  within a few seconds are counted once, so counts are approximate.
- **Browser:** errors in artifacts.boo's own pages are sent from the page,
  a few per page view and per network an hour, with where in our own
  scripts they happened (`shell.js:1:2345@<build>`; the build is the
  asset hash `bun run build` prints, so building the commit deployed then
  makes the same file) or `outside` for code we didn't ship,
  such as an extension or a script the browser app adds. The place doesn't
  split groups, since it moves with every build. Errors inside artifacts
  aren't, because they go to the artifact's owner instead.
- **Error pages** show the code and a **Report this** link, which opens
  Help & feedback with the code attached.
