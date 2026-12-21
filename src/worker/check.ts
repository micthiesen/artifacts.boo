// Render check: Cloudflare Browser Run loads the artifact's frame top-level in
// headless Chrome (check mode, browser.ts), and we read the runtime's result from
// the page and take a screenshot for the agent. Runs after writes so agents see
// runtime errors and layout in the tool result instead of in a viewer's browser.
import { lookAtFrame, type BrowserRunBinding } from "./browser.ts";
import { signToken } from "./session.ts";

/**
 * What the check looks for changes now and then (labels that crowd came in 2; 3 looks at scenes where there is
 * WebGL, which 2 had stopped doing); a stored result from an older one isn't reused for the same version.
 */
export const CHECK_LOGIC = 3;

export type RenderCheck =
  | { status: "ok"; ms: number; textLength: number; warnings?: string[]; logic?: number }
  | { status: "errors"; ms: number; errors: string[]; warnings?: string[]; logic?: number }
  /** Rendered without errors, but these scenes (by title) weren't drawn, so nothing is known about them. */
  | { status: "unverified"; ms: number; scenes: string[]; reason: string; warnings?: string[]; logic?: number }
  | { status: "skipped"; reason: string }
  | { status: "queued"; inSeconds: number };

/** A check plus the JPEG screenshot (base64) when Browser Run returned one. */
export type CheckOutcome = { check: RenderCheck; screenshot?: string };

export type CheckEnv = { BROWSER?: BrowserRunBinding; SESSION_SECRET: string };

export const SCREENSHOT_VIEWPORT = { width: 1024, height: 768 };
/** A phone, for checks of how a page reads there. */
export const PHONE_VIEWPORT = { width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true };

/**
 * How to look at the page: the stored check is the default (desktop, first screen); the rest are on demand.
 * `scene` (its number on the page from 1, or its title) and `step` (from 1) show one <Scene> as a reader sees
 * it, full size, instead of the check's sheet of small views. `screens` is the first few screens in one picture.
 */
export type CheckView = { phone?: boolean; fullPage?: boolean; section?: string; scene?: string; step?: number; screens?: number };
export const isDefaultView = (v?: CheckView) => !v || (!v.phone && !v.fullPage && !v.section && !v.scene && !v.step && !v.screens);
/**
 * What artifact_create shows besides the stored desktop check: most readers are on phones, and the first screen
 * alone hides everything under the title. Two screens, because a taller picture is scaled down past reading.
 */
export const CREATE_PHONE_VIEW: CheckView = { phone: true, screens: 2 };
export function describeView(v?: CheckView): string {
  const size = v?.phone ? "390×844 (phone)" : "1024×768";
  if (v?.screens) return `the first ${v.screens} screens at ${v.phone ? "phone width (390)" : "1024 wide"}`;
  if (v?.scene || v?.step) return `scene ${/^\d+$/.test(v.scene ?? "1") ? (v.scene ?? "1") : `"${v.scene}"`}${v.step ? `, step ${v.step}` : ""}, as a reader first sees it, ${size}`;
  return v?.fullPage ? `the whole page at ${v.phone ? "phone width (390)" : "1024 wide"}` : v?.section ? `the screen at #${v.section}, ${size}` : `the first screen (${size})`;
}

/** One Browser Run call; the workspace queues checks when Browser Run rate-limits. */
export async function renderCheck(
  env: CheckEnv,
  origin: string,
  id: string,
  version: number,
  workspace: string,
  view?: CheckView,
): Promise<CheckOutcome | { rateLimited: true }> {
  if (!env.BROWSER) return { check: { status: "skipped", reason: "no browser binding" } };
  // A query parameter, not a #fragment: Browser Run doesn't keep fragments.
  const section =
    (view?.section ? `&section=${encodeURIComponent(view.section)}` : "") +
    (view?.scene || view?.step ? `&scene=${encodeURIComponent(view.scene ?? "1")}` : "") +
    (view?.step ? `&step=${view.step}` : "");
  const url = async () => {
    // Single use: the frame spends it when it loads, so a copy that leaks (say, printed by the page) is already dead.
    const token = await signToken(env.SESSION_SECRET, "frame", 120, { id, w: workspace, c: true, j: crypto.randomUUID() });
    return `${origin}/frame/${id}?v=${version}&check=1&t=${encodeURIComponent(token)}${section}`;
  };
  const started = Date.now();
  const viewport = view?.phone ? PHONE_VIEWPORT : SCREENSHOT_VIEWPORT;
  // A clip past the end of a short page shows the page's background there.
  const clip = view?.screens ? { captureBeyondViewport: true, clip: { x: 0, y: 0, width: viewport.width, height: viewport.height * view.screens } } : {};
  const look = await lookAtFrame(env.BROWSER, url, {
    viewport,
    // Whole pages can be very tall: lower quality keeps the image a sensible size (Chrome caps the height).
    screenshotOptions: { type: "jpeg", quality: view?.fullPage ? 45 : 60, ...(view?.fullPage ? { fullPage: true } : clip) },
  });
  const ms = Date.now() - started;
  if ("rateLimited" in look) return look;
  if ("failed" in look) {
    if (look.unavailable) return { check: { status: "skipped", reason: `browser unavailable: ${look.failed}` } };
    if (/waiting for selector|timeout/i.test(look.failed)) {
      return {
        check: {
          status: "errors",
          ms,
          errors: ["The artifact did not finish rendering within 15 s (blank page, a hung promise, or an infinite loop?)."],
        },
      };
    }
    return { check: { status: "skipped", reason: `browser check failed: ${look.failed}` } };
  }
  const { result, screenshot, undrawn } = look;
  if (!result) {
    const shown = look.content
      .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);
    // No result means the page isn't (or is no longer) the artifact, say it navigated away: no screenshot of it.
    return { check: { status: "skipped", reason: `no render result; the page showed: ${shown || "(nothing)"}` } };
  }
  const errors = Array.isArray(result.errors) ? result.errors.map(String) : [];
  const said = Array.isArray(result.warnings) ? result.warnings.map(String) : [];
  const warned = (all: string[]) => (all.length ? { warnings: all } : {});
  // The page itself rendered (the first look), so what never finished in the second is drawing its scenes.
  // Any other timeout may be the lab's own (starting a browser, loading, the picture).
  const neverDrew = /waiting for selector/i.test(look.labFailed ?? "");
  if (neverDrew) errors.push("The page's 3D scenes did not finish drawing within 15 s (a loop in build() that never ends, or far too much geometry?).");
  const reason = !look.labFailed ? "WebGL didn't start" : look.labFailed === "rate-limited" ? "the one that can is busy" : `browser lab session: ${look.labFailed}`;
  if (result.status === "error" || errors.length) {
    const missed = undrawn.length && !neverDrew ? [`Not verified: ${nameScenes(undrawn)} (${reason})`] : [];
    return { check: { status: "errors", ms, errors: errors.length ? errors : ["The artifact failed to render."], ...warned([...said, ...missed]), logic: CHECK_LOGIC }, screenshot };
  }
  if (undrawn.length) return { check: { status: "unverified", ms, scenes: undrawn, reason, ...warned(said), logic: CHECK_LOGIC }, screenshot };
  return { check: { status: "ok", ms, textLength: Number(result.textLength ?? 0), ...warned(said), logic: CHECK_LOGIC }, screenshot };
}

const nameScenes = (titles: string[]) => `${titles.length === 1 ? "scene" : "scenes"} ${titles.map((t) => `"${t}"`).join(", ")}`;

/** Warnings from the save and from the render check, in one list, as write results and artifact_check print them. */
export function describeWarnings(...lists: (readonly string[] | undefined)[]): string {
  const all = lists.flatMap((l) => l ?? []);
  return all.length ? `\nWarnings (saved anyway; fix with another edit):\n${all.map((w) => `- ${w}`).join("\n")}` : "";
}

export function describeCheck(check: RenderCheck): string {
  switch (check.status) {
    case "ok":
      return check.textLength === 0
        ? "Render check: rendered without errors, but the page shows no text. Make sure the entry renders visible content."
        : "Render check: rendered without errors.";
    case "errors":
      return `Render check FAILED (the version is saved; fix it with artifact_edit):\n${check.errors.map((e) => `- ${e}`).join("\n")}`;
    case "unverified":
      return `Render check: rendered without errors, but NOT VERIFIED: ${nameScenes(check.scenes)}. The headless browser couldn't draw 3D (${check.reason}), so the screenshot has a notice in its place; readers' browsers draw it. That is the check's limit, not a mistake it found, so don't change the scene because of it. Run artifact_check again later; if it keeps happening on a page with many scenes, use fewer.`;
    case "skipped":
      return `Render check skipped (${check.reason}). Run artifact_check later.`;
    case "queued":
      return `Render check queued (the headless browser is rate-limited); call artifact_check in about ${check.inSeconds} s for the result.`;
  }
}
