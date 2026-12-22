# Trackers

A tracker is a page an agent keeps up over days or weeks for one goal: a
search (a family doctor taking patients, a flat), a watch on something that
changes (a wait list, a policy, a price, a project's releases, a race, the
week's news on a subject), a daily brief, an errand with several parties.
Scheduled runs check, update the page and report. The reader opens it to see
where things stand in seconds, and what's waiting on them.

One page, kept up: every run updates the same artifact (find it with
`artifact_list`), so the reader has one link and the Log is the history. A
new page per run leaves a pile of near-copies nobody can tell from the
current one. Only a dated issue people keep (a weekly recap) is a page per
run, and then it links the issue before it.

It has no component of its own: it is the kit's pieces in a fixed order, kept
in data files so each run changes data, not prose.

## Make one

`index.mdx`, in this order:

1. `# <the goal, in plain words>`
2. `<Summary>`: where it stands now and what, if anything, waits on the
   reader. Then `<AsOf checked="…" next="…" scope="…" />` with the last run's
   date and the next one's: it ages by itself, so never write "last checked"
   in prose.
3. **Finish line**: one or two sentences saying when this is done (and what
   rules something out, like "more than 15 minutes' walk").
4. **What waits on you**: one `Decision` per choice the next step needs
   (contact this clinic? book that slot?). Approvals given in chat go here
   too, so they're on record: say what was approved, for what, and until when.
   Leave the section out when nothing waits.
5. **Leads**, or for a watch **Where it stands**: the options or items, as a
   `<Table data="leads.json">` with a status column, best first. Give it
   `cardTitle` (the name column) when the first column is a rank or number,
   and `limit` past about 10 rows. A watch keeps its current state here too
   (standings, versions, prices; `Stats` for a few headline numbers with what
   they were): each run overwrites the data, so the page never has an old
   section contradicting a new one.
6. **Log**: `<Log data="log.json" />`, one entry per run that found
   something or did something: what changed, who was contacted and how, what
   came back. Newest first; older entries fold by themselves. This is where
   "what changed since last time" lives: never a dated section added to the
   page for each run.
7. **How it runs**: a `<Record>` with the schedule, what it checks, who gets
   notified and when it stops. Keep any machine-only settings (automation ids,
   dedup keys) in their own data file, not on the page.
8. `<Sources />` for what the leads rest on.

One scheduled run can look after every page that needs rechecking, instead of
a schedule each: it calls `artifact_list` with `due: true`, rechecks what comes
back, and moves each page's `next` forward (or takes it off, when nothing needs
looking at again). Give a page its own schedule only when it must be
checked at a set time or more than once a day.

## Each run

- **One save per run.** Gather everything, then write once: append the log
  entry and update leads with `artifact_patch_data`, and change `AsOf` and
  the `Summary` only when they change. Several saves a minute bury the
  page's history (only the last 50 versions are kept).
- **No entry when nothing changed**: update `AsOf` and stop.
- **Nothing about the run itself on the page**: notify flags, "state file
  updated" and instructions for the next run belong in a data file the page
  doesn't show, or in the schedule's own prompt.
- **An answer given in chat**: when the user answers an open `Decision` in
  conversation instead of on the page, record it on that Decision with
  `decided={{ choice, by, on: "YYYY-MM-DD", note }}` and update the Summary.
  Don't write "Decided" into its description: it still shows as open beside
  your words.
- **Never act on approvals that aren't on the page**: an answered `Decision`
  (read it with `artifact_state`) or one the user gave you in this run.
- **Finish**: when the finish line is reached, the goal is dropped or the
  schedule stops for any other reason, say so in the Summary, add a last log
  entry, take `next` off the `AsOf` (or it reads "due for a recheck" for
  ever), stop the schedule, and archive the page when the user is done with
  it.
