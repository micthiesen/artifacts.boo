# Deploy

Deploys use [Alchemy](https://alchemy.run) with Cloudflare credentials from an
Alchemy profile (`alchemy login` or `~/.alchemy/profiles/<name>`). One deploy
creates everything: the Worker and its Durable Objects, the wildcard DNS record
and route for workspace subdomains, the sign-in email sender, the OAuth KV
namespace, the backup bucket and every generated secret (sessions, sign-in
links, OAuth consent, Web Push keys).

## Requirements

- **Plan:** Workers Paid on the account. Sending sign-in codes to any address needs it.
- **Domain:** a zone on Cloudflare DNS. The apex is the front door, `<slug>.<domain>` serves each workspace, and `mail.<domain>` sends sign-in codes.
- **Deploy token:** Workers Scripts, Routes, KV and R2 edit; DNS and Zone edit on the zone; Email Sending edit; SSL and Certificates read.

## Configuration

`.env` (gitignored) in the repo root:

| Key | Meaning |
|---|---|
| `DOMAIN` | The zone, e.g. `artifacts.boo` |
| `OPERATOR_EMAILS` | Comma-separated emails that see the operator console at `/admin` |
| `OPERATOR_TOKEN` | A random string; the operator API's bearer token for local scripts |
| `PUSHOVER_TOKEN` | Optional: one Pushover application token shared by every user's Pushover channel |
| `BILLING`, `CREEM_API_KEY`, `CREEM_WEBHOOK_SECRET`, `CREEM_PRODUCT_ID` | Optional: paid plans through Creem. Off unless `BILLING=on`; see docs/BILLING.md for turning it on. `CREEM_PRODUCT_ID` is the Team product |
| `CREEM_PERSONAL_PRODUCT_ID` | Optional: the Personal product in Creem. Unset, Personal isn't offered anywhere (pricing page, settings, checkout) and Team works as before |
| `SUPPORT_AUTO_RESOLVE_DAYS` | Optional: days a released fix waits for the person's answer before its support request resolves by itself. 7 unless set; see docs/SUPPORT.md |
| `SITE_DOMAINS` | Optional: comma-separated hostnames that serve workspaces' sites (see Sites below), each in a zone on the same account. The deploy makes each one a proxied DNS record and a Worker route |
| `SELF_SERVE` | Optional: `on` lets anyone signed in make one Free workspace from "Your workspaces". Off unless set. Free workspaces are capped at 300 saved changes a day (each runs a render check), which bounds what one can cost |

## Deploy and first workspace

```sh
bun run deploy
```

Then sign in at `https://<domain>/admin` with an operator email and create a
workspace with its first admin. That admin adds members from the workspace's
settings page, where each member also finds the MCP URL for their agent.

Other stages (`alchemy deploy --stage <name>`) serve the apex at
`<stage>.<domain>` and workspaces at `<slug>--<stage>.<domain>`, reusing prod's
wildcard DNS record, so deploy prod first.

## Sites

A workspace's site (docs/DESIGN.md, "Sites") is served on hostnames of its
own. Attaching one takes two steps, in this order:

1. **DNS and route.** Add the hostname to `SITE_DOMAINS` in `.env` and
   deploy. Its zone must be on the same Cloudflare account, and the deploy
   token needs DNS and Workers Routes edit on that zone too. The deploy
   creates a proxied `AAAA 100::` record for the hostname and a
   `<hostname>/*` route to the Worker. It refuses to take over a record
   that already exists: delete the hostname's old `A`, `AAAA` or `CNAME`
   record first, or, when the hostname is another Worker's or a Pages
   project's custom domain, remove it there, which deletes its record (the
   site is down between that and the deploy; a minute or two), or run the deploy with `--adopt` after checking nothing else
   uses the record. Until step 2 the hostname answers 404.
2. **Which workspace.** In the operator console, type the hostnames into
   the workspace's "Site hostnames" row, or
   `POST /api/admin/workspaces/<slug>/site {"hosts": ["example.com", "www.example.com"]}`.
The same call can name the site, so it never shows the workspace's name
first: add any of `"title"`, `"description"` and `"author"` (only what is
given changes).
   The first is the site's address; the others redirect to it. An empty
   list takes the site down and keeps what was published for when a
   hostname is attached again. Routing picks the change up within a minute.

Then a workspace admin sets the site's title and description in workspace
settings, and artifact owners publish from each artifact's Manage menu.
Removing a hostname for good: clear it in the console, take it out of
`SITE_DOMAINS` and deploy (which deletes its record and route).

Another stage takes `SITE_DOMAINS` from the environment as given, so give
a stage a hostname of its own and never one prod serves:
`SITE_DOMAINS=site-test.example.com bunx alchemy deploy --stage site`.

## Operating

What to watch and what to do when something breaks (failed payments, sign-in
email, abuse, restores) is in [OPERATIONS.md](OPERATIONS.md). With
`SUPPORT_ROUTING=on` in `.env`, production also forwards `support@<domain>`
to the first operator through Cloudflare Email Routing. The deploy token then
needs **Account → Email Routing Addresses: Edit** and **Zone → Email Routing
Rules: Edit**, and Email Routing must be switched on once for the zone in
the dashboard (Email → Email Routing). It refuses while the apex has a
"no mail" MX record (`0 .`); delete that and any `v=spf1 -all` TXT record
first. Set `SUPPORT_ROUTING=address` and deploy, confirm Cloudflare's email,
then set `SUPPORT_ROUTING=on` and deploy again. Cloudflare emails the
operator once to confirm the destination, and the site shows `support@`
only after a deploy that sees it confirmed; until then it shows the
operator's own address.

For a monthly spend alert, give the token **Account → Notifications: Edit**
and run `bun scripts/spend-alert.ts 20`, or add a Billing Budget Alert in
the dashboard (Notifications → Add).

- **Backups:** each workspace backs itself up to R2 between 10:00 and 12:00 UTC (spread by name) on days it changed, keeping up to 30 runs (7 on Free) and none older than 35 days except the newest, as a resumable job. A quiet workspace's alarm comes back when its oldest run expires (`backup_prune_at`), so deleted data leaves backups even when nothing changes; the directory does the same. The operator console starts a backup, or a restore (which backs up first and takes the workspace offline until it's loaded), and shows each job's progress.
- **Off-Cloudflare copy:** `bun scripts/export.ts <slug|directory>` writes `exports/<slug>-<time>.json`; `bun scripts/import.ts <slug|directory> <file>` replaces that data with it (the workspace is offline while it loads).
- **Plans:** Free, Personal (one member, no artifact limit, 2 GB, 1,500 saves a day) and Team (no artifact or member limits; 5 GB of content and 5,000 saves a day, sized to one Durable Object's 10 GB). Operator-made workspaces are on Team; self-serve workspaces start on Free; a subscription moves a workspace to the plan its product pays for (docs/BILLING.md). The operator API sets a plan by hand (`POST /api/admin/workspaces/<slug>/plan {plan}`) for a workspace with no subscription. Limits live in `src/worker/plans.ts`.
- **Fixing a workspace:** from `/admin`, add or replace its admins (say, a mistyped first admin) without a role inside it.
- **Schema changes:** add a numbered migration (`src/worker/migrate.ts`); each workspace applies it the first time it wakes after the deploy. Migrations only go forward: once objects have migrated, older code refuses to run against them, so fix forward rather than rolling back.
- **Demo workspace:** `bun scripts/seed-demo.ts` creates a `demo` workspace whose members are example people, publishes the examples in `demo/` as public artifacts with their starting votes and comments, and writes their links to `demo/links.json` for the splash page (commit it, then deploy). Run it again after changing an example; `--reseed` rewrites the shared state too.
- **Test addresses:** mail to reserved test domains (example.com, .test, .invalid) is never sent; the end-to-end checks use them, and the operator API gives them sign-in codes and sessions directly.

## Checks

- `bun run test` and `bun run typecheck` locally.
- `bun run e2e` and `bun spikes/e2e-collab.ts` against the deployment (`STAGE=<name>` for another stage).
- `bun spikes/e2e-site.ts` publishes to a site and reads it as a visitor. It needs a stage deployed with a test hostname in `SITE_DOMAINS`, named to the script as `SITE_HOST`: `STAGE=site SITE_HOST=site-test.example.com bun spikes/e2e-site.ts`. With `SITE_HOST` set, `e2e-layout.ts` also measures a site's home page and a post.
- `bun spikes/e2e-layout.ts` loads every page at phone width (390 px) in Browser Run and fails on anything that sticks out sideways. Run it after UI changes. Each makes a throwaway workspace and deletes it afterwards; the second waits about a minute for a notification alarm. New Worker code can take a minute to reach every edge location, so wait that long after a deploy.
