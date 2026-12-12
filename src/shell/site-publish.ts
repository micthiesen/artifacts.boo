// Publishing an artifact to its workspace's site, from the artifact's own page: the calls, the wording both
// places share (the Manage panel's Site tab and the bar under the top bar), and that bar. Only a signed-in
// owner or admin gets here; the server checks that again, and that the version named is the newest.
import type { SiteKind, SiteState } from "../shared/protocol.ts";

export type PublishResult = { site: SiteState; first: boolean };

async function send(id: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(`/api/a/${encodeURIComponent(id)}/site`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || json.ok === false) throw new Error(String(json.error ?? json.text ?? `Request failed (${res.status}).`));
  return json;
}

/** Publish the version on screen. The kind and address only count the first time; the server refuses a version that is no longer the newest. */
export async function publishSite(id: string, version: number, first?: { kind: SiteKind; slug: string }, date?: string): Promise<PublishResult> {
  return (await send(id, { action: "publish", version, ...(first ?? {}), ...(date ? { date } : {}) })) as unknown as PublishResult;
}

export async function unpublishSite(id: string): Promise<SiteState | null> {
  return ((await send(id, { action: "unpublish" })).site as SiteState | null) ?? null;
}

/** An address without its scheme, as people read it. */
export const bare = (url: string) => url.replace(/^https?:\/\//, "");

/** What became of the copy for feeds and readers without JavaScript. */
export function staticLine(state: SiteState): string {
  if (state.staticCopy === "saved") return "The copy for feeds and readers without JavaScript is saved.";
  if (state.staticCopy === "pending") return "The copy for feeds and readers without JavaScript is being made; it follows within a few minutes.";
  return `The copy for feeds and readers without JavaScript couldn't be made${state.staticNote ? ` (${state.staticNote})` : ""}. The page itself works; publishing again tries once more.`;
}

/** What is unpublished, in a sentence. */
export function draftLine(state: SiteState, version: number): string {
  if (version > state.version) return `The site has v${state.version}. v${version} isn't published yet.`;
  return `The title or summary changed since v${state.version} was published.`;
}

/**
 * For an owner who opened the page from a sign-in link while a draft is waiting: such a session can't publish,
 * so the bar says where publishing is instead of leaving them looking for it.
 */
export function mountSiteSignIn() {
  const bar = document.createElement("div");
  bar.className = "unpublished-bar";
  bar.setAttribute("role", "status");
  const text = document.createElement("span");
  text.className = "unpublished-text";
  text.textContent = "This version isn't on the site yet. Sign in to publish it.";
  const link = document.createElement("a");
  link.href = `/login?return=${encodeURIComponent(location.pathname)}`;
  link.textContent = "Sign in";
  bar.append(text, link);
  const top = document.querySelector(".shell > .bar");
  if (top) top.after(bar);
  else document.body.prepend(bar);
}

export type SiteBar = { set(state: SiteState | null): void };

/**
 * The quiet bar under the top bar when the page on screen is newer than the one on the site. Publish asks once
 * more in place (two taps, no dialog), names the version on screen, and says what happened.
 */
export function mountSiteBar(artifactId: string, version: number, state: SiteState | null, onChange?: (state: SiteState) => void): SiteBar {
  const bar = document.createElement("div");
  bar.className = "unpublished-bar";
  bar.setAttribute("role", "status");
  bar.hidden = true;
  const top = document.querySelector(".shell > .bar");
  if (top) top.after(bar);
  else document.body.prepend(bar);

  const text = document.createElement("span");
  text.className = "unpublished-text";
  const button = (label: string, fn: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", fn);
    return b;
  };

  let current = state;
  let said: { text: string; error?: boolean; url?: string } | null = null;

  function draw(asking = false, busy = false) {
    const s = current;
    const pending = Boolean(s && s.live && s.unpublishedChanges && version >= s.version);
    bar.hidden = !pending && !said;
    bar.replaceChildren();
    if (bar.hidden || !s) return;
    bar.classList.toggle("error", Boolean(said?.error));
    if (said && !pending) {
      text.textContent = said.text;
      bar.append(text);
      if (said.url) {
        const link = document.createElement("a");
        link.href = said.url;
        link.textContent = "Open it";
        bar.append(link);
      }
      bar.append(button("Dismiss", () => { said = null; draw(); }));
      return;
    }
    const label = version > s.version ? `Publish v${version}` : "Publish again";
    text.textContent = said?.error ? said.text : asking ? `${label} to ${bare(s.url)}?` : draftLine(s, version);
    bar.append(text);
    if (!asking) {
      bar.append(button(label, () => { said = null; draw(true); }));
      return;
    }
    const go = button(busy ? "Publishing…" : "Publish", () => {
      draw(true, true);
      publishSite(artifactId, version).then(
        (r) => {
          current = r.site;
          said = { text: `Published v${r.site.version}. ${staticLine(r.site)}`, url: r.site.url };
          draw();
          onChange?.(r.site);
        },
        (err: Error) => {
          said = { text: `Not published: ${err.message}`, error: true };
          draw();
        },
      );
    });
    go.disabled = busy;
    if (busy) go.setAttribute("aria-busy", "true");
    const cancel = button("Cancel", () => draw());
    cancel.disabled = busy;
    bar.append(go, cancel);
    if (!busy) go.focus();
  }
  draw();

  return {
    set(next) {
      current = next;
      said = null;
      draw();
    },
  };
}
