# Specs

A spec is what a proposal becomes once its decisions are in: the page people
build from, and check the finished work against. The builder reads it for
what to make, in what order and how they'll know each piece is done; the
owner reads it to see where the work stands. Write it by rewriting the
proposal in place (same artifact, same Decision ids), never as a second page.

Use a `"proposal"` while a choice is still open, and a `"change"` guide for
each pull request that builds part of it. A spec has no component of its own:
it is the kit's pieces in a fixed order, with the tasks in a data file so
progress is a data patch, not a rewrite.

## Make one

`index.mdx`, in this order:

1. `# <the thing being built>: spec`
2. `<Summary>`: what will exist when this is done and where the work stands
   now, in two or three sentences. Then `<AsOf>` for when it was approved or
   last brought up to date.
3. **What people see**: the behaviour, from the outside, before any design. A
   screen is sketched with the kit's own pieces (`Card`, `Tabs`, `Table`,
   `Badge`) in a module of its own (`mock.tsx`), not a hundred lines of JSX
   in the page, with a line under it saying it is a mockup; keep each to one
   screen on a phone.
4. **Design**: how it works, shortest first. A Mermaid diagram when something
   flows; rules as a short list. Under two screens on a phone: detail a
   builder needs once goes in the task it belongs to.
5. **Tasks**: `<Table data="tasks.json" cardTitle="title" />` with rows
   `{id, title, scope, doneWhen, dependsOn, status}`, grouped into phases by a
   `phase` column when there are more than about six. `doneWhen` is something
   a person or a test can check, never "implemented". `status` is `todo`,
   `doing`, `done` or `dropped`, patched with `artifact_patch_data` as work
   lands; link each task's pull request or change guide in its row.
6. **Coverage**: a table of each thing "What people see" promises against
   the task that delivers it and how it gets verified. A promise with no task
   is the most useful thing this section finds.
7. **Settled, and not verified**: two short lists. What was decided and won't
   be reopened (with the Decision it came from), and what the spec assumes
   but nobody has checked yet, each as a `<Claim status="inferred">`.
8. **Decisions**: every answered `Decision` from the proposal, kept with its
   id unchanged, under one heading at the end. Removing one hides its answer.
9. `<Log data="log.json" />`: approved, each task landing, each change to the
   spec after approval and why. Then `<Sources />`.

## Rules

- **One screen of Summary.** The Summary says the state, not the history:
  three sentences, rewritten as the work moves. The Log holds the history.
- **A change after approval is logged.** Edit the section, append a Log entry
  saying what changed and who asked, and pass a `note` on the save.
- **New open questions are Decisions**, placed above "What people see" until
  answered, then moved down with the rest.
- **A new session starts here.** What the next agent needs (where the work
  stands, what isn't committed, limits you hit, a prompt to paste) is a
  "Pick this up" section after the Summary, rewritten each time, not a second
  handoff page that repeats the answers and goes stale.
- **A page edit and its log entry go in one save**: `artifact_edit` with
  `patches` for `data/log.json` and `data/tasks.json`.

## Finish

When every task is `done` or `dropped`, rewrite the Summary to say what
shipped and what didn't, add a last Log entry, and archive the page when the
user is done with it.
