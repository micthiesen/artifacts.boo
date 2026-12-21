// One look at an artifact's frame in Cloudflare Browser Run: the rendered HTML and a screenshot. Quick Actions
// do it in one call, but since Chrome 159 they have no WebGL (null from getContext), so a page whose <Scene>s
// couldn't start is loaded again in a lab session, the only pool that has it. Cloudflare calls that pool
// experimental, so it only ever adds to the first look: when it fails, that one stands and says what it missed.

/** Just what we call of Browser Run's binding (`script` and `lab` are newer than workers-types). */
export type BrowserRunBinding = {
  quickAction(action: "snapshot", options: Record<string, unknown>): Promise<Response>;
  script?(code: string, options: { library: "puppeteer"; lab: boolean; keepAlive: number; timeout: number }): Promise<Response>;
  closeSession?(sessionId: string): Promise<unknown>;
};

/** What the frame publishes in `<pre id="art-check">` once it has rendered (src/kit/runtime.tsx). */
export type FrameResult = { status?: string; errors?: unknown; warnings?: unknown; undrawn?: unknown; textLength?: number };

export type FrameLook =
  | {
      content: string;
      screenshot?: string;
      /** null when the page isn't (or is no longer) a rendered artifact. */
      result: FrameResult | null;
      /** The scenes WebGL didn't start for, by title, so nobody has looked at them. */
      undrawn: string[];
      /** Why the lab session didn't help, when it couldn't be used at all. */
      labFailed?: string;
    }
  | { rateLimited: true }
  | { failed: string; unavailable?: true };

type Snapshot = { content: string; screenshot?: string } | { rateLimited: true } | { failed: string; unavailable?: true };

const SCRIPT_TIMEOUT_MS = 45_000;
/** The page writes these, so they are cut to what a message has room for. */
const UNDRAWN_MAX = 20;

/** `url` is called for each load, because the token in it is spent by the first. */
export async function lookAtFrame(browser: BrowserRunBinding, url: () => Promise<string>, view: { viewport: Record<string, unknown>; screenshotOptions: Record<string, unknown> }): Promise<FrameLook> {
  const load = async () => ({
    ...view,
    url: await url(),
    // Browser Run doesn't reliably honour waitForSelector, and the result element appears ~600 ms after first
    // render, so also wait for the network to settle and then a fixed delay.
    waitForSelector: { selector: "#art-check", timeout: 15000 },
    gotoOptions: { waitUntil: "networkidle0", timeout: 20000 },
    waitForTimeout: 1500,
  });
  const quick = await read(browser.quickAction("snapshot", { ...(await load()), formats: ["content", "screenshot"], cacheTTL: 0 }));
  if (!("content" in quick)) return quick;
  const first = { ...quick, ...frameResult(quick.content) };
  if (!first.undrawn.length) return first;
  const lab = await inLab(browser, await load());
  if (!("content" in lab)) return { ...first, labFailed: "failed" in lab ? lab.failed : "rate-limited" };
  const second = { ...lab, ...frameResult(lab.content) };
  return second.result ? second : { ...first, labFailed: "the page didn't finish rendering" };
}

/** The same load as a Quick Action, as a script in a lab session, which stays open (and billed) until it's closed. */
async function inLab(browser: BrowserRunBinding, load: Record<string, unknown>): Promise<Snapshot> {
  if (!browser.script) return { failed: "no lab sessions here" };
  let session: string | null = null;
  // async, so that a throw before the request is sent fails the look like any other.
  const res = (async () => browser.script!(`async ({ page }) => (${labScript})(page, ${JSON.stringify(load)})`, { library: "puppeteer", lab: true, keepAlive: 10_000, timeout: SCRIPT_TIMEOUT_MS }))()
    .then((r) => ((session = r.headers.get("cf-browser-session-id")), r));
  try {
    return await read(res);
  } finally {
    // Failing to close costs ten idle seconds, not the check.
    if (session) await browser.closeSession?.(session).catch(() => {});
  }
}

/** Runs in Browser Run, not here, so it is text: a bundler may rename or wrap what a function's source refers to. */
const labScript = `async (page, o) => {
  await page.setViewport(o.viewport);
  await page.goto(o.url, o.gotoOptions);
  await page.waitForSelector(o.waitForSelector.selector, { timeout: o.waitForSelector.timeout });
  await new Promise((r) => setTimeout(r, o.waitForTimeout));
  return { content: await page.content(), screenshot: await page.screenshot({ ...o.screenshotOptions, encoding: "base64" }) };
}`;

async function read(call: Promise<Response>): Promise<Snapshot> {
  let res: Response;
  try {
    res = await call;
  } catch (err) {
    return { failed: (err as Error).message, unavailable: true };
  }
  const body = (await res.json().catch(() => null)) as
    | { success: true; result: { content?: string; screenshot?: string } | null }
    | { success: false; errors?: { message?: string }[] }
    | null;
  if (res.status === 429) return { rateLimited: true };
  if (!res.ok || !body || !body.success) {
    const reason = (body && !body.success && body.errors?.[0]?.message) || `HTTP ${res.status}`;
    return /rate limit/i.test(reason) ? { rateLimited: true } : { failed: reason };
  }
  return { content: body.result?.content ?? "", screenshot: body.result?.screenshot };
}

function frameResult(html: string): { result: FrameResult | null; undrawn: string[] } {
  const raw = /<pre id="art-check"[^>]*>([\s\S]*?)<\/pre>/.exec(html)?.[1];
  let result: FrameResult | null = null;
  try {
    result = raw ? (JSON.parse(decodeEntities(raw)) as FrameResult | null) : null;
  } catch {
    result = null;
  }
  return { result, undrawn: Array.isArray(result?.undrawn) ? result.undrawn.slice(0, UNDRAWN_MAX).map((t) => String(t).slice(0, 120)) : [] };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
