// The render check's reading of what the frame published (src/worker/check.ts): warnings come through with the
// result, and artifact_check's scene and step reach the frame's URL.
import { describe, expect, test } from "bun:test";
import { CHECK_LOGIC, describeCheck, describeView, describeWarnings, isDefaultView, renderCheck } from "../src/worker/check.ts";

/** A Browser Run binding that answers with this frame result, and remembers what it was asked. */
function browser(result: unknown) {
  const asked: Record<string, unknown>[] = [];
  const html = `<pre id="art-check">${JSON.stringify(result).replace(/"/g, "&quot;")}</pre>`;
  return {
    asked,
    BROWSER: { quickAction: async (_: string, options: Record<string, unknown>) => (asked.push(options), Response.json({ success: true, result: { content: html, screenshot: "img" } })) },
    SESSION_SECRET: "s".repeat(32),
  };
}

describe("render check", () => {
  test("a page that renders with warnings passes, and keeps them", async () => {
    const env = browser({ status: "rendered", errors: [], warnings: ['Scene "Plumbing", step 2, on a phone (390 px): labels crowd'], textLength: 40 });
    const out = await renderCheck(env, "https://w.example", "a1", 3, "w");
    expect("check" in out && out.check).toEqual({ status: "ok", ms: expect.any(Number), textLength: 40, warnings: ['Scene "Plumbing", step 2, on a phone (390 px): labels crowd'], logic: CHECK_LOGIC });
  });

  test("no warnings, no warnings field", async () => {
    const out = await renderCheck(browser({ status: "rendered", errors: [], warnings: [], textLength: 4 }), "https://w.example", "a1", 3, "w");
    expect("check" in out && out.check).toEqual({ status: "ok", ms: expect.any(Number), textLength: 4, logic: CHECK_LOGIC });
  });

  test("a scene and step go to the frame as query parameters", async () => {
    const env = browser({ status: "rendered", errors: [], textLength: 4 });
    await renderCheck(env, "https://w.example", "a1", 3, "w", { scene: "Build the new one", step: 2 });
    expect(String(env.asked[0]!.url)).toContain("&scene=Build%20the%20new%20one&step=2");
    await renderCheck(env, "https://w.example", "a1", 3, "w", { step: 4 });
    expect(String(env.asked[1]!.url)).toContain("&scene=1&step=4");
  });

  const frame = (result: unknown) => Response.json({ success: true, result: { content: `<pre id="art-check">${JSON.stringify(result).replace(/"/g, "&quot;")}</pre>`, screenshot: "img" } });
  const undrawn = { status: "rendered", errors: [], warnings: [], undrawn: ["Box"], textLength: 4 };
  /** Quick Actions without WebGL, and a lab session that answers with this. */
  function withLab(lab: () => Response, first: unknown = undrawn) {
    const seen = { urls: [] as string[], options: null as unknown, closed: [] as string[] };
    const BROWSER = {
      quickAction: async (_: string, o: Record<string, unknown>) => (seen.urls.push(String(o.url)), frame(first)),
      script: async (code: string, options: unknown) => {
        seen.urls.push(/"url":"([^"]+)"/.exec(code)![1]!);
        // It has to parse where it is going: Browser Run runs the text.
        new Function(`return (${code})`);
        seen.options = options;
        const res = lab();
        res.headers.set("cf-browser-session-id", "s1");
        return res;
      },
      closeSession: async (id: string) => void seen.closed.push(id),
    };
    return { seen, env: { BROWSER, SESSION_SECRET: "s".repeat(32) } };
  }
  const checked = async (env: Parameters<typeof renderCheck>[0]) => {
    const out = await renderCheck(env, "https://w.example", "a1", 3, "w");
    if (!("check" in out)) throw new Error("rate limited");
    return out;
  };

  test("a scene without WebGL is looked at again in a lab session, with its own token, and the session is closed", async () => {
    const { env, seen } = withLab(() => Response.json({ success: true, result: { content: '<pre id="art-check">{"status":"rendered","errors":[],"undrawn":[],"textLength":9}</pre>', screenshot: "drawn" } }));
    expect(await checked(env)).toEqual({ check: { status: "ok", ms: expect.any(Number), textLength: 9, logic: CHECK_LOGIC }, screenshot: "drawn" });
    expect(seen.options).toMatchObject({ lab: true, library: "puppeteer" });
    expect(new Set(seen.urls).size).toBe(2);
    expect(seen.closed).toEqual(["s1"]);
  });

  test("what the lab session finds wrong with the scene fails the check", async () => {
    const { env } = withLab(() => frame({ status: "error", errors: ['Scene "Box": nothing was drawn'], undrawn: [] }));
    expect((await checked(env)).check).toMatchObject({ status: "errors", errors: ['Scene "Box": nothing was drawn'] });
  });

  test("a scene nobody could draw is unverified, not failed", async () => {
    const failed = withLab(() => Response.json({ success: false, errors: [{ message: "No browser available" }] }, { status: 503 }));
    const { check } = await checked(failed.env);
    expect(check).toMatchObject({ status: "unverified", scenes: ["Box"], reason: "browser lab session: No browser available" });
    expect(describeCheck(check)).toContain('NOT VERIFIED: scene "Box"');
    expect(describeCheck(check)).not.toContain("FAILED");
    expect(failed.seen.closed).toEqual(["s1"]);
    // Busy isn't broken: no "browser …" reason, which is what emails the operator.
    expect((await checked(withLab(() => new Response("{}", { status: 429 })).env)).check).toMatchObject({ status: "unverified", reason: "the one that can is busy" });
    expect((await checked(withLab(() => frame(undrawn)).env)).check).toMatchObject({ status: "unverified", reason: "WebGL didn't start" });
    expect((await checked(browser(undrawn))).check).toMatchObject({ status: "unverified" });
    // A timeout that isn't the scene's: the lab's own, or one thrown before anything was sent.
    for (const slow of [() => Response.json({ success: false, errors: [{ message: "Script timeout exceeded" }] }, { status: 408 }), () => { throw new Error("bad options"); }]) {
      expect((await checked(withLab(slow).env)).check).toMatchObject({ status: "unverified", reason: expect.stringContaining("browser lab session: ") });
    }
  });

  test("another error on the page still fails it, and says the scene wasn't looked at", async () => {
    const { env } = withLab(() => new Response("{}", { status: 500 }), { ...undrawn, status: "error", errors: ["boom"] });
    expect((await checked(env)).check).toMatchObject({ status: "errors", errors: ["boom"], warnings: ['Not verified: scene "Box" (browser lab session: HTTP 500)'] });
  });

  test("scenes that never finish drawing fail the check", async () => {
    const { env } = withLab(() => Response.json({ success: false, errors: [{ message: "Waiting for selector `#art-check` failed" }] }, { status: 422 }));
    expect((await checked(env)).check).toMatchObject({ status: "errors", errors: [expect.stringContaining("did not finish drawing")] });
  });

  test("describing views and warnings", () => {
    expect(isDefaultView({ step: 2 })).toBe(false);
    expect(describeView({ step: 2 })).toBe("scene 1, step 2, as a reader first sees it, 1024×768");
    expect(describeView({ scene: "Teardown", phone: true })).toBe('scene "Teardown", as a reader first sees it, 390×844 (phone)');
    expect(describeWarnings(["a"], undefined, ["b"])).toBe("\nWarnings (saved anyway; fix with another edit):\n- a\n- b");
    expect(describeWarnings(undefined, [])).toBe("");
  });
});
