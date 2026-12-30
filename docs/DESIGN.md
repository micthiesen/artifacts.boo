# Design

artifacts.boo lets agents publish small interactive pages (reports, dashboards,
polls, checklists, mini apps) that specific people open in a browser, with
per-viewer storage, live shared state and comments. This document records what
the system is for and the decisions behind it. The code is the reference for
how each piece works.

## Goals

- **One person or a whole team.** The same deployment serves the owner's own
  workspace and paying teams. Nothing about the owner's daily use gets harder
  because other workspaces exist.
- **No fixed cost per workspace.** An idle workspace costs only its stored
  bytes. Everything runs on one Worker on Workers Paid; there are no servers,
  databases or per-tenant resources to provision.
- **No manual operations.** Alchemy creates every Cloudflare resource,
  including DNS, routes, the email sender and generated secrets. Schema
  changes ship as code and apply themselves.
- **Agents write, people read and react.** Agents create and edit artifacts
  only through MCP. People view, comment, vote, approve, answer forms and edit
  shared state in the browser, and agents read what they did back. Owners
  manage sharing from the page and see who has read which version.

## Workspaces

A workspace is the unit of tenancy, isolation and (later) billing. Each one is
its own Durable Object with its own SQLite database, served at
`<slug>.<domain>`. The hostname picks the database, so a request never
consults anything global to find its data, and one workspace's load or size
never affects another's.

Each workspace origin is also a separate browser origin, so sessions, storage
and service workers are separated by the browser as well as by the server.

Routing reads the list of workspaces from KV, which the directory republishes
on every change, so an unknown subdomain is answered without the directory. A small global directory records which
workspaces exist, who belongs to which,
and per-person settings that should follow someone everywhere (display name,
notification channels). It is consulted at sign-in, when a workspace changes,
for display names when a live page connects, and when notifications go out;
routing and ordinary page loads don't touch it.

The apex domain is the front door: a splash page, sign-in, the list of your
workspaces, your notification settings and the operator console.

The splash page is the most visited page and the only one search engines may
index (with the policies). It shows real artifacts beside their source: the
examples in `demo/` are compiled at build time into static frame documents
served as Workers assets, so showing them costs no Worker time and touches no
Durable Object. A small script on the page plays the shell's part in memory,
so visitors can vote, tick and type, but nothing they do leaves their browser.
The same examples are published as public artifacts in a `demo` workspace
(`scripts/seed-demo.ts`), where visitors are read-only like on any public link.

## People and roles

- **Operator**: whoever runs the deployment (`OPERATOR_EMAILS`, plus the
  `OPERATOR_TOKEN` for scripts). Creates, suspends and deletes workspaces,
  fixes their admins, puts back a data host an admin removed by mistake, and backs up, exports, imports and restores their data
  from `/admin` on the apex. That is full access to the stored data, as running
  the database always is; what the operator doesn't get is a sign-in as anyone
  or a role inside a workspace. The end-to-end checks' test identities only
  accept reserved test domains (example.com, .test, .invalid).
- **Workspace admin**: manages members, agent tokens, approved data hosts and
  join domains (email domains whose people join as members when they sign in;
  public mail providers are refused, and someone an admin removed stays removed),
  and can manage every artifact in the workspace, so nothing is stranded when
  someone leaves. A workspace always keeps an admin who has signed in: an
  admin can't leave or step down while every other admin is an address that
  never has (it may be mistyped), and whoever pays can't leave while the
  subscription still charges them, though they manage billing whatever their
  role.
- **Member**: connects their own agent and creates artifacts. Sees artifacts
  they own and ones shared with them or with the whole workspace.
- **Guest**: anyone with a verified email who has been shared on a specific
  artifact. Guests need no membership, which is how outside clients are
  invited and why they can stay free when members are billed.

Per artifact, the owner (whose agent created it) and admins manage it; shares
grant `edit` (shared state) or `view`. A public link (anyone can view,
read-only, without signing in) can expire; once it has, it is the same as off,
and open pages that only had the link lose their connection. An agent acts as the person whose token
or OAuth grant it uses, with that person's access.

Anyone signed in who can open an artifact can make their own copy of it
("Make your own" in the account menu), in a workspace they belong to. It
takes the page's current files, data and images, all of which view access
already gives (the files and data through the Markdown export, the images
through the page itself), and becomes a private
artifact they own, counted against the destination's plan. Nothing people
did on the original goes along: sharing, the public link, comments, answers
and other shared state, history, live-data sources and its place on a site.
The Worker reads from the source workspace and creates in the destination
as the same verified person; workspaces still never call each other. There
is no per-artifact switch to forbid it, because view access already gives
the whole content.

## Sign-in

People sign in once on the apex with an emailed one-time code; workspaces
receive a short-lived signed hand-off and set their own session cookie.
Adding a member, creating a workspace and sharing with a person all send an
email. Notifications are emailed only to people who have signed in or whom one
of those emails reached; anyone else (say, a colleague mentioned under a
domain share) finds them in their inbox when they sign in, so we never email
someone who isn't expecting us. Someone who has never signed in gets a presigned link that signs them
straight into that one artifact, for no longer than the link lasts; anyone who
has signed in before gets the page and signs in as themselves. A presigned
link only ever goes into its own person's inbox, or to an agent for its own
person, so nobody can obtain a link that acts as someone else. Codes are
rate-limited per address and globally, because anyone can request one.

Passkeys skip the email. They belong to the apex (the relying party is the
apex host), so a passkey sign-in ends in the same session and workspace
hand-off as a code. The sign-in page offers saved passkeys in the email field's
autofill; after a code sign-in, someone without one is offered to save one; "Not now" holds
that offer back for 30 days. Challenges are signed tokens, so showing the
sign-in page stores nothing; the directory spends each challenge when it signs
someone in, so a captured response works at most once. Only public keys are
stored, and every passkey sign-in requires the device's own check (user
verification). Email codes keep working for everyone, including as recovery.

Codes are eight digits. Requesting codes for someone else's address can't
cancel the code in their inbox, and wrong guesses are limited per address and
network; a network with no failures can always try, so guessing elsewhere
can't lock the owner out.

Agents connect with OAuth (each workspace is its own authorization server and
MCP resource) or with a personal token created on the workspace's settings
page, for clients that can't run a browser sign-in. Both identify a person.

## Isolation

Artifact code is untrusted. It renders in a sandboxed, opaque-origin frame
that can't make network requests or open popups (links go through the shell,
which asks before leaving the workspace). A sandbox can't stop a frame
navigating itself, which a malicious artifact could use to send away what it
can see (the viewer's email, the artifact's state); the shell then replaces
the frame, so the other page never shows inside our chrome. Agents should only
publish code people would trust with that. storage, shared state and comments reach it only
through the shell's postMessage bridge, and the shell scopes all of them to
one artifact. Comments live in the shell, so artifact code can't read or
forge them. Every write from a person is checked against their role on the
server, and collab keys (votes, comments, checklists, approvals, form
responses) are stamped with the verified email. Approval decisions and form
responses are only ever made by people on the page: an agent acting for
someone can read them but not make them, since the point of asking is to hear
from the person.

**A comment survives rewording only when it's clear where its words went.**
The frame looks for a quote as written, then with other whitespace, then for
what it became (`src/kit/annotate.ts`): plain string similarity over
character trigrams, no model and no cost. A score isn't enough, since lines
from one template ("Review the plan with Ana", "... with Ben") score as high
as an edit does, so the match must also be clearly closer than anything
else on the page is now, and was when the comment was made (recorded with
the comment). Otherwise it stays detached. A comment found this way keeps its original quote and says the
text changed.

## Data and schema changes

- **Migrate forward, never carry compatibility.** Each Durable Object keeps a
  numbered list of migrations and runs the pending ones when it first wakes
  after a deploy. Old shapes are converted, not supported alongside new ones.
- **Store each file version once.** History records which content each path
  had; identical content is shared across versions, so long edit histories
  cost little.
- **Binary as binary.** Assets and screenshots are stored as blobs.
- **Export is a backup.** Admins download the latest backup run from settings as one JSON Lines file, streamed page by page from R2 (`docs/EXPORT.md`), and can ask for a fresh backup at most once an hour. It costs a read per page and no new storage; no lock-in is part of the pitch.
- **Backups are jobs.** Each workspace backs itself up to R2 nightly when
  something changed, as a job on its own alarm that runs in steps of a few
  seconds and resumes, so no size is too big for one invocation. Small
  workspaces back up as a point-in-time snapshot; big ones page by page. Every
  run has its own prefix and a manifest written last.
- **Restores and imports can't half-happen.** They load into shadow copies of
  the tables and swap them in with one transaction once everything has
  loaded; any failure before that leaves the live data as it was. A workspace
  restore takes a fresh backup first and keeps the workspace offline until the
  swap; the directory restores (and backs up first) the same way, in one go.
  Jobs carry a generation, so a cancel can't be undone by a step in flight.
  Durable Object point-in-time restore was tried and dropped: on 2026-10-16,
  bookmark restores on a test stage didn't land at the requested times.

## Expected limits

A workspace holds up to 10 GB of SQLite, roughly tens of thousands of typical
artifacts, and comfortably serves hundreds of concurrently active viewers.
The number of workspaces is unbounded. If one artifact ever needs thousands of
simultaneous writers, its live state moves to its own Durable Object; until
then that is deliberately not built.

## Sites

A workspace can have one site: its published artifacts on a domain of its
own, in the product's look, for anyone to read. It is for a person or team
whose agents draft posts and who wants to review and publish them from a
phone. A workspace without a site domain has no site, and nothing about it
changes.

**Publishing is a person's act.** An artifact is published as a post
(`/posts/<slug>/`) or a page (`/<slug>/`) by its owner or a workspace
admin, signed in, from the artifact's own page: one same-origin request
with their session (`POST /api/a/<id>/site`). No MCP tool, agent token,
OAuth grant, presigned link or operator call can publish, republish or
unpublish, and the request names the version the person was looking at, so
a save that lands in between is refused instead of going out unread. Agents
are told the site state of every artifact and that the owner publishes.
What an agent can do is suggest: `artifact_update` takes the kind, address
and date it proposes for an artifact's first publish (`site_proposals`),
checked like a publish request, and the owner's publish form opens filled
in with them, because an address typed on a phone is where mistakes happen
and it is permanent. A suggestion publishes and reserves nothing, the
publish request doesn't read it, and it goes at the first publish; after
that the tool refuses one.

**Publishing pins a version.** The published row (`site_posts`) keeps its
own copy of that version's compiled page, files, title, description, shared
state (without the keys that carry people's emails) and uploaded files
(`site_assets`). The site reads only those copies, so a later save or
upload is a draft that cannot reach the site until someone publishes again,
and the draft keeps its own sharing. The address is permanent once
published: unpublishing takes the page down (the address answers 404 and
leaves the feed and sitemap) and keeps the address for that artifact;
archiving only hides the artifact from the lists and leaves the site alone,
and deleting frees the address.

**The site domain is public, anonymous and read-only.** It serves the home
page, posts and pages, their uploaded files, a preview image, the RSS feed,
the sitemap, `robots.txt`, the frame of the published version and the
kit's static files, and takes a post's read beacon (below), and nothing
else: no sign-in, session cookie, API, MCP, comments, presence, viewers or
activity. Hostnames are in the routing list
in KV beside the workspaces, so a hostname nobody attached never reaches
the directory or a workspace; extra hostnames redirect to the first. A
suspended workspace's site answers 404. The site's pages are the second
place search engines are welcome (`X-Robots-Tag: all`), with a canonical
address, link-preview tags and article data on each.

**Readers without scripts get the same article.** At publish, Browser Run
renders the pinned version once more and the sanitized article is stored
(the screenshot from the same visit is the link-preview image). The
sanitizer (`src/worker/site.ts`) keeps a short list of elements and
attributes, removes every element it doesn't know together with its
content (so text a parser reads raw, as in `xmp` or `noembed`, is never
written out as markup), escapes brackets in all text, and then rebuilds
the result from only the tags it writes itself, storing nothing if any
other tag is left: the page is this site's own origin, so the copy must not
depend on one parser agreeing with another. Ids in it carry a prefix
(`h-`), so no heading can stand in for a part of the post page, and the
page shows the stored article whenever its frame can't start. A plain
`<details>` keeps everything in it, folded or not. The post
page carries it in the document for crawlers, feed readers and no-script
browsers; with scripts on, the live sandboxed frame takes its place before
anything paints. The capture counts as one of the workspace's render checks
for the day. When no slot is free or it fails, publishing still succeeds and
the workspace's alarm retries (after a minute, ten minutes, an hour); until
then the page shows the frame only and the feed item has no body.

**Agents get the published source as Markdown.** A post or page answers a
request whose `Accept` names `text/markdown` with the published version's
files as one document, as `/a/<id>` does (`src/worker/markdown.ts`):
components as written, with the data they show. The same text is at
`index.md` under the page's address, and the `Link` header of each
artifact, post and page names its Markdown version (llmstxt.org's `rel="alternate"`), so an agent that got
the HTML can find it. The author's comments and
frontmatter are left out, and links to artifacts that aren't published
become plain words. Both answers carry `Vary: Accept`. It counts as a bot's
view (`ai` when the user agent isn't one the counter knows), since no
browser asks for Markdown.

**Views are counted; visitors aren't followed.** The owner wants to know
whether anyone came and read, not who (`src/worker/site-views.ts`). The
Worker counts a view when it serves the HTML of the home page, a post or a
page: a GET navigation that isn't a prefetch or prerender, so a script
blocker can't hide it. Bots are counted apart by family (link previews,
search, AI crawlers, feed readers, monitors, SEO, archives, headless
browsers, scripts) from the user agent, and a navigation without
Accept-Language counts as a bot; Cloudflare's bot score needs Enterprise Bot
Management, which site zones don't have. A person's view keeps only the
referring host (direct, internal or the host, never a path) and the
country Cloudflare names. A unique visitor is a hash of the IP, user agent
and workspace with a salt the workspace replaces on the first view of each
UTC day, so nobody can be followed across days. At the next UTC midnight
the workspace's alarm drops the salt even if nobody visits, and the day
after it the day's hashes (`site_visitors`), which are never backed up.
Only daily totals per page (`site_views`) are kept, for 400 days, and they
stay when an artifact is deleted (the tool names it as deleted). Views
alone don't make a workspace due for its nightly backup, so a restore can
lose the totals since the last other change. A post or
page sends one beacon (`POST /_read`) once it has been on screen for 15
seconds; it carries the token its page was served with (day, page, visitor
hash), so it counts only for a view that was recorded at least 10 seconds
earlier, and once per visitor, page and day. That ties reads to views; it
doesn't stop someone who fetches the page as a browser, from many user
agents, from inflating views, visitors and reads. Nothing else leaves the
reader's browser: no cookie, stored identifier, scroll or pointer. The
site can't tell its owner from anyone else (its domain has no session), so
the owner's own visits count. Workspace admins read the numbers with the
`site_views` tool.

**Cost follows readers.** Every site view reads the workspace's Durable
Object (the view is recorded in the same call); nothing is cached at the
edge yet, and nothing runs while nobody reads. Edge caching of published
pages is the first thing to add if a site gets real traffic, and then views
must be counted before the cache.

A site's hostnames are attached by the operator (the deploy makes each
hostname's DNS record and route from `SITE_DOMAINS`, and the operator API
or console says which workspace it serves; docs/DEPLOY.md). Workspace
admins set the site's title, description, author and whether the footer
credits the product. Not built: attaching a domain yourself, more than one
site per workspace, themes, and scheduled publishing.

## Plans and pricing

A workspace pays, and guests never need a plan. There are three plans
(`src/worker/plans.ts`): Free, Personal ($10 a workspace a month) and Team
($25). Creem, a merchant of record, sells the two paid plans as two
products, and its signed webhooks set the workspace's plan from the product
its subscription is on (`docs/BILLING.md`). The reasoning behind the prices
is kept privately.

What separates the paid plans is members. Personal is one person publishing,
read by anyone: one member, no artifact cap (the limit one person reaches
first on Free), 2 GB and daily caps between Free's and Team's, which bound
what a $10 workspace can cost. Team has no member limit, and caps only what
one Durable Object can hold (5 GB of content, leaving room for history and
the activity log under its 10 GB) and saves a day (5,000, which bounds
render checks). Free caps artifacts (20) and members (3), with less storage,
fewer saves and 50 emails a day (invitations, shares and notifications;
Personal has 200, Team 1,000). Whatever the plan, writes stop at 9.5 GB of database in use. The workspace enforces them on
writes and new members; deleting is always allowed, so a full workspace can
make room, and someone joining by email domain past the member limit stays
a guest. Moving to a smaller plan never removes anything or anyone: past
the smaller plan's limits the workspace only stops adding. Operator-made
workspaces are on Team unless the operator moves them. With self-serve
signup (`SELF_SERVE`), someone signed in makes one Free workspace, agreeing
to the current terms, with a daily cap across everyone.

The code is under FSL-1.1-ALv2 (`LICENSE.md`): anyone may self-host it for
their own organization, but not offer it as a competing hosted service, and
each release becomes Apache 2.0 after two years.

## Keeping pages current

A page that goes stale silently is worse than one that says it is stale.
Three things keep pages honest, none of which runs while nobody uses them:

- A page names the day it needs checking again (`AsOf next`, a Shortlist's
  `next`). The workspace keeps the earliest one per artifact in `rechecks`,
  derived from the files like `links`, and compares it with today when
  someone opens the list or an agent asks for `due` pages. There is no timer
  and no reminder; the owner's own scheduled agent does the rechecking. Only
  people who manage the page see it as due.
- Live data says how old it is to every reader, not only the owner, from
  `sources.last_ok` (the last fetch that worked). It counts as stopped after
  two missed turns. Readers never see the URL or the error, which can name
  private systems.
- Whoever makes a page knows what ends it, and archives it then.

Decided against: labelling pages "living" or "ephemeral" (the `next` date
already says which, and a label would go stale too), archiving by age (an old
page can still be the right one, and nobody asked for it to go), and fetching
live data with the reader's own connected accounts (two readers would see
different pages, and artifact code would gain access to the reader's data).

## Deliberately not built yet

Billing, turning on self-serve signup, SSO/SCIM, custom domains for the
workspace itself (a site has one: see Sites) and attaching a site domain
without the operator, custom roles and groups (sharing with `@domain` or the whole workspace covers
most of it), audit-log export (the activity log already records the events)
and R2 storage for large assets (only needed once files over the 2 MB SQLite
row limit are).
