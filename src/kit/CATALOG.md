# Artifact kit reference

An artifact has one entry: `index.mdx` / `index.md` (a readable report) or `app.tsx` (a full-height app, `export default function App()`). Other `*.tsx` files import by relative path; `data/*.json` files load with `useData("x.json")` or a component's `data="x.json"`. Allowed imports: `react`, `@a/ui`, `@a/hooks`, `lucide-react`, `recharts`, `three` (inside a `Scene` only), relative files. MDX gets every `@a/ui` component and styled markdown with no imports. There is no network: no fetch, no external images or fonts (use `data:` URLs).
- `useAsset(path)` → URL of a file uploaded with artifact_asset (e.g. `"assets/logo.png"`); MDX images (`![alt](assets/logo.png)`) resolve automatically. For audio played on tap, use the pattern under "Audio" in the guide instead.

Every markdown page also gets, with nothing to add: a collapsed **Contents** list under the title once it has four or more `##` sections; live, shared checkboxes for task lists (`- [ ] Buy filters`), ticked by people on the page; a **Linked from** footer listing artifacts here that link to it; and section links that work from anywhere (`/a/<id>#<heading-slug>` or `#<element-id>`). A heading's slug is its text lowercased, with runs of other characters turned into single hyphens (`## Bread & butter` → `#bread-butter`); a repeated heading gets `-2`, `-3`. Link between artifacts with their URL (`/a/<id>`); there are no folders, so a hub page that links to the rest is how to group them.

Give each page one purpose. A page that runs past a dozen or so screens on a phone is better split into several artifacts linked from a short hub page (or from each other), so readers find their part and comments stay on topic.

Style with Tailwind classes and theme tokens (the theme is dark only): `bg-background bg-card bg-muted bg-accent bg-primary text-foreground text-muted-foreground text-primary text-primary-foreground border-border text-positive text-caution text-negative bg-chart-1`…`6`, `text-others` (other people's light, for something someone else did), `font-display` (Fraunces, for headings only), `rounded-lg`, `font-mono`. There are no gradient fills. Avoid raw colors like `bg-white` or `text-gray-500`. Readers are often on phones (about 390 px): no fixed widths over about 360 px unless behind `md:`.

## Components (`@a/ui`)

Layout and content
- `Page({title?, subtitle?, wide?})`: centered readable column. MDX is already wrapped in one.
- `Section({title, description?})`, `Grid({cols: 1-6, gap?})`, `Stack({direction?: "row"|"col", gap?, align?})` (a row wraps its items when full; in a row with an `Avatar`, a text `span` or `p` takes the rest of the row and wraps beside it, which makes a byline)
- `Summary`: the lead answer, set large in a tinted panel. Put it first.
- `Callout({tone?: "info"|"success"|"warning"|"danger", title?})`
- `Stat({label, value, delta?: "+12%"|number, hint?, invert?, trend?: number[]})` inside `Stats` (`trend`, oldest first, draws a small line under the value, coloured like the delta; one panel divided into cells; put the `Stat`s directly inside it, not wrapped; a cell's own background and border are replaced by the panel's)
- `Steps` > `Step({title})`; `Timeline` > `TimelineItem({date?, title?, tone?})`
- `Link({href})`: external, opens a new tab. Markdown links do the same.
- `Record({data?: "x.json", items?: {label, value, url?}[] | {[label]: value}, title?})`: facts as a label/value list (a consultation summary, a spec sheet, booking details): two columns on wide screens, label above value on phones; URL values become links.
- `Log({data?: "log.json", title?, show?: 5})`: dated entries `[{date, title, body?, tone?: "neutral"|"positive"|"caution"|"negative", tags?}]`, newest first as ruled rows, older ones behind "Show N earlier". You append to the data file. Use it for checkpoints and change logs instead of "## 24 October checkpoint" headings; use `Ledger` when people on the page add the rows.
- `Figure({src, alt, caption?, credit?, creditUrl?})`: an image (`"assets/x.png"` or a data URL) with caption and credit; never wider than the column; tapping it enlarges it.

Data
- `Table({data: "x.json"|rows, columns?: "a b c"|string[]|{key,label?,format?,align?}[], sort?: "col"|"-col", search?, limit?, empty?, cards?: "auto"|"always"|"never", cardTitle?: "col"})`: sortable headers. Formats numbers, booleans, URLs and ISO dates automatically; `format` can be `number integer percent currency currency:EUR date url bool text` or a function. Store values plain: numbers as numbers (with `currency:CAD` to show money), booleans as `true`/`false`, dates as ISO strings, links as a URL or `{label, url}` (or a list of them, for several in one cell); a link to another artifact here shows its title. Only US dollars show as a bare `$` (CAD reads CA$). On phones, a table with more than three columns, or one too wide for the screen, shows each row as a card titled by `cardTitle`, else its first column (the first text column when the first only numbers the rows: 1, 2, E1); a card with more than seven fields shows six and folds the rest under "More" (`cards="never"` keeps the scrolling table). Past about 10 rows, pass `limit`.
- `Chart({type?: "line"|"bar"|"area"|"pie", data, x, y: "a"|"a b"|string[], height?: 280, stacked?, legend?, title?})`
- `Sparkline({data: number[]|"x.json", y?, tone?})`
- `Delta({data?: "x.json", rows?, title?, chart?})` with rows `{label, before, after, unit?: "ms"|"s"|"min"|"%"|"KB"|"MB"|"GB"|"$"|…, better: "up"|"down", note?, tolerance?}`: before/after measurements as Label | Before | After | Change. The change is worked out ("−1.2 s · −38% · better"), percentages change in points, units scale (1500 ms reads 1.5 s), and on phones each row keeps After in view. `chart` adds a before-to-after line per row. `tolerance` (a number in the row's unit, or `"5%"` of Before; on the component or a row) makes a smaller change read "about the same" instead of better or worse: set it to your measurement's noise. Use it instead of a pipe table or prose for numbers that changed.
- `BulletBar({label, value, target?, max?, bands?: number[], unit?, better?: "up"|"down"})`: one value against a target (a bullet graph); `bands` are the upper edges of grey ranges.
- A small static table (a few rows you write by hand) is fine as a Markdown pipe table in MDX or Markdown. Use `Table` with a data file when it's large, people need to sort or search it, or it changes.

Diagrams (Mermaid; the only way to draw anything that isn't a `Chart`)
- In MDX/Markdown, write a ```` ```mermaid ```` fenced block; it becomes a themed, responsive, zoomable SVG card (a diagram too wide for the screen gets + and − buttons, pinch and Ctrl-wheel zoom; the page still scrolls past it). In TSX use `Diagram({code: string, title?})` (or the source as children). Fences are syntax-checked on write.
- Pick the type by what you're showing (first line of the source):
  - Process or decision flow: `flowchart TD` (`LR` for short chains)
  - Who calls whom, in order: `sequenceDiagram`; lifecycle: `stateDiagram-v2`
  - Data model: `erDiagram`; types and code structure: `classDiagram`
  - Systems and services: `architecture-beta`, with product logos (below)
  - Plans and status: `gantt` (dated schedule), `timeline` (milestones), `kanban` (work by column)
  - Ideas and hierarchy: `mindmap`
  - Quantities Chart can't show: `quadrantChart` (2x2 prioritization), `sankey` (flows between stages)
  - Others work too when they fit better: `journey`, `gitGraph`, `C4Context`, `block`, `packet`, `requirementDiagram`, `radar-beta`, `treemap-beta`, `venn-beta`, `swimlane-beta`, `treeView-beta`, `ishikawa-beta` and more.
- `Chart` vs Mermaid: line, bar, area and pie charts of numbers always use `Chart` with a data file (Mermaid `pie` and `xychart` are rejected). Everything above uses Mermaid.
- Keep labels short (2-4 words) and diagrams under ~25 nodes; split bigger ones by section. Let the theme supply colors: no `style`, `classDef` colors, `%%{init}%%` or `theme:` config. Never hand-draw with SVG, positioned divs or ASCII art.
- Real products get their logo, which readers spot faster than a name: `service db(logos:postgresql)[Neon]` in `architecture-beta`, `A@{ icon: "logos:hono", label: "Hono" }` in a flowchart. Names are the Iconify `logos` set's (`logos:nextjs`, `logos:aws-lambda`, `logos:github-actions`, `logos:cloudflare-workers`); a save refuses an unknown one and suggests the nearest. Generic parts keep the built-in icons (`database`, `server`, `disk`, `internet`, `cloud`). Logos are drawn to read on the dark theme; don't restyle them.
- To show what a change does to a flow, mark flowchart nodes `:::added`, `:::changed` or `:::removed` (the kit's own classes, no `classDef`): they get a sign and an outline, and readers can switch between Before, Both and After. `Diagram({focus: "A B"})` lights those node ids (a subgraph's id lights all of it) and fades the rest.
- To walk a reader through a flow in order: `Diagram({code, title?, steps: [{focus: "A B", title?, text}]})` draws it once with a step bar ("Step 2 of 5", Previous / All / Next, the step's title and text); each step lights its nodes and the edges between them. Every focus id must exist in the diagram. Use it for 3 to 6 parts worth explaining in order, instead of several near-identical diagrams. When the parts hold values that change as it goes (a counter, a cookie, a row count), give a step `state: {"Auth.attempts": "1"}`: the bar lists every value so far under the step's text, with what this step changed struck through before its new value, so readers don't have to remember them. Keys are a node id, a dot, then a name; values stay short (40 characters, 12 values per diagram).
- Pick the type by the shape of the thing: `sequenceDiagram` for request flows (who calls whom, in order), `gantt` for timed plans and critical paths, `kanban` for open / waiting / done, `stateDiagram-v2` for lifecycles, `sankey` for funnels and splits. Readers are on phones: collapse a big flowchart's detail into groups (`subgraph auth[Auth] … end`, then `auth@{ view: collapsed }`), and never fan 10 or more nodes out of one node.
- A few changed lines of code: a ```` ```diff ```` fence, or `Diff({code, file?, notes?})` in TSX. Lines start with `+`, `-` or a space, as `git diff` prints them. `notes: [{at, text}]` explains a line the reader would stop at: `at` is `"L3"` or `"L3-L5"` (counting the lines shown from 1, `@@` lines included) or a name such as `"validateInput"`, underlined wherever it appears. Each note gets a number in the gutter and is listed under the lines; up to 6, a sentence each, with `backticks` for code. A note on a missing line or name fails the check.
- Any other fenced code block gets a Copy button. Put text meant to be pasted somewhere (a command, a prompt, a config value, a message to send) in a fence, one fence per thing to paste, instead of building a copy button.

<!-- topic: scene -->
Scenes (three.js r188; the only way to draw in 3D, and only for things with a shape in space)
- `Scene({title, description, build, deps?, steps?, view?: "angle"|"front"|"side"|"top", height?: 320})`: a card with a picture the reader can turn (a mouse drags it; on a phone a tap first, so a finger still scrolls the page), buttons for the four sides, zoom, and the description shown underneath. `title` and `description` are required (a save refuses a Scene without them): the description says what is there and what to notice, for someone who can't see or turn it, and Listen reads it.
- `build({scene, solid, label, colors, step})` adds plain three.js objects to `scene`. It runs once, and again when a value in `deps` changes or the reader moves to another step (the render check runs it for every step), so it builds from its inputs alone and keeps nothing between runs. y is up; any unit works, because the camera frames whatever you build.
  - `solid(geometry, color?)` returns a matte mesh with its edges drawn, which is the kit's look: set its `position` and `scene.add` it. Your own meshes, lines, points and materials work too.
  - `label(text, at, { side? })` puts a short name (a word or two) by a place (`[x, y, z]` or a `Vector3`) or on top of an object, with a line to it. The kit places each label clear of the others and of every point a label names: above its point when there is room, else fanned out to a side or higher up with a longer line. Labels of neighbouring parts sit side by side. `side: "left" | "right" | "up"` asks for a side when the kit's choice isn't the one you want; the kit prefers it, and goes elsewhere only when that side has no room or would cover another label's point. Labels stay inside the card, and one with no room isn't shown. At most 12.
  - `colors` are the theme's colours as `THREE.Color`: `surface` (the default grey), `edge`, `text` (the lightest), `muted`, `line` (the darkest that still shows: floors, grids), `positive`, `caution`, `negative`, and `series[0]` to `series[5]` for telling parts apart. Never near-black: the card is dark. Colour doesn't carry meaning alone: label the part, and say what it means in the description (labels aren't read aloud).
- Write a scene in its own `.tsx` module with `import * as THREE from "three"` and `import { Scene } from "@a/ui"`; in MDX, `import Rack from "./rack"` and then `<Rack />`. Only `three` itself can be imported, no addons.
- The kit owns the renderer, camera, lights (add your own and the kit's step aside), controls and labels. A save refuses scene code that creates a renderer or a camera, calls `requestAnimationFrame`, adds controls or uses a loader (there is no network), and any `THREE.` name this three.js doesn't have, with the nearest real one.
- Nothing in a scene moves by itself: there is no frame loop, and things only move when the reader turns it, picks a side or moves to a step. To show a value changing, keep it in state and pass `deps={[width]}`: `build` runs again when a value in `deps` changes, and the camera stays where the reader left it.
- To walk a reader through an order (how parts go together, a route leg by leg, before and after), pass `steps: [{title?, text, view?}]`, 2 to 8 of them: a bar under the scene shows "Step 2 of 4", Previous / Next and the step's title and text, which Listen reads. `build` is given `step` (from 0) and builds the scene as it is at that step. Give a part a `name` of its own and build it in every step (`board.name = "board"; board.position.y = step >= 1 ? 10 : 40`): when the reader moves on it glides from where it was to where it now is, so a part that hasn't arrived yet waits off to one side rather than being left out. A step's `view` is the side that step and the ones after it are seen from; moving to a step seen from another side turns the camera there. Each step's `text` says what changed.
- Use one when turning the thing shows what a flat picture can't: whether a desk fits a room, where parts sit in a rack or an enclosure, how a route climbs. Numbers go in a `Chart` (3D bars and pies read worse), flows and structure in Mermaid. One or two scenes a page; each loads three.js (about 190 KB) and holds a 3D canvas.
- Keep it light: the render check fails a scene over 500,000 triangles or 1,000 draw calls (draw many copies with one `InstancedMesh`), one whose first view shows nothing, one with a position that isn't a number, and one too dark to see. A scene folded away in a closed section is checked too; one in a tab that isn't open isn't on the page until it is opened, so the check can't see it: keep scenes out of tabs. Its screenshot shows four views of every scene, the reader's first (a stepped scene: every step, each judged on its own): check them all. Those views are too small to show labels crowding, so the check also lays out each scene's labels (each step's, in a stepped scene) as a reader first sees them, on a phone (390 px) and at 1024 px, and warns (the save still passes) when two labels overlap, two point to places under 12 px apart, a label covers half or more of the part it names, or a label has no room. The warning names the step and the labels. To see a step full size, call `artifact_check` with `step` (from 1), and `scene` (its number on the page from 1, or its title; the first scene if left out).
<!-- /topic -->

Primitives
- `Button({variant?: default|secondary|outline|ghost|destructive|link, size?: sm|default|lg|icon|icon-sm})`
- `Badge({tone?: neutral|primary|positive|caution|negative|outline})`
- `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`
- `Input`, `Textarea`, `Label`, `Select({options: (string|{value,label})[], value?, defaultValue?, onValueChange?, placeholder?})`. `Input`, `Textarea` and `Select` fill their container's width, in a flex row too (put one in a `w-44` wrapper to size it); a `Label` sits on its own line above its control, so `space-y-1.5` or `flex flex-col gap-1.5` spaces them. Give the control an `id` and the label `htmlFor`.
- `Checkbox` and `Switch({checked?, defaultChecked?, onCheckedChange?, label?})` (without `label`, pass `aria-label`); `Slider({value?, defaultValue?, min?, max?, step?, onValueChange?, "aria-label"?})`
- `Tabs({defaultValue})` > `TabsList` > `TabsTrigger({value})`, then `TabsContent({value})`
- `Accordion` > `AccordionItem({value})` > `AccordionTrigger` + `AccordionContent`. For one fold of optional detail in a document, a plain `<details><summary>…</summary>…</details>` is styled, works with the keyboard, and Listen reads it once open.
- `Dialog` > `DialogTrigger` (`render={<Button/>}` to restyle) + `DialogContent` > `DialogHeader` > `DialogTitle`, `DialogDescription`, then `DialogFooter`, `DialogClose`
- `Popover` > `PopoverTrigger` + `PopoverContent({side?, align?})`; `Tooltip({content, side?})` wraps one element; it's a hover extra that phones never show, so nothing people need goes only in a tooltip
- `Progress({value, max?, label?})`, `Separator`, `Avatar({email?|name?, src?, size?})` (a person is a small ghost in their own colour with their initials; with `src`, a round photo), `AvatarGroup({emails})` (a row of them), `Kbd`, `Skeleton`, `ScrollArea`

Recipes (one data file, drawn in a fixed order and checked on save; read the topic in `artifact_guide` first)
- `ChangeGuide({data?: "guide.json"})`: a code change explained for someone with no context: verdict and next action (with an on-page decision), before/after with measurements and screenshots, one map walked stop by stop, what was checked (red-first tests included) and what to check once it ships (topic "change").
- `Shortlist({data?: "shortlist.json"})`: a decision between 2 to 10 real options: the pick and why with an AsOf stamp, what matters, ranked rows (verdict, price, one-line summary) that open to pros and cons, the deciding question, facts and evidence, ruled-out options folded at the end, and optionally a `Decision` with the pick recommended (topic "shortlist").
- `Findings({data?: "findings.json"})`: an audit or review (performance, cost, latency, CI, security, a postmortem's "what to fix"): the question and answer, a status roll-up, a generated impact-against-effort chart, findings ranked by impact then effort (each with change, benefit, how to validate and before/after metrics), what isn't worth doing, how it was measured, and a long inventory showing its top rows (topic "findings"). A finding can carry `decide` (an on-page Decision, answered at `decide/finding-<id>`), metric rows are `expected: true` until measured, and `minor` lists up to 30 smaller wins outside the ranking. When a fix ships, set its `status` in the data; don't add a Callout.

Sources and freshness
- `Sources({data?: "sources.json", title?: "Sources", open?: true})`: the numbered list a page rests on, from `[{id, title, url?, checked?: "2026-10-25", kind?: "primary"|"official"|"provider"|"report"|"forum"|"owner", note?}]`. Each row shows its link, kind and "Checked 3 days ago". `open={false}` starts a long list closed. Use it instead of hand-built source lists; the save check refuses a malformed file.
- `Cite({id, data?: "sources.json"})`: a superscript `[n]` after the sentence it supports, linking to that source's row; an id the file doesn't have is refused on save.
- `AsOf({checked: "2026-10-25", next?: "2026-11-25", scope?: "prices"})`: an inline stamp, "Checked 3 days ago · prices"; past `next` it says "Due for a recheck". Use it instead of "Checked on <date>" in prose. Put `next` on a page someone should recheck: the workspace lists it as due from that day. `AsOf({data: "prices.json", scope?})` instead stamps a file `artifact_source` keeps updated: when it last arrived, with a warning once it stops.
- `Claim({status: "verified"|"reported"|"inferred"|"unknown", note?})`, optionally wrapping text: how sure a statement is, with an icon and a word.

Hubs and records
- `Collection({title?, empty?, sort?: "updated"|"title", unlisted?})`: a hub page's contents, kept current by itself: every open artifact that links to this page (and that the reader can open), newest change first, with its description and when it changed. Pages join by linking to the hub and drop out when archived. On a hub sorted by hand into sections, `unlisted` shows only the linking pages the hub doesn't link to yet (and nothing once all are placed), so new pages never go missing. The page's "Linked from" footer gives way to it.
- `SourceRecords({data, title?: "Source records"})`: records kept with a page for reference (what it was imported from, raw evidence), closed until opened so they cost the reader nothing. Each shows its `title`/`name` (linked by `url`) and its other fields; nested objects show as JSON. Use it instead of rendering raw JSON on the page.

Live and shared components (`Poll`, `Checklist`, `Comments`, `Notes`, `Approval`, `Form`, `Ledger`, `Decision`, `Commentable`) record what people do on the page and show it to everyone. Their props and rules are in `artifact_guide` topic `"live"`: read it before using one.

<!-- topic: live -->
Live and shared (they work without extra code; view-only and anonymous viewers see results read-only)
- `Poll({id, options, multiple?, question?})`: shows counts and who voted.
- `Checklist({id, items: string[], allowAdd?})`: shows who checked each item. What you finished yourself you tick with `artifact_state`, key `check/<id>/<slug>` (the item in lower case, words joined by `-`, cut at 60 characters) = `{"done": true}`, not by typing "Done:" into the item: a reworded item is a new one, unticked.
- `Comments({id?: "main", title?})`: newest last, with author and time. People with edit access can react to a comment with one of six emoji (👍 ❤️ 🎉 😄 👀 ✅); everyone sees the reactions and who gave them, and nobody is notified. They are kept at `react/<id>/<comment key>/<email>`, so don't use keys of that shape yourself.
- `Commentable({id, label?, as?: "div"|"li"|"section"|"article"|"span"})`: optional: list items (`li`, `role="listitem"`) and table rows already take comments one by one, wherever they are, so most components need nothing. Wrap an item in this only when its threads must survive its rewording, or when it isn't a list item or table row (a card, a risk). Readers hover it and press +, or select words in it. Threads are kept by `id`, which you choose (`task/p1-ci`; up to 120 characters, one per item on the page), so a thread stays with its item when the list is reordered, filtered back in or reworded; if the item leaves the page, its threads move to "No longer on the page" in the drawer and come back when the id does. `label` is the item's short name in the drawer and for agents (default: its text). Take ids from your data (`task.id`), never from the array index or the title. For an element you render yourself, or to show the count, use `useCommentTarget` (Hooks).
- `Notes({id, placeholder?, rows?})`: a shared textarea that saves as you type and shows who last edited it.
- `Approval({id, title?, description?, approvers?: string[]})`: sign-off. Each person approves or requests changes, with an optional note; with `approvers` (emails) it reads "Approved" once all of them approve and lists who it's waiting on. Decisions are at `approve/<id>/<email>` as `{decision: "approve"|"changes", note?, by, at, version}`, where `version` is the one the person was looking at. A decision made on an earlier version than the page shows as needing a new look and doesn't count until they decide again.
- `Form({id, fields, title?, description?, submitLabel?, showResponses?: true})`: collects one response per person, which they can edit. `fields` is `{name, label?, type?: "text"|"textarea"|"number"|"email"|"date"|"select"|"checkbox", options?, required?, placeholder?, hint?}[]`. Field values are text, numbers or true/false. Responses are at `form/<id>/<email>` as `{values, by, at, version}`, and everyone who can open the artifact can read them (`showResponses={false}` only hides the table).
- `Ledger({id, fields, data?, sort?, total?, title?, description?, addLabel?})`: a log people add rows to on the page (payments, check-ins, tastings, stock), for anything that would otherwise end in a Notes box. `fields` are Form fields plus an optional Table `format` (`"currency:CAD"`). Anyone with edit access adds rows; only whoever added a row (or the owner) edits or deletes it. Entries are at `ledger/<id>/<row>` as `{values, by, at, editedBy?, editedAt?}`; read them with artifact_state (agents can't add or change entries, only delete one after folding it into the data file). `data="past.json"` shows rows you keep in a data file alongside, read-only, and `total="amount"` sums a field across both. To fold entries into the data file, write them there and delete the keys.
- `Decision({id, question, options: string[] | {value, label, detail?}[], recommended?, deciders?: string[], description?, decided?: {choice, by, on, note?}})`: a question answered on the page that remembers one shared answer, with who chose it and when; changing it asks first. `recommended` marks one option "Recommended"; with `deciders` (literal emails) only they can decide. The answer is at `decide/<id>` as `{choice, note?, by, at, version}`; agents read it but can't set it. When the decider answered you in conversation instead, write it down with `decided={{ choice: "<an option's value>", by: "sam@example.com", on: "2026-12-18", note: "…" }}`: the page shows it as decided, "recorded by the page's author, not answered here", and an answer made on the page replaces it. Record only what the person told you, in their words for the `note`; it is in the page's source, not at `decide/<id>`. Only a `Decision` you write takes it, not the one inside a `Shortlist`, `Findings` or `ChangeGuide`.
- Ids: every stateful component's `id` (`Poll`, `Checklist`, `Comments`, `Notes`, `Approval`, `Form`, `Ledger`, `Decision`) names its keys in shared state, so give each one on a page its own id, 1-64 letters, digits, `-`, `_` or `.`, and keep it once people have answered (a new id starts empty). `Approval`, `Form`, `Ledger` and `Decision` reject any other id; a `/` breaks the others. Only people make decisions and responses, in the page; agents read them with artifact_state.
- Use `Decision` when someone must choose and the answer should stand (the owner, or named `deciders`), `Poll` to gauge opinion across many people where no single answer is final, `Approval` for a go/no-go on the page as it stands (approvals lapse when it changes), and `Form` when you need specific facts back from each person. Share with `edit` access the people who should take part; `view` is read-only.
<!-- /topic -->

## Hooks (`@a/hooks`)

- `useData<T>(path)` returns the parsed `data/*.json` contents and throws if the file is missing.
- `useLocal(key, default)` returns `[value, set]`. Private to this viewer and persists across visits. `localStorage` works too.
- `useViewer()` returns `{email: string|null, role: "owner"|"edit"|"view", canWrite}`.
- `useTheme()` returns `"dark"` (the kit is dark only).

<!-- topic: live -->
Shared-state hooks:

- `useShared(key, default)` returns `[value, set]`. Shared live with everyone. `set(v | prev => v)` updates instantly. `null` deletes. The last write per key wins.
- `useSharedMap<T>(prefix)` returns `{entries: [key, T][], get, set, delete}` over keys `prefix/<key>`. Use it for lists.
- `usePresence()` returns the emails viewing now.
- `useCommentTarget(id, label?)` returns `{props, count, canComment, comment}` for one item of a list you render: spread `props` on the item's element to make it a comment target (as `Commentable` does), `count` is its open threads, and `comment()` opens its thread or starts one, for a button of your own (phones have no hover, so give each item one). Agents start a thread on it with `artifact_comment` `target: "<id>"` and see `target "<id>"` in `artifact_threads`.

Shared-state rules: store one key per list item (`todo/<id>`), never a whole array under one key, or concurrent edits get lost. Values are JSON, at most 64 KB each. Writes from `view` or anonymous viewers are ignored, so check `canWrite` to disable controls. Forms cannot navigate: handle Enter and clicks yourself, or call `e.preventDefault()` in `onSubmit`.
<!-- /topic -->

## Example: `index.mdx` with `data/tools.json`

````mdx
# Picking a CI provider

<Summary>Use **Buildkite**: fastest on our monorepo and cheapest at our scale.</Summary>

<Stats>
  <Stat label="Median build" value="6m 10s" delta="-38%" invert />
  <Stat label="Cost / month" value="$420" />
</Stats>

## Options

<Table data="tools.json" columns="name minutes price selfHosted" sort="minutes" />

<Callout tone="warning">Self-hosted agents need one more runner box.</Callout>

## How it ships

```mermaid
flowchart LR
  PR[Pull request] --> CI{Buildkite}
  CI -- green --> Stage[Staging] --> Prod[Production]
  CI -- red --> PR
```

## Decide

<Poll id="ci" options={["Buildkite", "GitHub Actions", "CircleCI"]} />
<Checklist id="next" items={["Trial on the monorepo", "Get a quote"]} allowAdd />
<Comments />
````

<!-- topic: live -->
## Example: `app.tsx`

```tsx
import { useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Input } from "@a/ui";
import { useShared, useSharedMap, useViewer } from "@a/hooks";

type Item = { text: string; done: boolean };

export default function App() {
  const { canWrite } = useViewer();
  const [title, setTitle] = useShared("title", "Launch list");
  const items = useSharedMap<Item>("item");
  const [draft, setDraft] = useState("");
  const add = () => { if (draft) items.set(crypto.randomUUID(), { text: draft, done: false }); setDraft(""); };
  return (
    <div className="mx-auto max-w-xl p-6">
      <Card>
        <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-3">
          {items.entries.map(([id, it]) => (
            <Checkbox key={id} label={it.text} checked={it.done} disabled={!canWrite}
              onCheckedChange={(done) => items.set(id, { ...it, done })} />
          ))}
          <div className="flex gap-2">
            <Input value={draft} onChange={(e) => setDraft(e.target.value)} disabled={!canWrite}
              onKeyDown={(e) => e.key === "Enter" && add()} />
            <Button onClick={add} disabled={!canWrite || !draft}>Add item</Button>
          </div>
          {!canWrite && <p className="text-[13px] text-muted-foreground">Read-only: ask the owner for edit access.</p>}
          <Button variant="ghost" onClick={() => setTitle("Launch list (final)")}>Rename</Button>
        </CardContent>
      </Card>
    </div>
  );
}
```
<!-- /topic -->

<!-- topic: scene -->
## Example: a scene, `rack.tsx` (used from `index.mdx` as `import Rack from "./rack"` and `<Rack />`)

```tsx
import * as THREE from "three";
import { Scene } from "@a/ui";

const UNITS = [
  { name: "UPS", at: 0, size: 2 },
  { name: "NAS", at: 2, size: 4 },
  { name: "Switch", at: 10, size: 1 },
];

export default function Rack() {
  return (
    <Scene
      title="Home rack, 12U"
      description="The UPS sits at the bottom with the NAS above it; the switch is near the top and units 7 to 10 are free."
      build={({ scene, solid, label, colors }) => {
        const U = 0.0445; // metres
        UNITS.forEach((unit, i) => {
          const box = solid(new THREE.BoxGeometry(0.44, unit.size * U - 0.004, 0.5), colors.series[i]);
          box.position.y = (unit.at + unit.size / 2) * U;
          scene.add(box);
          label(unit.name, box);
        });
      }}
    />
  );
}
```
<!-- /topic -->
