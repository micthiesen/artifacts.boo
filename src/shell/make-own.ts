// "Make your own": a reader copies the artifact on screen into a workspace of theirs, as a private artifact
// they own. The dialog says what comes along and what stays, asks which workspace when there is a choice,
// and ends on a link to the copy. The Worker does the copying (copyApi in src/worker/index.ts).

type Destination = { slug: string; name: string; here: boolean };

let dialog: HTMLDialogElement | null = null;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

async function api<T>(id: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/a/${id}/copy`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? (res.status === 401 ? "Sign in again to make a copy." : "That didn't work. Try again."));
  return json;
}

/** Opens the dialog for this artifact; focus goes back to `opener` when it closes. */
export function openMakeOwn(id: string, opener: HTMLElement): void {
  dialog?.remove();
  const d = (dialog = el("dialog", "sheet-dialog make-own"));
  d.setAttribute("aria-labelledby", "make-own-title");
  // While the copy is being made the dialog stays: closing it would lose the link to a copy that still gets made.
  let busy = false;
  d.addEventListener("cancel", (e) => busy && e.preventDefault());
  d.addEventListener("click", (e) => {
    // A click on the backdrop (outside the dialog's box) closes it.
    const r = d.getBoundingClientRect();
    if (!busy && e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) d.close();
  });
  d.addEventListener("close", () => {
    opener.focus();
    // Removed once its closing transition has run.
    setTimeout(() => d.isConnected && !d.open && d.remove(), 400);
  });

  const title = el("h2", undefined, "Make your own");
  title.id = "make-own-title";
  const about = el("p", "make-own-about", "A private copy that you own: the page as it is now, with its data and images. Comments, answers and sharing stay with the original.");
  const body = el("div", "make-own-body");
  const note = el("p", "make-own-note");
  note.setAttribute("role", "status");
  const actions = el("div", "make-own-actions");
  const cancel = el("button", "button secondary small", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => d.close());
  const go = el("button", "button small", "Make a copy");
  go.type = "button";
  go.disabled = true;
  actions.append(cancel, go);
  d.append(title, about, body, note, actions);
  document.body.append(d);
  d.showModal();

  const fail = (message: string) => {
    note.setAttribute("role", "alert");
    note.classList.add("error");
    note.textContent = message;
  };

  const find = () => {
    body.textContent = "Finding your workspaces…";
    note.textContent = "";
    note.classList.remove("error");
    note.setAttribute("role", "status");
    void api<{ workspaces: Destination[]; create: string }>(id).then(found, (err: unknown) => {
      body.textContent = "";
      fail(err instanceof Error ? err.message : "Couldn't find your workspaces.");
      const again = el("button", "button secondary small", "Try again");
      again.type = "button";
      again.addEventListener("click", find);
      body.append(again);
      again.focus();
    });
  };
  const found = ({ workspaces, create }: { workspaces: Destination[]; create: string }) => {
    body.textContent = "";
    if (!workspaces.length) {
      body.append(el("p", undefined, "You need a workspace of your own to keep a copy in."));
      const link = el("a", "button small", "Make a workspace");
      link.href = create;
      go.replaceWith(link);
      link.focus();
      return;
    }
    let to = workspaces[0]!.slug;
    if (workspaces.length === 1) {
      body.append(el("p", undefined, `It goes in ${workspaces[0]!.name}.`));
    } else {
      const group = el("fieldset", "make-own-where");
      group.append(el("legend", undefined, "Which workspace?"));
      for (const [i, w] of workspaces.entries()) {
        const label = el("label");
        const radio = el("input");
        radio.type = "radio";
        radio.name = "make-own-to";
        radio.value = w.slug;
        radio.checked = i === 0;
        radio.addEventListener("change", () => (to = w.slug));
        label.append(radio, el("span", undefined, w.here ? `${w.name} (this one)` : w.name));
        group.append(label);
      }
      body.append(group);
    }
    go.disabled = false;
    go.focus();
    go.addEventListener("click", async () => {
      if (go.getAttribute("aria-busy") === "true") return;
      go.setAttribute("aria-busy", "true");
      go.disabled = true;
      busy = cancel.disabled = true;
      go.textContent = "Copying…";
      note.textContent = "";
      note.classList.remove("error");
      note.setAttribute("role", "status");
      try {
        const made = await api<{ url: string }>(id, { to });
        busy = cancel.disabled = false;
        body.textContent = "";
        about.remove();
        const open = el("a", "button small", "Open your copy");
        open.href = made.url;
        go.replaceWith(open);
        cancel.textContent = "Close";
        note.textContent = "Your copy is ready. It's private until you share it.";
        open.focus();
      } catch (err) {
        busy = cancel.disabled = false;
        go.removeAttribute("aria-busy");
        go.disabled = false;
        go.textContent = "Make a copy";
        fail(err instanceof Error ? err.message : "That didn't work. Try again.");
        go.focus();
      }
    });
  };
  find();
}
