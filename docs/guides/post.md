# Posts and pages for a site

A workspace can have a site: a domain of its own where published artifacts are
served to anyone, in the same look. A post is an ordinary artifact that its
owner publishes there. You write and revise it with the usual tools; the owner
reads it on the artifact's page, comments, and publishes it with a button on
that page.

**No tool publishes, and you never do.** Only the artifact's owner or a
workspace admin can publish, publish again or unpublish, signed in on the
artifact's own page (Manage, then Site). If asked to publish, say where the
button is. Don't turn on the public link or share the draft to "publish" it:
those are separate, and a draft stays private. What you can do is suggest
the first publish's kind, address and date (`artifact_update` with `site`,
below): the owner's form opens filled in, and they still decide.

Where the workspace has a site, `artifact_read` without a path says where the
artifact stands on it. Once it is up, `site_views` (workspace admins) says how
many people opened it, how many read it, where they came from, and how many
views were bots. Where it has none there is no Site tab, and nothing to
publish to until whoever runs the service attaches a domain.

## Write one

- **One artifact, one `index.mdx`, mostly prose.** Check `artifact_list` first:
  rows on the site are marked, and a draft may already exist. Revise it; never
  make a second artifact to change a post.
- **The title is the post's title and the description is its summary**: the
  home page, feeds, search results and link previews all use them. Write the
  description as one factual sentence. The site opens the page with the title
  (and a post's date) itself, so don't repeat the title as a `#` heading.
- **Headings** start at `##`, in sentence case, and only where they help a
  reader find their place. A short post needs none.
- **Pictures** are uploaded files shown with `<Figure src="assets/…" alt="…" caption="…" />`
  (or `![alt](assets/…)`). The owner can add photos from their phone on the
  artifact's page (Manage, then Images); `artifact_activity` says which paths
  arrived and from whom, and `artifact_asset` with `list: true` lists them. Look
  at each one (`artifact_asset` with `view: true`) before you place it, and write
  alt text that says what is in the picture. Never describe a picture you
  haven't looked at.
- **Code, tables, charts and diagrams** work as on any artifact. A chart or
  diagram needs its `alt` or caption to say what it shows: readers without
  JavaScript, and feeds, get that text in its place.
- **Optional detail** (how something was measured, raw numbers, a long log)
  goes in a plain `<details>`: a line `<summary>What is folded here</summary>`,
  a blank line, the detail as ordinary Markdown, a blank line, `</details>`. It
  starts folded and opens with a tap or the keyboard, Listen reads it once it
  is open, and the plain copy and feeds keep everything in it, pictures and
  tables included. Don't use `Accordion` or `Tabs` in a post: what they hold
  while closed is missing from the plain copy.
- **Nothing that collects from readers.** The site is read-only and its
  readers are anonymous: no `Decision`, `Form`, `Approval`, `Poll`, `Checklist`
  for people to tick, or `Comments`. They would show and do nothing.
- **Nothing private.** Everything in the artifact's files and data is public
  once published: no secrets, internal addresses, other people's details, or
  notes to the owner. Keep those in your reply or in comments.
- **Links** to another artifact (`/a/<id>`) lead to its page on the site when
  it is published there, and are plain text when it isn't.

The site also keeps a plain copy of the page (headings, text, lists, tables,
links, images, code) for feeds, search engines and readers without JavaScript,
made from what the page renders. Text that only appears after a click (inside
tabs or an accordion that aren't open, say) may be missing from it, so keep
what matters in the open page and fold optional detail with `<details>`.

## Review and publish

1. Save, fix what the render check reports, and look at the phone screenshot
   `artifact_create` attaches (`artifact_check` `phone: true` after later edits):
   most readers are on a phone.
2. Give the owner the `artifact_link` URL and say in a few lines what the
   piece says and anything you couldn't verify. They read it there and comment
   on the exact words.
3. Pick up comments with `artifact_activity` or `artifact_threads`. Fix them in
   one save with a `note` and the threads it `resolves`; reply on a thread when
   you aren't changing something, with the reason.
4. Before the first publish, suggest what it should use, so the owner only
   has to confirm on their phone: `artifact_update` with
   `site: {kind: "post", slug: "what-the-post-is-about", date: "YYYY-MM-DD"}`.
   The address can never change once published, so make the slug short,
   lowercase and about the piece (a post moving from another site keeps the
   slug and date it had there). This publishes nothing; tell the owner what
   you suggested. A warning that another post holds the address means
   suggest a different one. After the first publish a suggestion is refused.
5. When they are happy, remind them that publishing is theirs: on the page,
   Manage, then Site. Your link signs them in to that one page for reading
   and commenting; Manage is there once they have signed in with their email
   (the account menu's "Sign in for full access"). The first time, the form
   shows post or page, the address (which can't change afterwards) and the
   date, filled in with what you suggested; they can change any of it.

## After it is published

The site shows the version that was published, pinned. Every later save, and
every file uploaded later, is a draft the site doesn't show until the owner
publishes again: edit the same artifact, tell them what changed, and they
publish the new version from the page (a bar there offers it). `artifact_list`
and `artifact_read` say which version is on the site and whether newer changes
are waiting. Archiving only hides the artifact from the list: a published post
stays on the site, so archive the ones that are finished. Only unpublishing
(the owner, from the page) or deleting the artifact takes it off the site.
